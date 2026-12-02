// The CPU end of a cutout off the page's main thread (2026-12-02, owner: "robię toon out i wycinanie przycina mi komputer,
// foundry"): the portrait's pixels, the mask stretched onto them, the specks and the soft edge's old background colour
// cleaned (cutout-core.mjs finishCutout). On an upscaled 6 MP portrait that was seconds of one main-thread task and up to
// ~1 GB of arrays on the page; here the page keeps drawing, and the worker (ended when idle, cutout-flow.mjs) takes its
// memory with it. Pure maths of cutout-core.mjs: the same bytes as on the page.
// Message in: {id, op: "finish", bitmap?: ImageBitmap | rgba?: ArrayBuffer, w, h, A: ArrayBuffer (Float32), aw, ah, clean}
// out: {id, ok: true, r: {problem} | {rgba: ArrayBuffer, ms}} | {id, ok: false, error}. No network, no Foundry, no DOM.
import { finishCutout, pixelsOf } from "./cutout-core.mjs";

self.onmessage = (ev) => {
  const { id, op, bitmap, rgba, w, h, A, aw, ah, clean } = ev.data ?? {};
  try {
    if (op !== "finish") throw new Error(`unknown op ${op}`);
    const t0 = performance.now();
    const px = bitmap ? pixelsOf(bitmap, w, h) : new Uint8ClampedArray(rgba);
    bitmap?.close?.();
    const r = finishCutout({ rgba: px, w, h, A: new Float32Array(A), aw, ah, clean });
    if (r.problem) { self.postMessage({ id, ok: true, r: { problem: r.problem } }); return; }
    self.postMessage({ id, ok: true, r: { rgba: r.rgba.buffer, ms: Math.round(performance.now() - t0) } }, [r.rgba.buffer]);
  } catch (e) {
    bitmap?.close?.();
    self.postMessage({ id, ok: false, error: String(e?.message ?? e) });
  }
};
