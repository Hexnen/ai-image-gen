// 2026-12-06 (owner: "czemu przyszła ta mapa pusta", "tokeny na niej pływają", scene "map 3d"): the relief of a depth map,
// pure (no Foundry, no DOM; page, module worker and Node). Shared through api.imgLib (map-parallax reads its maps with it).
//
//  - floorFit / levelMap: a depth model reads a map drawn from an oblique camera (an aerial view, not straight down) as a ground
//    plane running away from the camera: the near edge bright, the far edge dark. The "map 3d" map (Depth Anything V2 Large,
//    tiled): 99 % of its variance was that ramp, the roofs and towers only ~11 % of the range on top of it. Seen from above that
//    is no height at all (a parallax lifts the whole near half of the map as one slab; tokens there float). levelMap takes the
//    floor away: a smooth surface (quadratic in x and y) fitted to the LOW envelope of the map (asymmetric weights, so roofs do
//    not lift it), subtracted, and the rest stretched to 0..1 again. Only when that floor really slopes (span >= minTilt): a
//    straight-down map is returned as it is.
//  - reliefOf: is there any relief at all? "uniform" (one value nearly everywhere, or almost no spread) or "ramp" (nothing but
//    a smooth slope / bowl: no object stands out of it). Such a map is an empty result and is never saved as the image's map.
//  - pictureEmpty: the picture a paid depth call returned is empty (fully transparent, or one grey: no information).

const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Longest side of the coarse grid the floor is fitted on. */
export const FLOOR_FIT_GRID = 64;
/** Least slope / bend of the fitted floor (its range over the map, depth units 0..1) that levelMap takes away. */
export const LEVEL_MIN_TILT = 0.15;
/** levelMap: least range (0.5..99.5 %) of what stands over the fitted floor that is stretched to 0..1 (a pure slope leaves only
 *  the floor fit's own misfit, ~0.03-0.04 on a gamma-bent ramp; the "map 3d" roofs and towers: 0.14). */
export const LEVEL_MIN_RELIEF = 0.06;
/** reliefOf: share of one 1/256 value that makes a map "uniform". */
export const UNIFORM_SHARE = 0.98;
/** reliefOf: least 2..98 % spread of the map ("uniform" below). */
export const MIN_SPREAD = 0.02;
/** reliefOf: least 2..98 % spread of what a smooth surface does not explain ("ramp" below). */
export const MIN_RESIDUAL = 0.03;

/** Values of D at most `budget` points of an even sub-grid: {v, x, y} (x, y in 0..1), so big maps cost a fixed time. */
function sample(D, w, h, budget = 262144) {
  const step = Math.max(1, Math.ceil(Math.sqrt((w * h) / budget)));
  const nx = Math.ceil(w / step), ny = Math.ceil(h / step), n = nx * ny;
  const v = new Float32Array(n), x = new Float32Array(n), y = new Float32Array(n);
  let k = 0;
  for (let j = 0; j < h; j += step) for (let i = 0; i < w; i += step) {
    const d = D[j * w + i];
    if (!Number.isFinite(d)) continue;
    v[k] = d; x[k] = w > 1 ? i / (w - 1) : 0; y[k] = h > 1 ? j / (h - 1) : 0; k++;
  }
  return { v: v.subarray(0, k), x: x.subarray(0, k), y: y.subarray(0, k), n: k };
}

/** p-th percentile (0..100) of a sample by a 4096-bin histogram over its own range. */
function pct(vals, p) {
  let mn = Infinity, mx = -Infinity;
  for (const v of vals) { if (v < mn) mn = v; if (v > mx) mx = v; }
  if (!(mx > mn)) return Number.isFinite(mn) ? mn : 0;
  const B = 4096, hist = new Uint32Array(B), k = (B - 1) / (mx - mn);
  for (const v of vals) hist[Math.round((v - mn) * k)]++;
  const want = (vals.length - 1) * Math.min(1, Math.max(0, p / 100));
  let acc = 0;
  for (let b = 0; b < B; b++) { acc += hist[b]; if (acc > want) return mn + b / k; }
  return mx;
}

const TERMS = 6;   // 1, x, y, x², y², xy
const terms = (x, y, t) => { t[0] = 1; t[1] = x; t[2] = y; t[3] = x * x; t[4] = y * y; t[5] = x * y; return t; };
/** z of a quadratic surface c at (x, y) in 0..1. */
export const surfaceAt = (c, x, y) => c[0] + c[1] * x + c[2] * y + c[3] * x * x + c[4] * y * y + c[5] * x * y;

/** Weighted least squares of z = c·terms(x, y) (normal equations, Gauss-Jordan with partial pivoting). null when singular. */
function fit(xs, ys, zs, ws) {
  const A = Array.from({ length: TERMS }, () => new Float64Array(TERMS + 1)), t = new Float64Array(TERMS);
  for (let i = 0; i < zs.length; i++) {
    const wi = ws ? ws[i] : 1;
    if (!(wi > 0)) continue;
    terms(xs[i], ys[i], t);
    for (let r = 0; r < TERMS; r++) {
      for (let c = 0; c < TERMS; c++) A[r][c] += wi * t[r] * t[c];
      A[r][TERMS] += wi * t[r] * zs[i];
    }
  }
  for (let c = 0; c < TERMS; c++) {
    let p = c;
    for (let r = c + 1; r < TERMS; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
    if (!(Math.abs(A[p][c]) > 1e-12)) return null;
    [A[c], A[p]] = [A[p], A[c]];
    for (let r = 0; r < TERMS; r++) {
      if (r === c) continue;
      const f = A[r][c] / A[c][c];
      if (f) for (let k = c; k <= TERMS; k++) A[r][k] -= f * A[c][k];
    }
  }
  return Array.from({ length: TERMS }, (_, i) => A[i][TERMS] / A[i][i]);
}

/** Range (max - min) of surface c over the unit square (corners, edge midpoints and a 9x9 grid inside). */
export function surfaceSpan(c) {
  let mn = Infinity, mx = -Infinity;
  for (let j = 0; j <= 8; j++) for (let i = 0; i <= 8; i++) { const z = surfaceAt(c, i / 8, j / 8); if (z < mn) mn = z; if (z > mx) mx = z; }
  return mx - mn;
}

/**
 * The floor of a depth map: a quadratic surface fitted to the low envelope. Coarse grid (FLOOR_FIT_GRID on the long side), each
 * cell's 10th percentile, then a fit whose weights favour the cells below it (asymmetric: a cell above the surface weighs 0.05),
 * so roofs, towers and trees do not lift the floor. @returns {{c:number[], span:number}|null}
 */
export function floorFit(D, w, h, grid = FLOOR_FIT_GRID) {
  if (!(D?.length === w * h) || !(w > 1) || !(h > 1)) return null;
  const s = Math.max(1, Math.ceil(Math.max(w, h) / grid)), gw = Math.ceil(w / s), gh = Math.ceil(h / s);
  const per = Math.max(1, Math.floor(s / 8));   // read at most ~64 texels a cell
  const xs = [], ys = [], zs = [], buf = [];
  for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) {
    buf.length = 0;
    const x0 = bx * s, y0 = by * s, x1 = Math.min(w, x0 + s), y1 = Math.min(h, y0 + s);
    for (let y = y0; y < y1; y += per) for (let x = x0; x < x1; x += per) { const d = D[y * w + x]; if (Number.isFinite(d)) buf.push(d); }
    if (!buf.length) continue;
    buf.sort((a, b) => a - b);
    xs.push(((x0 + x1) / 2) / (w - 1)); ys.push(((y0 + y1) / 2) / (h - 1)); zs.push(buf[Math.floor((buf.length - 1) * 0.1)]);
  }
  if (zs.length < TERMS * 2) return null;
  let c = fit(xs, ys, zs, null);
  if (!c) return null;
  const ws = new Float64Array(zs.length);
  for (let it = 0; it < 8; it++) {
    for (let i = 0; i < zs.length; i++) ws[i] = zs[i] - surfaceAt(c, xs[i], ys[i]) > 0 ? 0.05 : 1;
    const n = fit(xs, ys, zs, ws);
    if (!n) break;
    c = n;
  }
  return { c, span: surfaceSpan(c) };
}

/** Cells on the long side of the grid envelopeLevel reads the floor's leftover bend on. */
export const ENVELOPE_GRID = 24;

/**
 * What a quadratic cannot follow (a depth model's floor bends hardest at the far edge: perspective) taken away too, in place: a
 * coarse grid (ENVELOPE_GRID cells on the long side), each cell's 10th percentile of R, then a 3x3 opening of the cells (min,
 * then max: a roof that fills a whole cell, even two, is never read as floor, while the floor's bend stays) and a 3x3 mean (no
 * seams), bilinear between cell centres. Never lifts: only what lies above the quadratic floor is taken (a negative cell value counts as 0).
 */
export function envelopeLevel(R, w, h, grid = ENVELOPE_GRID) {
  const s = Math.max(1, Math.ceil(Math.max(w, h) / grid)), gw = Math.ceil(w / s), gh = Math.ceil(h / s);
  if (gw < 3 && gh < 3) return R;
  const per = Math.max(1, Math.floor(s / 12)), lowC = new Float32Array(gw * gh), buf = [];
  for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) {
    buf.length = 0;
    const x0 = bx * s, y0 = by * s, x1 = Math.min(w, x0 + s), y1 = Math.min(h, y0 + s);
    for (let y = y0; y < y1; y += per) for (let x = x0; x < x1; x += per) buf.push(R[y * w + x]);
    buf.sort((a, b) => a - b);
    lowC[by * gw + bx] = buf.length ? Math.max(0, buf[Math.floor((buf.length - 1) * 0.1)]) : 0;
  }
  const pass = (src, op) => {
    const out = new Float32Array(src.length);
    for (let by = 0; by < gh; by++) for (let bx = 0; bx < gw; bx++) {
      let acc = op === "min" ? Infinity : op === "max" ? -Infinity : 0, n = 0;
      for (let j = Math.max(0, by - 1); j <= Math.min(gh - 1, by + 1); j++) for (let i = Math.max(0, bx - 1); i <= Math.min(gw - 1, bx + 1); i++) {
        const v = src[j * gw + i];
        if (op === "min") { if (v < acc) acc = v; } else if (op === "max") { if (v > acc) acc = v; } else { acc += v; n++; }
      }
      out[by * gw + bx] = op === "mean" ? acc / n : acc;
    }
    return out;
  };
  const F = pass(pass(pass(lowC, "min"), "max"), "mean");   // an opening: a roof up to two cells wide goes, the bend stays
  for (let y = 0; y < h; y++) {
    const gy = Math.min(gh - 1, Math.max(0, (y + 0.5) / s - 0.5)), j0 = Math.floor(gy), j1 = Math.min(gh - 1, j0 + 1), fy = gy - j0;
    for (let x = 0; x < w; x++) {
      const gx = Math.min(gw - 1, Math.max(0, (x + 0.5) / s - 0.5)), i0 = Math.floor(gx), i1 = Math.min(gw - 1, i0 + 1), fx = gx - i0;
      const top = F[j0 * gw + i0] * (1 - fx) + F[j0 * gw + i1] * fx, bot = F[j1 * gw + i0] * (1 - fx) + F[j1 * gw + i1] * fx;
      R[y * w + x] -= top * (1 - fy) + bot * fy;
    }
  }
  return R;
}

/**
 * The map with its sloping floor taken away (see the head of this file). `minTilt`: a floor flatter than this is left alone.
 * @returns {{D: Float32Array, leveled: boolean, tilt: number}}  D is the input itself when nothing was done
 */
export function levelMap(D, w, h, { minTilt = LEVEL_MIN_TILT, lowPct = 0.5, highPct = 99.5 } = {}) {
  const f = floorFit(D, w, h);
  if (!f || !(f.span >= minTilt)) return { D, leveled: false, tilt: f?.span ?? 0 };
  const R = new Float32Array(D.length);
  for (let y = 0; y < h; y++) {
    const fy = y / (h - 1);
    for (let x = 0; x < w; x++) { const i = y * w + x; R[i] = (Number.isFinite(D[i]) ? D[i] : 0) - surfaceAt(f.c, x / (w - 1), fy); }
  }
  envelopeLevel(R, w, h);
  const smp = sample(R, w, h).v;
  const lo = pct(smp, lowPct), hi = pct(smp, highPct), span = hi - lo;
  // nothing but the floor (a pure slope): left as it is, never stretched into noise (reliefOf then calls it a ramp)
  if (!(span >= LEVEL_MIN_RELIEF)) return { D, leveled: false, tilt: f.span };
  for (let i = 0; i < R.length; i++) R[i] = clamp01((R[i] - lo) / span);
  return { D: R, leveled: true, tilt: f.span };
}

/**
 * Has the map any relief? @returns {{flat: boolean, why: ""|"uniform"|"ramp", spread: number, residual: number, share: number}}
 *   share = the largest share of one 1/256 value; spread = 2..98 % range; residual = the same range of what a smooth surface
 *   (quadratic, least squares) does not explain.
 */
export function reliefOf(D, w, h) {
  const s = sample(D, w, h);
  if (!s.n) return { flat: true, why: "uniform", spread: 0, residual: 0, share: 1 };
  const hist = new Uint32Array(256);
  for (const v of s.v) hist[Math.min(255, Math.max(0, Math.floor(clamp01(v) * 256)))]++;
  let top = 0;
  for (const c of hist) if (c > top) top = c;
  const share = top / s.n, spread = pct(s.v, 98) - pct(s.v, 2);
  if (share >= UNIFORM_SHARE || !(spread >= MIN_SPREAD)) return { flat: true, why: "uniform", spread, residual: 0, share };
  const c = fit(s.x, s.y, s.v, null);
  const r = new Float32Array(s.n);
  for (let i = 0; i < s.n; i++) r[i] = s.v[i] - (c ? surfaceAt(c, s.x[i], s.y[i]) : 0);
  const residual = pct(r, 98) - pct(r, 2);
  return { flat: !(residual >= MIN_RESIDUAL), why: residual >= MIN_RESIDUAL ? "" : "ramp", spread, residual, share };
}

/** The returned picture holds nothing: (almost) fully transparent, or one grey (2..98 % range under 3 of 255). */
export function pictureEmpty(rgba, w, h) {
  const n = w * h;
  if (!(n > 0) || !(rgba?.length >= n * 4)) return true;
  const step = Math.max(1, Math.ceil(n / 262144));
  const hist = new Uint32Array(256);
  let m = 0, seen = 0;
  for (let i = 0; i < n; i += step) {
    const j = i * 4;
    seen++;
    if (rgba[j + 3] < 8) continue;
    hist[Math.round((rgba[j] + rgba[j + 1] + rgba[j + 2]) / 3)]++; m++;
  }
  if (m < seen * 0.02) return true;
  const at = (p) => { const want = (m - 1) * p; let acc = 0; for (let b = 0; b < 256; b++) { acc += hist[b]; if (acc > want) return b; } return 255; };
  return at(0.98) - at(0.02) < 3;
}
