// ToonOut's segment chain on WebGPU (moved out of toonout.mjs, 2026-12-02): runs in the ToonOut worker
// (toonout-worker.mjs), or on the page when this browser has no worker. No Foundry, no DOM.
//
// Why a worker (owner 2026-12-02: "robię toon out i wycinanie przycina mi komputer, foundry ... zresetowało mi foundry przez
// brak pamięci"): ONNX Runtime Web does its WASM work (graph parse + optimisation of each segment session, the weights
// copied into its heap, the outputs read back) on the thread that runs it. On the page that was ~30 s of main-thread
// tasks per cutout, single tasks up to 4.5 s, measured on lane 20 (dev-shared/harness/suites/aig-cutout-perf.mjs), and
// its WASM heap never shrinks again. In a worker Foundry keeps drawing, and the heap goes with the worker when it ends.
//
// Why a chain of segments, and device lifetime: see the header of toonout.mjs.
import { freePlan, realLoss } from "./cutout-core.mjs";
import { gpuPacer } from "../gpu-hold.mjs";

const TYPED = { float32: Float32Array, float16: Uint16Array, int32: Int32Array, int64: BigInt64Array, uint8: Uint8Array, int8: Int8Array };

/** Set when this realm's WebGPU device was really lost (not ORT's own destroy after a release). */
let deviceDead = false;
export const runDeviceDead = () => deviceDead;

/** Device loss / a dead GPU process (the owner's report: mapAsync "A valid external Instance reference no longer exists"). */
export const deviceLost = (e) => /external Instance reference|Device (is )?lost|device was lost|mapAsync|DXGI_ERROR_DEVICE|context lost|GPU process/i.test(String(e?.message ?? e));
const gpuLostError = () => Object.assign(new Error("WebGPU device lost"), { code: "gpuLost" });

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
      device: "webgpu", local_files_only: true
    });
    const device = await watchDevice(T);
    return { model, device };
  } finally {
    // other loads of the realm (depth models from Hugging Face) never look here
    Object.assign(env, prev);
  }
}

const watched = new WeakSet();
/** Devices whose sessions we released ourselves: ONNX Runtime destroys such a device on purpose. */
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
      console.warn(`moinens-ai-gen | toonout: WebGPU device lost (${info?.reason ?? ""}): ${info?.message ?? ""}`);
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

/**
 * The chain: input = ImageNet-normalised CHW Float32 of TOONOUT_RES². Each segment's session is made, run and released
 * before the next one; every tensor is dropped after the last segment that needs it; a breath for the rest of the
 * machine after every segment (gpu-hold.mjs gpuPacer).
 * @param {object} T  the library (depth/runtime.mjs)
 * @param {{man, files: Map, input: Float32Array, res: number, base: string, dir: string, onStep?: Function, aborted?: Function, pace?: object}} o
 * @returns {Promise<{A: Float32Array, inferMs: number, restMs: number, segments: number}>}
 */
export async function runToonoutChain(T, { man, files, input, res, base, dir, onStep, aborted = () => false, pace: paceOpts = {} }) {
  if (deviceDead) throw gpuLostError();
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
  let session = null;
  try {
    for (const [i, s] of man.segments.entries()) {
      if (aborted()) throw Object.assign(new Error("Cancelled."), { name: "AbortError" });
      if (deviceDead) throw gpuLostError();   // lost between segments (the watcher saw it)
      session = await segmentSession(T, base, dir, s.file, files.get(s.file));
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
      for (const k of frees.get(i) ?? []) { vals[k]?.dispose?.(); delete vals[k]; }
      onStep?.(i + 1, steps);
      await pace();
    }
    const o = vals[man.output];
    return { A: Float32Array.from(o.data), inferMs: performance.now() - t1, restMs: pace.restedMs, segments: steps };
  } catch (e) {
    if (deviceLost(e)) { deviceDead = true; e.code = "gpuLost"; }
    else if (deviceDead && e?.name !== "AbortError") e.code ??= "gpuLost";   // the watcher saw the loss; ORT's own words vary
    throw e;
  } finally {
    try { await releaseSession(session); } catch (e) { console.warn("moinens-ai-gen | toonout dispose", e); }
  }
}

