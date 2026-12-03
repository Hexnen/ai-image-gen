// Steppe in THIS browser (P21, owner 2026-12-01 "Zapomnij o Comfy. Ma działać bez"): the FLUX.2 VAE encoder -> Steppe
// 1-step (one or two ×2 passes) -> VAE decoder, one model tile at a time, on WebGPU through ONNX Runtime Web (the copy in the
// vendored transformers.js runtime, loaded by depth/engine.mjs). Pure rules: steppe-core.mjs. Measurements and the export:
// dev/upscale/steppe-browser/ (REPORT.md, export_onnx.py --dynamic).
//
// Model files: asset "steppe" of assets.json (moinen-assets loader: page memory -> this browser's hash-checked Cache
// Storage -> the source; the source is the public HF repo moinen/steppe-flux2-onnx-web at a pinned commit (P30), so the GM
// is asked with the size before the download, a player never downloads, and an automatic run - the pipeline - never downloads).
//
// Sessions (upscale/steppe-run.mjs, since 2026-12-03 in the module's model worker, ml/model-host.mjs engine "steppe": the
// 1.1 s main-thread freeze of ORT making the sessions on the page is gone; see that file's header): every segment of the
// three chains is one ORT session, made once per RUN (open() .. close()), all alive together, outputs kept on the GPU
// between segments (preferredOutputLocation "gpu-buffer"); only the tile in and the tile out cross the bus. GPU memory of a run: ~0.5 GB of weights + ~1.3 GB peak inside the decoder at a 512 px tile (measured
// 2026-12-02, RTX 3070 Ti: peak 1.7 GB at ×2, 2.5 GB at ×4 incl. weights). close() releases every session; ORT then
// destroys its WebGPU device on purpose (see cutout/toonout.mjs header), which frees the memory for Foundry's canvas.
// One model run at a time in the page, whatever the engine (gpu-hold.mjs modelSlot, which also takes the cross-tab GPU
// lock "moinen-gpu": one per browser).
import { MODULE_ID } from "../constants.mjs";
import { loadLib, probeWebGPU, runtimeBroken } from "../depth/engine.mjs";
import { assets, confirmDownload } from "../shared/assets/index.mjs";
import { gpuLostError } from "../ml/gpu-device.mjs";
import { modelHost, FATAL_CODES } from "../ml/model-host.mjs";
import { modelSlot, WAIT } from "../gpu-hold.mjs";
import { STEPPE_ASSET, steppeVerdict } from "./steppe-core.mjs";
import { openSessions, closeSessions, runTile, steppeError, steppeManifests, runDeviceDead } from "./steppe-run.mjs";

const A = () => assets(MODULE_ID);
/** How long the model stays after a run (the pipeline may run again soon): in the model worker, or in page memory without one. */
export const STEPPE_KEEP_MS = 120_000;

/** Set when the WebGPU device was really lost (not ORT's own destroy after close): only a reload helps. */
let deviceDead = false;
/** Was the WebGPU device really lost (in the worker or, without one, on this page)? Only a reload helps then. */
export const steppeNeedsReload = () => deviceDead || runDeviceDead();

/** Is the model in this browser or at its source? {ok, bytes, from, confirm} (never throws, no download). */
export async function steppeAvailable() {
  try {
    const [av, a] = await Promise.all([A().available(STEPPE_ASSET), A().asset(STEPPE_ASSET)]);
    return { ok: !!av.ok, bytes: a.files.reduce((n, f) => n + f.bytes, 0), from: av.from, confirm: !!av.confirm };
  } catch (e) {
    console.warn(`${MODULE_ID} | steppe: ${e?.message ?? e}`);
    return { ok: false, bytes: 0, from: null, confirm: false };
  }
}

/** Readiness: {ok, reason: "" | "reload" | "noWebGPU" | "noF16" | "noModel" | "download"} (no network beyond a HEAD-free check). */
export async function probeSteppeWeb({ noDownload = false } = {}) {
  if (steppeNeedsReload()) return steppeVerdict({ dead: true });
  const gpu = await probeWebGPU();
  const m = gpu.ok && gpu.f16 ? await steppeAvailable() : { ok: false };
  const v = steppeVerdict({ gpu: gpu.ok, f16: gpu.f16, model: m.ok });
  if (v.ok && noDownload && m.confirm) return { ok: false, reason: "download", bytes: m.bytes };
  return { ...v, bytes: m.bytes ?? 0, from: m.from ?? null };
}

// The model worker (ml/model-host.mjs): the runtime and the model's bytes are moved there once and stay STEPPE_KEEP_MS after
// the last answer; it ends at once when another engine takes the page's model slot. No Worker here: the same code on the page,
// and then the page's copy of the bytes goes when another engine takes the slot.
const host = modelHost("steppe", { keepMs: STEPPE_KEEP_MS });
modelSlot().engine("steppe", () => A().forget(STEPPE_ASSET));

function mapError(e) {
  if (e?.name === "AbortError") return e;
  steppeError(e);
  if (e?.code === "gpuLost") deviceDead = true;
  else if (runtimeBroken(e)) { deviceDead = true; e.code = "runtimeBroken"; }
  else if (e?.code === "hash" || e?.code === "size") e.code = "badModel";
  return e;
}

/**
 * Open a run: wait for the page's model slot (gpu-hold.mjs modelSlot: one model run at a time in the page, FIFO, whatever
 * the engine; onStage "waitModel" | "waitGpu" while another run / tab holds it), load the model files (onStage "cache" |
 * "wait" | "download"), make every session (onStage "init", onProgress per session). The returned runner upscales tiles
 * until close(), which releases the sessions and then the slot.
 * @returns {Promise<{tile: Function, close: Function, loadMs: number, worker: boolean}>}
 */
export async function openSteppe({ onStage, onProgress, signal, noDownload = false } = {}) {
  if (steppeNeedsReload()) throw Object.assign(new Error("WebGPU device lost: reload the page."), { code: "gpuLost" });
  const slot = await modelSlot().acquire("steppe", { signal, onWait: (k) => onStage?.(k === WAIT.tab ? "waitGpu" : "waitModel") });
  let closed = false, close0 = async () => {};
  const close = async () => {
    if (closed) return;
    closed = true;
    try { await close0(); } catch (e) { console.warn(`${MODULE_ID} | steppe close`, e); } finally { slot.release(); }
  };
  const load = (keepMs) => A().load(STEPPE_ASSET, {
    onProgress, signal, keepMs, allowSource: !noDownload && !!globalThis.game?.user?.isGM, confirmSource: confirmDownload,
    onStage: (st) => onStage?.(st === "wait" ? "wait" : st === "cache" ? "cache" : "download")
  });
  try {
    if (steppeNeedsReload()) throw gpuLostError();
    const t0 = performance.now();
    if (host.worker()) {
      const key = (await A().asset(STEPPE_ASSET)).version;
      await host.feed({ key, load: async () => { const files = await load(0); steppeManifests(files); return { data: null, files }; } });
      onStage?.("init");
      let gone = false;   // a fatal error ended the worker (model-host): nothing left there to close
      close0 = async () => { if (!gone) await host.run("close"); };
      const call = async (task, args, sig) => {
        try { return await host.run(task, args, [], { signal: sig, onProgress }); }
        catch (e) { if (FATAL_CODES.includes(e?.code)) gone = true; throw e; }
      };
      await call("open", { key }, signal);
      const tile = async ({ rgba, size }, { passes = 1, hff, seed = 0, signal: sig = signal } = {}) => {
        try { return await call("tile", { rgba, size, passes, hff, seed }, sig); } catch (e) { throw mapError(e); }
      };
      return { tile, close, loadMs: performance.now() - t0, worker: true };
    }
    const T = await loadLib();
    const files = await load(STEPPE_KEEP_MS);
    onStage?.("init");
    const runner = await openSessions(T, files, { aborted: () => !!signal?.aborted, onMade: (loaded, total) => onProgress?.({ loaded, total, unit: "steps" }) });
    close0 = () => closeSessions(runner);
    const tile = async (input, { passes = 1, hff, seed = 0, signal: sig = signal } = {}) => {
      try { return await runTile(T, runner, input, { passes, hff, seed, aborted: () => !!sig?.aborted }); } catch (e) { throw mapError(e); }
    };
    return { tile, close, loadMs: performance.now() - t0, worker: false };
  } catch (e) {
    await close();
    throw mapError(e);
  }
}

// RGBA -> PNG is done by the upscale worker (op "png"): in the page a canvas encode waits for a frame (1-4 s per tile
// measured on lane 20 when the page drew slowly; 11 ms in the worker).

/** A PNG / image blob -> its RGBA bytes at its own size. */
export async function blobToRgba(blob) {
  const bmp = await createImageBitmap(blob);
  try {
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const g = c.getContext("2d", { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    return { rgba: g.getImageData(0, 0, bmp.width, bmp.height).data, w: bmp.width, h: bmp.height };
  } finally { bmp.close?.(); }
}
