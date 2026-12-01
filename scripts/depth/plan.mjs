// W6-I: which model / device / precision a depth run uses (browser engine), and the Hugging Face files it needs.
// Pure (no Foundry, no DOM): tested in Node (dev/test-depth-post.mjs). Model ids and sizes come from depth-settings.mjs.
import { modelByKey, maskByKey, DEPTH_MODELS, MASK_MODELS } from "../depth-settings.mjs";

/** The only remote host the browser engine talks to (model files; the library and the ONNX runtime are vendored). */
export const HF_HOST = "https://huggingface.co/";

/** Repository that actually holds the ONNX files of a mask model (onnx-community/BiRefNet_lite redirects here). */
export const MASK_REPOS = Object.freeze({ "birefnet-lite": "onnx-community/BiRefNet_lite-ONNX" });
/** Mask sizes in MB per dtype (HF tree of BiRefNet_lite-ONNX, 2026-11-18: model.onnx 224.0, model_fp16.onnx 114.5). */
const MASK_SIZES = Object.freeze({ "birefnet-lite": { fp16: 114.5, fp32: 224 } });

/** Storage buffers per shader stage BiRefNet lite needs on WebGPU (measured 2026-11-18: ORT asked for 17). */
export const MASK_MIN_SB = 17;

/**
 * Owner D8 (2026-12-01): can this mask model run on this adapter? BiRefNet lite only with >= MASK_MIN_SB storage buffers
 * per shader stage on WebGPU (an RTX 3070 Ti has 16, it needs 17); `gpu` = probeWebGPU() (null = not probed yet = no).
 * Other mask models are not limited here (ToonOut as a depth mask is simply not built: "maskNotBuilt").
 */
export function maskRunnable(key, gpu) {
  if (key !== "birefnet-lite") return true;
  return !!gpu?.ok && (gpu.maxStorageBuffers ?? 0) >= MASK_MIN_SB;
}
/**
 * What the Depth tab offers (D8): the mask models this adapter can run, and whether the mask cards show at all (only when
 * one of them is a built mask). A saved choice of a hidden model stays stored as it is (the form then has no mask fields,
 * and depthFromForm keeps a field that is not in the form); at run time it falls back to no mask (planBrowserRun).
 * @returns {{masks: object[], ui: boolean, hidden: string[]}}
 */
export function maskChoices(gpu) {
  const masks = MASK_MODELS.filter((m) => maskRunnable(m.key, gpu));
  return { masks, ui: masks.some((m) => !!MASK_REPOS[m.key]), hidden: MASK_MODELS.filter((m) => !masks.includes(m)).map((m) => m.key) };
}

/** ONNX file name of a dtype in an onnx-community repo (transformers.js naming). */
export const onnxFile = (dtype) => ({ fp32: "model.onnx", fp16: "model_fp16.onnx", q4f16: "model_q4f16.onnx", q8: "model_quantized.onnx" })[dtype] ?? "model.onnx";
/** Path of a model file in its repo: `file` = a model's own file at the repo root (DA3 export), else the onnx-community layout. */
export const repoFile = (dtype, file = null) => file ?? `onnx/${onnxFile(dtype)}`;
/**
 * The OLD, unpinned URL of a model file (`resolve/main`). Since downloads-audit step 3 nothing is fetched from it: the files
 * come through moinen-assets at the commit pinned in assets.json. It only names the entries transformers.js left in its
 * own Cache Storage "transformers-cache" before (engine.mjs takes them over when their sha256 matches the pin).
 */
export const fileUrl = (repo, dtype, file = null) => `${HF_HOST}${repo}/resolve/main/${repoFile(dtype, file)}`;

/** moinen-assets: the asset id (assets.json) of a model key + precision, e.g. "da2-large-fp16". */
export const assetIdOf = (key, dtype) => `${key}-${dtype}`;
/** The vendored transformers.js + ONNX Runtime Web runtime (assets.json, kind "runtime"; downloads audit step 4). */
export const RUNTIME_ASSET = "transformers-runtime";
/** Model key of a Hugging Face repo (depth models and the mask), or null. */
export function keyOfRepo(repo) {
  const m = DEPTH_MODELS.find((x) => x.id === repo);
  if (m) return m.key;
  return Object.entries(MASK_REPOS).find(([, r]) => r === repo)?.[0] ?? null;
}
/** The asset id of a repo + precision (what isCached(repo, dtype) looks up), or null. */
export const assetIdOfRepo = (repo, dtype) => { const k = keyOfRepo(repo); return k ? assetIdOf(k, dtype) : null; };

/**
 * Plan of a browser run. Never swaps the chosen model silently: when it cannot run here and the fallback takes over,
 * `swap` = {from, to, reason} is set and the run asks the GM BEFORE any download (run.mjs); a model marked
 * `unavailable` in depth-settings never runs (error "modelUnavailable").
 * @param {object} depth  normalised cfg.depth
 * @param {{ok:boolean, f16?:boolean}} gpu  WebGPU probe
 * @returns {{error?:string, primary?:object, fallbacks:object[], mask:object|null, notes:string[], swap?:object}}
 *   a step = {key, repo, device:"webgpu"|"wasm", dtype, sizeMB, label, resolution, task, file?, output}
 */
export function planBrowserRun(depth, gpu) {
  const notes = [];
  const fallbacks = [];
  const m = modelByKey(depth.model);
  if (!m || m.engine !== "browser") return { error: "notBrowserModel", fallbacks, mask: null, notes };
  if (m.unavailable) return { error: "modelUnavailable", fallbacks, mask: null, notes };
  const step = (mm, device, dtype) => ({
    key: mm.key, repo: mm.id, device, dtype, sizeMB: mm.sizes[dtype] ?? null, label: mm.label,
    resolution: mm.resolutions.some((r) => r.px === depth.resolution) ? depth.resolution : mm.defaultResolution,
    // DA3: its own ONNX runner (engine.mjs runDa3) and file name; the others go through the depth-estimation pipeline
    task: mm.runtime === "onnxruntime-web" ? "da3" : "depth-estimation", file: mm.files?.[dtype] ?? null, output: mm.output
  });
  const small = modelByKey("da2-small");
  let primary, swap;
  if (gpu?.ok) {
    let dtype = depth.precision;
    if ((dtype === "fp16" || dtype === "q4f16") && !gpu.f16) {
      // DA3 exists only as fp16 / q4f16: without shader-f16 it cannot run (no silent swap, the GM is asked)
      if (!m.sizes.fp32) dtype = null;
      else { notes.push("noShaderF16"); dtype = "fp32"; }
    }
    if (dtype && !m.sizes[dtype]) dtype = m.defaultPrecision;
    if (dtype) {
      primary = step(m, "webgpu", dtype);
      if (depth.fallback && m.key !== "da2-small") fallbacks.push(step(small, "webgpu", gpu.f16 ? "fp16" : "fp32"));
      if (depth.fallback) fallbacks.push(step(small, "wasm", "fp32"));
    } else if (depth.fallback) {
      primary = step(small, "webgpu", "fp32");
      swap = { from: m.label, to: small.label, reason: "noShaderF16" };
      fallbacks.push(step(small, "wasm", "fp32"));
    } else {
      return { error: "needsShaderF16", fallbacks, mask: null, notes };
    }
  } else if (m.key === "da2-small") {
    primary = step(m, "wasm", "fp32");
  } else if (depth.fallback) {
    notes.push("noWebGPUSmall");
    primary = step(small, "wasm", "fp32");
    swap = { from: m.label, to: small.label, reason: "noWebGPU" };
  } else {
    return { error: "largeNeedsWebGPU", fallbacks, mask: null, notes };
  }
  let mask = null;
  if (depth.mask?.enabled) {
    const mm = maskByKey(depth.mask.model);
    const repo = MASK_REPOS[mm?.key];
    if (!repo) notes.push("maskNotBuilt");
    else {
      // Measured on lane 8 (2026-11-18, RTX 3070 Ti): BiRefNet_lite-ONNX takes a FIXED 1024² input; on WebGPU it needs 17
      // storage buffers per shader stage (the adapter allows 16), on WASM fp32 it dies with std::bad_alloc. Either failure
      // breaks the page's ONNX runtime until a reload, so the mask runs only on an adapter with enough buffers, else it is
      // skipped up front (no download, the depth map is made without it).
      if (!maskRunnable(mm.key, gpu)) notes.push("maskUnsupported");
      else {
        const dtype = gpu.f16 ? "fp16" : "fp32";
        mask = { key: mm.key, repo, device: "webgpu", dtype, sizeMB: MASK_SIZES[mm.key][dtype], label: mm.label, licence: mm.licence };
      }
    }
  }
  return { primary, fallbacks, mask, notes, ...(swap ? { swap } : {}) };
}
