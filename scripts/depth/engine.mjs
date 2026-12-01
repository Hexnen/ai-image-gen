// W6-I: local depth in the GM's browser with the vendored transformers.js 4.3.2 (vendor/transformers/). The library and
// the ONNX runtime (JS + WASM) are served from this module; the only remote requests are the model files from
// huggingface.co (first use; the browser keeps them in Cache Storage "transformers-cache"). No generation API, no key.
import { MODULE_ID } from "../constants.mjs";
import { HF_HOST, fileUrl } from "./plan.mjs";
import { da3Input, da3Output, snapDa3Size } from "./da3.mjs";
import { holdGpu } from "../gpu-hold.mjs";

const VENDOR = `modules/${MODULE_ID}/vendor/transformers/`;
/**
 * B2 (downloads audit 2026-12-01): every vendored runtime file is asked for with ?v=<first 8 hex of its sha256>
 * (VENDOR.md; dev/test-depth-post.mjs checks these against the files). The library keeps the ORT .mjs/.wasm in Cache
 * Storage "transformers-cache" under the URL it fetched, and Cloudflare keeps .js for hours: without the version in the
 * URL a vendor upgrade could pair the new JS with an old cached WASM. Bump these together with the files.
 */
export const VENDOR_REV = Object.freeze({
  "transformers.min.js": "8b5a3171",
  "ort-wasm-simd-threaded.asyncify.mjs": "0966b610",
  "ort-wasm-simd-threaded.asyncify.wasm": "49871f5a"
});
const vendorUrl = (f) => {
  const u = new URL(foundry.utils.getRoute(`${VENDOR}${f}`), window.location.href);
  if (VENDOR_REV[f]) u.searchParams.set("v", VENDOR_REV[f]);
  return u.href;
};

let libPromise = null;
/** Load the vendored library once and pin it to local runtime files + the Hugging Face host. */
export function loadLib() {
  libPromise ??= import(vendorUrl("transformers.min.js")).then((T) => {
    const env = T.env;
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
    env.remoteHost = HF_HOST;
    env.useBrowserCache = true;
    // ONNX runtime WASM from this module, never the library's default jsDelivr URL
    env.backends.onnx.wasm.wasmPaths = { mjs: vendorUrl("ort-wasm-simd-threaded.asyncify.mjs"), wasm: vendorUrl("ort-wasm-simd-threaded.asyncify.wasm") };
    env.backends.onnx.wasm.proxy = false;
    return T;
  }).catch((e) => { libPromise = null; throw e; });
  return libPromise;
}

/** WebGPU in this browser: adapter, shader-f16, adapter info. Never throws. */
export async function probeWebGPU() {
  const out = { ok: false, f16: false, reason: "", secure: !!globalThis.isSecureContext };
  try {
    if (!navigator.gpu) { out.reason = "no navigator.gpu"; return out; }
    const ad = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" });
    if (!ad) { out.reason = "no adapter"; return out; }
    const info = ad.info ?? {};
    Object.assign(out, {
      ok: true, f16: ad.features.has("shader-f16"), vendor: info.vendor ?? "", architecture: info.architecture ?? "", description: info.description ?? "",
      // W6-I live: BiRefNet lite needs 17 storage buffers in one shader; an RTX 3070 Ti adapter allows 16 (ORT error, and the
      // failed run poisons the WebGPU runtime of the page until a reload). plan.mjs skips the mask below MASK_MIN_SB (WASM fp32 runs out of memory).
      maxStorageBuffers: ad.limits?.maxStorageBuffersPerShaderStage ?? 0
    });
  } catch (e) { out.reason = String(e?.message ?? e); }
  return out;
}

/** Is this model file already in the browser cache (no download needed)? `file` = a step's own file name (DA3). */
export async function isCached(repo, dtype, file = null) {
  try {
    const c = await caches.open("transformers-cache");
    return !!(await c.match(fileUrl(repo, dtype, file)));
  } catch { return false; }
}

const loaded = new Map();
// bughunt r4: loads in flight (key -> Promise<pipe>): two runs starting at once share one load instead of building two
// sessions (the second one replaced the first in `loaded`, which was then never disposed)
const loading = new Map();
// bughunt r4: runs using a pipe now (key -> count): dropPipe leaves a pipe another run is still inferring with
const users = new Map();
const hold = (k) => users.set(k, (users.get(k) ?? 0) + 1);
const unhold = (k) => { const n = (users.get(k) ?? 1) - 1; if (n > 0) users.set(k, n); else users.delete(k); };
const baseSize = new WeakMap();   // image processor -> its size before any resolution change
const keyOf = (s) => `${s.repo}|${s.device}|${s.dtype}`;

/**
 * Is this model already loaded in this page (a run needs no download even when the browser cache did not keep the file)?
 * Measured 2026-11-24 in the app's browser pane: Cache Storage refuses one 669 MB entry ("Unexpected internal error"),
 * so V2 Large is never in "transformers-cache" there and only the loaded pipeline saves a second download.
 */
export const isLoaded = (repo, dtype, device = "webgpu", task = "depth-estimation") => loaded.has(`${task}|${repo}|${device}|${dtype}`);

/** Load (or reuse) a pipeline. `onProgress({file, loaded, total})` during the download. @returns {{pipe, ms:number, cached:boolean}} */
async function getPipe(task, s, onProgress) {
  const k = `${task}|${keyOf(s)}`;
  if (loaded.has(k)) return { pipe: loaded.get(k), ms: 0, reused: true };
  if (loading.has(k)) return { pipe: await loading.get(k), ms: 0, reused: true };
  const t0 = performance.now();
  const p = loadPipe(task, s, onProgress, k);
  loading.set(k, p);
  try {
    const pipe = await p;
    return { pipe, ms: performance.now() - t0, reused: false };
  } finally { loading.delete(k); }
}

async function loadPipe(task, s, onProgress, k) {
  const T = await loadLib();
  const progress_callback = (p) => { if (p?.status === "progress" && onProgress) onProgress({ file: p.file, loaded: p.loaded, total: p.total }); };
  // DA3 (task "da3"): a bare ONNX file at the repo root, no transformers.js config / processor. Loaded as a plain model
  // ("custom" type = the library's base class with one session) under its own file name; dtype "fp32" only means
  // "no file-name suffix" here, the weights are what the file holds (fp16 or q4f16).
  const pipe = task === "da3"
    ? await T.AutoModel.from_pretrained(s.repo, { config: { model_type: "custom" }, subfolder: "", model_file_name: s.file.replace(/\.onnx$/, ""), dtype: "fp32", device: s.device, progress_callback })
    : await T.pipeline(task, s.repo, { device: s.device, dtype: s.dtype, progress_callback });
  loaded.set(k, pipe);
  return pipe;
}

/** ORT errors after which no other session of this page works until a reload (measured on lane 8, 2026-11-18). */
export const runtimeBroken = (e) => /bad_alloc|Too many storage buffers|Device (is )?lost|out of memory/i.test(String(e?.message ?? e));

/** Free the GPU / WASM memory of every loaded model. */
export async function releaseAll() {
  for (const p of loaded.values()) { try { await p.dispose?.(); } catch { /* ignore */ } }
  loaded.clear();
}

// Bughunt r3: the loaded models are shared by every caller of the page (depth window, readiness plan, api.depth.run).
let active = 0;   // estimateDepth / figureMask calls running now
export const modelsInUse = () => active > 0;
/** Free the models only while no run of this page is using them (a closing window must not dispose a model another run is
    inferring with). @returns {Promise<boolean>} released */
export async function releaseIdle() {
  if (active > 0) return false;
  await releaseAll();
  return true;
}
// B4 (2026-11-30): a model run also holds the page's parallax (gpu-hold.mjs): paused on purpose, back by itself after
const inUse = (fn) => async (...a) => { active++; const release = holdGpu(); try { return await fn(...a); } finally { active--; release(); } };

async function dropPipe(task, s) {
  const k = `${task}|${keyOf(s)}`;
  if (users.get(k) > 0) return;   // bughunt r4: another run still uses it; the last user drops it
  const p = loaded.get(k);
  loaded.delete(k);
  try { await p?.dispose?.(); } catch { /* ignore */ }
}

/** RGB RawImage from RGBA bytes. */
async function rawImage(rgba, w, h) {
  const T = await loadLib();
  const rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0, j = 0; i < w * h; i++, j += 4) { rgb[i * 3] = rgba[j]; rgb[i * 3 + 1] = rgba[j + 1]; rgb[i * 3 + 2] = rgba[j + 2]; }
  return new T.RawImage(rgb, w, h, 3);
}

/**
 * Depth with the plan's primary step, then its fallbacks on failure (out of memory, missing WebGPU feature).
 * @returns {Promise<{D:Float32Array, step:object, loadMs:number, inferMs:number, reused:boolean, errors:string[]}>}
 */
export const estimateDepth = inUse(estimateDepthRun);
async function estimateDepthRun(plan, img, { onProgress, onStep, confirmStep } = {}) {
  const errors = [];
  const image = await rawImage(img.rgba, img.w, img.h);
  for (const [i, s] of [plan.primary, ...plan.fallbacks].entries()) {
    try {
      // a fallback is another model than the one chosen: the GM is asked first, also when it is cached (never silent)
      if (i > 0 && !(await confirmStep?.({ ...s, swapFrom: plan.primary.label, cached: await isCached(s.repo, s.dtype, s.file) }))) { errors.push(`${s.label} (${s.device}, ${s.dtype}): declined`); break; }
      onStep?.(s);
      if (s.task === "da3") {
        const r = await runDa3(s, img, onProgress);
        return { ...r, step: s, errors };
      }
      const { pipe, ms, reused } = await getPipe("depth-estimation", s, onProgress);
      const ip = pipe.processor?.image_processor;
      // bugfix: a reused pipeline keeps the size of its last run; 518 = the processor's own size, restored from the first one seen
      if (ip) {
        if (!baseSize.has(ip)) baseSize.set(ip, ip.size && typeof ip.size === "object" ? { ...ip.size } : ip.size);
        if (s.resolution && s.resolution !== 518) ip.size = { height: s.resolution, width: s.resolution };
        else { const b = baseSize.get(ip); ip.size = b && typeof b === "object" ? { ...b } : b; }
      }
      const t0 = performance.now();
      const out = await pipe(image);
      const inferMs = performance.now() - t0;
      const pd = out.predicted_depth;
      const [h, w] = pd.dims.slice(-2);
      if (w !== img.w || h !== img.h) throw new Error(`depth size ${w}×${h} ≠ image ${img.w}×${img.h}`);
      return { D: Float32Array.from(pd.data), step: s, loadMs: ms, inferMs, reused, errors };
    } catch (e) {
      console.warn(`${MODULE_ID} | depth ${s.repo} ${s.device}/${s.dtype} failed`, e);
      errors.push(`${s.label} (${s.device}, ${s.dtype}): ${e?.message ?? e}`);
      // W6-I live: after these the page's ONNX runtime is broken for every model (sticky WebGPU error, exhausted WASM
      // heap): trying the fallbacks only downloads more. Free what we hold and ask for a page reload.
      if (runtimeBroken(e)) {
        await releaseAll();
        throw Object.assign(new Error(errors.join(" · ")), { errors, code: "runtimeBroken" });
      }
    }
  }
  throw Object.assign(new Error(errors.join(" · ") || "No depth model could run."), { errors });
}

/**
 * DA3 Mono-Large: the image stretched to the square size the export accepts (plan: s.resolution), float16 in and out,
 * disparity back at the image size (da3.mjs). @returns {{D:Float32Array, loadMs:number, inferMs:number, reused:boolean}}
 */
async function runDa3(s, img, onProgress) {
  const T = await loadLib();
  const { pipe: model, ms, reused } = await getPipe("da3", s, onProgress);
  const S = snapDa3Size(s.resolution);
  const session = model.sessions?.model ?? Object.values(model.sessions ?? {})[0];
  const inName = session?.inputNames?.[0] ?? "pixel_values";
  const outName = session?.outputNames?.[0];
  const input = new T.Tensor("float16", da3Input(img.rgba, img.w, img.h, S), [1, 3, S, S]);
  const t0 = performance.now();
  const out = await model({ [inName]: input });
  const inferMs = performance.now() - t0;
  const o = (outName && out[outName]) ?? Object.values(out)[0];
  const D = da3Output(o.data, o.dims, img.w, img.h, { output: s.output });
  return { D, loadMs: ms, inferMs, reused };
}

/**
 * Figure mask (BiRefNet lite through the background-removal pipeline). Never throws: on failure the run goes on
 * without a mask and `error` says why. @returns {Promise<{A:Float32Array|null, loadMs?:number, inferMs?:number, error?:string}>}
 */
export const figureMask = inUse(figureMaskRun);
async function figureMaskRun(step, img, { onProgress } = {}) {
  if (!step) return { A: null };
  const k = `background-removal|${keyOf(step)}`;
  let held = true;
  hold(k);
  const release = async () => { if (held) { held = false; unhold(k); } await dropPipe("background-removal", step); };
  try {
    const { pipe, ms } = await getPipe("background-removal", step, onProgress);
    const t0 = performance.now();
    const out = await pipe(await rawImage(img.rgba, img.w, img.h));
    const inferMs = performance.now() - t0;
    // the mask session is the big one (BiRefNet at a fixed 1024²): free it after each run so the next depth run has the memory
    await release();
    const res = Array.isArray(out) ? out[0] : out;
    if (!res || res.width !== img.w || res.height !== img.h || res.channels !== 4) throw new Error(`unexpected mask output ${res?.width}×${res?.height}×${res?.channels}`);
    const A = new Float32Array(img.w * img.h);
    for (let i = 0; i < A.length; i++) A[i] = res.data[i * 4 + 3] / 255;
    return { A, loadMs: ms, inferMs };
  } catch (e) {
    console.warn(`${MODULE_ID} | figure mask failed, continuing without it`, e);
    await release();
    return { A: null, error: String(e?.message ?? e) };
  }
}
