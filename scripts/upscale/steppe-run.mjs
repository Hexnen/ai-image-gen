// Steppe's sessions and tiles (moved out of steppe-web.mjs, 2026-12-03, owner: "opcja 1, i to samo dla wszystkich modeli"):
// runs in the model worker (ml/model-worker.mjs, engine "steppe"), or on the page when this browser has no Worker. No
// Foundry, no DOM.
//
// Why a worker: measured on lane 20 (dev-shared/harness/suites/aig-gpu-hitch.mjs --only steppe, whole-browser Chrome trace),
// the 1.1 s freeze when a Steppe run opens was NOT GPU work: one 1104 ms task on the PAGE's main thread (ONNX Runtime Web
// parsing and optimising the 34 segment sessions in its WASM, on the thread that calls it), plus 124-147 ms ones; the
// tiles themselves showed no long GPU-process task. ORT's WASM work cannot be cut into pieces from outside, so it goes
// where it cannot hold Foundry's frames: the worker (as ToonOut and depth since 2026-12-02/03). The maths is unchanged:
// the same sessions, options, feeds and order.
//
// Sessions: every segment of the three chains is one ORT session, made once per RUN (open .. close), all alive together,
// outputs kept on the GPU between segments (preferredOutputLocation "gpu-buffer"); only the tile in and the tile out cross
// the bus. close() releases every session; ORT then destroys its WebGPU device on purpose (see cutout/toonout.mjs header).
import {
  STEPPE_CHAINS, LATENT_CH, VAE_STEP, normalizeHff, shiftMask, torchRandn, rgbaToPlanes, planesToRgba, halfToFloat, freeAfter,
  chainProblem
} from "./steppe-core.mjs";
import { deviceWatcher, deviceLost, gpuLostError } from "../ml/gpu-device.mjs";
import { paceDevice } from "../ml/gpu-queue.mjs";

/** This realm's ORT device, watched for a real loss (ml/gpu-device.mjs; ORT's own destroy after close() is planned). */
const gpuDev = deviceWatcher("steppe");
/** Was this realm's WebGPU device really lost (not ORT's own destroy after close)? Only a new realm helps then. */
export const runDeviceDead = () => gpuDev.dead();
const abortError = () => Object.assign(new Error("Cancelled."), { name: "AbortError" });

/** The three chains' manifests from the model files (checked). -> {enc, steppe, dec} */
export function steppeManifests(files) {
  const json = (name) => {
    const b = files.get(`${name}.json`);
    if (!b) throw Object.assign(new Error(`${name}.json is not in assets.json`), { code: "badModel" });
    const man = JSON.parse(new TextDecoder().decode(b));
    const bad = chainProblem(man) || (man.segments.find((x) => !files.has(x.file))?.file ?? "");
    if (bad) throw Object.assign(new Error(`Steppe ${name}: ${bad}`), { code: "badModel" });
    return man;
  };
  return Object.fromEntries(Object.entries(STEPPE_CHAINS).map(([k, name]) => [k, json(name)]));
}

// ---- ONNX Runtime's InferenceSession class ----
// transformers.js does not export it; it is the constructor of a session the library made (one tiny segment, once per realm).
let SessionClass = null;
async function sessionClass(T, file, bytes) {
  if (SessionClass) return SessionClass;
  const env = T.env;
  const prev = { allowLocalModels: env.allowLocalModels, allowRemoteModels: env.allowRemoteModels, localModelPath: env.localModelPath, useBrowserCache: env.useBrowserCache, fetch: env.fetch };
  env.localModelPath = `${globalThis.location?.origin ?? ""}/`;
  env.allowLocalModels = true;
  env.allowRemoteModels = false;
  env.useBrowserCache = false;
  env.fetch = (url, o) => (String(url).split("?")[0].endsWith(`/${file}`)
    ? Promise.resolve(new Response(bytes, { headers: { "content-length": String(bytes.byteLength), "content-type": "application/octet-stream" } }))
    : prev.fetch(url, o));
  try {
    const m = await T.AutoModel.from_pretrained("moinens-ai-gen-steppe", {
      config: { model_type: "custom" }, subfolder: "", model_file_name: file.replace(/\.onnx$/, ""), dtype: "fp32", device: "webgpu", local_files_only: true
    });
    const s = m.sessions?.model ?? Object.values(m.sessions ?? {})[0];
    if (typeof s?.constructor?.create !== "function") throw Object.assign(new Error("ONNX Runtime session class not found"), { code: "runtime" });
    SessionClass = s.constructor;
    await m.dispose?.();
  } finally { Object.assign(env, prev); }
  return SessionClass;
}

/** A thrown error with the codes the page and the worker host act on (a real device loss ends the realm's device). */
export function steppeError(e) {
  if (e?.name === "AbortError") return e;
  if (deviceLost(e) || (gpuDev.dead() && !e?.code)) { gpuDev.kill(); e.code = "gpuLost"; }
  return e;
}

/**
 * Make every session of the three chains from the model files. onMade(made, total) after each one; aborted() is checked
 * between them. The sessions made so far are released on any error. -> runner {sessions, device}
 */
export async function openSessions(T, files, { onMade = null, aborted = () => false } = {}) {
  if (gpuDev.dead()) throw gpuLostError();
  const runner = { sessions: new Map(), device: null };
  try {
    const mans = steppeManifests(files);
    const smallest = Object.values(mans).flatMap((m) => m.segments).sort((a, b) => a.bytes - b.bytes)[0];
    const S = await sessionClass(T, smallest.file, files.get(smallest.file));
    const total = Object.values(mans).reduce((n, m) => n + m.segments.length, 0);
    let made = 0;
    for (const [k, man] of Object.entries(mans)) {
      const list = [];
      runner.sessions.set(k, { man, list });
      for (const seg of man.segments) {
        if (aborted()) throw abortError();
        const s = await S.create(files.get(seg.file), { executionProviders: ["webgpu"], graphOptimizationLevel: "all", preferredOutputLocation: "gpu-buffer" });
        list.push({ seg, s });
        onMade?.(++made, total);
      }
      runner.device ??= await gpuDev.watch(T);
    }
    paceDevice(runner.device, { inflight: 2 });   // at most two command buffers queued (ml/gpu-queue.mjs PACE_INFLIGHT)
    return runner;
  } catch (e) {
    await closeSessions(runner);
    throw steppeError(e);
  }
}

/** Release every session of a runner (idempotent); ORT then destroys its device (planned). */
export async function closeSessions(runner) {
  if (!runner || runner.closed) return;
  runner.closed = true;
  gpuDev.planned(runner.device);
  for (const c of runner.sessions.values()) for (const { s } of c.list) { try { await s.release?.(); } catch (e) { console.warn("moinens-ai-gen | steppe release", e); } }
  runner.sessions.clear();
}

/** Run one chain: feeds {name: Tensor}; tensors made inside are disposed after their last use. */
async function chain(c, feeds, aborted) {
  const vals = { ...feeds };
  const own = new Set();
  for (const [i, { seg, s }] of c.list.entries()) {
    if (aborted()) { for (const k of own) vals[k]?.dispose?.(); throw abortError(); }
    if (gpuDev.dead()) throw gpuLostError();
    const names = s.inputNames ?? seg.inputs;
    const f = {};
    for (const k of seg.inputs) if (names.includes(k)) f[k] = vals[k];
    const r = await s.run(f);
    for (const k of seg.outputs) { vals[k] = r[k]; own.add(k); }
    for (const k of freeAfter(c.man, i)) if (own.has(k)) { vals[k]?.dispose?.(); delete vals[k]; own.delete(k); }
  }
  return vals[c.man.output];
}

async function toF32(t) {
  const d = await t.getData();
  if (d instanceof Float32Array) return d;
  if (globalThis.Float16Array && d instanceof globalThis.Float16Array) return Float32Array.from(d);
  if (d instanceof Uint16Array) { const o = new Float32Array(d.length); for (let i = 0; i < d.length; i++) o[i] = halfToFloat(d[i]); return o; }
  return Float32Array.from(d);
}

/**
 * One model tile: RGBA bytes of a square S×S source tile (S = 128 / 256 / ..., a multiple of 64) -> RGBA bytes of
 * (S·2^passes)² px. Same seed in every pass (as the reference graph: both Steppe nodes share the seed).
 * @returns {Promise<{rgba: Uint8ClampedArray, w: number, h: number, ms: number}>}
 */
export async function runTile(T, runner, { rgba, size }, { passes = 1, hff, seed = 0, aborted = () => false } = {}) {
  const t0 = performance.now();
  const S = size;
  if (S % 64) throw new Error(`Steppe tile ${S} px is not a multiple of 64`);
  if (runner?.closed) throw new Error("Steppe run already closed");
  const sessions = runner.sessions;
  try {
    let lat = await chain(sessions.get("enc"), { image: new T.Tensor("float32", rgbaToPlanes(rgba, S, S), [1, 3, S, S]) }, aborted);
    let h = S / VAE_STEP;
    const st = sessions.get("steppe");
    const hffT = new T.Tensor("float32", new Float32Array([normalizeHff(hff)]), [1]);
    for (let i = 0; i < passes; i++) {
      const H = 2 * h;
      const noise = new T.Tensor("float32", torchRandn(seed, LATENT_CH * H * H), [1, LATENT_CH, H, H]);
      const mask = new T.Tensor("bool", shiftMask(H, H), [(H / 8) * (H / 8), 64, 64]);
      let next;
      try { next = await chain(st, { source: lat, noise, hff: hffT, mask }, aborted); }
      finally { lat.dispose?.(); }
      lat = next;
      h = H;
    }
    let img;
    try { img = await chain(sessions.get("dec"), { latent: lat }, aborted); }
    finally { lat.dispose?.(); }
    const [, , oh, ow] = img.dims;
    const d = await toF32(img);
    img.dispose?.();
    for (let i = 0; i < d.length; i += 4099) if (!Number.isFinite(d[i])) throw Object.assign(new Error("Steppe returned NaN (fp16 overflow?)"), { code: "nan" });
    return { rgba: planesToRgba(d, ow, oh), w: ow, h: oh, ms: performance.now() - t0 };
  } catch (e) { throw steppeError(e); }
}

// ---- the model worker's side (ml/model-worker.mjs, engine "steppe") ----
// One open run per worker (the page's model slot lets one run at a time); the model files stay in the worker for the next run
// until the worker ends (STEPPE_KEEP_MS after its last answer, or when another engine takes the slot).
let open = null;
/** A new model replaces the last one: the open run's sessions go first. */
export async function forget() { const r = open; open = null; await closeSessions(r); }
/**
 * tasks: "open" {key} -> {ms} (progress {loaded, total, unit: "steps"} per session) | "tile" {rgba, size, passes, hff, seed}
 * -> runTile's result (its RGBA handed back) | "close" -> true.
 */
export async function work(ctx, task, a, io) {
  if (task === "close") { await forget(); return { value: true }; }
  if (task === "open") {
    const m = ctx.models.get(a.key);
    if (!ctx.T || !m?.files) throw Object.assign(new Error("Steppe worker: no runtime / model"), { code: "noModel" });
    await forget();
    const t0 = performance.now();
    open = await openSessions(ctx.T, m.files, { aborted: io.aborted, onMade: (loaded, total) => io.progress({ loaded, total, unit: "steps" }) });
    return { value: { ms: performance.now() - t0 } };
  }
  if (task === "tile") {
    if (!open) throw new Error("Steppe worker: no open run");
    const r = await runTile(ctx.T, open, { rgba: a.rgba, size: a.size }, { passes: a.passes, hff: a.hff, seed: a.seed, aborted: io.aborted });
    return { value: r, transfer: [r.rgba.buffer] };
  }
  throw new Error(`steppe worker: unknown task ${task}`);
}
