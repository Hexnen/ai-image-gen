// Steppe in THIS browser (P21, owner 2026-12-01 "Zapomnij o Comfy. Ma działać bez"): the FLUX.2 VAE encoder -> Steppe
// 1-step (one or two ×2 passes) -> VAE decoder, one model tile at a time, on WebGPU through ONNX Runtime Web (the copy in the
// vendored transformers.js runtime, loaded by depth/engine.mjs). Pure rules: steppe-core.mjs. Measurements and the export:
// dev/upscale/steppe-browser/ (REPORT.md, export_onnx.py --dynamic).
//
// Model files: asset "steppe" of assets.json (moinen-assets loader: page memory -> this browser's hash-checked Cache
// Storage -> the source; the source is the public HF repo moinen/steppe-flux2-onnx-web at a pinned commit (P30), so the GM
// is asked with the size before the download, a player never downloads, and an automatic run - the pipeline - never downloads).
//
// Sessions: every segment of the three chains is one ORT session, made once per RUN (open() .. close()), all alive
// together, outputs kept on the GPU between segments (preferredOutputLocation "gpu-buffer"); only the tile in and the tile
// out cross the bus. GPU memory of a run: ~0.5 GB of weights + ~1.3 GB peak inside the decoder at a 512 px tile (measured
// 2026-12-02, RTX 3070 Ti: peak 1.7 GB at ×2, 2.5 GB at ×4 incl. weights). close() releases every session; ORT then
// destroys its WebGPU device on purpose (see cutout/toonout.mjs header), which frees the memory for Foundry's canvas.
// One model run at a time in the page, whatever the engine (gpu-hold.mjs modelSlot, which also takes the cross-tab GPU
// lock "moinen-gpu": one per browser).
import { MODULE_ID } from "../constants.mjs";
import { loadLib, probeWebGPU, runtimeBroken } from "../depth/engine.mjs";
import { assets, confirmDownload } from "../shared/assets/index.mjs";
import { deviceWatcher, deviceLost, gpuLostError } from "../ml/gpu-device.mjs";
import { modelSlot, WAIT } from "../gpu-hold.mjs";
import {
  STEPPE_ASSET, STEPPE_CHAINS, LATENT_CH, VAE_STEP, normalizeHff, shiftMask, torchRandn, rgbaToPlanes, planesToRgba,
  halfToFloat, freeAfter, chainProblem, steppeVerdict
} from "./steppe-core.mjs";

const A = () => assets(MODULE_ID);
/** How long the model bytes stay in page memory after a run (the pipeline may run again soon). */
export const STEPPE_KEEP_MS = 120_000;

/** This page's ORT device, watched for a real loss (ml/gpu-device.mjs; ORT's own destroy after close() is planned). */
const gpuDev = deviceWatcher("steppe");
/** Was this page's WebGPU device really lost (not ORT's own destroy after close)? Only a reload helps then. */
export const steppeNeedsReload = () => gpuDev.dead();
const aborted = () => Object.assign(new Error("Cancelled."), { name: "AbortError" });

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
  if (gpuDev.dead()) return steppeVerdict({ dead: true });
  const gpu = await probeWebGPU();
  const m = gpu.ok && gpu.f16 ? await steppeAvailable() : { ok: false };
  const v = steppeVerdict({ gpu: gpu.ok, f16: gpu.f16, model: m.ok });
  if (v.ok && noDownload && m.confirm) return { ok: false, reason: "download", bytes: m.bytes };
  return { ...v, bytes: m.bytes ?? 0, from: m.from ?? null };
}

// ---- ONNX Runtime's InferenceSession class ----
// transformers.js does not export it; it is the constructor of a session the library made (one tiny segment, once per page).
let SessionClass = null;
async function sessionClass(T, file, bytes) {
  if (SessionClass) return SessionClass;
  const env = T.env;
  const prev = { allowLocalModels: env.allowLocalModels, allowRemoteModels: env.allowRemoteModels, localModelPath: env.localModelPath, useBrowserCache: env.useBrowserCache, fetch: env.fetch };
  env.localModelPath = `${globalThis.location?.origin ?? ""}/`;
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.useBrowserCache = false;
  env.fetch = (url, o) => (String(url).split("?")[0].endsWith(`/${file}`)
    ? Promise.resolve(new Response(bytes, { headers: { "content-length": String(bytes.byteLength), "content-type": "application/octet-stream" } }))
    : prev.fetch(url, o));
  try {
    const m = await T.AutoModel.from_pretrained("moinens-ai-gen-steppe", {
      config: { model_type: "custom" }, subfolder: "", model_file_name: file.replace(/\.onnx$/, ""), dtype: "fp32", device: "webgpu", local_files_only: true
    });
    const s = m.sessions?.model ?? Object.values(m.sessions ?? {})[0];
    if (typeof s?.constructor?.create !== "function") throw Object.assign(new Error("ONNX Runtime session class not found"), { code: "runtime" });
    SessionClass = s.constructor;
    await m.dispose?.();
  } finally { Object.assign(env, prev); }
  return SessionClass;
}

// The model's bytes in page memory (STEPPE_KEEP_MS after a run) go at once when another engine takes the model slot; the
// sessions are already released by close(), which ends the slot.
modelSlot().engine("steppe", () => A().forget(STEPPE_ASSET));

/**
 * Open a run: wait for the page's model slot (gpu-hold.mjs modelSlot: one model run at a time in the page, FIFO, whatever
 * the engine; onStage "waitModel" | "waitGpu" while another run / tab holds it), load the model files (onStage "cache" |
 * "wait" | "download"), make every session. The returned runner upscales tiles until close(), which releases the
 * sessions and then the slot.
 * @returns {Promise<{tile: Function, close: Function, loadMs: number}>}
 */
export async function openSteppe({ onStage, onProgress, signal, noDownload = false } = {}) {
  if (gpuDev.dead()) throw Object.assign(new Error("WebGPU device lost: reload the page."), { code: "gpuLost" });
  const slot = await modelSlot().acquire("steppe", { signal, onWait: (k) => onStage?.(k === WAIT.tab ? "waitGpu" : "waitModel") });
  const sessions = new Map();   // chain -> {man, list: [{seg, s}]}
  let T = null, device = null, closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    gpuDev.planned(device);
    try {
      for (const c of sessions.values()) for (const { s } of c.list) { try { await s.release?.(); } catch (e) { console.warn(`${MODULE_ID} | steppe release`, e); } }
      sessions.clear();
    } finally { slot.release(); }
  };
  try {
    if (gpuDev.dead()) throw gpuLostError();
    const t0 = performance.now();
    T = await loadLib();
    const files = await A().load(STEPPE_ASSET, {
      onProgress, signal, keepMs: STEPPE_KEEP_MS, allowSource: !noDownload && !!globalThis.game?.user?.isGM, confirmSource: confirmDownload,
      onStage: (st) => onStage?.(st === "wait" ? "wait" : st === "cache" ? "cache" : "download")
    });
    const json = (name) => {
      const b = files.get(`${name}.json`);
      if (!b) throw Object.assign(new Error(`${name}.json is not in assets.json`), { code: "badModel" });
      const man = JSON.parse(new TextDecoder().decode(b));
      const bad = chainProblem(man) || (man.segments.find((x) => !files.has(x.file))?.file ?? "");
      if (bad) throw Object.assign(new Error(`Steppe ${name}: ${bad}`), { code: "badModel" });
      return man;
    };
    const mans = Object.fromEntries(Object.entries(STEPPE_CHAINS).map(([k, name]) => [k, json(name)]));
    const smallest = Object.values(mans).flatMap((m) => m.segments).sort((a, b) => a.bytes - b.bytes)[0];
    const S = await sessionClass(T, smallest.file, files.get(smallest.file));
    onStage?.("init");
    const total = Object.values(mans).reduce((n, m) => n + m.segments.length, 0);
    let made = 0;
    for (const [k, man] of Object.entries(mans)) {
      const list = [];
      for (const seg of man.segments) {
        if (signal?.aborted) throw aborted();
        const s = await S.create(files.get(seg.file), { executionProviders: ["webgpu"], graphOptimizationLevel: "all", preferredOutputLocation: "gpu-buffer" });
        list.push({ seg, s });
        onProgress?.({ loaded: ++made, total, unit: "steps" });
      }
      sessions.set(k, { man, list });
      device ??= await gpuDev.watch(T);
    }
    const loadMs = performance.now() - t0;
    return { tile: (input, o) => runTile(T, sessions, input, o), close, loadMs };
  } catch (e) {
    await close();
    throw mapError(e);
  }
}

function mapError(e) {
  if (e?.name === "AbortError") return e;
  if (deviceLost(e)) { gpuDev.kill(); e.code = "gpuLost"; }
  else if (runtimeBroken(e)) { gpuDev.kill(); e.code = "runtimeBroken"; }
  else if (e?.code === "hash" || e?.code === "size") e.code = "badModel";
  return e;
}

/** Run one chain: feeds {name: Tensor}; tensors made inside are disposed after their last use. */
async function chain(c, feeds, signal) {
  const vals = { ...feeds };
  const own = new Set();
  for (const [i, { seg, s }] of c.list.entries()) {
    if (signal?.aborted) { for (const k of own) vals[k]?.dispose?.(); throw aborted(); }
    if (gpuDev.dead()) throw gpuLostError();
    const names = s.inputNames ?? seg.inputs;
    const f = {};
    for (const k of seg.inputs) if (names.includes(k)) f[k] = vals[k];
    const r = await s.run(f);
    for (const k of seg.outputs) { vals[k] = r[k]; own.add(k); }
    for (const k of freeAfter(c.man, i)) if (own.has(k)) { vals[k]?.dispose?.(); delete vals[k]; own.delete(k); }
  }
  return vals[c.man.output];
}

async function toF32(t) {
  const d = await t.getData();
  if (d instanceof Float32Array) return d;
  if (globalThis.Float16Array && d instanceof globalThis.Float16Array) return Float32Array.from(d);
  if (d instanceof Uint16Array) { const o = new Float32Array(d.length); for (let i = 0; i < d.length; i++) o[i] = halfToFloat(d[i]); return o; }
  return Float32Array.from(d);
}

/**
 * One model tile: RGBA bytes of a square S×S source tile (S = 128 / 256 / ..., a multiple of 64) -> RGBA bytes of
 * (S·2^passes)² px. Same seed in every pass (as the reference graph: both Steppe nodes share the seed).
 * @returns {Promise<{rgba: Uint8ClampedArray, w: number, h: number, ms: number}>}
 */
async function runTile(T, sessions, { rgba, size }, { passes = 1, hff, seed = 0, signal } = {}) {
  const t0 = performance.now();
  const S = size;
  if (S % 64) throw new Error(`Steppe tile ${S} px is not a multiple of 64`);
  try {
    let lat = await chain(sessions.get("enc"), { image: new T.Tensor("float32", rgbaToPlanes(rgba, S, S), [1, 3, S, S]) }, signal);
    let h = S / VAE_STEP;
    const st = sessions.get("steppe");
    const hffT = new T.Tensor("float32", new Float32Array([normalizeHff(hff)]), [1]);
    for (let i = 0; i < passes; i++) {
      const H = 2 * h;
      const noise = new T.Tensor("float32", torchRandn(seed, LATENT_CH * H * H), [1, LATENT_CH, H, H]);
      const mask = new T.Tensor("bool", shiftMask(H, H), [(H / 8) * (H / 8), 64, 64]);
      let next;
      try { next = await chain(st, { source: lat, noise, hff: hffT, mask }, signal); }
      finally { lat.dispose?.(); }
      lat = next;
      h = H;
    }
    let img;
    try { img = await chain(sessions.get("dec"), { latent: lat }, signal); }
    finally { lat.dispose?.(); }
    const [, , oh, ow] = img.dims;
    const d = await toF32(img);
    img.dispose?.();
    for (let i = 0; i < d.length; i += 4099) if (!Number.isFinite(d[i])) throw Object.assign(new Error("Steppe returned NaN (fp16 overflow?)"), { code: "nan" });
    return { rgba: planesToRgba(d, ow, oh), w: ow, h: oh, ms: performance.now() - t0 };
  } catch (e) { throw mapError(e); }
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
