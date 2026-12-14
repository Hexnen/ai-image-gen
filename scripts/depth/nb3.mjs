// 2026-12-09 (owner: "dodaj obsługę" of Nano Banana 3 dense perception): decoding NB3's metric depth and surface normals.
// Pure (no Foundry, no DOM): Node tests dev/test-depth-nb3-perception.mjs.
//
// Metric depth ("Hilbert" rainbow): a colour path through the RGB cube black (0 m) -> red -> yellow -> green -> cyan -> blue ->
// magenta -> white (infinity) with rounded corners (radius 10/255). w = arc length / 7, metres = 10 * ((1 - w)^-0.5 - 1).
// Each pixel is decoded at the picture's NATIVE size (no resampling of colours: averaging two rainbow colours invents a third
// depth) by its nearest point on the path; only the decoded metres are resized (as floats). Ported from the Gemini cookbook
// notebook quickstarts/Promptable_visual_perception.ipynb (Apache-2.0: the rounded-corner path, the projection) and
// xikhar/playbanana3 src/maps.js (MIT: off-path cut 0.28 -> no depth, w >= 0.992 -> sky, the saturation test). ATTRIBUTION.md.
//
// Surface normals (camera space: +x right, +y up, +z to the viewer): R = (1 - nx)/2 * 255 (x FLIPPED), G = (1 + ny)/2 * 255,
// B = (1 + nz)/2 * 255. Saved next to the depth map at the map's size in the same encoding (NORMALS_ENCODING), so other modules
// (Map Parallax's light) read them without this file.
import { imageToDepth, resizeBilinear, encodePng } from "./post.mjs";

/** The encoding of a saved normals file (its sidecar names it). */
export const NORMALS_ENCODING = Object.freeze({
  id: "nb3",
  decode: "nx = 1 - 2*r, ny = 2*g - 1, nz = 2*b - 1 (r, g, b in 0..1; camera space: +x right, +y up, +z to the viewer; normalise)"
});

/** The path's corners (RGB 0..1) in order: black, red, yellow, green, cyan, blue, magenta, white. */
const CORNERS = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1], [1, 0, 1], [1, 1, 1]];
/** Corner radius of the path (cookbook). */
export const PATH_RADIUS = 10 / 255;
/** A colour farther than this from the path is no depth colour (anti-aliased blends, texture leaks): filled from neighbours. */
export const OFF_PATH = 0.28;
/**
 * A pixel whose brightest channel is below this is ink (a drawn outline, a frame), not "0 m from the camera": the model
 * copies a picture's linework into its depth picture, and decoded as depth it became thin ridges (2026-12-14). No depth.
 */
export const INK_MAX = 64;
/** w at or above this is the sky (beyond ~100 m): the farthest finite depth. */
export const SKY_W = 0.992;
/** Mean saturation above this = a rainbow (metric) depth picture; a grey map is ~0. */
export const RAINBOW_SATURATION = 0.2;

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/** The rounded path's geometry (cookbook `geom`): 7 straight segments and 6 quarter arcs, with their start along the path. */
function pathGeometry(r = PATH_RADIUS) {
  const d = [];
  for (let i = 0; i < 7; i++) d.push(sub(CORNERS[i + 1], CORNERS[i]));
  const segs = [];
  for (let i = 0; i < 7; i++) {
    let st = CORNERS[i], en = CORNERS[i + 1];
    if (i > 0) st = add(st, mul(d[i], r));
    if (i < 6) en = sub(en, mul(d[i], r));
    const v = sub(en, st), len = Math.hypot(...v);
    segs.push({ st, dir: mul(v, 1 / len), len });
  }
  const arcs = [];
  for (let i = 0; i < 6; i++) {
    const din = d[i], dout = d[i + 1];
    arcs.push({ c: add(sub(CORNERS[i + 1], mul(din, r)), mul(dout, r)), u: mul(dout, -1), v: din });
  }
  // path length of each piece: a straight segment its own length, an arc 2r (so the whole path is 7, as with sharp corners)
  let at = 0;
  for (let i = 0; i < 7; i++) {
    segs[i].at = at; at += segs[i].len;
    if (i < 6) { arcs[i].at = at; at += 2 * r; }
  }
  return { r, segs, arcs };
}

let GEOM = null;
const geom = () => (GEOM ??= pathGeometry());

/**
 * Nearest point on the path of one colour (0..1 RGB): {w: path position 0..1, dist: distance from the path}.
 */
export function projectColour(rgb) {
  const g = geom();
  let best = Infinity, bw = 0;
  for (const s of g.segs) {
    const t = Math.min(s.len, Math.max(0, dot(sub(rgb, s.st), s.dir)));
    const p = add(s.st, mul(s.dir, t)), q = sub(rgb, p), dd = dot(q, q);
    if (dd < best) { best = dd; bw = (s.at + t) / 7; }
  }
  const hp = Math.PI / 2;
  for (const a of g.arcs) {
    const dl = sub(rgb, a.c), u = dot(dl, a.u), v = dot(dl, a.v), th = Math.atan2(v, u);
    let bt;
    if (th >= 0 && th <= hp) bt = th;
    else {
      const d0 = Math.min(Math.abs(th), Math.abs(th - 2 * Math.PI)), d1 = Math.min(Math.abs(th - hp), Math.abs(th + 1.5 * Math.PI));
      bt = d0 < d1 ? 0 : hp;
    }
    const p = add(a.c, add(mul(a.u, g.r * Math.cos(bt)), mul(a.v, g.r * Math.sin(bt)))), q = sub(rgb, p), dd = dot(q, q);
    if (dd < best) { best = dd; bw = (a.at + g.r * (1 + Math.sin(bt) - Math.cos(bt))) / 7; }
  }
  return { w: Math.min(1, Math.max(0, bw)), dist: Math.sqrt(best) };
}

/** Path position w (0..1) -> metres (w -> 1 = infinity). */
export const metresOf = (w) => 10 * (Math.pow(1 - Math.min(w, 1 - 1e-7), -0.5) - 1);

/**
 * Is this picture a rainbow (metric) depth map? Mean HSV saturation of a sample of its pixels > RAINBOW_SATURATION (playbanana3).
 * A grey depth map (any grey prompt, any other model) is ~0. `channels` = 4 (RGBA) or 3.
 */
export function isRainbowDepth(rgba, w, h, { channels = 4 } = {}) {
  const n = w * h;
  if (!(n > 0) || !rgba || rgba.length < n * channels) return false;
  const step = Math.max(1, Math.floor(n / 65536));
  let s = 0, k = 0;
  for (let i = 0; i < n; i += step) {
    const j = i * channels, r = rgba[j], g = rgba[j + 1], b = rgba[j + 2];
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    s += mx > 0 ? (mx - mn) / mx : 0;
    k++;
  }
  return k > 0 && s / k > RAINBOW_SATURATION;
}

/**
 * Decode a metric (rainbow) depth picture at its native size: metres per pixel (NaN = off the path, Infinity = sky). Each
 * distinct colour is projected once. @returns {{Z: Float32Array, offPath: number, sky: number, colours: number}}
 */
export function decodeMetricDepth(rgba, w, h, { channels = 4 } = {}) {
  const n = w * h, Z = new Float32Array(n), memo = new Map();
  let offPath = 0, sky = 0;
  for (let i = 0, j = 0; i < n; i++, j += channels) {
    const key = (rgba[j] << 16) | (rgba[j + 1] << 8) | rgba[j + 2];
    let z = memo.get(key);
    if (z === undefined) {
      const p = projectColour([rgba[j] / 255, rgba[j + 1] / 255, rgba[j + 2] / 255]);
      z = Math.max(rgba[j], rgba[j + 1], rgba[j + 2]) < INK_MAX || p.dist > OFF_PATH ? NaN : p.w >= SKY_W ? Infinity : metresOf(p.w);
      memo.set(key, z);
    }
    if (Number.isNaN(z)) offPath++;
    else if (z === Infinity) sky++;
    Z[i] = z;
  }
  return { Z, offPath, sky, colours: memo.size };
}

/**
 * Fill the NaN pixels of `Z` in place with their nearest finite neighbour (multi-source breadth-first, 4-neighbours); Infinity
 * (sky) becomes the farthest finite value. A picture with no finite value at all throws.
 */
export function fillDepthHoles(Z, w, h) {
  let far = -Infinity;
  for (let i = 0; i < Z.length; i++) if (Number.isFinite(Z[i]) && Z[i] > far) far = Z[i];
  if (far === -Infinity) throw Object.assign(new Error("The depth picture has no depth colour."), { code: "emptyReply" });
  for (let i = 0; i < Z.length; i++) if (Z[i] === Infinity) Z[i] = far;
  const q = new Int32Array(Z.length);
  let head = 0, tail = 0;
  for (let i = 0; i < Z.length; i++) if (!Number.isNaN(Z[i])) q[tail++] = i;
  while (head < tail) {
    const i = q[head++], x = i % w, y = (i / w) | 0, v = Z[i];
    if (x > 0 && Number.isNaN(Z[i - 1])) { Z[i - 1] = v; q[tail++] = i - 1; }
    if (x < w - 1 && Number.isNaN(Z[i + 1])) { Z[i + 1] = v; q[tail++] = i + 1; }
    if (y > 0 && Number.isNaN(Z[i - w])) { Z[i - w] = v; q[tail++] = i - w; }
    if (y < h - 1 && Number.isNaN(Z[i + w])) { Z[i + w] = v; q[tail++] = i + w; }
  }
  return Z;
}

/**
 * A metric depth picture (iw x ih) -> our depth D at w x h (near = high, linear in metres: D = -metres; the post-processing
 * normalises it). Decoded natively, holes filled, then the metres resized as floats (`resize`: post.mjs resizeBilinear).
 * @returns {{D: Float32Array, info: {offPath:number, sky:number, colours:number, nearM:number, farM:number}}}
 */
export function metricToDepth(rgba, iw, ih, w, h, resize, { channels = 4 } = {}) {
  const r = decodeMetricDepth(rgba, iw, ih, { channels });
  const Z = fillDepthHoles(r.Z, iw, ih);
  let near = Infinity, far = -Infinity;
  for (let i = 0; i < Z.length; i++) { const z = Z[i]; if (z < near) near = z; if (z > far) far = z; Z[i] = -z; }
  const D = iw === w && ih === h ? Z : resize(Z, iw, ih, w, h);
  return { D, info: { offPath: r.offPath, sky: r.sky, colours: r.colours, nearM: near, farM: far } };
}

/**
 * The ONE reader of a depth model's picture (the generative engine, "Save again", a batch result, "Align to picture"): a rainbow
 * picture (isRainbowDepth: NB3's metric depth) is decoded exactly (metricToDepth), any other picture by its brightness as before
 * (post.mjs imageToDepth). @returns {{D: Float32Array, code: "metric" | "grey", info: object|null}}
 */
export function pictureToDepth(rgba, iw, ih, w, h, { channels = 4 } = {}) {
  if (isRainbowDepth(rgba, iw, ih, { channels })) {
    const r = metricToDepth(rgba, iw, ih, w, h, resizeBilinear, { channels });
    return { D: r.D, code: "metric", info: r.info };
  }
  return { D: imageToDepth(rgba, iw, ih, w, h, { channels }), code: "grey", info: null };
}

/**
 * A normals picture (iw x ih) -> the 8-bit RGB PNG saved next to a map of w x h (NB3 encoding, resized as vectors).
 * `warp` ((F: Float32Array w x h, w, h, c: component 0..2) -> Float32Array): the geometry the depth map got, applied to each
 * component so the normals stay on the depth, then renormalised: the warp when it was lined up with its picture (run.mjs
 * alignGenerative, at generation and "Align to picture"), the crop of a token's map, the composite's blend onto its flat
 * background (2026-12-09: maps derived from a map carry its normals, run.mjs carryNormals). `out` ([ow, oh], default
 * [w, h]) = the warp's output size (a crop): the PNG is ow x oh then. None of these mirrors or rotates the picture (a warp
 * is a positive scale + shift + a smooth field), so the components need no swapping; one that did would have to do it in
 * `warp` (it gets the component).
 * @returns {Promise<{bytes: Uint8Array, facing: number}>}
 */
export async function normalsPng(rgba, iw, ih, w, h, deflate, { channels = 4, warp = null, out = null } = {}) {
  let N = decodeNormals(rgba, iw, ih, w, h, { channels });
  const [ow, oh] = typeof warp === "function" && out ? out : [w, h];
  if (typeof warp === "function") N = warpVec3(N, w, h, warp, ow, oh);
  const bytes = await encodePng({ width: ow, height: oh, colorType: 2, bitDepth: 8, raw: encodeNormalsRgb(N, ow, oh) }, deflate);
  return { bytes, facing: facingShare(N) };
}

/**
 * Normals picture (iw x ih, NB3 encoding) -> unit vectors (x, y, z per pixel, camera space) at w x h: decoded natively, resized
 * bilinearly as vectors, normalised. A zero vector becomes facing the camera (0, 0, 1).
 */
export function decodeNormals(rgba, iw, ih, w = iw, h = ih, { channels = 4 } = {}) {
  const n = iw * ih, N = new Float32Array(n * 3);
  for (let i = 0, j = 0; i < n; i++, j += channels) {
    N[i * 3] = 1 - (2 * rgba[j]) / 255;
    N[i * 3 + 1] = (2 * rgba[j + 1]) / 255 - 1;
    N[i * 3 + 2] = (2 * rgba[j + 2]) / 255 - 1;
  }
  const out = iw === w && ih === h ? N : resizeVec3(N, iw, ih, w, h);
  for (let i = 0; i < w * h; i++) {
    const x = out[i * 3], y = out[i * 3 + 1], z = out[i * 3 + 2], l = Math.hypot(x, y, z);
    if (l > 1e-6) { out[i * 3] = x / l; out[i * 3 + 1] = y / l; out[i * 3 + 2] = z / l; }
    else { out[i * 3] = 0; out[i * 3 + 1] = 0; out[i * 3 + 2] = 1; }
  }
  return out;
}

/** Each component of unit 3-vectors (w x h) through `warp` (-> ow x oh), renormalised (a zero vector faces the camera). */
function warpVec3(N, w, h, warp, ow = w, oh = h) {
  const n = w * h, m = ow * oh, out = new Float32Array(m * 3);
  for (let c = 0; c < 3; c++) {
    const F = new Float32Array(n);
    for (let i = 0; i < n; i++) F[i] = N[i * 3 + c];
    const W = warp(F, w, h, c);
    if (!(W?.length === m)) throw new Error(`The normals' warp gave ${W?.length} values, not ${ow} x ${oh}.`);
    for (let i = 0; i < m; i++) out[i * 3 + c] = W[i];
  }
  for (let i = 0; i < m; i++) {
    const x = out[i * 3], y = out[i * 3 + 1], z = out[i * 3 + 2], l = Math.hypot(x, y, z);
    if (l > 1e-6) { out[i * 3] = x / l; out[i * 3 + 1] = y / l; out[i * 3 + 2] = z / l; }
    else { out[i * 3] = 0; out[i * 3 + 1] = 0; out[i * 3 + 2] = 1; }
  }
  return out;
}

/** Bilinear resize of 3-vectors (same sampling as post.mjs resizeBilinear). */
function resizeVec3(src, sw, sh, dw, dh) {
  const out = new Float32Array(dw * dh * 3), sx = sw / dw, sy = sh / dh;
  for (let y = 0; y < dh; y++) {
    const fy = Math.min(sh - 1, Math.max(0, (y + 0.5) * sy - 0.5)), y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = Math.min(sw - 1, Math.max(0, (x + 0.5) * sx - 0.5)), x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
      for (let c = 0; c < 3; c++) {
        const a = src[(y0 * sw + x0) * 3 + c] * (1 - tx) + src[(y0 * sw + x1) * 3 + c] * tx;
        const b = src[(y1 * sw + x0) * 3 + c] * (1 - tx) + src[(y1 * sw + x1) * 3 + c] * tx;
        out[(y * dw + x) * 3 + c] = a * (1 - ty) + b * ty;
      }
    }
  }
  return out;
}

/** Unit normals (x, y, z per pixel) -> RGB bytes in the NB3 encoding (NORMALS_ENCODING), for an 8-bit RGB PNG. */
export function encodeNormalsRgb(N, w, h) {
  const out = new Uint8Array(w * h * 3), b = (v) => Math.max(0, Math.min(255, Math.round(v * 255)));
  for (let i = 0; i < w * h; i++) {
    out[i * 3] = b((1 - N[i * 3]) / 2);
    out[i * 3 + 1] = b((1 + N[i * 3 + 1]) / 2);
    out[i * 3 + 2] = b((1 + N[i * 3 + 2]) / 2);
  }
  return out;
}

/** Share of pixels whose normal faces the camera (nz > 0.97): a quick sanity figure for the sidecar. */
export function facingShare(N) {
  const n = N.length / 3;
  let k = 0;
  for (let i = 0; i < n; i++) if (N[i * 3 + 2] > 0.97) k++;
  return n ? k / n : 0;
}
