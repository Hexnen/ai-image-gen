// 2026-12-08 "Mapa ze szkicu": the coordinate mapping between the scene and the pictures (pure: dev/test-sketch.mjs).
//
// The model returns a picture of ITS size (the type's size reshaped to the scene's proportions by the provider's rules:
// gpt-image sizes in steps of 16, Gemini's fixed aspect ratios…), so the schematic is drawn at exactly that size with the
// scene rectangle fitted inside at ONE uniform scale `k` and centred; the rest is plain padding. The returned picture is
// cropped back by the same numbers (scaled by result px / requested px), so a wall at scene point P lands at the same
// place in the painted map: nothing is stretched one way only unless the model returned another aspect than asked
// (then `stretched` says so). The models still shift and scale the whole drawing: measureDrift() measures that against
// the schematic's walls and the flow moves the picture back when the measurement is clear, and tells the GM when not.
// v2 (2026-12-08, a real run: 3 of 7 paints 0.8-1.4 squares too high, 2 painted 4-9 % larger, all missed by a 0.6-square
// shift-only search that reported "not used" with no warning; simply widening it chose the wrong direction once): a
// search over SCALE and SHIFT (up to DRIFT_MAX_SQ squares) of the painted picture's wall structure (blurred gradient
// strength: a thick painted wall's two edges merge into one ridge on the wall's line) against the schematic's blurred
// wall lines, by normalised correlation, coarse then fine; it is used only when the best fit is clearly better than no
// move AND clearly better than any other fit more than DRIFT_PEAK_SQ away (a second peak = an ambiguous picture).
// v3 (2026-12-09): the coarse level only proposes fits, the fine level decides (measureDrift).
// v4 (2026-12-09, a Comic perspective paint read as 4.5 % larger and moved back, though it lay on its schematic within a
// fifth of a square): the reference is the schematic the painter got without its words, rulers and lights (sketch-render
// DRIFT_REF), edges against edges; the walls-only reference (footprints, tops lighter) let a painted picture's other
// strong lines (the kerb under a row of walls, the outer ink line of a wall top) pull the fit 3 % larger. Each proposal
// climbs to its fit at the fine level, the scale counts in a fit's cost, and a moved picture never leaves the unmoved one
// at its edges (driftEdges).
import { toGray } from "../upscale/upscale-core.mjs";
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

/** Longest side of a painted map: what WebGL textures take everywhere (an 8192 x 5916 WebP: 6.4 MB, loaded in 0.58 s). */
export const PAINT_MAX_EDGE = 8192;

/**
 * Longest side of the painted map as saved: the sketch type's saved-file limit (`outMaxEdge`, GM-editable; 0 = no limit),
 * never above PAINT_MAX_EDGE. The map is drawn at this size straight away, so the save never shrinks it again.
 */
export const mapEdge = (outMaxEdge) => (Number(outMaxEdge) > 0 ? Math.min(Number(outMaxEdge), PAINT_MAX_EDGE) : PAINT_MAX_EDGE);

/**
 * Size of the painted map: the crop's own pixels, in the scene's exact proportions (one scale q = result px per scene
 * px), at most `maxEdge` on the longer side.
 * @returns {{width, height, q}}
 */
export function paintedSize(f, crop, maxEdge = PAINT_MAX_EDGE) {
  let q = Math.min(crop.sw / f.rect.w, crop.sh / f.rect.h);
  const long = Math.max(f.rect.w, f.rect.h) * q;
  if (long > maxEdge) q *= maxEdge / long;
  return { width: Math.max(1, Math.round(f.rect.w * q)), height: Math.max(1, Math.round(f.rect.h * q)), q };
}

/**
 * The map a painting of frame `f` is saved as when the model returns the asked size (the paint window's caption):
 * paintedSize under the type's limit (mapEdge). pxPerSquare = map px per grid square of `gridSize` scene px.
 * @returns {{width, height, q, pxPerSquare:number}}
 */
export function plannedMap(f, outMaxEdge, gridSize) {
  const s = paintedSize(f, cropRect(f, f.outW, f.outH), mapEdge(outMaxEdge));
  return { ...s, pxPerSquare: Math.round(s.q * gridSize) };
}

/** Largest drift searched, in grid squares (a real run drifted up to 1.4). */
export const DRIFT_MAX_SQ = 2.5;
/** Scales of the painted drawing searched (a real run painted up to 9 % larger). */
export const DRIFT_SCALE = Object.freeze([0.9, 1.12]);
/** Coarse search at about this many px per grid square, fine search at about DRIFT_FINE_PX. */
export const DRIFT_COARSE_PX = 5;
export const DRIFT_FINE_PX = 12;
/** Both pictures' edges are blurred by this share of a square (a painted wall is 0.2-0.5 squares thick). */
export const DRIFT_BLUR_SQ = 0.15;
/** Used only when the best fit beats no move by DRIFT_GAIN (correlation) ... */
export const DRIFT_GAIN = 0.05;
/** ... and beats every fit more than DRIFT_PEAK_SQ squares away from it by DRIFT_MARGIN (one clear peak). */
export const DRIFT_MARGIN = 0.02;
export const DRIFT_PEAK_SQ = 0.75;
/** Weakest correlation at which the picture still follows the plan at all (below: "could not be measured"). */
export const DRIFT_MIN_NCC = 0.08;
/** Smaller moves are left alone (squares; scale). */
export const DRIFT_MIN_SQ = 0.1;
export const DRIFT_MIN_SCALE = 0.006;

/** Mean of f x f blocks (f an integer >= 1). */
function down(g, w, h, f) {
  if (f <= 1) return { g, w, h };
  const W = Math.max(1, Math.floor(w / f)), H = Math.max(1, Math.floor(h / f)), out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0;
    for (let yy = 0; yy < f; yy++) { const o = (y * f + yy) * w + x * f; for (let xx = 0; xx < f; xx++) s += g[o + xx]; }
    out[y * W + x] = s / (f * f);
  }
  return { g: out, w: W, h: H };
}

/** Box blur of radius r, three passes (about a Gaussian of sigma r). */
export function blur(g, w, h, r) {
  if (!(r >= 1)) return g;
  let a = Float32Array.from(g), b = new Float32Array(g.length);
  const pass = (src, dst, n, m, stride, step) => {
    for (let j = 0; j < m; j++) {
      const o = j * stride;
      let s = 0, c = 0;
      for (let i = 0; i < Math.min(r, n); i++) { s += src[o + i * step]; c++; }
      for (let i = 0; i < n; i++) {
        if (i + r < n) { s += src[o + (i + r) * step]; c++; }
        if (i - r - 1 >= 0) { s -= src[o + (i - r - 1) * step]; c--; }
        dst[o + i * step] = s / c;
      }
    }
  };
  for (let k = 0; k < 3; k++) { pass(a, b, w, h, w, 1); pass(b, a, h, w, 1, w); }
  return a;
}

/** Gradient strength (|dx| + |dy|, central differences). */
export function gradient(g, w, h) {
  const out = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    out[i] = Math.abs(g[i + 1] - g[i - 1]) + Math.abs(g[i + w] - g[i - w]);
  }
  return out;
}

/**
 * Normalised correlation of the plan features A with the picture features B sampled where the plan point p lands in the
 * picture: q = c + s (p - c) + d (c = the centre). Points landing outside are skipped; -1 when under 30 % land inside.
 */
export function fitScore(A, B, W, H, s, dx, dy, stride = 1) {
  const cx = (W - 1) / 2, cy = (H - 1) / 2;
  let n = 0, total = 0, sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
  for (let y = 0; y < H; y += stride) {
    const qy = cy + s * (y - cy) + dy;
    for (let x = 0; x < W; x += stride) {
      total++;
      const qx = cx + s * (x - cx) + dx;
      if (qx < 0 || qy < 0 || qx > W - 1 || qy > H - 1) continue;
      const x0 = Math.floor(qx), y0 = Math.floor(qy), x1 = Math.min(W - 1, x0 + 1), y1 = Math.min(H - 1, y0 + 1), fx = qx - x0, fy = qy - y0;
      const b = (B[y0 * W + x0] * (1 - fx) + B[y0 * W + x1] * fx) * (1 - fy) + (B[y1 * W + x0] * (1 - fx) + B[y1 * W + x1] * fx) * fy;
      const a = A[y * W + x];
      n++; sa += a; sb += b; saa += a * a; sbb += b * b; sab += a * b;
    }
  }
  if (n < total * 0.3 || n < 16) return -1;
  const va = saa - (sa * sa) / n, vb = sbb - (sb * sb) / n;
  return va > 1e-9 && vb > 1e-9 ? (sab - (sa * sb) / n) / Math.sqrt(va * vb) : 0;
}

/** The schematic's and the picture's features at one level (factor f): both the same, their blurred edges (v4). */
function features(ref, paint, w, h, f, square) {
  const A = down(ref, w, h, f), B = down(paint, w, h, f), sq = square / f;
  const r = Math.max(1, Math.round(DRIFT_BLUR_SQ * sq));
  const edges = (L) => blur(gradient(L.g, L.w, L.h), L.w, L.h, r);
  return { A: edges(A), B: edges(B), W: A.w, H: A.h, sq };
}

const scales = (lo, hi, step) => { const out = []; for (let s = lo; s <= hi + 1e-9; s += step) out.push(Math.round(s * 10000) / 10000); return out; };

/** v3: this many best coarse fits (at least DRIFT_PEAK_SQ apart), and always "no move", are measured again finely. */
export const DRIFT_CANDIDATES = 6;
/** v3: a fit is ranked by its fine score less this much per grid square it moves the picture (v4: its farthest corner). */
export const DRIFT_SHIFT_COST = 0.02;

/** v4: the fine climb's steps (px of the fine level, scale), coarse to fine, and its most moves per step size. */
const CLIMB = Object.freeze([[2, 0.01], [1, 0.005], [0.5, 0.0025]]);
const CLIMB_MOVES = 40;

/**
 * v4: from a proposal (fine px, scale), climb to the nearest best fit at the fine level: of the 26 neighbours (shift and scale
 * one step up or down, alone or together) move to the best while it is better, then halve the steps. Not limited to a window
 * around the proposal (v3 searched only +-1 coarse px and +-1 % scale there, and a coarse level 1 % or a third of a square off
 * the true fit, common along the scale-and-shift ridge, could never reach it), only to the search's own bounds.
 */
function climb(F, p, lim) {
  const memo = new Map();
  const at = (s, dx, dy) => {
    s = Math.min(lim.s1, Math.max(lim.s0, s)); dx = Math.min(lim.m, Math.max(-lim.m, dx)); dy = Math.min(lim.m, Math.max(-lim.m, dy));
    const key = `${s.toFixed(5)} ${dx} ${dy}`;
    let v = memo.get(key);
    if (!v) memo.set(key, (v = { s, dx, dy, score: fitScore(F.A, F.B, F.W, F.H, s, dx, dy, 2) }));
    return v;
  };
  let cur = at(p.s, Math.round(p.dx * 2) / 2, Math.round(p.dy * 2) / 2);
  for (const [st, ss] of CLIMB) {
    for (let n = 0; n < CLIMB_MOVES; n++) {
      let next = cur;
      for (const a of [-1, 0, 1]) for (const b of [-1, 0, 1]) for (const c of [-1, 0, 1]) {
        if (!a && !b && !c) continue;
        const q = at(cur.s + a * ss, cur.dx + b * st, cur.dy + c * st);
        if (q.score > next.score + 1e-9) next = q;
      }
      if (next === cur) break;
      cur = next;
    }
  }
  return { ...cur };
}

/**
 * How far the painted picture drifted from the plan: shift AND scale (about the picture's centre). `a` = the schematic as the
 * painter got it, without words, rulers and lights (RGBA; sketch-render DRIFT_REF, in the paint view), `b` = the painted crop
 * brought to the same w x h; `square` = one grid square in px of these pictures. Both are compared by their edges.
 * v3 (2026-12-09, second alleys paint run: 2 of 6 visibly aligned paints read as 2.7 and 2.8 squares off, scale 1.11, "could
 * not be measured", a lasting warning each): the coarse level (about 5 px a square) only PROPOSES fits: its few best distinct
 * ones and "no move" are each measured again at the fine level (whole px first, then the best and its strongest rival far from
 * it in half px), and the fine scores decide the fit and its margin: a coarse level that blurs a street of repeating buildings
 * into a false peak can no longer outvote the fine measurement. A fit is ranked by its score less DRIFT_SHIFT_COST per square
 * it moves the picture (two real runs, 24 paints: every true drift within 1.4 squares), so a far fit must be clearly better
 * than a near one to be believed. Checked on 23 real pairs (2026-12-09); three are fixtures of dev/test-sketch-paint-run2.mjs.
 * v4: see the file's head; checked on 25 real pairs (the replay in dev/test-sketch-drift4.mjs's head), fixtures there.
 * @returns {{dx:number, dy:number, scale:number, used:boolean, confident:boolean, gain:number, margin:number, score:number}}
 *   the picture shows plan point p at c + scale (p - c) + (dx, dy) (px of `a`); used = move it back; confident = one clear
 *   best fit (false: the picture could not be measured, tell the GM)
 */
export function measureDrift(a, b, w, h, { square = Math.min(w, h) / 20 } = {}) {
  const ref = toGray(a, w, h), paint = toGray(b, w, h);
  const sqPx = Math.max(2, Number(square) || Math.min(w, h) / 20);
  // coarse: every whole-px shift within DRIFT_MAX_SQ, scales in 1 % steps; the best scale per shift
  const fc = Math.max(1, Math.round(sqPx / DRIFT_COARSE_PX));
  const C = features(ref, paint, w, h, fc, sqPx);
  const M = Math.ceil(DRIFT_MAX_SQ * C.sq);
  const S = scales(DRIFT_SCALE[0], DRIFT_SCALE[1], 0.01);
  const peaks = [];
  for (let dy = -M; dy <= M; dy++) for (let dx = -M; dx <= M; dx++) {
    let top = { score: -2 };
    for (const s of S) { const sc = fitScore(C.A, C.B, C.W, C.H, s, dx, dy, 2); if (sc > top.score) top = { score: sc, s, dx, dy }; }
    peaks.push(top);
  }
  // the proposals: the best coarse fits at least DRIFT_PEAK_SQ apart, and always no move (v4: also when a proposal near it
  // has another scale: the v3 check looked at the shift only)
  const far = DRIFT_PEAK_SQ * C.sq;
  const picks = [];
  for (const p of [...peaks].sort((x, y) => y.score - x.score)) {
    if (picks.length >= DRIFT_CANDIDATES) break;
    if (picks.every((q) => Math.hypot(p.dx - q.dx, p.dy - q.dy) > far)) picks.push(p);
  }
  picks.push({ s: 1, dx: 0, dy: 0, score: -2 });
  // fine: each proposal climbs to its best fit at the fine level; the fine scores decide
  const ff = Math.max(1, Math.round(sqPx / DRIFT_FINE_PX));
  const F = ff === fc ? C : features(ref, paint, w, h, ff, sqPx);
  const k = fc / ff;
  const lim = { s0: DRIFT_SCALE[0], s1: DRIFT_SCALE[1], m: M * k };
  // a fit that moves the picture further must be clearly better (the real models drift about a square): ranked by score less
  // a cost per square its farthest corner moves (v4: the scale counts too; on a flat ridge of scale and shift, where a 6 %
  // larger fit scored 0.017 above no move on a visibly aligned paint, the nearer fit is the reading)
  const hw = (F.W - 1) / 2, hh = (F.H - 1) / 2;
  const reach = (p) => Math.max(...[[-hw, -hh], [hw, -hh], [-hw, hh], [hw, hh]].map(([x, y]) => Math.hypot(p.dx + (p.s - 1) * x, p.dy + (p.s - 1) * y)));
  const ranked = (p) => Object.assign(p, { rank: p.score - (DRIFT_SHIFT_COST * reach(p)) / F.sq });
  const fits = picks.map((p) => ranked(climb(F, { s: p.s, dx: p.dx * k, dy: p.dy * k }, lim))).sort((x, y) => y.rank - x.rank);
  const best = fits[0];
  // the strongest rival: the best fit that ended far from it (proposals that climbed to the same fit are one)
  const farF = DRIFT_PEAK_SQ * F.sq;
  const rival = fits.slice(1).find((p) => Math.hypot(p.dx - best.dx, p.dy - best.dy) > farF);
  const second = rival ? rival.rank : -1;
  const zero = fitScore(F.A, F.B, F.W, F.H, 1, 0, 0, 2);
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const dx = best.dx * ff, dy = best.dy * ff, scale = best.s;
  // a best fit on the window's edge is no measurement (the true fit may lie beyond it, or nowhere)
  const onEdge = Math.max(Math.abs(best.dx), Math.abs(best.dy)) >= lim.m;
  const confident = !onEdge && best.score >= DRIFT_MIN_NCC && best.rank - second >= DRIFT_MARGIN;
  const moved = Math.hypot(dx, dy) >= DRIFT_MIN_SQ * sqPx || Math.abs(scale - 1) >= DRIFT_MIN_SCALE;
  const gain = best.score - zero;
  return { dx, dy, scale, used: confident && moved && gain >= DRIFT_GAIN, confident, gain: r3(gain), margin: r3(best.rank - second), score: r3(best.score), zero: r3(zero) };
}

/**
 * The transform that moves a drifted picture back (canvas setTransform arguments a, b, c, d, e, f for a W x H picture whose
 * drift, measured at aW x aH, is `d`): the plan point p was painted at c + s (p - c) + t, so the picture is drawn at
 * p = c + (q - c - t) / s.
 */
export function undoDrift(d, W, H, aW = W, aH = H) {
  const s = d.scale || 1, kx = W / aW, ky = H / aH;
  const tx = d.dx * kx, ty = d.dy * ky, cx = (W - 1) / 2, cy = (H - 1) / 2;
  return [1 / s, 0, 0, 1 / s, cx - (cx + tx) / s, cy - (cy + ty) / s];
}

/**
 * v4 (2026-12-09, a real Comic perspective paint moved back 3 % smaller: the unmoved picture showed in the strips the moved
 * one left at the edges, a doubled north wall and a doubled road along two sides): the moved picture's whole px in a W x H map
 * drawn with undoDrift(), [x0, x1) x [y0, y1), and the copies (drawImage source and target rectangles of the map itself) that
 * draw its outermost whole column / row out over each strip it leaves: the sides first, then the top and bottom over the whole
 * width (the corners). The edge is stretched, never another part of the picture shown: nothing is doubled. Pure.
 * @returns {{x0:number, y0:number, x1:number, y1:number, copies:number[][]}}  copies: [sx, sy, sw, sh, dx, dy, dw, dh]
 */
export function driftEdges(d, W, H, aW = W, aH = H) {
  const [a, , , e, tx, ty] = undoDrift(d, W, H, aW, aH);
  const cl = (v, hi) => Math.min(hi, Math.max(0, v));
  // a px is whole when it lies inside the moved picture by one px more (the smoothing blends the picture's own edge px)
  const x0 = cl(Math.ceil(tx) + 1, W), y0 = cl(Math.ceil(ty) + 1, H), x1 = cl(Math.floor(a * W + tx) - 1, W), y1 = cl(Math.floor(e * H + ty) - 1, H);
  const copies = [];
  if (x1 - x0 < 1 || y1 - y0 < 1) return { x0, y0, x1, y1, copies };
  const rows = y1 - y0;
  if (x0 > 0) copies.push([x0, y0, 1, rows, 0, y0, x0, rows]);
  if (x1 < W) copies.push([x1 - 1, y0, 1, rows, x1, y0, W - x1, rows]);
  if (y0 > 0) copies.push([0, y0, W, 1, 0, 0, W, y0]);
  if (y1 < H) copies.push([0, y1 - 1, W, 1, 0, y1, W, H - y1]);
  return { x0, y0, x1, y1, copies };
}
