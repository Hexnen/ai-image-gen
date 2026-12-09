// 2026-11-30 character pipeline, phase 2: the background composite (Foundry side). The cut-out figure is laid over the
// type's background texture (tab "Tło", cfg.background) at the portrait's own size; the result becomes the portrait
// (and, through the pipeline's token step, the token), with a free composite depth map. The figure (original + cutout +
// its depth), a copy of the background used and the composite are remembered on the actor (flags; new files every
// time, nothing overwritten). Talking Heads, edits and expression references keep using the figure without the
// background (D7: flattened on a key colour). Pure parts: background-core.mjs.
import { MODULE_ID } from "../constants.mjs";
import { getConfig } from "../config-store.mjs";
import { resolveTypeKey } from "../image-types.mjs";
import { resolveTargets } from "../history-core.mjs";
import { applyTargets } from "../history.mjs";
import { saveImageBlobEx } from "../save-image.mjs";
import { outputOptsFromConfig } from "../optimize.mjs";
import { cutoutTarget, resizeMap } from "../cutout/cutout-core.mjs";
import {
  normalizeBackground, backgroundRect, tileOrigins, compositeRGBA, compositeDepth, compositeWeights, compositeNormal, compositeRecords, compositeName,
  figureOf, compositeOf, figureState, figureReference, flattenOn, keyColourFor, KEY_COLOURS,
  FLAG_FIGURE, FLAG_BACKGROUND, FLAG_COMPOSITE
} from "./background-core.mjs";

const route = (p) => (/^(https?:|data:|blob:)/.test(p) ? p : foundry.utils.getRoute(p));

/** The type's background settings (tab "Tło"). */
export function backgroundSettings(typeKey) {
  try { return normalizeBackground(getConfig(typeKey).background); } catch { return normalizeBackground(null); }
}

/** The actor's records: {figure, background, composite} (each null when missing). */
export function recordsOf(doc) {
  const g = (k) => doc?.getFlag?.(MODULE_ID, k) ?? null;
  return { figure: figureOf(g(FLAG_FIGURE)), background: g(FLAG_BACKGROUND) ? normalizeBackground(g(FLAG_BACKGROUND)) : null, composite: compositeOf(g(FLAG_COMPOSITE)) };
}

/** How the actor's current portrait relates to its figure ("none" | "composite" | "original" | "stale"). */
export function figureStateOf(doc) {
  const r = recordsOf(doc);
  return figureState(r.figure, r.composite, doc?.img);
}

/** Decoded bitmap of a path (no cache: a re-composite must see the file as it is now). */
export async function loadBitmap(path) {
  const res = await fetch(route(path), { cache: "no-store" });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return createImageBitmap(await res.blob());
}

/** Straight-alpha RGBA of a bitmap drawn at w×h. */
function pixels(bmp, w, h) {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingQuality = "high";
  g.drawImage(bmp, 0, 0, w, h);
  return g.getImageData(0, 0, w, h).data;
}

/** Draw the framed texture into a 2D context of W×H (black under a "contain" band). Shared by the composite and the preview. */
export function drawBackground(g, tex, bg, W, H) {
  g.fillStyle = "#000";
  g.fillRect(0, 0, W, H);
  if (!tex) return;
  const tw = tex.naturalWidth ?? tex.width, th = tex.naturalHeight ?? tex.height;
  const r = backgroundRect(bg, tw, th, W, H);
  g.imageSmoothingQuality = "high";
  if (!r.tile) { g.drawImage(tex, r.dx, r.dy, r.dw, r.dh); return; }
  for (const o of tileOrigins(r, W, H)) g.drawImage(tex, o.x, o.y, r.dw, r.dh);
}

/** The framed background as RGBA (W×H). */
export async function backgroundPixels(bg, W, H, tex = null) {
  const b = normalizeBackground(bg);
  const t = tex ?? (b.src ? await loadBitmap(b.src) : null);
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext("2d", { willReadFrequently: true });
  drawBackground(g, t, b, W, H);
  return g.getImageData(0, 0, W, H).data;
}

/** Float depth (near = 1) of a saved map, at its own size: {D, w, h} or null. */
export async function loadDepthMap(path, hint = null) {
  if (!path) return null;
  const [{ decodePng, depthFromPng }] = await Promise.all([import("../parallax/parallax-core.mjs")]);
  const res = await fetch(route(path), { cache: "no-store" });
  if (!res.ok) return null;
  const png = await decodePng(new Uint8Array(await res.arrayBuffer()));
  const { D, w, h } = depthFromPng(png, { hint });
  return D && D.length >= w * h ? { D, w, h } : null;
}

/**
 * Compose the figure over a background and make it the portrait.
 * @param {object} o
 * @param {Actor} o.doc
 * @param {{original, cutout, depth}} o.figure   the figure record (files are never touched)
 * @param {object} o.background                  background settings (the type's, or another one for a re-composite)
 * @param {Uint8ClampedArray} [o.figRGBA]        the cutout's pixels when the caller has them (w×h = the original's size)
 * @param {{D, w, h}} [o.depth]                  the figure's depth map when the caller has it (else read from figure.depth)
 * @param {boolean} [o.clear]                    phase 3: no texture, the figure alone (transparent around it) is the
 *                                               "composite" (a picture painted on a key colour never stays the portrait)
 * @returns {Promise<{path, depthPath, D, Dw, Dh, w, h, fig}>}  fig = the figure's RGBA at w×h (its alpha = the token crop's mask)
 */
export async function composeFigure({ doc, figure, background, figRGBA = null, w = 0, h = 0, depth = null, typeKey = resolveTypeKey(doc), signal = null, clear = false }) {
  if (!game.user?.isGM) throw new Error("Only a GM can compose pictures.");
  const f = figureOf(figure);
  if (!f) throw new Error(game.i18n.localize("AIIMG.Bg.Err.noFigure"));
  const bg = clear ? normalizeBackground(null) : normalizeBackground(background);
  if (!bg.src && !clear) throw new Error(game.i18n.localize("AIIMG.Bg.Err.noTexture"));
  // the figure at the original's size
  let fig = figRGBA;
  if (!fig || !(w > 0 && h > 0)) {
    const [orig, cut] = await Promise.all([loadBitmap(f.original).catch(() => null), loadBitmap(f.cutout)]);
    w = orig?.width ?? cut.width; h = orig?.height ?? cut.height;
    fig = pixels(cut, w, h);
    orig?.close?.(); cut.close?.();
  }
  if (signal?.aborted) throw Object.assign(new Error("Cancelled."), { name: "AbortError" });
  const n = w * h;
  let rgba;
  if (clear) rgba = new Uint8ClampedArray(fig);   // straight alpha kept: the figure without any background
  else {
    let tex;
    try { tex = await loadBitmap(bg.src); }
    catch (e) { throw Object.assign(new Error(game.i18n.format("AIIMG.Bg.Err.texture", { src: bg.src })), { cause: e }); }
    const back = await backgroundPixels(bg, w, h, tex);
    tex.close?.();
    rgba = compositeRGBA(back, fig, n, { dim: bg.dim });
  }
  const c = new OffscreenCanvas(w, h);
  c.getContext("2d").putImageData(new ImageData(rgba, w, h), 0, 0);
  // a new file next to the original (or in ai-image-gen/_cutout), never over the figure's files
  const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const { dir } = cutoutTarget(f.original, tag);
  const stem = f.original.split(/[?#]/)[0].split("/").pop().replace(/\.[^.]+$/, "");
  // the canvas goes to the saver as it is (fix 2026-12-09: no PNG in between, the saver encodes it once)
  const { path } = await saveImageBlobEx(c, { dir, name: compositeName(stem, tag), exactName: true, optimize: { ...outputOptsFromConfig(getConfig(typeKey)), ...(clear ? { alpha: true } : {}) } });
  // the composite depth: background = one flat plane, the figure its own masked map with a feathered edge
  let depthPath = "", D = null, Dw = 0, Dh = 0;
  let fd = depth;
  if (!fd && f.depth) {
    let hint = null;
    try { hint = (await (await import("../depth/depth-index.mjs")).depthIndex.lookup(f.original))?.format ?? null; } catch { hint = null; }
    fd = await loadDepthMap(f.depth, hint).catch((e) => { console.warn(`${MODULE_ID} | background: figure depth`, e); return null; });
  }
  if (fd) {
    Dw = fd.w; Dh = fd.h;
    const A = new Float32Array(n);
    for (let i = 0; i < n; i++) A[i] = fig[i * 4 + 3] / 255;
    const Am = Dw === w && Dh === h ? A : resizeMap(A, w, h, Dw, Dh);
    D = compositeDepth(fd.D, Am, Dw, Dh, { bgDepth: bg.depth });
    const { saveDerivedDepth } = await import("../depth/run.mjs");
    // 2026-12-09: the figure map's normals (NB3), when it has them, blended onto the flat plane by the same weights
    const { Wt } = compositeWeights(fd.D, Am, Dw, Dh, { bgDepth: bg.depth });
    depthPath = (await saveDerivedDepth({ path, D, w: Dw, h: Dh, from: f.depth, engine: "composite", normals: { w: Dw, h: Dh, fn: (F, _w, _h, c) => compositeNormal(F, Wt, c) } })).depthPath;
  }
  const prev = recordsOf(doc).composite;
  const rec = compositeRecords({ figure: f, background: bg, path, depth: depthPath, prev });
  await applyTargets(resolveTargets("portrait", { uuid: doc.uuid, documentName: doc.documentName }), path, { source: "background" });
  await doc.update({
    [`flags.${MODULE_ID}.${FLAG_FIGURE}`]: foundry.data.operators.ForcedReplacement.create(rec.figure),
    [`flags.${MODULE_ID}.${FLAG_BACKGROUND}`]: foundry.data.operators.ForcedReplacement.create(rec.background),
    [`flags.${MODULE_ID}.${FLAG_COMPOSITE}`]: foundry.data.operators.ForcedReplacement.create(rec.composite)
  });
  import("../parallax/entry.mjs").then((m) => m.forgetDepthChecks?.()).catch(() => {});
  return { path, depthPath, D, Dw, Dh, w, h, fig };
}

/**
 * D7: the reference blob an edit / expression run sends for `src`: the figure without its background, flattened on
 * the key colour least present on it, when `src` is this actor's composite or original; null otherwise.
 * @returns {Promise<{blob: Blob, key: string, src: string}|null>}
 */
export async function figureReferenceBlob(doc, src = doc?.img) {
  const r = recordsOf(doc);
  const ref = figureReference(r.figure, r.composite, src);
  if (!ref) return null;
  const bmp = await loadBitmap(ref.src);
  const w = bmp.width, h = bmp.height;
  const px = pixels(bmp, w, h);
  bmp.close?.();
  const key = keyColourFor(px, w * h, { step: 7 });
  const flat = flattenOn(px, w * h, KEY_COLOURS[key]);
  const c = new OffscreenCanvas(w, h);
  c.getContext("2d").putImageData(new ImageData(flat, w, h), 0, 0);
  return { blob: await c.convertToBlob({ type: "image/png" }), key, src: ref.src };
}

/**
 * The figure to compose for the actor's CURRENT portrait: its figure record when it belongs to this portrait, else a
 * figure made from a manual cutout of exactly this picture (tab Wycinanie / "Wytnij tło"), else null.
 * @returns {Promise<{original, cutout, depth}|null>}
 */
export async function figureForDoc(doc) {
  const r = recordsOf(doc);
  const st = figureState(r.figure, r.composite, doc?.img);
  if (st === "composite" || st === "original") return r.figure;
  const c = doc?.getFlag?.(MODULE_ID, "cutout");
  const bare = (p) => String(p ?? "").split(/[?#]/)[0];
  if (c?.path && c?.src && bare(c.src) === bare(doc?.img)) {
    let depth = "";
    try { depth = (await (await import("../depth/depth-index.mjs")).depthIndex.lookup(c.src))?.depth ?? ""; } catch { depth = ""; }
    return figureOf({ original: c.src, cutout: c.path, depth });
  }
  return null;
}
