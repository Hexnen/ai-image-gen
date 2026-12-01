// W6-I: local depth in the GM's browser with the vendored transformers.js 4.3.2 (vendor/transformers/). No generation
// API, no key.
//
// Downloads audit steps 3 + 4 (2026-12-01, owner D2 / D6): every file comes through the shared loader moinen-assets
// (scripts/shared/assets, manifest = this module's assets.json), never through transformers.js's own Cache Storage:
//   runtime  asset "transformers-runtime" (kind runtime): transformers.min.js + ORT .mjs + ORT .wasm from this module's
//            vendor folder, each checked against its sha256 and kept in the hash-addressed cache. The JS is imported from a
//            blob URL of the checked bytes, the ORT factory .mjs likewise, and the WASM is handed over as wasmBinary
//            (env.useWasmCache = false): the JS, the bundled ORT JS and the WASM are always the one build the manifest
//            names, whatever a CDN or an old cache entry holds (closes B2 for good; the ?v= of 0.1.0 is gone).
//   models   asset "<model key>-<dtype>" (assets.json, pinned to a Hugging Face commit, bytes + sha256 per file): loaded
//            once per browser into the hash-checked cache (memory -> cache -> older transformers-cache entry -> HF at the
//            pinned commit, the last only after the GM's yes); transformers.js gets them from memory through env.fetch
//            (env.useBrowserCache = false), at `revision` = the pinned commit. A Hugging Face URL it asks for that is not
//            in the manifest is answered 404 here: nothing unchecked comes from the internet.
//   old cache  transformers.js's "transformers-cache" (from before): a model file it holds under resolve/main is offered
//            to the loader once (adopt) and kept only when its sha256 equals the pin; the entry is then deleted either
//            way. Its copies of our runtime files are deleted on the first library load. Anything else there (e.g. the
//            old whole-graph toonout.onnx, owner D4) is left alone.
import { MODULE_ID } from "../constants.mjs";
import { HF_HOST, assetIdOf, assetIdOfRepo, RUNTIME_ASSET } from "./plan.mjs";
import { da3Input, da3Output, snapDa3Size } from "./da3.mjs";
import { holdGpu } from "../gpu-hold.mjs";
import { assets } from "../shared/assets/index.mjs";

/** transformers.js's own Cache Storage before downloads-audit step 3 (read once per model file, then emptied). */
export const LEGACY_CACHE = "transformers-cache";
const RUNTIME_JS = "transformers.min.js";
const RUNTIME_MJS = "ort-wasm-simd-threaded.asyncify.mjs";
const RUNTIME_WASM = "ort-wasm-simd-threaded.asyncify.wasm";

/** Seams (tests pass fakes): the module's moinen-assets handle, the runtime import, the old Cache Storage. */
const D = {
  assets: () => assets(MODULE_ID),
  importRuntime: async (files) => {
    const url = (name, type) => URL.createObjectURL(new Blob([files.get(name)], { type }));
    const T = await import(url(RUNTIME_JS, "text/javascript"));
    // the ORT factory is imported by ORT itself when the first session is made: its blob URL stays for the page's life
    return { T, mjs: url(RUNTIME_MJS, "text/javascript") };
  },
  legacyCaches: () => (globalThis.isSecureContext && globalThis.caches ? globalThis.caches : null),
  log: (m) => console.log(`${MODULE_ID} | ${m}`)
};
/** Tests only: replace seams. */
export function _setDeps(over) { Object.assign(D, over); }

// ---- files served to transformers.js from memory ----
const served = new Map();   // URL without query -> Uint8Array
const urlOf = (x) => String(x instanceof Request ? x.url : x?.url ?? x).split("?")[0].split("#")[0];
/** env.fetch of the library: our checked bytes for the files we serve; any other huggingface.co URL is refused (404). */
export function servingFetch(next) {
  return async (input, init = undefined) => {
    const u = urlOf(input);
    const b = served.get(u);
    if (b) {
      const headers = { "content-length": String(b.byteLength), "content-type": "application/octet-stream" };
      return init?.method === "HEAD" ? new Response(null, { status: 200, headers }) : new Response(b, { status: 200, headers });
    }
    if (u.startsWith(HF_HOST)) {
      D.log(`not in assets.json, not fetched: ${u}`);
      return new Response(null, { status: 404, statusText: "Not in assets.json" });
    }
    return next(input, init);
  };
}

let libPromise = null;
/** Load the vendored library once (hash-checked runtime asset) and pin it: no browser cache, no CDN, our fetch. */
export function loadLib() {
  libPromise ??= (async () => {
    const files = await D.assets().load(RUNTIME_ASSET, { keepMs: 0 });
    const { T, mjs } = await D.importRuntime(files);
    const env = T.env;
    env.allowLocalModels = false;
    env.allowRemoteModels = true;
    env.remoteHost = HF_HOST;
    env.useBrowserCache = false;
    env.useFSCache = false;
    env.useWasmCache = false;
    const wasm = env.backends.onnx.wasm;
    const bin = files.get(RUNTIME_WASM);
    wasm.wasmBinary = bin.buffer.byteLength === bin.byteLength ? bin.buffer : bin.slice().buffer;
    wasm.wasmPaths = { mjs };
    wasm.proxy = false;
    env.fetch = servingFetch(env.fetch);   // the library's own fetch (4.3.2: env.fetch) stays for everything that is not huggingface.co
    dropLegacyRuntime();
    return T;
  })().catch((e) => { libPromise = null; throw e; });
  return libPromise;
}

// ---- the old transformers.js cache ----
async function legacyBox() {
  const cs = D.legacyCaches();
  try { return cs && (await cs.has(LEGACY_CACHE)) ? await cs.open(LEGACY_CACHE) : null; } catch { return null; }
}
async function dropLegacyIfEmpty(box) {
  try { if (box && !(await box.keys()).length) { await D.legacyCaches().delete(LEGACY_CACHE); D.log(`${LEGACY_CACHE}: empty, removed`); } } catch { /* ignore */ }
}
/** Our runtime files in the old cache (useWasmCache, any ?v=): never read again, deleted once per page. */
let legacyRuntimeDone = false;
async function dropLegacyRuntime() {
  if (legacyRuntimeDone) return;
  legacyRuntimeDone = true;
  const box = await legacyBox();
  if (!box) return;
  try {
    let n = 0;
    for (const r of await box.keys()) if (urlOf(r).includes(`/modules/${MODULE_ID}/vendor/transformers/`) && await box.delete(r)) n++;
    if (n) D.log(`${LEGACY_CACHE}: ${n} old runtime entr${n === 1 ? "y" : "ies"} removed`);
    await dropLegacyIfEmpty(box);
  } catch { /* ignore */ }
}
/** Old URLs a model file may sit under in transformers-cache: resolve/main (before the pin) and resolve/<commit>. */
function legacyUrls(a, name) {
  const base = a.source.url.split("/resolve/")[0];
  return [`${base}/resolve/main/${name}`, `${base}/resolve/${a.source.revision}/${name}`];
}
/** Has the old cache every file of this asset (so no download is needed: they are taken over with a hash check)? */
async function legacyHasAll(a) {
  const box = await legacyBox();
  if (!box) return false;
  try {
    for (const f of a.files) {
      let hit = false;
      for (const u of legacyUrls(a, f.name)) if (await box.match(u)) { hit = true; break; }
      if (!hit) return false;
    }
    return true;
  } catch { return false; }
}
/** The adopt / onAdopted pair of a load: offer the old entry once, then delete it (used or not: it never fits the pin later). */
function legacyAdoption() {
  let box = null;
  const where = new Map();
  return {
    adopt: async (name, a) => {
      box ??= await legacyBox();
      if (!box) return null;
      for (const u of legacyUrls(a, name)) { const r = await box.match(u); if (r) { where.set(name, u); return r; } }
      return null;
    },
    onAdopted: async (name, ok) => {
      const u = where.get(name);
      if (!box || !u) return;
      try { await box.delete(u); } catch { /* ignore */ }
      D.log(`${LEGACY_CACHE}: ${u} ${ok ? "taken over (sha256 = the pinned file)" : "differs from the pinned file; removed"}`);
      await dropLegacyIfEmpty(box);
    }
  };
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

/**
 * Is this model in this browser already (no download needed)? In the moinen-assets cache (or page memory), or every file
 * in the old transformers-cache (taken over with a hash check on the next load). `file` is kept for the old signature.
 */
export async function isCached(repo, dtype, file = null) {
  void file;
  try {
    const id = assetIdOfRepo(repo, dtype);
    if (!id) return false;
    const av = await D.assets().available(id);
    if (av.from === "memory" || av.from === "cache") return true;
    return await legacyHasAll(await D.assets().asset(id));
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
 * Is this model already loaded in this page (a run needs no load at all)?
 */
export const isLoaded = (repo, dtype, device = "webgpu", task = "depth-estimation") => loaded.has(`${task}|${repo}|${device}|${dtype}`);

/**
 * The checked files of a step's asset (moinen-assets). `allowDownload`: the GM already said yes to this model (run.mjs
 * asks with the size before anything starts); without it a missing file stops with code "needsDownload".
 * @returns {Promise<{a:object, files:Map<string, Uint8Array>}>}
 */
export async function modelFiles(s, { allowDownload = false, onProgress, signal } = {}) {
  const id = assetIdOf(s.key, s.dtype);
  const h = D.assets();
  const a = await h.asset(id);
  const old = legacyAdoption();
  const files = await h.load(id, {
    keepMs: 0, signal, allowSource: !!allowDownload, confirmSource: async () => !!allowDownload, ...old,
    onProgress: (p) => onProgress?.({ file: a.files.at(-1).name, loaded: p.loaded, total: p.total })
  });
  return { a, files };
}

/** Load (or reuse) a pipeline. `onProgress({file, loaded, total})` during the download. @returns {{pipe, ms:number, reused:boolean}} */
async function getPipe(task, s, opts) {
  const k = `${task}|${keyOf(s)}`;
  if (loaded.has(k)) return { pipe: loaded.get(k), ms: 0, reused: true };
  if (loading.has(k)) return { pipe: await loading.get(k), ms: 0, reused: true };
  const t0 = performance.now();
  const p = loadPipe(task, s, opts, k);
  loading.set(k, p);
  try {
    const pipe = await p;
    return { pipe, ms: performance.now() - t0, reused: false };
  } finally { loading.delete(k); }
}

async function loadPipe(task, s, opts = {}, k) {
  const T = await loadLib();
  const { a, files } = await modelFiles(s, opts);
  const revision = a.source.revision;
  // live 2026-12-01: transformers.js 4.3.2 asks some files (config.json of a pipeline) at resolve/main although `revision`
  // is passed; both URLs serve the same checked bytes of the pinned commit (only in this page, never fetched)
  const bases = [`${HF_HOST}${s.repo}/resolve/${revision}/`, `${HF_HOST}${s.repo}/resolve/main/`];
  const urls = bases.flatMap((base) => [...files.keys()].map((n) => `${base}${n}`));
  for (const base of bases) for (const [n, b] of files) served.set(`${base}${n}`, b);
  try {
    // DA3 (task "da3"): a bare ONNX file at the repo root, no transformers.js config / processor. Loaded as a plain model
    // ("custom" type = the library's base class with one session) under its own file name; dtype "fp32" only means
    // "no file-name suffix" here, the weights are what the file holds (fp16 or q4f16).
    const pipe = task === "da3"
      ? await T.AutoModel.from_pretrained(s.repo, { config: { model_type: "custom" }, subfolder: "", model_file_name: s.file.replace(/\.onnx$/, ""), dtype: "fp32", device: s.device, revision })
      : await T.pipeline(task, s.repo, { device: s.device, dtype: s.dtype, revision });
    loaded.set(k, pipe);
    return pipe;
  } finally {
    for (const u of urls) served.delete(u);   // the session holds what it needs; the page drops the bytes
  }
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
 * `allowDownload(step)` -> bool: the GM agreed to download this step's model (a fallback the GM says yes to in
 * confirmStep may always download).
 * @returns {Promise<{D:Float32Array, step:object, loadMs:number, inferMs:number, reused:boolean, errors:string[]}>}
 */
export const estimateDepth = inUse(estimateDepthRun);
async function estimateDepthRun(plan, img, { onProgress, onStep, confirmStep, allowDownload = null, signal = null } = {}) {
  const errors = [];
  const image = await rawImage(img.rgba, img.w, img.h);
  for (const [i, s] of [plan.primary, ...plan.fallbacks].entries()) {
    try {
      // a fallback is another model than the one chosen: the GM is asked first, also when it is cached (never silent)
      if (i > 0 && !(await confirmStep?.({ ...s, swapFrom: plan.primary.label, cached: await isCached(s.repo, s.dtype, s.file) }))) { errors.push(`${s.label} (${s.device}, ${s.dtype}): declined`); break; }
      const opts = { onProgress, signal, allowDownload: i > 0 || !!allowDownload?.(s) };
      onStep?.(s);
      if (s.task === "da3") {
        const r = await runDa3(s, img, opts);
        return { ...r, step: s, errors };
      }
      const { pipe, ms, reused } = await getPipe("depth-estimation", s, opts);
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
      if (e?.name === "AbortError") throw e;
      // W6-I live: after these the page's ONNX runtime is broken for every model (sticky WebGPU error, exhausted WASM
      // heap): trying the fallbacks only downloads more. Free what we hold and ask for a page reload.
      if (runtimeBroken(e)) {
        await releaseAll();
        throw Object.assign(new Error(errors.join(" · ")), { errors, code: "runtimeBroken" });
      }
      // a model that is not in this browser and was not agreed to: the next model is not tried silently either
      if (e?.code === "needsDownload" && i === 0) throw Object.assign(new Error(errors.join(" · ")), { errors, code: "needsDownload" });
    }
  }
  throw Object.assign(new Error(errors.join(" · ") || "No depth model could run."), { errors });
}

/**
 * DA3 Mono-Large: the image stretched to the square size the export accepts (plan: s.resolution), float16 in and out,
 * disparity back at the image size (da3.mjs). @returns {{D:Float32Array, loadMs:number, inferMs:number, reused:boolean}}
 */
async function runDa3(s, img, opts) {
  const T = await loadLib();
  const { pipe: model, ms, reused } = await getPipe("da3", s, opts);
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
 * without a mask and `error` says why. `allowDownload`: the GM agreed to download the mask model.
 * @returns {Promise<{A:Float32Array|null, loadMs?:number, inferMs?:number, error?:string}>}
 */
export const figureMask = inUse(figureMaskRun);
async function figureMaskRun(step, img, { onProgress, allowDownload = false, signal = null } = {}) {
  if (!step) return { A: null };
  const k = `background-removal|${keyOf(step)}`;
  let held = true;
  hold(k);
  const release = async () => { if (held) { held = false; unhold(k); } await dropPipe("background-removal", step); };
  try {
    const { pipe, ms } = await getPipe("background-removal", step, { onProgress, allowDownload, signal });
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
