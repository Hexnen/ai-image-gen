// 2026-11-30 character pipeline, phase 2: the background ("Tło", dev/ux-character-flow.md §4). Pure parts only (no
// Foundry globals, node-testable in dev/test-background.mjs): the type's background settings (cfg.background), the
// framing of the texture behind the portrait (fill / fit / tile, scale, offset), the colour composite of the cut-out
// figure over it, the composite depth map (background = one flat far plane, the figure keeps its own masked map with a
// feathered edge), the per-actor records (figure / background used / composite: nothing is ever overwritten) and the
// figure flattened on a key colour for edit / expression references (D7).
// Runner side: background-flow.mjs; settings tab: config-app.mjs "Tło"; pipeline step "background" (pipeline-core).
import { boxMean } from "../depth/post.mjs";

/** Framings of the texture: "cover" = Wypełnij (fills the frame, may crop), "contain" = Zmieść (whole texture, bands), "tile" = Kafelki. */
export const FITS = Object.freeze(["cover", "contain", "tile"]);
/** Slider ranges. scale: multiplier of the framing; x / y: offset as a share of the frame; dim: darkening 0..0.8; depth: the plane's distance value (0 = farthest). */
export const BG_RANGES = Object.freeze({
  scale: Object.freeze({ min: 0.1, max: 4, step: 0.05 }),
  offset: Object.freeze({ min: -1, max: 1, step: 0.01 }),
  dim: Object.freeze({ min: 0, max: 0.8, step: 0.05 }),
  depth: Object.freeze({ min: 0, max: 0.9, step: 0.05 })
});
/** Flag keys on the actor (flags["moinens-ai-gen"].*). */
export const FLAG_FIGURE = "figure";
export const FLAG_BACKGROUND = "background";
export const FLAG_COMPOSITE = "composite";
/** Older composites remembered on the record (the files stay on disk; history of the portrait has them too). */
export const COMPOSITE_HISTORY = 5;
/** Key colours a figure reference can be flattened on (D7), in preference order; the same three Talking Heads keys with (cyan first). */
export const KEY_COLOURS = Object.freeze({ cyan: Object.freeze([0, 255, 255]), magenta: Object.freeze([255, 0, 255]), green: Object.freeze([0, 255, 0]) });

const num = (v, d) => (Number.isFinite(Number(v)) && v !== "" && v !== null ? Number(v) : d);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
const round = (v, step) => Math.round(v / step) * step;

/** The type's background settings, every field defined (`base` = a registered type's own defaults). */
export function normalizeBackground(raw, base = null) {
  const r = raw && typeof raw === "object" ? raw : {};
  const b = base && typeof base === "object" ? base : {};
  const pick = (k, d) => (r[k] !== undefined ? r[k] : b[k] !== undefined ? b[k] : d);
  const pn = (k, d) => num(r[k], num(b[k], d));   // a number: the raw value, else the base's, else the default
  const R = BG_RANGES;
  const src = String(pick("src", "") ?? "").trim();
  const fit = FITS.includes(pick("fit", "cover")) ? pick("fit", "cover") : "cover";
  return {
    src,
    fit,
    scale: +round(clamp(pn("scale", 1), R.scale.min, R.scale.max), 0.001).toFixed(3),
    x: +clamp(pn("x", 0), R.offset.min, R.offset.max).toFixed(4),
    y: +clamp(pn("y", 0), R.offset.min, R.offset.max).toFixed(4),
    dim: +clamp(pn("dim", 0), R.dim.min, R.dim.max).toFixed(3),
    depth: +clamp(pn("depth", 0), R.depth.min, R.depth.max).toFixed(3),
    // phase 3 (D9): a few words about the scene of this background; a picture painted on a key colour lights the
    // figure as if it stood there (keycut-core keyPrompt). "" = the default studio lighting.
    light: String(pick("light", "") ?? "").replace(/\s+/g, " ").trim().slice(0, 300)
  };
}

/** Is there a texture to put behind the figure? */
export const hasTexture = (bg) => !!normalizeBackground(bg).src;

/**
 * Where the texture (tw×th) is drawn in the W×H frame: {dx, dy, dw, dh, tile}. cover/contain scale it to fill / fit the
 * frame (times `scale`), centred, then shifted by x·W / y·H. tile draws it at its own pixel size times `scale`; for
 * tile, dx/dy is the first tile's corner (≤ 0, so the tiles cover the frame from its top-left corner).
 */
export function backgroundRect(bg, tw, th, W, H) {
  const b = normalizeBackground(bg);
  if (!(tw > 0 && th > 0 && W > 0 && H > 0)) return { dx: 0, dy: 0, dw: W, dh: H, tile: false };
  const k = b.fit === "tile" ? b.scale : (b.fit === "cover" ? Math.max(W / tw, H / th) : Math.min(W / tw, H / th)) * b.scale;
  const dw = tw * k, dh = th * k;
  let dx = (W - dw) / 2 + b.x * W, dy = (H - dh) / 2 + b.y * H;
  // Fill keeps the frame covered: the offset stops where an edge of the texture would come into view.
  if (b.fit === "cover") { if (dw >= W) dx = clamp(dx, W - dw, 0); if (dh >= H) dy = clamp(dy, H - dh, 0); }
  if (b.fit !== "tile") return { dx, dy, dw, dh, tile: false };
  const wrap = (v, s) => ((v % s) + s) % s - (((v % s) + s) % s > 0 ? s : 0);
  return { dx: wrap(dx, dw), dy: wrap(dy, dh), dw, dh, tile: true };
}

/** Top-left corners of every tile that touches the frame (a tiny tile is clamped to `max` tiles in all). */
export function tileOrigins(rect, W, H, max = 4096) {
  if (!rect?.tile || !(rect.dw > 0 && rect.dh > 0)) return [{ x: rect?.dx ?? 0, y: rect?.dy ?? 0 }];
  const nx = Math.ceil((W - rect.dx) / rect.dw), ny = Math.ceil((H - rect.dy) / rect.dh);
  if (nx * ny > max) return [];
  const out = [];
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) out.push({ x: rect.dx + i * rect.dw, y: rect.dy + j * rect.dh });
  return out;
}

/** A drag of (px, py) preview pixels on a pw×ph preview → the new offset (clamped). */
export function dragOffset(bg, px, py, pw, ph) {
  const b = normalizeBackground(bg);
  const R = BG_RANGES.offset;
  return { x: +clamp(b.x + (pw > 0 ? px / pw : 0), R.min, R.max).toFixed(4), y: +clamp(b.y + (ph > 0 ? py / ph : 0), R.min, R.max).toFixed(4) };
}

/** A wheel step on the preview → the new scale (×1.1 per notch, clamped). `dir` < 0 = zoom in. */
export function wheelScale(bg, dir) {
  const b = normalizeBackground(bg);
  const R = BG_RANGES.scale;
  return +clamp(b.scale * (dir < 0 ? 1.1 : 1 / 1.1), R.min, R.max).toFixed(3);
}

/**
 * The colour composite: the figure (straight-alpha RGBA) over the framed background (RGBA, its own alpha laid over
 * black: a "contain" band is black), the background darkened by `dim`. Output is opaque RGBA.
 */
export function compositeRGBA(bgRGBA, figRGBA, n, { dim = 0 } = {}) {
  const out = new Uint8ClampedArray(n * 4);
  const keep = 1 - clamp(Number(dim) || 0, 0, 1);
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const ba = bgRGBA[o + 3] / 255 * keep, fa = figRGBA[o + 3] / 255, rest = 1 - fa;
    out[o] = figRGBA[o] * fa + bgRGBA[o] * ba * rest;
    out[o + 1] = figRGBA[o + 1] * fa + bgRGBA[o + 1] * ba * rest;
    out[o + 2] = figRGBA[o + 2] * fa + bgRGBA[o + 2] * ba * rest;
    out[o + 3] = 255;
  }
  return out;
}

const smooth = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };

/** Feather radius (px) of the depth edge at a map size: 0.6 % of the shorter side, at least 2 px. */
export const featherPx = (w, h) => Math.max(2, Math.round(Math.min(w, h) * 0.006));

/**
 * The figure's weight in the composite depth: its alpha, softened INSIDE the outline over about `r` px (the box-blurred
 * alpha through a smoothstep), so the depth ramps from the background plane to the figure instead of a step at the
 * edge (no "stair" in the parallax). Outside the figure the weight stays its alpha (≈ 0): the original background's
 * depth never leaks into the composite.
 */
export function featherWeight(A, w, h, r = featherPx(w, h)) {
  const W = new Float32Array(w * h);
  if (!(r > 0)) { for (let i = 0; i < W.length; i++) W[i] = clamp(A[i], 0, 1); return W; }
  const B = boxMean(A, w, h, Math.round(r));
  for (let i = 0; i < W.length; i++) W[i] = clamp(A[i], 0, 1) * smooth(0.25, 0.75, B[i]);
  return W;
}

/**
 * The composite depth map (w×h, near = 1): the background is one flat plane at `bgDepth` (0 = farthest), the figure
 * keeps its own map (never behind the plane), blended by the feathered weight.
 */
export function compositeDepth(D, A, w, h, { bgDepth = 0, feather = featherPx(w, h) } = {}) {
  const { Wt, p } = compositeWeights(D, A, w, h, { bgDepth, feather });
  const out = new Float32Array(w * h);
  for (let i = 0; i < out.length; i++) out[i] = p + (clamp(D[i], 0, 1) - p) * Wt[i];
  return out;
}

/**
 * The composite's weight of the figure's own map per pixel (compositeDepth: depth = p + (D - p) * Wt): the feathered
 * weight where the figure is in front of the plane, 0 where it is flattened onto it. @returns {{Wt: Float32Array, p: number}}
 */
export function compositeWeights(D, A, w, h, { bgDepth = 0, feather = featherPx(w, h) } = {}) {
  const Wt = featherWeight(A, w, h, feather);
  const p = clamp(Number(bgDepth) || 0, 0, 1);
  for (let i = 0; i < Wt.length; i++) if (!(clamp(D[i], 0, 1) > p)) Wt[i] = 0;
  return { Wt, p };
}

/**
 * 2026-12-09: one component `c` (0 x, 1 y, 2 z) of the figure map's surface normals (NB3, w x h) in the composite: blended
 * with the flat plane's normal (0, 0, 1, facing the camera) by the same weights as the depth (compositeWeights); the
 * caller renormalises (depth/nb3.mjs normalsPng). The feather's own ramp is not added (a soft edge, a few px).
 */
export function compositeNormal(F, Wt, c) {
  const out = new Float32Array(F.length);
  for (let i = 0; i < out.length; i++) out[i] = Wt[i] * F[i] + (c === 2 ? 1 - Wt[i] : 0);
  return out;
}

/** Flatten a straight-alpha RGBA figure on a key colour (opaque out): the edit / expression reference of D7. */
export function flattenOn(rgba, n, key = KEY_COLOURS.cyan) {
  const out = new Uint8ClampedArray(n * 4);
  for (let i = 0, o = 0; i < n; i++, o += 4) {
    const a = rgba[o + 3] / 255, r = 1 - a;
    out[o] = rgba[o] * a + key[0] * r;
    out[o + 1] = rgba[o + 1] * a + key[1] * r;
    out[o + 2] = rgba[o + 2] * a + key[2] * r;
    out[o + 3] = 255;
  }
  return out;
}

/**
 * The key colour least present on the figure (opaque pixels within a distance of each key; a tie keeps the order of
 * KEY_COLOURS, cyan first, the Talking Heads default). @returns {"cyan"|"magenta"|"green"}
 */
export function keyColourFor(rgba, n, { dist = 110, step = 1 } = {}) {
  const ids = Object.keys(KEY_COLOURS);
  const hits = Object.fromEntries(ids.map((k) => [k, 0]));
  const d2 = dist * dist;
  for (let i = 0; i < n; i += Math.max(1, step)) {
    const o = i * 4;
    if (rgba[o + 3] < 128) continue;
    for (const k of ids) {
      const c = KEY_COLOURS[k];
      const dr = rgba[o] - c[0], dg = rgba[o + 1] - c[1], db = rgba[o + 2] - c[2];
      if (dr * dr + dg * dg + db * db < d2) hits[k]++;
    }
  }
  return ids.reduce((best, k) => (hits[k] < hits[best] ? k : best), ids[0]);
}

// ------------------------------------------------------------------ per-actor records (flags)

const str = (v) => (typeof v === "string" ? v.trim() : "");
const bare = (p) => str(p).split(/[?#]/)[0];

/** The figure record {original, cutout, depth, at} or null (an original and a cutout are required). */
export function figureOf(raw) {
  if (!raw || typeof raw !== "object") return null;
  const original = str(raw.original), cutout = str(raw.cutout);
  if (!original || !cutout) return null;
  return { original, cutout, depth: str(raw.depth), at: Number(raw.at) || 0 };
}

/** The composite record {path, depth, at, history:[path…]} or null. */
export function compositeOf(raw) {
  if (!raw || typeof raw !== "object" || !str(raw.path)) return null;
  return { path: str(raw.path), depth: str(raw.depth), at: Number(raw.at) || 0, history: (Array.isArray(raw.history) ? raw.history : []).map(str).filter(Boolean).slice(0, COMPOSITE_HISTORY) };
}

/**
 * How the actor's current picture relates to its figure: "none" (no figure), "composite" (the composite or an older
 * composite of the same figure), "original" (the picture the figure was cut from), "stale" (another picture: the
 * figure belongs to an older portrait and must not be used).
 */
export function figureState(figure, composite, img) {
  const f = figureOf(figure);
  if (!f) return "none";
  const p = bare(img);
  const c = compositeOf(composite);
  if (c && (bare(c.path) === p || c.history.some((h) => bare(h) === p))) return "composite";
  if (bare(f.original) === p) return "original";
  return "stale";
}

/** May "Złóż ponownie z tłem" run? (a figure of the current picture and a texture) */
export const canRecomposite = (figure, composite, img, bg) => ["composite", "original"].includes(figureState(figure, composite, img)) && hasTexture(bg);

/**
 * The flags patch after a composite: the figure (kept as given), a copy of the background used (a later change of the
 * type's settings does not touch old characters), the new composite (always a new file; the previous one goes to the
 * record's history, nothing is deleted or overwritten).
 * @returns {{figure, background, composite}}
 */
export function compositeRecords({ figure, background, path, depth = "", prev = null, now = Date.now() }) {
  const f = figureOf(figure);
  if (!f) throw new Error("No figure.");
  if (!str(path)) throw new Error("No composite path.");
  if (bare(path) === bare(f.original) || bare(path) === bare(f.cutout)) throw new Error("A composite never overwrites the figure's files.");
  const p = compositeOf(prev);
  const history = [p?.path, ...(p?.history ?? [])].filter((x) => x && bare(x) !== bare(path)).filter((x, i, a) => a.indexOf(x) === i).slice(0, COMPOSITE_HISTORY);
  return { figure: { ...f, at: f.at || now }, background: normalizeBackground(background), composite: { path: str(path), depth: str(depth), at: now, history } };
}

/**
 * D7: the reference an edit / expression run sends instead of the current picture: the figure without its background,
 * flattened on a key colour ({src: cutout path, flatten: true}), when the picture sent is this figure's composite or
 * original. Otherwise null (send the picture as it is).
 */
export function figureReference(figure, composite, src) {
  const st = figureState(figure, composite, src);
  if (st !== "composite" && st !== "original") return null;
  return { src: figureOf(figure).cutout, flatten: true };
}

/** File stem of a composite of `stem` with a fresh tag (a same-named upload would overwrite; browsers would keep the old one). */
export function compositeName(stem, tag) {
  const s = String(stem ?? "portrait").replace(/_(cutout|composite)-[a-z0-9]+$/i, "").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "portrait";
  return `${s}_composite-${tag}`;
}
