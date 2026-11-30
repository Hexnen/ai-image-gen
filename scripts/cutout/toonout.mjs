// Cutout, method "toonout": ToonOut (BiRefNet Swin-L, anime / comic fine-tune) in this browser on WebGPU through the
// vendored transformers.js / ONNX Runtime Web (the same library as the local depth, depth/engine.mjs). The model is
// served by the Foundry server from Data/ai-image-gen/_models/toonout/ (made by tools/export-toonout-onnx.py and cut
// by tools/split-onnx.py; nothing is fetched from the internet): toonout.segments.json, toonout.weights.bin (the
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
// Progress is ours, never the library's: the library reports loaded == total when the server sends no
// Content-Length (Foundry does not for these files), which read as "100%" from the start. The download is measured
// against the byte counts in the manifest, then the run counts finished segments.
import { MODULE_ID } from "../constants.mjs";
import { holdGpu } from "../gpu-hold.mjs";
import { loadLib, probeWebGPU, runtimeBroken } from "../depth/engine.mjs";
import { TOONOUT_DIR, TOONOUT_FILE, TOONOUT_RES, toonoutInput, segmentProblem, segmentBytes, freeAfter, realLoss } from "./cutout-core.mjs";

const route = (p) => foundry.utils.getRoute(p);
const fileUrl = (f) => route(`${TOONOUT_DIR}/${f}`);
/** URL of the model manifest on this server. */
export const toonoutUrl = () => fileUrl(TOONOUT_FILE);

/** Set when the WebGPU device of this page was really lost (not ORT's own destroy after a release): only a reload helps. */
let deviceDead = false;
export const toonoutNeedsReload = () => deviceDead;

/** The manifest, or null (never throws). */
async function manifest() {
  try {
    const r = await fetch(toonoutUrl(), { cache: "no-store" });
    if (!r.ok) return null;
    const man = await r.json();
    const bad = segmentProblem(man);
    if (bad) { console.warn(`${MODULE_ID} | toonout: ${TOONOUT_FILE}: ${bad}`); return null; }
    return man;
  } catch { return null; }
}

/** Is the model on the server? {ok, bytes} (never throws). */
export async function toonoutAvailable() {
  const man = await manifest();
  return man ? { ok: true, bytes: segmentBytes(man) } : { ok: false, bytes: 0 };
}

/** Can ToonOut run here? -> "" or a reason code: reload | noWebGPU | noModel. */
export async function toonoutProblem() {
  if (deviceDead) return "reload";
  const gpu = await probeWebGPU();
  if (!gpu.ok) return "noWebGPU";
  const m = await toonoutAvailable();
  return m.ok ? "" : "noModel";
}

/** Device loss / a dead GPU process (the owner's report: mapAsync "A valid external Instance reference no longer exists"). */
export const deviceLost = (e) => /external Instance reference|Device (is )?lost|device was lost|mapAsync|DXGI_ERROR_DEVICE|context lost|GPU process/i.test(String(e?.message ?? e));

/** Download one file and report its bytes as they arrive (the total comes from the manifest, not the response). */
async function download(url, onBytes, signal) {
  const r = await fetch(url, { signal });
  if (!r.ok) throw Object.assign(new Error(`${url}: HTTP ${r.status}`), { code: "noModel" });
  if (!r.body) { const b = await r.arrayBuffer(); onBytes(b.byteLength); return b; }
  const len = Number(r.headers.get("content-length")) || 0;
  const reader = r.body.getReader();
  let buf = new Uint8Array(len || 1 << 20), n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (n + value.length > buf.length) {          // no / wrong Content-Length: grow by doubling (not per chunk)
      const next = new Uint8Array(Math.max(buf.length * 2, n + value.length));
      next.set(buf.subarray(0, n));
      buf = next;
    }
    buf.set(value, n);
    n += value.length;
    onBytes(value.length);
  }
  return n === buf.length ? buf.buffer : buf.slice(0, n).buffer;
}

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
 * The figure mask of a picture at TOONOUT_RES² (Float32 0..1, row-major). One run at a time per page.
 * onStage("download" | "infer"), onProgress({loaded, total, unit: "bytes" | "steps"}).
 * Memory: the downloaded weights (~440 MB) live only during the run; each segment's session is released before the
 * next is made, and every tensor is dropped after the last segment that needs it.
 * @returns {Promise<{A:Float32Array, size:number, loadMs:number, inferMs:number, segments:number}>}
 */
export async function toonoutMask(img, { onProgress, onStage, signal } = {}) {
  if (deviceDead) throw gpuLostError();
  while (busy) await busy.catch(() => {});
  let done;
  busy = new Promise((r) => { done = r; });
  let session = null;
  const release = holdGpu();   // B4: the parallax pauses on purpose while the model runs, then comes back by itself
  try {
    const man = await manifest();
    if (!man) throw Object.assign(new Error("ToonOut model missing"), { code: "noModel" });
    const T = await loadLib();
    const t0 = performance.now();
    onStage?.("download");
    const total = segmentBytes(man);
    let got = 0;
    const tick = (n) => { got += n; onProgress?.({ loaded: Math.min(got, total), total, unit: "bytes" }); };
    tick(0);
    const weights = await download(fileUrl(man.weights.file), tick, signal);
    const graphs = [];
    for (const s of man.segments) graphs.push(await download(fileUrl(s.file), tick, signal));
    const loadMs = performance.now() - t0;

    const W = (name) => {
      const [type, dims, off, nbytes] = man.weights.tensors[name];
      const A = TYPED[type];
      return new T.Tensor(type, new A(weights, off, nbytes / A.BYTES_PER_ELEMENT), dims);
    };
    onStage?.("infer");
    const steps = man.segments.length;
    onProgress?.({ loaded: 0, total: steps, unit: "steps" });
    const vals = { [man.input]: new T.Tensor("float32", toonoutInput(pixelsOf(img, TOONOUT_RES, TOONOUT_RES)), [1, 3, TOONOUT_RES, TOONOUT_RES]) };
    const t1 = performance.now();
    for (const [i, s] of man.segments.entries()) {
      if (signal?.aborted) throw Object.assign(new Error("Cancelled."), { name: "AbortError" });
      if (deviceDead) throw gpuLostError();   // lost between segments (the watcher saw it)
      session = await segmentSession(T, s.file, graphs[i]);
      graphs[i] = null;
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
  } catch (e) {
    if (deviceLost(e)) { deviceDead = true; e.code = "gpuLost"; }
    else if (runtimeBroken(e)) { deviceDead = true; e.code = "runtimeBroken"; }
    else if (deviceDead && e?.name !== "AbortError") e.code ??= "gpuLost";   // the watcher saw the loss; ORT's own words vary
    throw e;
  } finally {
    try { await releaseSession(session); } catch (e) { console.warn(`${MODULE_ID} | toonout dispose`, e); }
    busy = null;
    release();
    done();
  }
}
