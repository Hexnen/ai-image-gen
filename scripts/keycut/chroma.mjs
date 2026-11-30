// VENDORED (2026-11-30, character pipeline phase 3) from moinens-talking-heads/scripts/expr/chroma.mjs, byte-identical
// below this header. Do not import Talking Heads at runtime; when TH's chroma changes, copy it again (dev/test-keycut.mjs
// checks the copy still matches when TH is installed next to this module).

// Chroma-key cutout (pure, no Foundry): a port of the roleplay's chromaCutout (lib_workshopChroma.ts) through the Python
// port that cut the live Flare 2.5 test set cleanly (flare25-test/post.py: same constants, the same 7 stages, NO crop).
// No crop is the point: every expression keeps the portrait's exact size and position, so busts swap 1:1.
//
// Input: RGBA (or RGB) bytes of an image on a flat key-colour background, its size, and the key colour as a hint.
// Output: {rgba: Uint8ClampedArray (straight alpha; RGB of transparent pixels bled from the figure), stats} or null when
// the image has no key background (the band along the left, right and top edges is not mostly the key).
//
// Stages: 1. key = median of the band pixels that look like the hint; inner tolerance from their spread.
//         2. alpha from chroma distance to the key, gated by "keyness" along the key axis and by darkness.
//         3. background = low-alpha regions touching the image border (4-connected flood).
//         4. enclosed low-alpha holes stay transparent only when their median luma matches the key's (hair gaps), else opaque.
//         5. despill band: the soft edge + DESPILL_DEPTH px into the opaque figure.
//         6. unpremultiply the soft edge from the key; remove key spill along the key axis in the band.
//         7. bleed the figure's colour 3 px into the transparent area (no dark / key fringe when sampled with filtering).

export const CHROMA = Object.freeze({
  BAND: 8, KEYNESS_GATE: 0.5, DETECT_FRAC: 0.6, MIN_KEY_CHROMA: 20,
  T_IN_MIN: 0.04, T_IN_MAX: 0.1, T_OUT: 0.25,
  GATE_LO: 0.05, GATE_HI: 0.25, DARK_LO: 8, DARK_HI: 24,
  BG_ALPHA: 8 / 255, UNPREMUL_MIN: 0.03, DESPILL_DEPTH: 2, BAND_SEED_ALPHA: 0.9, BLEED_PASSES: 3,
  HOLE_LUM_TOL_KEYED: 0.3
});

const smoothstep = (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); };
const luma = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;
function keyAxis(k) {
  const m = (k[0] + k[1] + k[2]) / 3;
  const a = [k[0] - m, k[1] - m, k[2] - m];
  const kk = a[0] * a[0] + a[1] * a[1] + a[2] * a[2];
  return { a, kk, mag: Math.sqrt(kk) };
}
function median(arr) {
  const s = Float64Array.from(arr).sort();
  const n = s.length;
  return n % 2 ? s[(n - 1) >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/**
 * @param {Uint8Array|Uint8ClampedArray} src  pixels, `channels` per pixel (3 or 4; alpha ignored)
 * @param {number} w @param {number} h
 * @param {{key?:number[], channels?:number}} [o]  key = the hint colour [r, g, b] (default cyan)
 * @returns {{rgba:Uint8ClampedArray, stats:{key:number[], tIn:number, transparent:number}}|null}
 */
export function chromaCutout(src, w, h, { key = [0, 255, 255], channels = 4 } = {}) {
  const C = CHROMA, N = w * h, ch = channels;
  // memory (wave-1 L6): ~30 bytes a pixel instead of ~90. The channels are bytes (exact), alpha / luma Float32 (the
  // output is bit-identical on the regression images, dev/test-expr-wave1.mjs), the colour work happens in `rgba`.
  const R = new Uint8Array(N), G = new Uint8Array(N), B = new Uint8Array(N);
  for (let i = 0; i < N; i++) { R[i] = src[i * ch]; G[i] = src[i * ch + 1]; B[i] = src[i * ch + 2]; }

  // 1. key colour from the band (left / right full height, top), gated by keyness against the hint
  const hint = keyAxis(key);
  if (hint.mag < C.MIN_KEY_CHROMA) return null;
  const band = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < C.BAND || x >= w - C.BAND || y < C.BAND) band.push(y * w + x);
  const pass = [];
  for (const i of band) {
    const m = (R[i] + G[i] + B[i]) / 3;
    const kn = ((R[i] - m) * hint.a[0] + (G[i] - m) * hint.a[1] + (B[i] - m) * hint.a[2]) / hint.kk;
    if (kn >= C.KEYNESS_GATE) pass.push(i);
  }
  if (pass.length < band.length * C.DETECT_FRAC) return null;
  const k = [median(pass.map((i) => R[i])), median(pass.map((i) => G[i])), median(pass.map((i) => B[i]))];
  const ax = keyAxis(k);
  if (ax.mag < C.MIN_KEY_CHROMA) return null;
  const ks = k[0] + k[1] + k[2], kcr = k[0] / ks, kcg = k[1] / ks, keyY = luma(k[0], k[1], k[2]);
  const bd = pass.map((i) => { const s = R[i] + G[i] + B[i]; return Math.hypot(R[i] / s - kcr, G[i] / s - kcg); }).sort((a, b) => a - b);
  const p99 = bd[Math.min(bd.length - 1, Math.floor(bd.length * 0.99))];
  const tIn = Math.min(C.T_IN_MAX, Math.max(C.T_IN_MIN, p99));

  // 2. alpha
  const alpha = new Float32Array(N), Y = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    const r = R[i], g = G[i], b = B[i], S = r + g + b;
    const cr = S > 0 ? r / S : 1 / 3, cg = S > 0 ? g / S : 1 / 3;
    const aChroma = smoothstep(tIn, C.T_OUT, Math.hypot(cr - kcr, cg - kcg));
    const M = S / 3;
    const knp = ((r - M) * ax.a[0] + (g - M) * ax.a[1] + (b - M) * ax.a[2]) / ax.kk;
    Y[i] = luma(r, g, b);
    const trust = smoothstep(C.GATE_LO, C.GATE_HI, knp) * smoothstep(C.DARK_LO, C.DARK_HI, Y[i]);
    alpha[i] = 1 - trust * (1 - aChroma);
  }

  // 3. label the low-alpha regions (4-connected); those touching the border are the background
  const lab = new Int32Array(N); let n = 0;
  let stack = new Int32Array(N);
  for (let s = 0; s < N; s++) {
    if (lab[s] || alpha[s] >= C.BG_ALPHA) continue;
    n++; let sp = 0; stack[sp++] = s; lab[s] = n;
    while (sp) {
      const i = stack[--sp], x = i % w, y = (i - x) / w;
      if (x > 0 && !lab[i - 1] && alpha[i - 1] < C.BG_ALPHA) { lab[i - 1] = n; stack[sp++] = i - 1; }
      if (x < w - 1 && !lab[i + 1] && alpha[i + 1] < C.BG_ALPHA) { lab[i + 1] = n; stack[sp++] = i + 1; }
      if (y > 0 && !lab[i - w] && alpha[i - w] < C.BG_ALPHA) { lab[i - w] = n; stack[sp++] = i - w; }
      if (y < h - 1 && !lab[i + w] && alpha[i + w] < C.BG_ALPHA) { lab[i + w] = n; stack[sp++] = i + w; }
    }
  }
  stack = null;   // free before the next buffers
  const border = new Uint8Array(n + 1);
  for (let x = 0; x < w; x++) { border[lab[x]] = 1; border[lab[(h - 1) * w + x]] = 1; }
  for (let y = 0; y < h; y++) { border[lab[y * w]] = 1; border[lab[y * w + w - 1]] = 1; }
  border[0] = 0;
  let anyBg = false;
  for (let l = 1; l <= n; l++) if (border[l]) { anyBg = true; break; }
  if (!anyBg) return null;

  // 4. enclosed holes: transparent only when their median luma is close to the key's (a gap in the hair), else opaque
  const holeVals = new Map();
  for (let i = 0; i < N; i++) { const l = lab[i]; if (l && !border[l]) { let a = holeVals.get(l); if (!a) holeVals.set(l, a = []); a.push(Y[i]); } }
  const opaqueHole = new Uint8Array(n + 1);
  for (const [l, vals] of holeVals) if (Math.abs(median(vals) - keyY) / (keyY || 1) > C.HOLE_LUM_TOL_KEYED) opaqueHole[l] = 1;
  for (let i = 0; i < N; i++) { const l = lab[i]; if (!l) continue; if (border[l]) alpha[i] = 0; else if (opaqueHole[l]) alpha[i] = 1; }

  // 5. despill band: soft edge next to the opaque figure, then DESPILL_DEPTH px further into the figure
  const op = (i) => alpha[i] >= C.BAND_SEED_ALPHA;
  const inBand = new Uint8Array(N), depth = new Uint8Array(N);
  const q = new Int32Array(N); let qh = 0, qt = 0;   // every pixel is queued at most once (inBand is set first)
  for (let i = 0; i < N; i++) {
    if (op(i)) continue;
    const x = i % w, y = (i - x) / w;
    if ((x > 0 && op(i - 1)) || (x < w - 1 && op(i + 1)) || (y > 0 && op(i - w)) || (y < h - 1 && op(i + w))) { inBand[i] = 1; q[qt++] = i; }
  }
  while (qh < qt) {
    const i = q[qh++], d = depth[i], x = i % w, y = (i - x) / w;
    const nbrs = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
    for (const j of nbrs) {
      if (j < 0 || inBand[j] || alpha[j] < C.BG_ALPHA) continue;
      if (alpha[j] < C.BAND_SEED_ALPHA) { inBand[j] = 1; depth[j] = 0; q[qt++] = j; }
      else if (d < C.DESPILL_DEPTH) { inBand[j] = 1; depth[j] = d + 1; q[qt++] = j; }
    }
  }

  // 6. unpremultiply the soft edge from the key, then remove key spill (along the key axis) inside the band; the colour
  // goes straight into the output (its RGB channels are also the bleed's working buffer)
  const rgba = new Uint8ClampedArray(N * 4);
  for (let i = 0; i < N; i++) {
    let r = R[i], g = G[i], b = B[i];
    const a = alpha[i];
    if (a > C.UNPREMUL_MIN && a < 1) {
      r = Math.min(255, Math.max(0, (r - (1 - a) * k[0]) / a));
      g = Math.min(255, Math.max(0, (g - (1 - a) * k[1]) / a));
      b = Math.min(255, Math.max(0, (b - (1 - a) * k[2]) / a));
    }
    if (inBand[i] && a > 0) {
      const M = (r + g + b) / 3;
      const kn = ((r - M) * ax.a[0] + (g - M) * ax.a[1] + (b - M) * ax.a[2]) / ax.kk;
      if (kn > 0) {
        r = Math.min(255, Math.max(0, r - kn * ax.a[0]));
        g = Math.min(255, Math.max(0, g - kn * ax.a[1]));
        b = Math.min(255, Math.max(0, b - kn * ax.a[2]));
      }
    }
    rgba[i * 4] = Math.round(r); rgba[i * 4 + 1] = Math.round(g); rgba[i * 4 + 2] = Math.round(b);
  }
  let transparent = 0;
  for (let i = 0; i < N; i++) { const v = Math.round(alpha[i] * 255); rgba[i * 4 + 3] = v; if (!v) transparent++; }

  // 7. bleed the figure's colour into a=0 (3 passes, front by front)
  bleed(rgba, w, h);

  return { rgba, stats: { key: k.map((v) => Math.round(v * 10) / 10), tIn: Math.round(tIn * 1e4) / 1e4, transparent: Math.round((transparent / N) * 1e4) / 1e4 } };
}

/** Bleed the colour of pixels with alpha > 0 into the a=0 pixels around them (`passes` fronts, 4-neighbours), in place. */
function bleed(rgba, w, h, passes = CHROMA.BLEED_PASSES) {
  const N = w * h;
  let filled = new Uint8Array(N);
  for (let i = 0; i < N; i++) filled[i] = rgba[i * 4 + 3] > 0 ? 1 : 0;
  for (let p = 0; p < passes; p++) {
    const next = filled.slice();
    let any = false;
    for (let i = 0; i < N; i++) {
      if (filled[i]) continue;
      const x = i % w, y = (i - x) / w;
      let cnt = 0, sr = 0, sg = 0, sb = 0;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j < 0 || !filled[j]) continue;
        cnt++; sr += rgba[j * 4]; sg += rgba[j * 4 + 1]; sb += rgba[j * 4 + 2];
      }
      if (!cnt) continue;
      rgba[i * 4] = Math.round(sr / cnt); rgba[i * 4 + 1] = Math.round(sg / cnt); rgba[i * 4 + 2] = Math.round(sb / cnt);
      next[i] = 1; any = true;
    }
    filled = next;
    if (!any) break;
  }
}

// ------------------------------------------------------------------------------------------------ native alpha
// OpenAI image edits sent with TWO reference pictures (e.g. a pose with art.refSheet) come back as an RGBA PNG whose
// background is ALREADY transparent instead of the asked key colour (2026-11-25); chromaCutout then finds no key band.
// Such a result is used as it is: its alpha is normalised (near-transparent -> 0, near-opaque -> 255), the figure's
// colour is bled into the transparent area like stage 7, and a keyed picture (the figure flattened on the key colour,
// opaque) is made for the steps that need one (depth map, the anchor as the expressions' edit source). No crop, like
// the chroma path.
export const NATIVE_ALPHA = Object.freeze({ BG: 8, OPAQUE: 248, MIN_FRAC: 0.05, BORDER_FRAC: 0.6, MIN_FIGURE: 0.01 });

/**
 * Is this RGBA picture already cut out? A "substantial" transparent area: at least MIN_FRAC of all pixels and
 * BORDER_FRAC of the left / right / top band (CHROMA.BAND) have alpha < BG, and at least MIN_FIGURE of them are not.
 */
export function hasNativeAlpha(src, w, h, { channels = 4 } = {}) {
  if (channels !== 4 || !src || src.length < w * h * 4) return false;
  const A = NATIVE_ALPHA, N = w * h, B = CHROMA.BAND;
  let clear = 0, bandN = 0, bandClear = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const t = src[(y * w + x) * 4 + 3] < A.BG;
    if (t) clear++;
    if (x < B || x >= w - B || y < B) { bandN++; if (t) bandClear++; }
  }
  return clear >= N * A.MIN_FRAC && bandClear >= bandN * A.BORDER_FRAC && N - clear >= N * A.MIN_FIGURE;
}

/**
 * The cutout of a picture that came back with its own transparency (see above), or null when it has none (-> chroma).
 * @param {Uint8Array|Uint8ClampedArray} src  RGBA pixels (straight alpha, as getImageData gives them)
 * @param {{key?:number[]}} [o]  key = the key colour [r, g, b] the keyed picture is flattened on (default cyan)
 * @returns {{rgba:Uint8ClampedArray, keyed:Uint8ClampedArray, stats:{key:number[], native:true, transparent:number}}|null}
 */
export function alphaCutout(src, w, h, { key = [0, 255, 255], channels = 4 } = {}) {
  if (!hasNativeAlpha(src, w, h, { channels })) return null;
  const A = NATIVE_ALPHA, N = w * h;
  const rgba = new Uint8ClampedArray(N * 4), keyed = new Uint8ClampedArray(N * 4);
  let transparent = 0;
  for (let i = 0; i < N; i++) {
    const o = i * 4;
    let a = src[o + 3];
    if (a < A.BG) a = 0; else if (a >= A.OPAQUE) a = 255;
    if (!a) { transparent++; rgba[o] = rgba[o + 1] = rgba[o + 2] = 0; }
    else { rgba[o] = src[o]; rgba[o + 1] = src[o + 1]; rgba[o + 2] = src[o + 2]; }
    rgba[o + 3] = a;
    const f = a / 255;
    for (let c = 0; c < 3; c++) keyed[o + c] = Math.round(src[o + c] * f + key[c] * (1 - f));
    keyed[o + 3] = 255;
  }
  bleed(rgba, w, h);
  return { rgba, keyed, stats: { key: [...key], native: true, transparent: Math.round((transparent / N) * 1e4) / 1e4 } };
}
