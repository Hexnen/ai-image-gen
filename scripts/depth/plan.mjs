// W6-I: which model / device / precision a depth run uses (browser engine), and the Hugging Face files it needs.
// Pure (no Foundry, no DOM): tested in Node (dev/test-depth-post.mjs). Model ids and sizes come from depth-settings.mjs.
import { modelByKey, maskByKey } from "../depth-settings.mjs";

/** The only remote host the browser engine talks to (model files; the library and the ONNX runtime are vendored). */
export const HF_HOST = "https://huggingface.co/";

/** Repository that actually holds the ONNX files of a mask model (onnx-community/BiRefNet_lite redirects here). */
export const MASK_REPOS = Object.freeze({ "birefnet-lite": "onnx-community/BiRefNet_lite-ONNX" });
/** Mask sizes in MB per dtype (HF tree of BiRefNet_lite-ONNX, 2026-11-18: model.onnx 224.0, model_fp16.onnx 114.5). */
const MASK_SIZES = Object.freeze({ "birefnet-lite": { fp16: 114.5, fp32: 224 } });

/** Storage buffers per shader stage BiRefNet lite needs on WebGPU (measured 2026-11-18: ORT asked for 17). */
export const MASK_MIN_SB = 17;

/** ONNX file name of a dtype in an onnx-community repo (transformers.js naming). */
export const onnxFile = (dtype) => ({ fp32: "model.onnx", fp16: "model_fp16.onnx", q4f16: "model_q4f16.onnx", q8: "model_quantized.onnx" })[dtype] ?? "model.onnx";
/** URL of a model file: `file` = a model's own file at the repo root (DA3 export), else the onnx-community layout. */
export const fileUrl = (repo, dtype, file = null) => (file ? `${HF_HOST}${repo}/resolve/main/${file}` : `${HF_HOST}${repo}/resolve/main/onnx/${onnxFile(dtype)}`);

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
      const gpuOk = !!gpu?.ok && (gpu.maxStorageBuffers ?? 0) >= MASK_MIN_SB;
      if (!gpuOk) notes.push("maskUnsupported");
      else {
        const dtype = gpu.f16 ? "fp16" : "fp32";
        mask = { key: mm.key, repo, device: "webgpu", dtype, sizeMB: MASK_SIZES[mm.key][dtype], label: mm.label, licence: mm.licence };
      }
    }
  }
  return { primary, fallbacks, mask, notes, ...(swap ? { swap } : {}) };
}
