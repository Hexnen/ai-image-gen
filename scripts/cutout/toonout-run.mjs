// ToonOut's segment chain on WebGPU (moved out of toonout.mjs, 2026-12-02): runs in the model worker (ml/model-worker.mjs,
// engine "toonout"; until 2026-12-03 its own toonout-worker.mjs), or on the page when this browser has no worker. No Foundry, no DOM.
//
// Why a worker (owner 2026-12-02: "robię toon out i wycinanie przycina mi komputer, foundry ... zresetowało mi foundry przez
// brak pamięci"): ONNX Runtime Web does its WASM work (graph parse + optimisation of each segment session, the weights
// copied into its heap, the outputs read back) on the thread that runs it. On the page that was ~30 s of main-thread
// tasks per cutout, single tasks up to 4.5 s, measured on lane 20 (dev-shared/harness/suites/aig-cutout-perf.mjs), and
// its WASM heap never shrinks again. In a worker Foundry keeps drawing, and the heap goes with the worker when it ends.
//
// Why a chain of segments, and device lifetime: see the header of toonout.mjs.
import { freePlan, toonoutManifest } from "./cutout-core.mjs";
import { gpuPacer } from "../gpu-hold.mjs";
import { deviceWatcher, deviceLost, gpuLostError } from "../ml/gpu-device.mjs";
import { gpuFeeds, cpuTensor, GPU_IO_TYPED as TYPED } from "../ml/gpu-io.mjs";
import { paceDevice } from "../ml/gpu-queue.mjs";

/** This realm's ORT device, watched for a real loss (ml/gpu-device.mjs). */
const gpu = deviceWatcher("toonout");
export const runDeviceDead = () => gpu.dead();
export { deviceLost };

/**
 * ORT options of every segment session. Outputs stay on the GPU and are read back by us (ml/gpu-io.mjs), inputs are
 * uploaded by us: 2026-12-03 (renderer ~6.5 GB per cutout, lane 20, dev-shared/harness/suites/aig-toonout-mem.mjs) CPU
 * tensors in and out went through ORT's WASM heap, which grew 874 -> 2890 MB over the last three segments (~1 GB in and
 * ~1 GB out each at 1024²) and never shrank again while the worker lived.
 */
export const SEGMENT_SESSION_OPTIONS = Object.freeze({ preferredOutputLocation: "gpu-buffer" });

/** One segment session from bytes in memory (the library's own fetch is answered from them). base = the folder URL of the model. */
async function segmentSession(T, base, dir, file, bytes) {
  const env = T.env;
  const prev = { allowLocalModels: env.allowLocalModels, allowRemoteModels: env.allowRemoteModels, localModelPath: env.localModelPath,
    useBrowserCache: env.useBrowserCache, fetch: env.fetch };
  env.localModelPath = base;
  env.allowLocalModels = true;
  env.useBrowserCache = false;
  env.fetch = (url, opts) => (String(url).split("?")[0].endsWith(`/${file}`)
    ? Promise.resolve(new Response(bytes, { headers: { "content-length": String(bytes.byteLength), "content-type": "application/octet-stream" } }))
    : prev.fetch(url, opts));
  try {
    const model = await T.AutoModel.from_pretrained(dir, {
      config: { model_type: "custom" }, subfolder: "", model_file_name: file.replace(/\.onnx$/, ""), dtype: "fp32",
      device: "webgpu", local_files_only: true, session_options: { ...SEGMENT_SESSION_OPTIONS }
    });
    const device = await gpu.watch(T);
    paceDevice(device);   // one command buffer queued at a time (ml/gpu-queue.mjs): Foundry's frame never waits behind a whole segment
    return { model, device };
  } finally {
    // other loads of the realm (depth models from Hugging Face) never look here
    Object.assign(env, prev);
  }
}

const destroyAll = (bufs) => { for (const b of bufs ?? []) { try { b.destroy(); } catch { /* its device is gone */ } } };

/** Release a segment session; its device may be destroyed by ONNX Runtime right inside dispose (planned). */
async function releaseSession(s) {
  if (!s) return;
  gpu.planned(s.device);
  await s.model?.dispose?.();
}

/**
 * The chain: input = ImageNet-normalised CHW Float32 of TOONOUT_RES². Each segment's session is made, run and released
 * before the next one; every tensor is dropped after the last segment that needs it; a breath for the rest of the
 * machine after every segment (gpu-hold.mjs gpuPacer).
 * @param {object} T  the library (depth/runtime.mjs)
 * @param {{man, files: Map, input: Float32Array, res: number, base: string, dir: string, onStep?: Function, aborted?: Function, pace?: object}} o
 * @returns {Promise<{A: Float32Array, inferMs: number, restMs: number, segments: number}>}
 */
export async function runToonoutChain(T, { man, files, input, res, base, dir, onStep, aborted = () => false, pace: paceOpts = {} }) {
  if (gpu.dead()) throw gpuLostError();
  const weights = files.get(man.weights.file);
  const W = (name) => {
    const [type, dims, off, nbytes] = man.weights.tensors[name];
    const Arr = TYPED[type];
    return new T.Tensor(type, new Arr(weights.buffer, weights.byteOffset + off, nbytes / Arr.BYTES_PER_ELEMENT), dims);
  };
  const steps = man.segments.length;
  const frees = freePlan(man);
  const vals = { [man.input]: new T.Tensor("float32", input, [1, 3, res, res]) };
  const t1 = performance.now();
  const pace = gpuPacer(paceOpts);
  let session = null, up = null;
  try {
    for (const [i, s] of man.segments.entries()) {
      if (aborted()) throw Object.assign(new Error("Cancelled."), { name: "AbortError" });
      if (gpu.dead()) throw gpuLostError();   // lost between segments (the watcher saw it)
      session = await segmentSession(T, base, dir, s.file, files.get(s.file));
      const feeds = {};
      for (const k of s.inputs) feeds[k] = vals[k];
      for (const k of s.weights ?? []) feeds[k] = W(k);
      // on the GPU by our own upload (never through ORT's WASM heap); the JS copy of an activation goes as soon as it is
      // up there when this is its last segment, so its bytes and this segment's outputs are not held together
      up = await gpuFeeds(T, session.device, feeds);   // paced: one GPU-process task per chunk (ml/gpu-io.mjs)
      const free = (k) => { vals[k]?.dispose?.(); delete vals[k]; };
      const last = frees.get(i) ?? [];
      for (const k of last) if (up.feeds[k] && up.feeds[k] !== feeds[k]) free(k);
      const out = await session.model(up.feeds);
      // a lost device can still hand back a (garbage) result; checked before the release that makes a destroy "planned"
      if (gpu.dead() || await gpu.isLost(session.device)) { gpu.kill(); throw gpuLostError(); }
      for (const k of s.outputs) vals[k] = await cpuTensor(T, session.device, out[k]);
      for (const [k, t] of Object.entries(out)) if (!s.outputs.includes(k)) t?.dispose?.();
      destroyAll(up.buffers);
      up = null;
      const done1 = session;
      session = null;
      await releaseSession(done1);
      for (const k of last) if (k in vals) free(k);   // the ones not uploaded (none on WebGPU), or produced and never read
      onStep?.(i + 1, steps);
      await pace();
    }
    const o = vals[man.output];
    return { A: Float32Array.from(o.data), inferMs: performance.now() - t1, restMs: pace.restedMs, segments: steps };
  } catch (e) {
    if (deviceLost(e)) { gpu.kill(); e.code = "gpuLost"; }
    else if (gpu.dead() && e?.name !== "AbortError") e.code ??= "gpuLost";   // the watcher saw the loss; ORT's own words vary
    throw e;
  } finally {
    destroyAll(up?.buffers);
    try { await releaseSession(session); } catch (e) { console.warn("moinens-ai-gen | toonout dispose", e); }
  }
}


// ---- the model worker's side (ml/model-worker.mjs, engine "toonout") ----
/** task "mask" {key, input, res, base, dir, pace} -> runToonoutChain's result (the mask handed back, not copied). */
export async function work(ctx, task, a, io) {
  if (task !== "mask") throw new Error(`toonout worker: unknown task ${task}`);
  const m = ctx.models.get(a.key);
  if (!ctx.T || !m) throw Object.assign(new Error("ToonOut worker: no runtime / model"), { code: "noModel" });
  m.man ??= m.data?.man ?? toonoutManifest(m.files);   // parsed here once per model (toonout.mjs feeds the bytes only)
  const r = await runToonoutChain(ctx.T, {
    man: m.man, files: m.files, input: a.input, res: a.res, base: a.base, dir: a.dir, pace: a.pace ?? {},
    aborted: io.aborted, onStep: (loaded, total) => io.progress({ loaded, total })
  });
  return { value: r, transfer: [r.A.buffer] };
}
