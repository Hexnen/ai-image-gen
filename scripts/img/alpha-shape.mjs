// 2026-12-09 (owner: cut-out tokens, e.g. vehicles seen from above, barely moved with the token parallax): what a picture's
// alpha says about its shape. Pure (no DOM, no Foundry): the depth run (depth/run.mjs: a cut-out's map spans the object's own
// relief) and the token parallax (parallax/token-parallax.mjs: no rim band, the silhouette is the ground) share it.
//   "full"   = (nearly) no transparency: a full-bleed picture (a portrait, a square token)
//   "round"  = the transparency lies outside a ring the picture fills: a round token, a painted or Tokenizer ring, a hex frame
//   "cutout" = an object on a transparent background (a vehicle from above, a creature, a cut-out figure)

/** `clear` = alpha below this is background (0..1); `fullBelow` = a picture with less background than this share is "full";
 *  `ringR` = radii (share of the shorter side) of the circles around the centre that a round token fills; `ringShare` = the
 *  share of their samples that must be opaque for "round"; `ringTaps` = samples per circle. */
export const ALPHA_SHAPE = Object.freeze({ clear: 0.5, fullBelow: 0.12, ringR: Object.freeze([0.36, 0.4, 0.44]), ringShare: 0.85, ringTaps: 64 });

/** The side of the small copy a caller draws the picture at to classify it (token parallax: one drawImage per picture). */
export const SHAPE_SIDE = 64;

/**
 * The picture's shape from its alpha. `A` = alpha per pixel (0..1, or 0..255 when `max` = 255), row-major w × h.
 * @returns {{shape: "full"|"round"|"cutout", clear: number, ring: number}} clear = background share, ring = opaque share on the circles
 */
export function alphaShape(A, w, h, { max = 1, o = ALPHA_SHAPE } = {}) {
  const n = w * h;
  if (!A || !(w > 0 && h > 0) || A.length < n) return { shape: "full", clear: 0, ring: 1 };
  const t = o.clear * max;
  let bg = 0;
  for (let i = 0; i < n; i++) if (A[i] < t) bg++;
  const clear = bg / n;
  let hit = 0, all = 0;
  const cx = w / 2, cy = h / 2, side = Math.min(w, h);
  for (const r of o.ringR) {
    for (let k = 0; k < o.ringTaps; k++) {
      const an = (k / o.ringTaps) * Math.PI * 2;
      const x = Math.min(w - 1, Math.max(0, Math.floor(cx + Math.cos(an) * r * side)));
      const y = Math.min(h - 1, Math.max(0, Math.floor(cy + Math.sin(an) * r * side)));
      all++;
      if (A[y * w + x] >= t) hit++;
    }
  }
  const ring = all ? hit / all : 1;
  const shape = clear < o.fullBelow ? "full" : ring >= o.ringShare ? "round" : "cutout";
  return { shape, clear, ring };
}

/** The shape from RGBA bytes (straight alpha in every 4th byte, as getImageData / the depth run's decoder give them). */
export function rgbaShape(rgba, w, h, o) {
  const n = w * h;
  if (!rgba || rgba.length < n * 4) return alphaShape(null, w, h);
  const A = new Uint8Array(n);
  for (let i = 0; i < n; i++) A[i] = rgba[i * 4 + 3];
  return alphaShape(A, w, h, { max: 255, ...(o ? { o } : {}) });
}
