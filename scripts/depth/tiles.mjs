// 2026-12-04 (api.depth v3, scene maps): a depth run in TILES for big pictures (top-down battle maps up to 4320x7680).
// A model sees the whole picture squeezed to ~518 px: on a 4096 px map one model pixel covers 8 map pixels, so crates, walls
// and roof edges come out as soft blobs. Here the model runs once on the whole picture (the "global" map: which parts are high
// and which low) and then on overlapping square tiles of about twice its own size (the detail). Each tile's disparity has its
// own unknown scale and offset, so it is fitted to the global map over its area (weighted least squares, a >= 0) and the
// fitted tiles are blended with feathered weights (a raised-cosine ramp over the overlap; the picture's border keeps full
// weight). A tile that has no depth difference of its own (an empty floor) keeps the global map there.
// Pure (no Foundry, no DOM, no model): planned and fused in the depth worker (infer.mjs depthTiles); node tests in
// dev/test-depth-tiles.mjs.

/** Share of a tile's side that overlaps its neighbour. */
export const TILE_OVERLAP = 0.25;
/** At most this many tiles (a bigger picture gets bigger tiles). */
export const TILE_MAX = 48;
/** A tile is about this many times the model's own input side (2 = one model pixel per 2x2 working pixels). 2.25 since
 *  2026-12-06: the "map 3d" comparison's geometry (3 x 2 tiles of 2.25 model sides on a 4096 x 2733 read at 770 px, seams
 *  0.008), half the model runs of factor 2 (4 x 3) at about the same detail. */
export const TILE_FACTOR = 2.25;
/** Tiles start to pay off only when the picture's short side is at least this many model sides. */
export const TILE_MIN_RATIO = 1.5;

/** Evenly spaced starts of `n` windows of `t` px over `len` px (first at 0, last at len - t). */
function starts(len, t, n) {
  if (n <= 1 || len <= t) return [0];
  const out = [];
  for (let i = 0; i < n; i++) out.push(Math.round(((len - t) * i) / (n - 1)));
  return out;
}

/**
 * The tile plan of a w x h picture for a model of input side `res`, or null when one global run is enough (small picture).
 * @returns {{side:number, nx:number, ny:number, overlap:number, tiles:{x:number, y:number, w:number, h:number}[]}|null}
 */
export function planDepthTiles(w, h, res, { factor = TILE_FACTOR, overlap = TILE_OVERLAP, max = TILE_MAX, minRatio = TILE_MIN_RATIO } = {}) {
  const W = Math.round(w), H = Math.round(h), R = Math.max(64, Math.round(res) || 518);
  if (!(W > 0 && H > 0) || Math.min(W, H) < R * minRatio) return null;
  let side = Math.min(Math.min(W, H), Math.round(R * factor));
  const count = (s) => {
    const step = s * (1 - overlap);
    return [Math.max(1, Math.ceil((W - s) / step) + 1), Math.max(1, Math.ceil((H - s) / step) + 1)];
  };
  let [nx, ny] = count(side);
  while (nx * ny > max && side < Math.min(W, H)) { side = Math.min(Math.min(W, H), Math.round(side * 1.15)); [nx, ny] = count(side); }
  const tiles = [];
  for (const y of starts(H, side, ny)) for (const x of starts(W, side, nx)) tiles.push({ x, y, w: Math.min(side, W - x), h: Math.min(side, H - y) });
  return { side, nx, ny, overlap, tiles };
}

/** RGBA bytes of rect r of a w-wide RGBA picture (a copy). */
export function cropRgba(rgba, w, r) {
  const out = new Uint8ClampedArray(r.w * r.h * 4);
  for (let y = 0; y < r.h; y++) {
    const a = ((r.y + y) * w + r.x) * 4;
    out.set(rgba.subarray(a, a + r.w * 4), y * r.w * 4);
  }
  return out;
}

/** Feather weight along one axis: 1 inside, a raised-cosine ramp over `ramp` px at an edge that has a neighbour. */
function ramp1(i, len, rampPx, lowEdge, highEdge) {
  let v = 1;
  if (lowEdge && i < rampPx) v = Math.min(v, 0.5 - 0.5 * Math.cos(Math.PI * ((i + 0.5) / rampPx)));
  const j = len - 1 - i;
  if (highEdge && j < rampPx) v = Math.min(v, 0.5 - 0.5 * Math.cos(Math.PI * ((j + 0.5) / rampPx)));
  return Math.max(1e-4, v);
}

/** The per-tile weights of tile r inside a W x H picture: {wx, wy} (separable). */
export function tileWeights(r, W, H, overlapPx) {
  const rp = Math.max(1, Math.round(overlapPx));
  const wx = new Float32Array(r.w), wy = new Float32Array(r.h);
  for (let i = 0; i < r.w; i++) wx[i] = ramp1(i, r.w, rp, r.x > 0, r.x + r.w < W);
  for (let i = 0; i < r.h; i++) wy[i] = ramp1(i, r.h, rp, r.y > 0, r.y + r.h < H);
  return { wx, wy };
}

/**
 * Least-squares fit of tile disparity T (r.w x r.h) to the global map G (W wide) over rect r: G ~ a T + b, weighted by the
 * tile's weights, every `stride`-th pixel. a < 0 or a tile without depth difference -> null (keep the global map there).
 * @returns {{a:number, b:number}|null}
 */
export function fitTile(T, G, W, r, { wx, wy }, stride = 2) {
  let sw = 0, st = 0, sg = 0, stt = 0, stg = 0;
  for (let y = 0; y < r.h; y += stride) {
    const gy = (r.y + y) * W + r.x, wyy = wy[y];
    for (let x = 0; x < r.w; x += stride) {
      const k = wyy * wx[x], t = T[y * r.w + x], g = G[gy + x];
      sw += k; st += k * t; sg += k * g; stt += k * t * t; stg += k * t * g;
    }
  }
  if (!(sw > 0)) return null;
  const mt = st / sw, mg = sg / sw, vt = stt / sw - mt * mt, cov = stg / sw - mt * mg;
  if (!(vt > 1e-10)) return null;
  const a = cov / vt;
  if (!(a > 0) || !Number.isFinite(a)) return null;
  return { a, b: mg - a * mt };
}

/** A running blend: add tiles one by one (no tile has to stay in memory), then `result()`. */
export function tileBlend(G, W, H, overlapPx) {
  const num = new Float32Array(W * H), den = new Float32Array(W * H);
  let used = 0, kept = 0;
  return {
    /** Fit tile disparity T over rect r and blend it in. @returns {{a, b}|null} the fit (null = the global map kept there) */
    add(T, r) {
      const wts = tileWeights(r, W, H, overlapPx);
      const f = fitTile(T, G, W, r, wts);
      for (let y = 0; y < r.h; y++) {
        const row = (r.y + y) * W + r.x, wyy = wts.wy[y];
        for (let x = 0; x < r.w; x++) {
          const k = wyy * wts.wx[x], i = row + x;
          num[i] += k * (f ? f.a * T[y * r.w + x] + f.b : G[i]);
          den[i] += k;
        }
      }
      if (f) used++; else kept++;
      return f;
    },
    /** The fused map (num is reused for it); a pixel no tile covered keeps G. */
    result() {
      for (let i = 0; i < num.length; i++) num[i] = den[i] > 0 ? num[i] / den[i] : G[i];
      return { D: num, used, kept };
    }
  };
}

/** Longest side `maxSide` (0 / none = keep): the size a picture is read at. @returns {{w, h, scale}} */
export function fitSide(w, h, maxSide) {
  const m = Math.round(Number(maxSide) || 0);
  if (!(m > 0) || Math.max(w, h) <= m) return { w, h, scale: 1 };
  const s = m / Math.max(w, h);
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)), scale: s };
}
