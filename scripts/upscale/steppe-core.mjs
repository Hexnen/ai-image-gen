// Steppe (github.com/tensorforger/STDev, model steppe_flux_2_200M_1step + the FLUX.2 VAE): a free LOCAL generative
// upscaler, run IN THIS BROWSER on WebGPU (ONNX Runtime Web through the vendored transformers.js runtime; the runner is
// steppe-web.mjs). Owner 2026-12-01 (P21): "Zapomnij o Comfy. Ma działać bez" - the ComfyUI engine is gone; this is the
// only Steppe engine. Pure parts only (no Foundry, no DOM, no network): constants, how many ×2 passes, the tile size,
// the readiness verdict, the Swin shift mask, PyTorch's CPU randn (the same noise as the reference implementation) and the
// 2-D tensor layout helpers. Tested in dev/test-steppe.mjs. Measurements: dev/upscale/steppe-browser/REPORT.md.
//
// How it fits the Upscale feature: Steppe is one more "model" of the tile pipeline. The models are ONNX chains with free
// spatial axes (dev/upscale/steppe-browser/export_onnx.py --dynamic), but GPU memory grows with the tile: one decode of a
// 1024 px tile held ~6.5 GB of the 8 GB card, a 512 px tile ~1.3 GB (measured 2026-12-02). So every tile is a fixed
// MODEL TILE of STEPPE_EDGE output px: 256 source px at ×2 (one pass), 128 at ×3 / ×4 (two chained passes). A plan tile
// smaller than that (a picture smaller than one tile) is padded to the model tile by repeating its last row / column, and
// the stitcher keeps only its share (padCrop). Overlap, colour lock and alignment are the existing stitcher's.

/** Engine id stored as the Upscale "provider" (cfg.upscale.provider, job state .provider). */
export const STEPPE = "steppe";
/** What the job state records as the model (the original weights; the browser runs our ONNX export of them). */
export const STEPPE_MODEL = "steppe_flux_2_200M_1step";
/** Asset id of the ONNX export in assets.json (moinen-assets loader: page memory -> browser cache -> source). */
export const STEPPE_ASSET = "steppe";
/** Segment manifests inside the asset (export_onnx.py --dynamic: enc_fp16.json, steppe_fp16.json, dec_fp16.json). */
export const STEPPE_CHAINS = Object.freeze({ enc: "enc_fp16", steppe: "steppe_fp16", dec: "dec_fp16" });
/** Output side of one model tile (px). 512 = the largest tile whose decode stays near 1.3 GB of GPU memory. */
export const STEPPE_EDGE = 512;
/** Tiles of jobs made by the old ComfyUI engine (before 2026-12-02) were padded only to this grid. */
export const LEGACY_PAD = 16;
/** Default sharpness (Steppe's own default 0.9; -1 = the model chooses). */
export const DEFAULT_HFF = 0.9;
/** Most ×2 passes: 2 = ×4 (×3 = ×4, then the stitcher shrinks it). */
export const MAX_PASSES = 2;
/** Latent channels of the FLUX.2 VAE (unpacked) and the VAE's pixel step. */
export const LATENT_CH = 32;
export const VAE_STEP = 8;
/** Steppe's Swin window (flux_transformer.WINDOW_SIZE) and its shift. */
export const WINDOW = 8;
export const SHIFT = WINDOW / 2;

/** hff from a stored / form value: -1..1, two decimals; anything else = default. */
export function normalizeHff(v, d = DEFAULT_HFF) {
  const n = Number(v);
  if (v === null || v === undefined || v === "" || !Number.isFinite(n)) return d;
  return Math.round(Math.min(1, Math.max(-1, n)) * 100) / 100;
}

/** ×2 passes for a real scale (1 for ≤ 2, else 2). */
export const passesFor = (scale) => (Number(scale) > 2 + 1e-6 ? MAX_PASSES : 1);

/** Source side of one model tile for a real scale: STEPPE_EDGE / 2^passes (256 at ×2, 128 at ×3 / ×4). */
export const steppeTile = (scale, edge = STEPPE_EDGE) => Math.max(64, Math.floor(edge / 2 ** passesFor(scale)));

/** Size padded up to a multiple of m (the model tile: a plan tile is never larger than it). */
export const padSize = (w, h, m = STEPPE_EDGE / 2) => ({ w: Math.ceil(Math.max(1, w) / m) * m, h: Math.ceil(Math.max(1, h) / m) * m });

/**
 * The part of a padded tile's result that belongs to the tile: the result (bw×bh) is the padded tile (pw×ph) scaled,
 * so the tile itself is its top-left (tw/pw, th/ph) share. @returns {{sx, sy, sw, sh}}
 */
export function padCrop(tw, th, bw, bh, m) {
  const p = padSize(tw, th, m);
  return { sx: 0, sy: 0, sw: Math.max(1, Math.round((bw * tw) / p.w)), sh: Math.max(1, Math.round((bh * th) / p.h)) };
}

/**
 * The pad of a job's tiles for the stitcher: the model tile (source px) of a browser job, LEGACY_PAD for a job made by
 * the old ComfyUI engine (its tiles were sent at their own size; recognised by R, the output edge it planned with).
 */
export const jobPad = (st) => (Number(st?.R) === STEPPE_EDGE ? steppeTile(st?.opts?.scale ?? st?.scale) : LEGACY_PAD);

/** Can this job's tiles be made by the browser engine? (A job planned for ComfyUI's 2048 px tiles cannot: start again.) */
export const browserJob = (st) => Number(st?.R) === STEPPE_EDGE;

/**
 * Readiness verdict. gpu = WebGPU adapter with shader-f16 found; model = the asset is in this browser or at its
 * source; dead = this page's WebGPU device was lost (only a reload helps).
 * @returns {{ok:boolean, reason:""|"reload"|"noWebGPU"|"noF16"|"noModel"}}
 */
export function steppeVerdict({ dead = false, gpu = false, f16 = true, model = false } = {}) {
  if (dead) return { ok: false, reason: "reload" };
  if (!gpu) return { ok: false, reason: "noWebGPU" };
  if (!f16) return { ok: false, reason: "noF16" };
  if (!model) return { ok: false, reason: "noModel" };
  return { ok: true, reason: "" };
}

/**
 * Steppe's Swin mask for cyclically shifted windows (flux_transformer.shifted_window_mask) of an H×W latent, as bytes
 * (bool tensor [windows, 64, 64], 1 = attend): tokens attend only to tokens of their own region.
 */
export function shiftMask(H, W, ws = WINDOW, shift = SHIFT) {
  if (H % ws || W % ws) throw new Error(`shiftMask: ${H}x${W} is not a multiple of ${ws}`);
  const lab = (v, n) => (v < n - ws ? 0 : v < n - shift ? 1 : 2);
  const rows = H / ws, cols = W / ws, t = ws * ws;
  const out = new Uint8Array(rows * cols * t * t);
  const l = new Uint8Array(t);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    for (let i = 0; i < ws; i++) for (let j = 0; j < ws; j++) l[i * ws + j] = lab(r * ws + i, H) * 3 + lab(c * ws + j, W);
    const base = (r * cols + c) * t * t;
    for (let a = 0; a < t; a++) for (let b = 0; b < t; b++) out[base + a * t + b] = l[a] === l[b] ? 1 : 0;
  }
  return out;
}

// ---- torch.randn on the CPU (Steppe's noise: steppe/sampling.py), so a seed gives the reference implementation's noise ----
// PyTorch's CPU path for a float tensor of >= 16 elements (normal_fill): every element gets (mt19937() & 0xFFFFFF) * 2^-24,
// then blocks of 16 get Box-Muller on (j, j+8); if numel % 16 != 0 the last 16 get fresh uniforms and the same again.
// Double maths rounded to float32: ~1-2 float32 ULP from torch (checked: max |diff| 1.9e-6 on 2.1 M values).
class MT19937 {
  constructor(seed) {
    this.mt = new Uint32Array(624);
    this.i = 624;
    this.mt[0] = Number(BigInt.asUintN(32, BigInt(Math.max(0, Math.floor(Number(seed) || 0)))));
    for (let k = 1; k < 624; k++) {
      const p = this.mt[k - 1] ^ (this.mt[k - 1] >>> 30);
      this.mt[k] = (Math.imul(1812433253, p) + k) >>> 0;
    }
  }
  next() {
    const mt = this.mt;
    if (this.i >= 624) {
      for (let k = 0; k < 624; k++) {
        const y = (mt[k] & 0x80000000) | (mt[(k + 1) % 624] & 0x7fffffff);
        mt[k] = mt[(k + 397) % 624] ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      this.i = 0;
    }
    let y = mt[this.i++];
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    return y >>> 0;
  }
}

function fill16(d, o) {
  for (let j = 0; j < 8; j++) {
    const u1 = Math.fround(1 - d[o + j]);
    const u2 = d[o + j + 8];
    const r = Math.sqrt(-2 * Math.log(u1));
    const th = 2 * Math.PI * u2;
    d[o + j] = r * Math.cos(th);
    d[o + j + 8] = r * Math.sin(th);
  }
}

/** Float32Array of `n` (>= 16) values equal (to ~1 ULP) to torch.randn(n, generator=manual_seed(seed)). */
export function torchRandn(seed, n) {
  if (n < 16) throw new Error("torchRandn: n < 16 uses a different torch path");
  const g = new MT19937(seed);
  const d = new Float32Array(n);
  const U = 1 / 16777216;
  for (let i = 0; i < n; i++) d[i] = (g.next() & 0xffffff) * U;
  for (let i = 0; i + 16 <= n; i += 16) fill16(d, i);
  if (n % 16 !== 0) {
    const o = n - 16;
    for (let i = 0; i < 16; i++) d[o + i] = (g.next() & 0xffffff) * U;
    fill16(d, o);
  }
  return d;
}

// ---- pixels <-> planes ----

/** RGBA bytes (S×S) -> float32 planes [3, S, S] 0..1 (the encoder's input). */
export function rgbaToPlanes(rgba, w, h) {
  const n = w * h, out = new Float32Array(3 * n);
  for (let i = 0, p = 0; i < n; i++, p += 4) { out[i] = rgba[p] / 255; out[n + i] = rgba[p + 1] / 255; out[2 * n + i] = rgba[p + 2] / 255; }
  return out;
}

/** float planes [3, h, w] 0..1 -> RGBA bytes (opaque). */
export function planesToRgba(d, w, h) {
  const n = w * h, out = new Uint8ClampedArray(4 * n);
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    out[p] = Math.round(d[i] * 255); out[p + 1] = Math.round(d[n + i] * 255); out[p + 2] = Math.round(d[2 * n + i] * 255); out[p + 3] = 255;
  }
  return out;
}

/** IEEE half (uint16 bits) -> number. */
export function halfToFloat(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

/** The tensors one segment of a chain does not need after it: inputs whose last use is this segment (never the chain's output). */
export function freeAfter(man, i) {
  const last = {};
  man.segments.forEach((s, k) => s.inputs.forEach((x) => { last[x] = k; }));
  return man.segments[i].inputs.filter((x) => last[x] === i && x !== man.output);
}

/** Problems of a segment manifest of export_onnx.py ("" = fine). */
export function chainProblem(man) {
  if (!man || !Array.isArray(man.segments) || !man.segments.length) return "no segments";
  if (typeof man.input !== "string" || typeof man.output !== "string") return "no input / output";
  for (const s of man.segments) {
    if (!/^[A-Za-z0-9_.-]+\.onnx$/.test(s?.file ?? "")) return `bad segment file ${s?.file}`;
    if (!Array.isArray(s.inputs) || !Array.isArray(s.outputs)) return `segment ${s.file}: no inputs / outputs`;
  }
  return man.segments.at(-1).outputs.includes(man.output) ? "" : "the last segment does not make the output";
}
