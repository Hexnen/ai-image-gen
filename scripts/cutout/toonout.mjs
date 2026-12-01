// Cutout, method "toonout": ToonOut (BiRefNet Swin-L, anime / comic fine-tune) in this browser on WebGPU through the
// vendored transformers.js / ONNX Runtime Web (the same library as the local depth, depth/engine.mjs). The model is
// exported by tools/export-toonout-onnx.py and cut by tools/split-onnx.py (today it lies on the Foundry server in
// Data/ai-image-gen/_models/toonout/; see the 2026-12-01 note below for how it is loaded): toonout.segments.json, toonout.weights.bin (the
// float16 weights, once) and toonout.sNN.onnx (small graphs that take their weights as inputs).
//
// Why a chain of segments (2026-11-29, owner's "device lost" / Foundry restarting while cutting out): ONNX Runtime Web
// keeps every GPU buffer a run allocates until the run ends. The whole graph in one run at 1024² held ~6 GB of the
// 8 GB RTX 3070 Ti (nvidia-smi on lane 20; PyTorch's live peak is ~3.2 GB), so next to Foundry's own canvas the GPU
// ran out and the device was lost (mapAsync "A valid external Instance reference no longer exists"; the Electron
// GPU process can go down with it and the page reloads). Each segment is one short run whose buffers are freed when its
// session is released, so one run holds at most ~the split budget. The same weights, maths and 1024² input: the chain's
// mask equals the whole graph's (split-onnx.py checks it; the browser run gives the same mask).
//
// Device lifetime (2026-11-30, D26 "ToonOut works once per page load"): ONNX Runtime Web's native WebGPU EP keeps one
// shared WebGPU context (id 0) while at least one session uses it; releasing the LAST session destroys that context and
// calls GPUDevice.destroy() on its device (`lost.reason === "destroyed"`), and the next session makes a fresh device
// (and sets env.webgpu.device to it). With one session at a time that happens after every segment, which is what frees
// the segment's GPU memory. That planned destroy is not a crash: a device counts as lost only when it goes while its
// session is still ours (not yet released) or for any other reason ("unknown": OOM, driver reset, GPU process).
//
// Progress is ours, never transformers.js's: that library reports loaded == total when the server sends no
// Content-Length (Foundry does not for these files), which read as "100%" from the start. The download is measured
// against the byte counts in assets.json (moinen-assets loader), then the run counts finished segments.
// 2026-12-01 (downloads audit B1/B5/B8/B12, moinen-assets step 2): the files come through the shared loader
// (scripts/shared/assets, vendored from dev-shared/moinen-assets; manifest = this module's assets.json, asset "toonout"):
// page memory (2 min after the last run, so a batch reads them once) -> this browser's persistent Cache Storage by sha256
// -> the source named in assets.json (today the export already on the Foundry server, Data/ai-image-gen/_models/toonout/;
// later an HF repo: a manifest change only). Every file and every <= 95 MB chunk of the weights is checked (bytes + sha256)
// before it is cached or used; a bad cache entry is dropped and fetched again; two tabs never download it together (Web
// Lock per asset) and never run it together (cross-tab GPU lock "moinen-gpu"). Before, ~455 MB came over the network on
// EVERY cutout without any check.
// 2026-12-01 (downloads audit step 3, owner D2/D6): the source is the public HF repo moinen/toonout-onnx at a pinned commit
// (assets.json; same files and hashes as the local export, which stays on the Foundry server but is no longer read). So the
// first cutout in a browser asks the GM (moinen-assets confirm with the size), later ones read the browser cache. An
// automatic run (the pipeline, owner D14) never downloads: toonoutProblem({noDownload}) says "toonoutDownload" first, and
// toonoutMask({noDownload}) stops with code "needsDownload" if the cache lost it meanwhile.
import { MODULE_ID } from "../constants.mjs";
import { holdGpu } from "../gpu-hold.mjs";
import { loadLib, probeWebGPU, runtimeBroken } from "../depth/engine.mjs";
import { TOONOUT_DIR, TOONOUT_FILE, TOONOUT_RES, toonoutInput, segmentProblem, freeAfter, realLoss } from "./cutout-core.mjs";
import { assets, withGpu, confirmDownload } from "../shared/assets/index.mjs";

const route = (p) => foundry.utils.getRoute(p);
/** URL of the model manifest on this server (the legacy place, shown in the settings). */
export const toonoutUrl = () => route(`${TOONOUT_DIR}/${TOONOUT_FILE}`);
/** The asset id of ToonOut in assets.json. */
export const TOONOUT_ASSET = "toonout";
const A = () => assets(MODULE_ID);
/** How long the files stay in page memory after a run (a pipeline batch cuts out several portraits in a row). */
export const TOONOUT_KEEP_MS = 120_000;

/** Set when the WebGPU device of this page was really lost (not ORT's own destroy after a release): only a reload helps. */
let deviceDead = false;
export const toonoutNeedsReload = () => deviceDead;

/** Is the model available here (memory, this browser's cache, or its source)? {ok, bytes, from, confirm} (never throws). */
export async function toonoutAvailable() {
  try {
    const [av, a] = await Promise.all([A().available(TOONOUT_ASSET), A().asset(TOONOUT_ASSET)]);
    return { ok: !!av.ok, bytes: a.files.reduce((n, f) => n + f.bytes, 0), from: av.from, confirm: !!av.confirm, missing: av.missing };
  } catch (e) {
    console.warn(`${MODULE_ID} | toonout: ${e?.message ?? e}`);
    return { ok: false, bytes: 0, from: null, confirm: false, missing: 0 };
  }
}

/**
 * Can ToonOut run here? -> "" or a reason code: reload | noWebGPU | noModel | toonoutDownload (noDownload: the model is
 * not in this browser yet and would have to come from its remote source). No network for this check.
 */
export async function toonoutProblem({ noDownload = false } = {}) {
  if (deviceDead) return "reload";
  const gpu = await probeWebGPU();
  if (!gpu.ok) return "noWebGPU";
  const m = await toonoutAvailable();
  if (!m.ok) return "noModel";
  return noDownload && m.confirm ? "toonoutDownload" : "";
}

/**
 * The model's files: Map(name -> Uint8Array) with the parsed segment manifest checked against them.
 * @returns {Promise<{man: object, files: Map<string, Uint8Array>}>}
 */
export async function loadToonoutModel({ onProgress, onStage, signal, noDownload = false } = {}) {
  const files = await A().load(TOONOUT_ASSET, {
    onProgress, signal, keepMs: TOONOUT_KEEP_MS, allowSource: !noDownload && !!globalThis.game?.user?.isGM, confirmSource: confirmDownload,   // players / the tablet never download
    onStage: (st) => onStage?.(st === "wait" ? "wait" : st === "cache" ? "cache" : "download")
  });
  let man;
  try { man = JSON.parse(new TextDecoder().decode(files.get(TOONOUT_FILE))); }
  catch (e) { throw Object.assign(new Error(`${TOONOUT_FILE}: ${e?.message ?? e}`), { code: "badModel" }); }
  const bad = segmentProblem(man)
    || (!files.has(man.weights.file) ? `${man.weights.file} is not in assets.json` : "")
    || (files.get(man.weights.file).byteLength !== Number(man.weights.bytes) ? "the weight file size differs from the segment manifest" : "")
    || (man.segments.find((x) => !files.has(x.file))?.file ?? "");
  if (bad) throw Object.assign(new Error(`ToonOut: ${bad}`), { code: "badModel" });
  return { man, files };
}

/** Device loss / a dead GPU process (the owner's report: mapAsync "A valid external Instance reference no longer exists"). */
export const deviceLost = (e) => /external Instance reference|Device (is )?lost|device was lost|mapAsync|DXGI_ERROR_DEVICE|context lost|GPU process/i.test(String(e?.message ?? e));

/** One segment session from bytes already downloaded (the library's own fetch is answered from memory). */
async function segmentSession(T, file, bytes) {
  const env = T.env;
  const prev = { allowLocalModels: env.allowLocalModels, allowRemoteModels: env.allowRemoteModels, localModelPath: env.localModelPath,
    useBrowserCache: env.useBrowserCache, fetch: env.fetch };
  const slash = TOONOUT_DIR.lastIndexOf("/");
  const want = file;
  env.localModelPath = route(`${TOONOUT_DIR.slice(0, slash)}/`);
  env.allowLocalModels = true;
  env.useBrowserCache = false;
  env.fetch = (url, opts) => (String(url).split("?")[0].endsWith(`/${want}`)
    ? Promise.resolve(new Response(bytes, { headers: { "content-length": String(bytes.byteLength), "content-type": "application/octet-stream" } }))
    : prev.fetch(url, opts));
  try {
    const model = await T.AutoModel.from_pretrained(TOONOUT_DIR.slice(slash + 1), {
      config: { model_type: "custom" }, subfolder: "", model_file_name: file.replace(/\.onnx$/, ""), dtype: "fp32",
      device: "webgpu", local_files_only: true
    });
    const device = await watchDevice(T);
    return { model, device };
  } finally {
    // other loads of the page (depth models from Hugging Face) never look on this server
    Object.assign(env, prev);
  }
}

const watched = new WeakSet();
/** Devices whose sessions we released ourselves: ONNX Runtime destroys such a device on purpose (see the header). */
const released = new WeakSet();
/** Watch ONNX Runtime's current GPU device (it is a new one after every planned destroy) -> the device or null. */
async function watchDevice(T) {
  try {
    const dev = await T.env?.backends?.onnx?.webgpu?.device;
    if (!dev?.lost) return null;
    if (watched.has(dev)) return dev;
    watched.add(dev);
    dev.lost.then((info) => {
      if (!realLoss(info?.reason, released.has(dev))) return;   // planned: GPU memory of the released session freed
      deviceDead = true;
      console.warn(`${MODULE_ID} | toonout: WebGPU device lost (${info?.reason ?? ""}): ${info?.message ?? ""}`);
    });
    return dev;
  } catch { return null; }   // no device handle in this runtime
}

const PENDING = Symbol("pending");
/** Has this device's `lost` already settled? (A settled promise wins the race against a fresh resolved one.) */
const isLost = async (dev) => !!dev?.lost && (await Promise.race([dev.lost, Promise.resolve(PENDING)])) !== PENDING;

/** Release a segment session; its device may be destroyed by ONNX Runtime right inside dispose (planned). */
async function releaseSession(s) {
  if (!s) return;
  if (s.device) released.add(s.device);
  await s.model?.dispose?.();
}

const gpuLostError = () => Object.assign(new Error("WebGPU device lost"), { code: "gpuLost" });

/** Draw `img` (an HTMLImageElement / ImageBitmap) to w×h and return its RGBA bytes. */
export function pixelsOf(img, w, h) {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = "high";
  g.drawImage(img, 0, 0, w, h);
  return g.getImageData(0, 0, w, h).data;
}

const TYPED = { float32: Float32Array, float16: Uint16Array, int32: Int32Array, int64: BigInt64Array, uint8: Uint8Array, int8: Int8Array };

let busy = null;
/**
 * The figure mask of a picture at TOONOUT_RES² (Float32 0..1, row-major). One run at a time per page, and (Web Lock
 * "moinen-gpu") one heavy model run at a time per browser.
 * onStage("cache" | "wait" | "download" | "waitGpu" | "infer"), onProgress({loaded, total, unit: "bytes" | "steps"}).
 * Memory: the model's bytes (~455 MB) stay in page memory TOONOUT_KEEP_MS after the run (then only the browser cache
 * holds them); each segment's session is released before the next is made, and every tensor is dropped after the last
 * segment that needs it.
 * @returns {Promise<{A:Float32Array, size:number, loadMs:number, inferMs:number, segments:number}>}
 */
export async function toonoutMask(img, { onProgress, onStage, signal, noDownload = false } = {}) {
  if (deviceDead) throw gpuLostError();
  while (busy) await busy.catch(() => {});
  let done;
  busy = new Promise((r) => { done = r; });
  let session = null;
  let release = () => {};
  try {
    const T = await loadLib();
    const t0 = performance.now();
    onProgress?.({ loaded: 0, total: 0, unit: "bytes" });
    const { man, files } = await loadToonoutModel({ onProgress, onStage, signal, noDownload });
    const loadMs = performance.now() - t0;
    const weights = files.get(man.weights.file);
    return await withGpu(async () => {
      release = holdGpu();   // B4: the parallax pauses on purpose while the model runs, then comes back by itself
      const W = (name) => {
        const [type, dims, off, nbytes] = man.weights.tensors[name];
        const Arr = TYPED[type];
        return new T.Tensor(type, new Arr(weights.buffer, weights.byteOffset + off, nbytes / Arr.BYTES_PER_ELEMENT), dims);
      };
      onStage?.("infer");
      const steps = man.segments.length;
      onProgress?.({ loaded: 0, total: steps, unit: "steps" });
      const vals = { [man.input]: new T.Tensor("float32", toonoutInput(pixelsOf(img, TOONOUT_RES, TOONOUT_RES)), [1, 3, TOONOUT_RES, TOONOUT_RES]) };
      const t1 = performance.now();
      for (const [i, s] of man.segments.entries()) {
        if (signal?.aborted) throw Object.assign(new Error("Cancelled."), { name: "AbortError" });
        if (deviceDead) throw gpuLostError();   // lost between segments (the watcher saw it)
        session = await segmentSession(T, s.file, files.get(s.file));
        const feeds = {};
        for (const k of s.inputs) feeds[k] = vals[k];
        for (const k of s.weights ?? []) feeds[k] = W(k);
        const out = await session.model(feeds);
        // a lost device can still hand back a (garbage) result; checked before the release that makes a destroy "planned"
        if (deviceDead || await isLost(session.device)) { deviceDead = true; throw gpuLostError(); }
        for (const k of s.outputs) vals[k] = out[k];
        const done1 = session;
        session = null;
        await releaseSession(done1);
        for (const k of freeAfter(man, i)) { vals[k]?.dispose?.(); delete vals[k]; }
        onProgress?.({ loaded: i + 1, total: steps, unit: "steps" });
      }
      const o = vals[man.output];
      return { A: Float32Array.from(o.data), size: TOONOUT_RES, loadMs, inferMs: performance.now() - t1, segments: steps };
    }, { signal, onWait: () => onStage?.("waitGpu") });
  } catch (e) {
    if (deviceLost(e)) { deviceDead = true; e.code = "gpuLost"; }
    else if (runtimeBroken(e)) { deviceDead = true; e.code = "runtimeBroken"; }
    else if (deviceDead && e?.name !== "AbortError") e.code ??= "gpuLost";   // the watcher saw the loss; ORT's own words vary
    else if (e?.code === "hash" || e?.code === "size") e.code = "badModel";   // the source differs from assets.json
    throw e;
  } finally {
    try { await releaseSession(session); } catch (e) { console.warn(`${MODULE_ID} | toonout dispose`, e); }
    busy = null;
    release();
    done();
  }
}
