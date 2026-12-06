// The CPU end of a cutout off the page's main thread (2026-12-02, owner: "robię toon out i wycinanie przycina mi komputer,
// foundry"): the portrait's pixels, the mask stretched onto them, the specks and the soft edge's old background colour
// cleaned (cutout-core.mjs finishCutout). On an upscaled 6 MP portrait that was seconds of one main-thread task and up to
// ~1 GB of arrays on the page; here the page keeps drawing, and the worker (ended when idle, cutout-flow.mjs) takes its
// memory with it. Pure maths of cutout-core.mjs: the same bytes as on the page.
// 2026-12-03: the key-colour / alpha cut of a keyed picture too (keycut-core.mjs; measured on lane 20: 0.3-0.5 s of one
// main-thread task per 1024x1536 portrait, 2 s for five in a row, aig-model-perf keycut).
// Messages in: {id, op: "finish", bitmap?: ImageBitmap | rgba?: ArrayBuffer, w, h, A: ArrayBuffer (Float32), aw, ah, clean}
//                -> {rgba: ArrayBuffer, ms} | {problem}
//              {id, op: "keycut", bitmap: ImageBitmap, w, h, kind: "chroma" | "alpha", key} -> keyCutout / alphaCut's result
//              {id, op: "input", rgba: ArrayBuffer (the picture at 1024², RGBA) | bitmap: ImageBitmap (the whole picture), res}
//                -> ArrayBuffer (Float32: ToonOut's model input; a bitmap is drawn at res² here: cutout-flow.mjs inputOffPage)
//              {id, op: "webp", rgba, w, h} -> {blob: WebP Blob | null} (cutoutWebp)
//              {id, op: "decode", blob, maxSide?} -> {rgba: ArrayBuffer (moved), w, h, srcW, srcH} (img/decode.mjs blobPixels: the depth run's picture)
// 2026-12-03 (owner: hitches between the portraits of a ToonOut batch; lane 20, harness suite aig-stall-prof): the model
// input's normalisation (16-40 ms on the page) and the saved file's WebP encode (~50-120 ms) are made here too.
// out: {id, ok: true, r} | {id, ok: false, error}. No network, no Foundry, no DOM.
import { finishCutout, pixelsOf, toonoutInput, cutoutWebp } from "./cutout-core.mjs";
import { keyCutout, alphaCut } from "../keycut/keycut-core.mjs";
import { blobPixels } from "../img/decode.mjs";

self.onmessage = async (ev) => {
  const { id, op, bitmap, rgba, w, h, A, aw, ah, clean, kind, key } = ev.data ?? {};
  try {
    if (op === "input") {
      // "low": what Chromium does for the page's <img> drawn "high" (cutout-flow.mjs BITMAP_INPUT_MAX_SIDE; same bytes)
      const px = bitmap ? pixelsOf(bitmap, ev.data.res, ev.data.res, "low") : new Uint8ClampedArray(rgba);
      bitmap?.close?.();
      const input = toonoutInput(px);
      self.postMessage({ id, ok: true, r: input.buffer }, [input.buffer]);
      return;
    }
    if (op === "decode") {
      const { rgba: px, w: pw, h: ph, srcW, srcH } = await blobPixels(ev.data.blob, { maxSide: ev.data.maxSide });
      self.postMessage({ id, ok: true, r: { rgba: px.buffer, w: pw, h: ph, srcW, srcH } }, [px.buffer]);
      return;
    }
    if (op === "webp") {
      self.postMessage({ id, ok: true, r: { blob: await cutoutWebp({ rgba, w, h }) } });
      return;
    }
    const t0 = performance.now();
    const px = bitmap ? pixelsOf(bitmap, w, h) : new Uint8ClampedArray(rgba);
    bitmap?.close?.();
    if (op === "keycut") {
      const r = kind === "alpha" ? alphaCut(px, w, h) : keyCutout(px, w, h, { key });
      self.postMessage({ id, ok: true, r }, r.rgba?.buffer ? [r.rgba.buffer] : []);
      return;
    }
    if (op !== "finish") throw new Error(`unknown op ${op}`);
    const r = finishCutout({ rgba: px, w, h, A: new Float32Array(A), aw, ah, clean });
    if (r.problem) { self.postMessage({ id, ok: true, r: { problem: r.problem } }); return; }
    self.postMessage({ id, ok: true, r: { rgba: r.rgba.buffer, ms: Math.round(performance.now() - t0) } }, [r.rgba.buffer]);
  } catch (e) {
    bitmap?.close?.();
    self.postMessage({ id, ok: false, error: String(e?.message ?? e) });
  }
};
