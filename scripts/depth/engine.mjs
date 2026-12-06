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
import { modelSlot, gpuPacer } from "../gpu-hold.mjs";
import { assets } from "../shared/assets/index.mjs";
import { importRuntime, configureRuntime, servingFetch } from "./runtime.mjs";
import { depthStep, depthTiles, maskStep, postAndEncode, pipeLoaded, releasePipes } from "./infer.mjs";
import { modelHost } from "../ml/model-host.mjs";

/** transformers.js's own Cache Storage before downloads-audit step 3 (read once per model file, then emptied). */
export const LEGACY_CACHE = "transformers-cache";

/** Seams (tests pass fakes): the module's moinen-assets handle, the runtime import, the old Cache Storage. */
const D = {
  assets: () => assets(MODULE_ID),
  importRuntime,   // depth/runtime.mjs (shared with the ToonOut worker)
  legacyCaches: () => (globalThis.isSecureContext && globalThis.caches ? globalThis.caches : null),
  log: (m) => console.log(`${MODULE_ID} | ${m}`)
};
/** Tests only: replace seams. */
export function _setDeps(over) { Object.assign(D, over); }

/** env.fetch of the library (moved to runtime.mjs, shared with the model worker). */
export { servingFetch };

let libPromise = null;
/** Load the vendored library once (hash-checked runtime asset) and pin it: no browser cache, no CDN, our fetch. */
export function loadLib() {
  libPromise ??= (async () => {
    const files = await D.assets().load(RUNTIME_ASSET, { keepMs: 0 });
    const { T, mjs } = await D.importRuntime(files);
    configureRuntime(T, files, mjs, { remoteHost: HF_HOST });
    const env = T.env;
    env.fetch = servingFetch(env.fetch, D.log);   // the library's own fetch (4.3.2: env.fetch) stays for everything that is not huggingface.co
    dropLegacyRuntime();
    return T;
  })().catch((e) => { libPromise = null; throw e; });
  return libPromise;
}

// ---- the old transformers.js cache ----
const urlOf = (x) => String(x instanceof Request ? x.url : x?.url ?? x).split("?")[0].split("#")[0];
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

// ---- runs (2026-12-03: the maths is in infer.mjs; with a Worker it runs in the depth model worker) ----
// Why (owner: "Sprawdź też inne modele pod tym kątem" after the ToonOut fix; numbers in the infer.mjs header): on the page a
// depth run was seconds of main-thread tasks (session creation, the pipeline's pre / post-processing of the full-size
// picture), and the model stayed in page memory for the page's life (api.depth.run never released it). In the worker the
// page keeps drawing, and the worker ends DEPTH_KEEP_MS after its last run (or when another engine starts: model-host.mjs),
// taking the session, ORT's WASM heap and its GPU device with it. The model's bytes are moved into the worker, never copied.
// No Worker in this browser: the same infer.mjs on the page, as before (sessions then kept until releaseAll / releaseIdle).
/** How long the depth worker stays after its last run (a scene's portraits are run one after another). */
export const DEPTH_KEEP_MS = 120_000;
const host = modelHost("depth", { keepMs: DEPTH_KEEP_MS });
/** The depth worker, or null (no Worker here: the page runs the models). Tests: always null (node has no Worker). */
const inWorker = () => !!host.worker();

/** Is this model already loaded in this page (a run needs no load at all)? The worker's models count as cached (isCached). */
export const isLoaded = (repo, dtype, device = "webgpu", task = "depth-estimation") => pipeLoaded(`${task}|${repo}|${device}|${dtype}`);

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

/** A step's model as a load source of infer.mjs (page) ... */
const pageSource = (s, opts) => async () => { const { a, files } = await modelFiles(s, opts); return { revision: a.source.revision, files }; };
/** ... or fed into the worker (moved there) when it has not got it; -> the worker's model key. */
async function feedStep(s, opts) {
  const id = assetIdOf(s.key, s.dtype);
  const key = `${id}@${(await D.assets().asset(id)).version ?? ""}`;
  await host.feed({ key, load: async () => { const { a, files } = await modelFiles(s, opts); return { data: { revision: a.source.revision }, files }; } });
  return key;
}
/** A step's run of the picture in the worker: its pixels go as a run piece (model-host `pieces`: moved 8 MB slices; one
    clone of the 25 MB of a 1882x3344 portrait was a 10-40 ms page task) and the worker keeps them, so the run's next step on
    the same picture (the figure mask, the post's guide, a fallback step) does not send them again. The page keeps its own. */
const runImg = (task, args, img, signal, onProgress = null) => host.run(task, { ...args, img: { w: img.w, h: img.h } }, [], { signal, onProgress, pieces: { rgba: img.rgba }, keep: ["rgba"] });

/** ORT errors after which no other session of this page works until a reload (measured on lane 8, 2026-11-18). */
export const runtimeBroken = (e) => /bad_alloc|Too many storage buffers|Device (is )?lost|out of memory/i.test(String(e?.message ?? e));

/** Free the GPU / WASM memory of every loaded model (the page's sessions; the depth worker ends now, or right after the
    job it is still answering: a job is never left without its answer). */
export async function releaseAll() {
  host.release();
  await releasePipes();
}

// Bughunt r3: the loaded models are shared by every caller of the page (depth window, readiness plan, api.depth.run).
let active = 0;   // estimateDepth / figureMask / postDepth calls running now
export const modelsInUse = () => active > 0;
/** Free the models only while no run of this page is using them (a closing window must not dispose a model another run is
    inferring with). @returns {Promise<boolean>} released */
export async function releaseIdle() {
  if (active > 0) return false;
  await releaseAll();
  return true;
}
// 2026-12-03 (owner: "upewnij się można mieć na raz tylko jeden model odpalony"): every model step below (a depth step, the
// figure mask, the post in the depth worker) runs in the page's one model slot (gpu-hold.mjs modelSlot, FIFO across ToonOut,
// depth and Steppe; it also holds the page's parallax, B4). The slot is taken per step, never around a GM question (a
// fallback's confirmStep), so nothing waits on a dialog. onWait(kind) says when a step has to wait for another model, onGo()
// when its turn came.
modelSlot().engine("depth", () => releasePipes());   // the page's own sessions (no-Worker path) go when another engine takes the slot
/** Counted while it runs (releaseIdle never ends the models under a run of this page). */
const inUse = (fn) => async (...a) => { active++; try { return await fn(...a); } finally { active--; } };
/** Run one step in the model slot ("depth"); `hold: false` for a CPU job of the depth worker (no parallax pause). */
const inSlot = (fn, { signal = null, onWait = null, onGo = null, hold = true } = {}) => modelSlot().run("depth", fn, { signal, onWait, onGo, hold });

/** One step's disparity, in the worker or on the page. After a wait for another model the step is announced again (onStep). */
async function depthStepAnywhere(s, img, opts) {
  return inSlot(async () => {
    // api.depth v3 (2026-12-04): `tiles` = the whole picture + overlapping tiles fitted to it (tiles.mjs), for big maps
    if (!inWorker()) {
      const T = await loadLib();
      return opts.tiles ? depthTiles(T, s, img, pageSource(s, opts), { progress: opts.onTile, aborted: () => !!opts.signal?.aborted, pace: gpuPacer() }) : depthStep(T, s, img, pageSource(s, opts));
    }
    const key = await feedStep(s, opts);
    return runImg(opts.tiles ? "depthTiles" : "depth", { step: s, key }, img, opts.signal, opts.tiles ? opts.onTile : null);
  }, { signal: opts.signal, onWait: opts.onWait, onGo: () => opts.onStep?.(s) });
}

/**
 * Depth with the plan's primary step, then its fallbacks on failure (out of memory, missing WebGPU feature).
 * `allowDownload(step)` -> bool: the GM agreed to download this step's model (a fallback the GM says yes to in
 * confirmStep may always download).
 * @returns {Promise<{D:Float32Array, step:object, loadMs:number, inferMs:number, reused:boolean, errors:string[], worker:boolean}>}
 */
export const estimateDepth = inUse(estimateDepthRun);
async function estimateDepthRun(plan, img, { onProgress, onStep, onWait, confirmStep, allowDownload = null, signal = null, tiles = false, onTile = null } = {}) {
  const errors = [];
  for (const [i, s] of [plan.primary, ...plan.fallbacks].entries()) {
    try {
      // a fallback is another model than the one chosen: the GM is asked first, also when it is cached (never silent)
      if (i > 0 && !(await confirmStep?.({ ...s, swapFrom: plan.primary.label, cached: await isCached(s.repo, s.dtype, s.file) }))) { errors.push(`${s.label} (${s.device}, ${s.dtype}): declined`); break; }
      const opts = { onProgress, onStep, onWait, signal, tiles, onTile, allowDownload: i > 0 || !!allowDownload?.(s) };
      onStep?.(s);
      const t0 = performance.now();
      const r = await depthStepAnywhere(s, img, opts);
      // the worker's load time is the whole feed + session (its own loadMs counts only the session)
      return { ...r, loadMs: r.reused ? r.loadMs : Math.max(r.loadMs, performance.now() - t0 - r.inferMs), step: s, errors, worker: inWorker() };
    } catch (e) {
      console.warn(`${MODULE_ID} | depth ${s.repo} ${s.device}/${s.dtype} failed`, e);
      errors.push(`${s.label} (${s.device}, ${s.dtype}): ${e?.message ?? e}`);
      if (e?.name === "AbortError") throw e;
      // W6-I live: after these the page's ONNX runtime is broken for every model (sticky WebGPU error, exhausted WASM
      // heap): trying the fallbacks only downloads more. Free what we hold and ask for a page reload.
      if (runtimeBroken(e) || e?.code === "workerCrash") {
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
 * Figure mask (BiRefNet lite through the background-removal pipeline). Never throws: on failure the run goes on
 * without a mask and `error` says why. `allowDownload`: the GM agreed to download the mask model.
 * @returns {Promise<{A:Float32Array|null, loadMs?:number, inferMs?:number, error?:string}>}
 */
export const figureMask = inUse(figureMaskRun);
async function figureMaskRun(step, img, { onProgress, onWait, onGo, allowDownload = false, signal = null } = {}) {
  if (!step) return { A: null };
  const opts = { onProgress, allowDownload, signal };
  try {
    return await inSlot(async () => {
      if (!inWorker()) return maskStep(await loadLib(), step, img, pageSource(step, opts));
      const key = await feedStep(step, opts);
      return runImg("mask", { step, key }, img, signal);
    }, { signal, onWait, onGo });
  } catch (e) {
    console.warn(`${MODULE_ID} | figure mask failed, continuing without it`, e);
    return { A: null, error: String(e?.message ?? e) };
  }
}

/**
 * The map's post-processing + file bytes (infer.mjs postAndEncode), in the depth worker when there is one (seconds of CPU
 * and several full-size float arrays at a big picture: off the page), else here. The arrays are copied to the worker in
 * bounded slices (model-host run `pieces`: one clone of all three was a 68-96 ms page stall at 1882x3344); the page keeps D
 * as the run's raw map. The guide's picture is not sent again when the worker still has it from the depth / mask step (runImg).
 * @returns {Promise<{flat:boolean, depth?:Float32Array, steps?:object, bytes?:Uint8Array, maskBytes?:Uint8Array|null, postMs:number, encodeMs:number}>}
 */
export const postDepth = inUse(async (a, { signal = null, onWait = null, onGo = null } = {}) => inSlot(async () => {
  if (!inWorker()) return postAndEncode(a);
  const { D, mask, rgba, ...rest } = a;
  return host.run("post", rest, [], { pieces: { D, mask, rgba } });   // a crash (out of memory) fails this run only: the worker is gone with its arrays
}, { signal, onWait, onGo, hold: false }));
