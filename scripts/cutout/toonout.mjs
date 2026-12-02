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
// 2026-12-02 (owner: "robię toon out i wycinanie przycina mi komputer, foundry ... zresetowało mi foundry przez brak pamięci"):
// the chain (toonout-run.mjs) runs in the ToonOut worker (toonout-worker.mjs), off the page's main thread, with a breath
// for Foundry after every segment (gpu-hold.mjs gpuPacer); the CPU end of the cutout runs in the cutout worker (cutout-flow.mjs).
import { MODULE_ID } from "../constants.mjs";
import { holdGpu } from "../gpu-hold.mjs";
import { loadLib, probeWebGPU, runtimeBroken } from "../depth/engine.mjs";
import { RUNTIME_ASSET } from "../depth/plan.mjs";
import { workerClient } from "../img/worker-client.mjs";
import { TOONOUT_DIR, TOONOUT_FILE, TOONOUT_RES, toonoutInput, segmentProblem, pixelsOf } from "./cutout-core.mjs";
import { runToonoutChain, deviceLost } from "./toonout-run.mjs";
import { assets, withGpu, confirmDownload } from "../shared/assets/index.mjs";

const route = (p) => foundry.utils.getRoute(p);
/** URL of the model manifest on this server (the legacy place, shown in the settings). */
export const toonoutUrl = () => route(`${TOONOUT_DIR}/${TOONOUT_FILE}`);
/** The asset id of ToonOut in assets.json. */
export const TOONOUT_ASSET = "toonout";
const A = () => assets(MODULE_ID);
/** How long the model stays loaded after a run (a pipeline batch cuts out several portraits in a row): in the ToonOut worker, or in page memory without one. */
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
export async function loadToonoutModel({ onProgress, onStage, signal, noDownload = false, keepMs = TOONOUT_KEEP_MS } = {}) {
  const files = await A().load(TOONOUT_ASSET, {
    onProgress, signal, keepMs, allowSource: !noDownload && !!globalThis.game?.user?.isGM, confirmSource: confirmDownload,   // players / the tablet never download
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
export { deviceLost };

const gpuLostError = () => Object.assign(new Error("WebGPU device lost"), { code: "gpuLost" });

// 2026-12-02 (owner: the cutout chokes the PC and Foundry, Foundry reset itself out of memory): the chain runs in a worker
// (toonout-worker.mjs; why: toonout-run.mjs header). The worker keeps the runtime and the model's bytes (moved there, not
// copied: the page keeps no copy) and ends TOONOUT_KEEP_MS after its last cutout, taking them, ONNX Runtime's WASM heap
// and its GPU device along. A crashed worker fails that cutout; the next one starts a fresh worker. No Worker in this
// browser: the same chain on the page, as before.
const toonWorker = workerClient(new URL("./toonout-worker.mjs", import.meta.url), {
  name: "aiimg-toonout", guard: true, sticky: false, idleMs: TOONOUT_KEEP_MS,
  answer: (d) => (d.progress ? { progress: d.progress }
    : d.ok ? { ok: true, value: d.r } : { ok: false, error: Object.assign(new Error(d.error), { code: d.code ?? undefined, ...(d.name ? { name: d.name } : {}) }) }),
  onCrash: (ev) => { ev?.preventDefault?.(); return Object.assign(new Error(ev?.message || "ToonOut worker failed (out of memory?)"), { code: "workerCrash" }); }
});
/** The model folder as transformers.js sees it (its fetch is answered from memory; the URL only has to be valid). */
const modelBase = () => {
  const slash = TOONOUT_DIR.lastIndexOf("/");
  return { base: new URL(route(`${TOONOUT_DIR.slice(0, slash)}/`), globalThis.location?.origin).href, dir: TOONOUT_DIR.slice(slash + 1) };
};
const transfer = (files) => [...new Set([...files.values()].map((u) => u.buffer))];

/** Runtime + model into the worker when it has not got them yet. -> loadMs */
async function feedWorker({ onProgress, onStage, signal, noDownload }) {
  const t0 = performance.now();
  const [have, a] = await Promise.all([toonWorker.call({ op: "has" }), A().asset(TOONOUT_ASSET)]);
  if (!have.lib) {
    const lib = await A().load(RUNTIME_ASSET, { keepMs: 0 });
    await toonWorker.call({ op: "lib", files: Object.fromEntries(lib) });   // copied: ~27 MB, the page's own depth may use it
  }
  if (have.model !== a.version) {
    const { man, files } = await loadToonoutModel({ onProgress, onStage, signal, noDownload, keepMs: 0 });
    await toonWorker.call({ op: "model", key: a.version, man, files: Object.fromEntries(files) }, transfer(files));
  } else onProgress?.({ loaded: 1, total: 1, unit: "bytes" });
  return performance.now() - t0;
}

let busy = null;
/**
 * The figure mask of a picture at TOONOUT_RES² (Float32 0..1, row-major). One run at a time per page, and (Web Lock
 * "moinen-gpu") one heavy model run at a time per browser.
 * onStage("cache" | "wait" | "download" | "waitGpu" | "infer"), onProgress({loaded, total, unit: "bytes" | "steps"}).
 * Memory: the model's bytes (~455 MB) live in the ToonOut worker (or, without one, in page memory) TOONOUT_KEEP_MS after
 * the run; each segment's session is released before the next is made, every tensor is dropped after the last segment
 * that needs it.
 * @returns {Promise<{A:Float32Array, size:number, loadMs:number, inferMs:number, restMs:number, segments:number, worker:boolean}>}
 */
export async function toonoutMask(img, { onProgress, onStage, signal, noDownload = false } = {}) {
  if (deviceDead) throw gpuLostError();
  while (busy) await busy.catch(() => {});
  let done;
  busy = new Promise((r) => { done = r; });
  let release = () => {};
  const onAbort = () => toonWorker.call({ op: "abort" }).catch(() => {});
  try {
    const inWorker = !!toonWorker.worker();
    onProgress?.({ loaded: 0, total: 0, unit: "bytes" });
    let loadMs, T = null, model = null;
    if (inWorker) loadMs = await feedWorker({ onProgress, onStage, signal, noDownload });
    else {
      const t0 = performance.now();
      T = await loadLib();
      model = await loadToonoutModel({ onProgress, onStage, signal, noDownload });
      loadMs = performance.now() - t0;
    }
    return await withGpu(async () => {
      release = holdGpu();   // B4: the parallax pauses on purpose while the model runs, then comes back by itself
      onStage?.("infer");
      const input = toonoutInput(pixelsOf(img, TOONOUT_RES, TOONOUT_RES));
      const onStep = (loaded, total) => onProgress?.({ loaded, total, unit: "steps" });
      let r;
      if (inWorker) {
        signal?.addEventListener("abort", onAbort);
        r = await toonWorker.call({ op: "mask", input, res: TOONOUT_RES, ...modelBase() }, [input.buffer], { onProgress: (p) => onStep(p.loaded, p.total) });
      } else {
        r = await runToonoutChain(T, { man: model.man, files: model.files, input, res: TOONOUT_RES, ...modelBase(), onStep, aborted: () => !!signal?.aborted });
      }
      return { ...r, size: TOONOUT_RES, loadMs, worker: inWorker };
    }, { signal, onWait: () => onStage?.("waitGpu") });
  } catch (e) {
    if (e?.code === "gpuLost" || deviceLost(e)) { deviceDead = true; e.code = "gpuLost"; }
    else if (runtimeBroken(e)) { deviceDead = true; e.code = "runtimeBroken"; }
    if (["gpuLost", "runtimeBroken", "workerCrash"].includes(e?.code)) toonWorker.stop();   // its memory and device go now
    else if (e?.code === "hash" || e?.code === "size") e.code = "badModel";   // the source differs from assets.json
    throw e;
  } finally {
    signal?.removeEventListener?.("abort", onAbort);
    busy = null;
    release();
    done();
  }
}
