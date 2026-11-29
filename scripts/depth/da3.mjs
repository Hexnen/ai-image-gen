// Depth Anything 3 Mono-Large in the browser (Jens-Duttke/Depth-Anything-3-MONO-ONNX through the ONNX runtime bundled in the
// vendored transformers.js). Pure helpers (no Foundry, no DOM): square-size snapping, fp16 conversion, ImageNet
// pre-processing into the model's square input, and the way back to an image-sized disparity map. Tested in Node
// (dev/test-depth-da3.mjs); the session itself lives in engine.mjs.
//
// Model card / config.json of the repo (read 2026-11-29): input (1, 3, S, S) float16, ImageNet mean/std, S only one of
// 1036 / 728 / 518 / 364 / 252 (any other size returns a 1×1 NaN tensor); output (1, 1, S, S) float16 DISPARITY
// (near = high, sky = 0; the export already applies 1 / (depth + 0.2)), so no inversion is needed for this file.

/** The only input sizes the export accepts (others return NaN). */
export const DA3_SIZES = Object.freeze([252, 364, 518, 728, 1036]);
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

/** Nearest supported square size (ties go to the larger one); a non-number gives 518. */
export function snapDa3Size(px) {
  const n = Number(px);
  if (!Number.isFinite(n)) return 518;
  let best = DA3_SIZES[0];
  for (const s of DA3_SIZES) if (Math.abs(s - n) <= Math.abs(best - n)) best = s;
  return best;
}

const f32 = new Float32Array(1), u32 = new Uint32Array(f32.buffer);
/** float32 -> IEEE half bits (round to nearest even; overflow -> ±Inf, NaN kept). */
export function toHalf(v) {
  f32[0] = v;
  const x = u32[0];
  const sign = (x >>> 16) & 0x8000;
  const exp = (x >>> 23) & 0xff;
  let mant = x & 0x7fffff;
  if (exp === 0xff) return sign | 0x7c00 | (mant ? 0x200 : 0);
  let e = exp - 127 + 15;
  if (e >= 0x1f) return sign | 0x7c00;
  if (e <= 0) {
    if (e < -10) return sign;
    mant |= 0x800000;
    const shift = 14 - e;
    let h = mant >>> shift;
    const rem = mant & ((1 << shift) - 1), half = 1 << (shift - 1);
    if (rem > half || (rem === half && (h & 1))) h++;
    return sign | h;
  }
  let h = (e << 10) | (mant >>> 13);
  const rem = mant & 0x1fff;
  if (rem > 0x1000 || (rem === 0x1000 && (h & 1))) h++;
  return sign | h;
}

/** IEEE half bits -> float32 value. */
export function fromHalf(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >>> 10) & 0x1f, m = h & 0x3ff;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 0x1f) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

/** Bilinear sample of channel c of an interleaved image (n channels) at (x, y) in pixel-centre coordinates. */
function sample(src, w, h, n, c, x, y) {
  const x0 = Math.max(0, Math.min(w - 1, Math.floor(x))), y0 = Math.max(0, Math.min(h - 1, Math.floor(y)));
  const x1 = Math.min(w - 1, x0 + 1), y1 = Math.min(h - 1, y0 + 1);
  const fx = Math.max(0, Math.min(1, x - x0)), fy = Math.max(0, Math.min(1, y - y0));
  const a = src[(y0 * w + x0) * n + c], b = src[(y0 * w + x1) * n + c], d = src[(y1 * w + x0) * n + c], e = src[(y1 * w + x1) * n + c];
  return (a * (1 - fx) + b * fx) * (1 - fy) + (d * (1 - fx) + e * fx) * fy;
}

/**
 * RGBA bytes (w×h) -> the model input: S×S stretched (the model card's own pre-processing, a plain resize), ImageNet
 * normalised, NCHW, as float16 bits. @returns {Uint16Array} length 3·S·S
 */
export function da3Input(rgba, w, h, S) {
  const out = new Uint16Array(3 * S * S);
  const sx = w / S, sy = h / S, plane = S * S;
  for (let y = 0; y < S; y++) {
    const yy = (y + 0.5) * sy - 0.5;
    for (let x = 0; x < S; x++) {
      const xx = (x + 0.5) * sx - 0.5;
      for (let c = 0; c < 3; c++) out[c * plane + y * S + x] = toHalf((sample(rgba, w, h, 4, c, xx, yy) / 255 - MEAN[c]) / STD[c]);
    }
  }
  return out;
}

/**
 * Model output (S×S float16 bits or float32 values) -> disparity at the image size (bilinear), near = high.
 * `output` "depth" (larger = farther) is turned into disparity with 1 / (d + eps); "disparity" is kept.
 * Throws when the output is not S×S or holds no finite value (the export's NaN sentinel for a wrong size).
 * @returns {Float32Array} w·h
 */
export function da3Output(data, dims, w, h, { output = "disparity" } = {}) {
  const [oh, ow] = dims.slice(-2);
  const n = ow * oh;
  if (!(ow > 1 && oh > 1) || data.length < n) throw new Error(`DA3 output ${ow}×${oh}: wrong input size (NaN sentinel)`);
  const src = new Float32Array(n);
  const half = data instanceof Uint16Array;
  let finite = 0;
  for (let i = 0; i < n; i++) {
    const v = half ? fromHalf(data[i]) : Number(data[i]);
    if (Number.isFinite(v)) { src[i] = v; finite++; } else src[i] = NaN;
  }
  if (!finite) throw new Error("DA3 output holds no finite value (NaN sentinel)");
  // NaN / Inf pixels (should not happen at a supported size) take the lowest finite value = far
  let lo = Infinity;
  for (let i = 0; i < n; i++) if (src[i] === src[i] && src[i] < lo) lo = src[i];
  for (let i = 0; i < n; i++) if (src[i] !== src[i]) src[i] = lo;
  const disp = toDisparity(src, output);
  const D = new Float32Array(w * h);
  const sx = ow / w, sy = oh / h;
  for (let y = 0; y < h; y++) {
    const yy = (y + 0.5) * sy - 0.5;
    for (let x = 0; x < w; x++) D[y * w + x] = sample(disp, ow, oh, 1, 0, (x + 0.5) * sx - 0.5, yy);
  }
  return D;
}

/** Depth (larger = farther) -> disparity (larger = nearer); "disparity" is returned as is. */
export function toDisparity(src, output) {
  if (output !== "depth") return src;
  let lo = Infinity, hi = -Infinity;
  for (const v of src) { if (v < lo) lo = v; if (v > hi) hi = v; }
  // shift to positive, then 1 / (d + eps) with eps = 1% of the range (no division by zero on the nearest pixel)
  const eps = Math.max(1e-6, (hi - lo) * 0.01);
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) out[i] = 1 / (src[i] - lo + eps);
  return out;
}
