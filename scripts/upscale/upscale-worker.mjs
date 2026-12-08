// Upscale (każdy obraz): cała praca na pikselach poza głównym wątkiem (module worker + OffscreenCanvas): wczytanie mapy,
// wycinanie kafli do wysłania, obraz kontekstu, składanie wyników (wyrównanie, blokada kolorów, mieszanie zakładek,
// pasami) i kodowanie WebP. Bez sieci poza plikami z Data tego samego serwera, bez Foundry, bez DOM.
// Wiadomość: {id, op, ...}; odpowiedź: {id, ok: true, r} | {id, ok: false, error}; postęp składania: {id, progress}.
import {
  axisWeights, bandHeight, BandStitcher, cellMeans, lockColours, toGray, estimateShift, ALIGN_FRAC, CONTEXT_EDGE, clamp,
  FLATTEN_COLOR, newAffineAcc, accAffine, fitAffine, mapMeans, normalizeGray
} from "./upscale-core.mjs";
import { padSize, padCrop } from "./steppe-core.mjs";
import { serial } from "../sync/doc-write.mjs";

let src = null;        // ImageBitmap obrazu (spłaszczony na FLATTEN_COLOR, gdy miał przezroczystość)
let alphaSrc = null;   // oryginał z alfą (tokeny, kafelki): maska wyniku
let srcUrl = "";
let thumb = null;      // OffscreenCanvas: cała mapa, dłuższy bok CONTEXT_EDGE

const canvas2d = (w, h) => {
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext("2d", { willReadFrequently: false });
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  return { c, ctx };
};

async function fetchBitmap(url) {
  const res = await fetch(url, { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return createImageBitmap(await res.blob());
}

/** Czy obraz ma przezroczystość (próbka zmniejszona do ≤256 px; średnia alfa < 250 gdziekolwiek). */
function hasAlpha(bmp) {
  const k = Math.min(1, 256 / Math.max(bmp.width, bmp.height));
  const { c, ctx } = canvas2d(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 250) return true;
  return false;
}

async function load({ url }) {
  if (src && srcUrl === url) return { w: src.width, h: src.height, alpha: !!alphaSrc };
  src?.close?.(); alphaSrc?.close?.(); src = null; alphaSrc = null; thumb = null;
  const bmp = await fetchBitmap(url);
  if (hasAlpha(bmp)) {
    // przezroczyste tło: model dostaje obraz na szarym, alfa wyniku = alfa oryginału (powiększona)
    const { c, ctx } = canvas2d(bmp.width, bmp.height);
    ctx.fillStyle = FLATTEN_COLOR; ctx.fillRect(0, 0, c.width, c.height);
    ctx.drawImage(bmp, 0, 0);
    src = c.transferToImageBitmap();
    alphaSrc = bmp;
  } else src = bmp;
  srcUrl = url;
  return { w: src.width, h: src.height, alpha: !!alphaSrc };
}

/**
 * Steppe: kafel w SWOJEJ rozdzielczości, dopełniony do wielokrotności `pad` px (kafel modelu w przeglądarce, P21: 256 / 128
 * px; stare zadania ComfyUI: 16 px) powtórzeniem ostatniej kolumny / wiersza; składanie odcina dopełnienie (padCrop).
 */
async function nativeTile({ rect, pad }) {
  const p = padSize(rect.w, rect.h, pad);
  const { c, ctx } = canvas2d(p.w, p.h);
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(src, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
  if (p.w > rect.w) ctx.drawImage(src, rect.x + rect.w - 1, rect.y, 1, rect.h, rect.w, 0, p.w - rect.w, rect.h);
  if (p.h > rect.h) ctx.drawImage(src, rect.x, rect.y + rect.h - 1, rect.w, 1, 0, rect.h, rect.w, p.h - rect.h);
  if (p.w > rect.w && p.h > rect.h) ctx.drawImage(src, rect.x + rect.w - 1, rect.y + rect.h - 1, 1, 1, rect.w, rect.h, p.w - rect.w, p.h - rect.h);
  return { send: await c.convertToBlob({ type: "image/png" }), context: null, w: p.w, h: p.h };
}

/**
 * Kafel do wysłania: wycinek mapy przeskalowany do R×R (PNG); opcjonalnie obraz kontekstu z czerwoną ramką. RW×RH (map
 * variants, one whole-picture request): the request's own size instead of the square.
 */
async function tile({ url, rect, R, RW, RH, context, pad }) {
  if (url) await load({ url });   // bughunt r5: every window shares this worker; the job names its own image
  if (!src) throw new Error("No map loaded.");
  if (pad) return nativeTile({ rect, pad });
  const w = RW || R, h = RH || R;
  const { c, ctx } = canvas2d(w, h);
  ctx.drawImage(src, rect.x, rect.y, rect.w, rect.h, 0, 0, w, h);
  const send = await c.convertToBlob({ type: "image/png" });
  let ctxBlob = null;
  if (context) {
    if (!thumb) {
      const k = CONTEXT_EDGE / Math.max(src.width, src.height);
      const t = canvas2d(Math.max(1, Math.round(src.width * k)), Math.max(1, Math.round(src.height * k)));
      t.ctx.drawImage(src, 0, 0, t.c.width, t.c.height);
      thumb = t.c;
    }
    const k = thumb.width / src.width;
    const t = canvas2d(thumb.width, thumb.height);
    t.ctx.drawImage(thumb, 0, 0);
    t.ctx.strokeStyle = "#ff0000";
    t.ctx.lineWidth = Math.max(2, Math.round(Math.max(thumb.width, thumb.height) / 200));
    t.ctx.strokeRect(rect.x * k, rect.y * k, rect.w * k, rect.h * k);
    ctxBlob = await t.c.convertToBlob({ type: "image/png" });
  }
  return { send, context: ctxBlob };
}

/**
 * Składanie. plan: wynik planUpscale (tiles, colSpans, rowSpans, out, gx); urls[idx] = adres pliku kafla.
 * opts: {lock, align, hard, format, quality}. Map variants (2026-12-08) also: `stretch` (the result fills the tile as it was
 * sent, squeezed into the request, never centre-cropped), `lockGlobal` + `lockCell` + `lockMax` (lock to the variant's common
 * colour shift, not to the original; upscale-core fitAffine), `alignNorm` (shift search on normalised grey), `alignMax` (px).
 */
async function stitch({ url, plan, urls, opts = {} }, progress) {
  if (url) await load({ url });
  if (!src) throw new Error("No map loaded.");
  const t0 = performance.now();
  const W = plan.out.width, H = plan.out.height;
  const wxs = axisWeights(plan.colSpans, W, { hard: !!opts.hard });
  const wys = axisWeights(plan.rowSpans, H, { hard: !!opts.hard });
  const { c: outC, ctx: outCtx } = canvas2d(W, H);
  const st = new BandStitcher(W, H, bandHeight(plan), (rgba, y0, n) => outCtx.putImageData(new ImageData(rgba, W, n), 0, y0));
  const shifts = [], locks = [];
  let peakTile = 0, decodeMs = 0, mathMs = 0;
  // variants: the common colour shift of all tiles first (each result against its original, coarse cell means)
  let fit = null;
  const gGlobal = (t) => clamp(Math.round(Math.min(t.w, t.h) / (opts.lockCell || 256)), 2, 64);
  if (opts.lockGlobal && plan.tiles.length > 1) {
    const acc = newAffineAcc();
    for (const t of plan.tiles) {
      const bmp = await fetchBitmap(urls[t.idx]).catch((e) => { throw Object.assign(new Error(`Tile ${t.idx + 1}: ${e.message}`), { tile: t.idx }); });
      const g = gGlobal(t), side = g * 8;
      const a = canvas2d(side, side), b = canvas2d(side, side);
      a.ctx.drawImage(src, t.x, t.y, t.w, t.h, 0, 0, side, side);
      b.ctx.drawImage(bmp, 0, 0, bmp.width, bmp.height, 0, 0, side, side);
      bmp.close?.();
      accAffine(acc, cellMeans(a.ctx.getImageData(0, 0, side, side).data, side, side, g, g), cellMeans(b.ctx.getImageData(0, 0, side, side).data, side, side, g, g));
    }
    fit = fitAffine(acc);
  }
  let lastRow = -1;
  for (const t of plan.tiles) {
    if (t.r !== lastRow) { st.beginRow(t.oy); lastRow = t.r; }
    const url = urls[t.idx];
    if (!url) throw Object.assign(new Error(`Tile ${t.idx + 1} has no file.`), { tile: t.idx });
    const d0 = performance.now();
    let bmp;
    try { bmp = await fetchBitmap(url); }
    catch (e) { throw Object.assign(new Error(`Tile ${t.idx + 1}: ${e.message}`), { tile: t.idx }); }
    decodeMs += performance.now() - d0;
    const m0 = performance.now();
    // wynik modelu może mieć inne proporcje: środek przycięty do kwadratu kafla (jak resultCrop w AI Tile);
    // Steppe: kafel był dopełniony do wielokrotności `pad` px, jego część to lewy górny róg wyniku
    const want = t.w / t.h, have = bmp.width / bmp.height;
    let sx = 0, sy = 0, sw = bmp.width, sh = bmp.height;
    if (opts.pad) ({ sx, sy, sw, sh } = padCrop(t.w, t.h, bmp.width, bmp.height, opts.pad));
    else if (!opts.stretch && Math.abs(Math.log(have / want)) > 0.01) {
      if (have > want) { sw = Math.round(bmp.height * want); sx = Math.round((bmp.width - sw) / 2); }
      else { sh = Math.round(bmp.width / want); sy = Math.round((bmp.height - sh) / 2); }
    }
    // wyrównanie: wynik zmniejszony do px źródła vs oryginał kafla
    let dx = 0, dy = 0;
    const { c: small, ctx: sctx } = canvas2d(t.w, t.h);
    sctx.drawImage(src, t.x, t.y, t.w, t.h, 0, 0, t.w, t.h);
    const srcPx = sctx.getImageData(0, 0, t.w, t.h).data;
    if (opts.align) {
      const { c: rs, ctx: rctx } = canvas2d(t.w, t.h);
      rctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, t.w, t.h);
      const resPx = rctx.getImageData(0, 0, t.w, t.h).data;
      const ga = toGray(srcPx, t.w, t.h), gb = toGray(resPx, t.w, t.h);
      if (opts.alignNorm) { normalizeGray(ga); normalizeGray(gb); }
      const maxShift = Math.max(2, Math.min(opts.alignMax || Infinity, Math.round(t.w * ALIGN_FRAC)));
      const s = estimateShift(ga, gb, t.w, t.h, maxShift);
      if (s.used) { dx = s.dx; dy = s.dy; }
      shifts.push({ idx: t.idx, dx: s.dx, dy: s.dy, used: s.used, gain: s.zero > 0 ? Math.round((1 - s.err / s.zero) * 1000) / 1000 : 0 });
      rs.width = rs.height = 0;
    }
    // kafel w px wyniku: najpierw oryginał (podkład: przezroczystość modelu i brzeg po przesunięciu), potem wynik
    const { c: tc, ctx: tctx } = canvas2d(t.ow, t.oh);
    tctx.drawImage(small, 0, 0, t.w, t.h, 0, 0, t.ow, t.oh);
    const kx = t.ow / t.w, ky = t.oh / t.h;
    tctx.drawImage(bmp, sx, sy, sw, sh, -dx * kx, -dy * ky, t.ow, t.oh);
    bmp.close?.();
    small.width = small.height = 0;
    const px = tctx.getImageData(0, 0, t.ow, t.oh).data;
    peakTile = Math.max(peakTile, px.byteLength);
    if (opts.lock) {
      const g = clamp(plan.gx, 4, 256);
      const l = lockColours(px, t.ow, t.oh, cellMeans(srcPx, t.w, t.h, g, g), g, g);
      locks.push({ idx: t.idx, mean: Math.round(l.mean * 10) / 10, max: Math.round(l.max) });
    } else if (fit) {
      const g = gGlobal(t);
      const l = lockColours(px, t.ow, t.oh, mapMeans(cellMeans(srcPx, t.w, t.h, g, g), fit), g, g, opts.lockMax || 48);
      locks.push({ idx: t.idx, mean: Math.round(l.mean * 10) / 10, max: Math.round(l.max), global: true });
    }
    st.add(px, t.ow, t.oh, t.ox, t.oy, wxs[t.c], wys[t.r]);
    tc.width = tc.height = 0;
    mathMs += performance.now() - m0;
    progress?.({ done: t.idx + 1, total: plan.tiles.length });
  }
  st.finish();
  if (alphaSrc && !opts.opaque) {
    // alfa oryginału (powiększona gładko) przycina wynik: token / kafelek zostaje wycięty jak był
    outCtx.globalCompositeOperation = "destination-in";
    outCtx.drawImage(alphaSrc, 0, 0, W, H);
    outCtx.globalCompositeOperation = "source-over";
  }
  const stitchMs = performance.now() - t0;
  const e0 = performance.now();
  const blob = await outC.convertToBlob({ type: opts.format ?? "image/webp", quality: opts.quality ?? 0.92 });
  const encodeMs = performance.now() - e0;
  outC.width = outC.height = 0;
  return {
    blob, width: W, height: H, shifts, locks, alpha: !!alphaSrc, fit,
    ms: { stitch: Math.round(stitchMs), decode: Math.round(decodeMs), math: Math.round(mathMs), encode: Math.round(encodeMs), total: Math.round(performance.now() - t0) },
    // największe bufory naraz (szacunek): płótno wyniku RGBA + pas Float32 RGB + jeden kafel RGBA (×3: płótno, ImageData, kopia)
    memory: { canvas: W * H * 4, band: st.bytes, tile: peakTile * 3, total: W * H * 4 + st.bytes + peakTile * 3 }
  };
}

// bughunt r5: one op at a time: a load for another window must not swap the image under a tile / stitch in progress
const queue = serial();   // C6: sync/doc-write.mjs (handle never rejects: it answers errors as messages)
self.onmessage = (ev) => { queue(() => handle(ev)); };

async function handle(ev) {
  const { id, op, ...arg } = ev.data ?? {};
  try {
    let r;
    if (op === "ping") r = true;
    else if (op === "load") r = await load(arg);
    else if (op === "tile") r = await tile(arg);
    // P21: a Steppe tile's RGBA -> PNG here (in the page, convertToBlob waits for a frame: 1-4 s per tile on a busy page)
    else if (op === "png") { const c = new OffscreenCanvas(arg.w, arg.h); c.getContext("2d").putImageData(new ImageData(arg.rgba, arg.w, arg.h), 0, 0); r = await c.convertToBlob({ type: "image/png" }); }
    else if (op === "stitch") r = await stitch(arg, (p) => self.postMessage({ id, progress: p }));
    else if (op === "release") { src?.close?.(); alphaSrc?.close?.(); src = null; alphaSrc = null; srcUrl = ""; thumb = null; r = true; }
    else throw new Error(`Unknown op ${op}`);
    self.postMessage({ id, ok: true, r });
  } catch (e) {
    self.postMessage({ id, ok: false, error: String(e?.message ?? e), tile: e?.tile ?? null });
  }
}
