// COPY of moinens-talking-heads/scripts/spectacle/color-sample.mjs (the Talking Heads character intro's colour sampler),
// kept byte-identical below the marker line so a coin's "primary" side colour is the colour that intro would pick, without
// depending on Talking Heads being installed. Do not edit here: change it in Talking Heads and copy it again (dev/test-token-coin.mjs
// fails while Talking Heads sits next to this module and the two differ).
// ---- copy below ----
// The colour sampler of the "Character intro" window: pure reads of a picture's RGBA pixels (no DOM, no Foundry), so the
// window can offer one-click swatches taken from the pose (else the portrait) and set a field from a click on the picture.
//   suggestColors(data, w, h, {count}) -> up to `count` distinct "#rrggbb", the picture's telling colours first
//   sampleAt(data, w, h, x, y, r)      -> the mean opaque colour round (x, y) (a (2r+1)^2 patch), "" on a transparent spot

const hex2 = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
export const rgbHex = (r, g, b) => `#${hex2(r)}${hex2(g)}${hex2(b)}`;
const toLin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };

/** OKLab of an sRGB triple (0..255): the distance between two swatches is judged here (perceptual). */
export function oklab(r, g, b) {
  const R = toLin(r), G = toLin(g), B = toLin(b);
  const l = Math.cbrt(0.4122214708 * R + 0.5363325363 * G + 0.0514459929 * B);
  const m = Math.cbrt(0.2119034982 * R + 0.6806995451 * G + 0.1073969566 * B);
  const s = Math.cbrt(0.0883024619 * R + 0.2817188376 * G + 0.6299787005 * B);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export const SAMPLE = Object.freeze({ alpha: 128, bits: 4, maxPixels: 40000, minShare: 0.004, minDist: 0.09, count: 6 });

/** Suggested swatches: opaque pixels binned (4 bits a channel), each bin's mean colour weighted by its share times how
 *  colourful it is (chroma), so a costume's colours rank over the grey and skin that fill most of a figure; near
 *  neighbours (OKLab < minDist) merge into the stronger one. One plain dark and one plain light are kept only when the
 *  picture has nothing else. A transparent or empty picture gives []. */
export function suggestColors(data, w, h, { count = SAMPLE.count, alpha = SAMPLE.alpha } = {}) {
  const n = Math.max(0, Math.floor(w) * Math.floor(h));
  if (!data || !n) return [];
  const step = Math.max(1, Math.round(Math.sqrt(n / SAMPLE.maxPixels)));
  const shift = 8 - SAMPLE.bits, bins = new Map();
  let total = 0;
  for (let y = 0; y < h; y += step) for (let x = 0; x < w; x += step) {
    const i = (y * w + x) * 4;
    if (data[i + 3] < alpha) continue;
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const k = ((r >> shift) << (2 * SAMPLE.bits)) | ((g >> shift) << SAMPLE.bits) | (b >> shift);
    let bin = bins.get(k);
    if (!bin) { bin = { r: 0, g: 0, b: 0, n: 0 }; bins.set(k, bin); }
    bin.r += r; bin.g += g; bin.b += b; bin.n++; total++;
  }
  if (!total) return [];
  const cands = [];
  for (const bin of bins.values()) {
    const share = bin.n / total;
    if (share < SAMPLE.minShare) continue;
    const r = bin.r / bin.n, g = bin.g / bin.n, b = bin.b / bin.n, lab = oklab(r, g, b);
    const chroma = Math.hypot(lab[1], lab[2]);
    cands.push({ r, g, b, lab, share, chroma, score: share * (0.08 + chroma * 6) });
  }
  // merge near neighbours into the stronger candidate (their share adds up), then rank by score
  cands.sort((a, b) => b.share - a.share);
  const groups = [];
  for (const c of cands) {
    const g = groups.find((x) => dist(x.lab, c.lab) < SAMPLE.minDist * 0.6);
    if (g) { g.share += c.share; g.score += c.score; } else groups.push({ ...c });
  }
  groups.sort((a, b) => b.score - a.score);
  const out = [];
  for (const c of groups) {
    if (out.length >= count) break;
    if (out.some((o) => dist(o.lab, c.lab) < SAMPLE.minDist)) continue;
    out.push(c);
  }
  return out.map((c) => rgbHex(c.r, c.g, c.b));
}

/** The colour under a click: the mean of the opaque pixels in a (2r+1)^2 patch round (x, y), "" where all are clear. */
export function sampleAt(data, w, h, x, y, r = 2, { alpha = SAMPLE.alpha } = {}) {
  x = Math.round(x); y = Math.round(y);
  if (!data || x < 0 || y < 0 || x >= w || y >= h) return "";
  let R = 0, G = 0, B = 0, n = 0;
  for (let j = Math.max(0, y - r); j <= Math.min(h - 1, y + r); j++) for (let i = Math.max(0, x - r); i <= Math.min(w - 1, x + r); i++) {
    const k = (j * w + i) * 4;
    if (data[k + 3] < alpha) continue;
    R += data[k]; G += data[k + 1]; B += data[k + 2]; n++;
  }
  return n ? rgbHex(R / n, G / n, B / n) : "";
}
