// The local depth engine's maths (moved out of engine.mjs, 2026-12-03, owner: "Sprawdź też inne modele pod tym kątem" after
// the ToonOut fix): the transformers.js pipelines (depth-estimation, DA3's bare ONNX model, the figure mask) of ONE realm,
// their runs, and the depth map's post-processing + encoding. No Foundry, no DOM: it runs in the depth model worker
// (ml/model-worker.mjs, engine "depth"), or on the page when the browser has no Worker (engine.mjs).
//
// Measured on lane 20 before the move (dev-shared/harness/suites/aig-model-perf.mjs, 3 portraits 1882x3344, DA2 Large fp16):
// 11.3 s of main-thread long tasks in a 16.7 s run (single tasks up to 2.3 s: session creation 4.5 s cold, the pipeline's
// pre / post-processing of the full-size picture, the map's post-processing ~1.9 s and its 16-bit PNG ~0.5 s each), the
// renderer at 5.1 GB, and the model kept for the page's life (renderer +0.45 GB, GPU process +1.9 GB, VRAM +1.7 GB 150 s later).
import { HF_HOST } from "./plan.mjs";
import { served } from "./runtime.mjs";
import { da3Input, da3Output, snapDa3Size } from "./da3.mjs";
import { postProcess, luminance, encodeDepthPng16, encodeDepthRG16, encodeGray8 } from "./post.mjs";
import { gpuPacer } from "../gpu-hold.mjs";
import { planDepthTiles, cropRgba, tileBlend } from "./tiles.mjs";
import { paceDevice } from "../ml/gpu-queue.mjs";

const pipes = new Map();
// bughunt r4: loads in flight (key -> Promise<pipe>): two runs starting at once share one load instead of building two
// sessions (the second one replaced the first in `pipes`, which was then never disposed)
const loading = new Map();
// bughunt r4: runs using a pipe now (key -> count): dropPipe leaves a pipe another run is still inferring with
const users = new Map();
export const hold = (k) => users.set(k, (users.get(k) ?? 0) + 1);
export const unhold = (k) => { const n = (users.get(k) ?? 1) - 1; if (n > 0) users.set(k, n); else users.delete(k); };
const baseSize = new WeakMap();   // image processor -> its size before any resolution change

/** The pipe key of a step: `${task}|${repo}|${device}|${dtype}`. */
export const pipeKey = (task, s) => `${task}|${s.repo}|${s.device}|${s.dtype}`;
/** Is this pipe loaded in this realm? */
export const pipeLoaded = (k) => pipes.has(k);

/**
 * Load (or reuse) a pipeline in this realm. `source()` -> {revision, files: Map(name -> Uint8Array)}: the checked files,
 * asked for only when a load is needed. @returns {{pipe, ms:number, reused:boolean}}
 */
export async function getPipe(T, task, s, source) {
  const k = pipeKey(task, s);
  if (pipes.has(k)) return { pipe: pipes.get(k), ms: 0, reused: true };
  if (loading.has(k)) return { pipe: await loading.get(k), ms: 0, reused: true };
  const t0 = performance.now();
  const p = loadPipe(T, task, s, source, k);
  loading.set(k, p);
  try {
    const pipe = await p;
    return { pipe, ms: performance.now() - t0, reused: false };
  } finally { loading.delete(k); }
}

async function loadPipe(T, task, s, source, k) {
  const { revision, files } = await source();
  // live 2026-12-01: transformers.js 4.3.2 asks some files (config.json of a pipeline) at resolve/main although `revision`
  // is passed; both URLs serve the same checked bytes of the pinned commit (only in this realm, never fetched)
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
    pipes.set(k, pipe);
    return pipe;
  } finally {
    for (const u of urls) served.delete(u);   // the session holds what it needs; the realm drops the bytes
  }
}

/** Free one pipe unless a run still uses it (the last user drops it). */
export async function dropPipe(task, s) {
  const k = pipeKey(task, s);
  if (users.get(k) > 0) return;
  const p = pipes.get(k);
  pipes.delete(k);
  try { await p?.dispose?.(); } catch { /* ignore */ }
}

/** Free the GPU / WASM memory of every pipe of this realm. */
export async function releasePipes() {
  for (const p of pipes.values()) { try { await p.dispose?.(); } catch { /* ignore */ } }
  pipes.clear();
}

/** ORT's current WebGPU device of this realm, paced (ml/gpu-queue.mjs: one command buffer queued at a time). */
async function paceOrt(T) {
  try { paceDevice(await T.env?.backends?.onnx?.webgpu?.device); } catch { /* no device handle in this runtime */ }
}

/** RGB RawImage from RGBA bytes. */
function rawImage(T, rgba, w, h) {
  const rgb = new Uint8ClampedArray(w * h * 3);
  for (let i = 0, j = 0; i < w * h; i++, j += 4) { rgb[i * 3] = rgba[j]; rgb[i * 3 + 1] = rgba[j + 1]; rgb[i * 3 + 2] = rgba[j + 2]; }
  return new T.RawImage(rgb, w, h, 3);
}

/**
 * One depth step on a picture: the depth-estimation pipeline (or DA3's model) -> disparity at the picture's size.
 * @returns {Promise<{D: Float32Array, loadMs: number, inferMs: number, reused: boolean}>}
 */
export async function depthStep(T, s, img, source) {
  if (s.task === "da3") {
    const { pipe: model, ms, reused } = await getPipe(T, "da3", s, source);
    const S = snapDa3Size(s.resolution);
    const session = model.sessions?.model ?? Object.values(model.sessions ?? {})[0];
    const inName = session?.inputNames?.[0] ?? "pixel_values";
    const outName = session?.outputNames?.[0];
    const input = new T.Tensor("float16", da3Input(img.rgba, img.w, img.h, S), [1, 3, S, S]);
    await paceOrt(T);
    const t0 = performance.now();
    const out = await model({ [inName]: input });
    const inferMs = performance.now() - t0;
    const o = (outName && out[outName]) ?? Object.values(out)[0];
    return { D: da3Output(o.data, o.dims, img.w, img.h, { output: s.output }), loadMs: ms, inferMs, reused };
  }
  const { pipe, ms, reused } = await getPipe(T, "depth-estimation", s, source);
  const ip = pipe.processor?.image_processor;
  // bugfix: a reused pipeline keeps the size of its last run; 518 = the processor's own size, restored from the first one seen
  if (ip) {
    if (!baseSize.has(ip)) baseSize.set(ip, ip.size && typeof ip.size === "object" ? { ...ip.size } : ip.size);
    if (s.resolution && s.resolution !== 518) ip.size = { height: s.resolution, width: s.resolution };
    else { const b = baseSize.get(ip); ip.size = b && typeof b === "object" ? { ...b } : b; }
  }
  await paceOrt(T);
  const t0 = performance.now();
  const out = await pipe(rawImage(T, img.rgba, img.w, img.h));
  const inferMs = performance.now() - t0;
  const pd = out.predicted_depth;
  const [h, w] = pd.dims.slice(-2);
  if (w !== img.w || h !== img.h) throw new Error(`depth size ${w}×${h} ≠ image ${img.w}×${img.h}`);
  return { D: Float32Array.from(pd.data), loadMs: ms, inferMs, reused };
}

/**
 * 2026-12-04 (api.depth v3): one depth step in TILES (tiles.mjs): the whole picture first (the global map), then every tile
 * of the plan, each fitted to the global map and blended in. A picture too small for tiles is one plain step.
 * `progress({tile, tiles})` after each tile; `aborted()` is checked between tiles (AbortError).
 * @returns {Promise<{D: Float32Array, loadMs: number, inferMs: number, reused: boolean, tiles: object|null}>}
 */
export async function depthTiles(T, s, img, source, { progress = null, aborted = null, pace = null } = {}) {
  const res = s.task === "da3" ? snapDa3Size(s.resolution) : (s.resolution || 518);
  const plan = planDepthTiles(img.w, img.h, res);
  const g = await depthStep(T, s, img, source);
  if (!plan) return { ...g, tiles: null };
  let inferMs = g.inferMs;
  const blend = tileBlend(g.D, img.w, img.h, plan.side * plan.overlap);
  progress?.({ tile: 0, tiles: plan.tiles.length });
  for (const [i, r] of plan.tiles.entries()) {
    if (aborted?.()) throw Object.assign(new Error("Cancelled."), { name: "AbortError", cancelled: true });
    await pace?.();   // a breath for Foundry's canvas between two model runs
    const t = await depthStep(T, s, { w: r.w, h: r.h, rgba: cropRgba(img.rgba, img.w, r) }, source);
    inferMs += t.inferMs;
    blend.add(t.D, r);
    progress?.({ tile: i + 1, tiles: plan.tiles.length });
  }
  const out = blend.result();
  return { D: out.D, loadMs: g.loadMs, inferMs, reused: g.reused, tiles: { n: plan.tiles.length, side: plan.side, nx: plan.nx, ny: plan.ny, fitted: out.used, kept: out.kept } };
}

/**
 * The figure mask (BiRefNet lite through the background-removal pipeline); the pipe is freed after each run (BiRefNet at
 * a fixed 1024² is the big one: the next depth run gets the memory). Throws on failure (the caller goes on without it).
 * @returns {Promise<{A: Float32Array, loadMs: number, inferMs: number}>}
 */
export async function maskStep(T, step, img, source) {
  const k = pipeKey("background-removal", step);
  let held = true;
  hold(k);
  const release = async () => { if (held) { held = false; unhold(k); } await dropPipe("background-removal", step); };
  try {
    const { pipe, ms } = await getPipe(T, "background-removal", step, source);
    await paceOrt(T);
    const t0 = performance.now();
    const out = await pipe(rawImage(T, img.rgba, img.w, img.h));
    const inferMs = performance.now() - t0;
    await release();
    const res = Array.isArray(out) ? out[0] : out;
    if (!res || res.width !== img.w || res.height !== img.h || res.channels !== 4) throw new Error(`unexpected mask output ${res?.width}×${res?.height}×${res?.channels}`);
    const A = new Float32Array(img.w * img.h);
    for (let i = 0; i < A.length; i++) A[i] = res.data[i * 4 + 3] / 255;
    return { A, loadMs: ms, inferMs };
  } finally { await release(); }
}

/**
 * The depth map's post-processing and its file bytes (run.mjs; the guide's luminance is taken from `rgba` when guided).
 * @param {{D: Float32Array, w, h, mask?: Float32Array|null, rgba?: Uint8ClampedArray|null, post: object, modelSize: number, fmt: "png16"|"png-rg16", maskChannel?: boolean}} a
 * @returns {Promise<{flat: boolean, depth?: Float32Array, steps?: object, bytes?: Uint8Array, maskBytes?: Uint8Array|null, postMs: number, encodeMs: number}>}
 */
export async function postAndEncode({ D, w, h, mask = null, rgba = null, post, modelSize, fmt, maskChannel = false }) {
  let t0 = performance.now();
  const guide = post.guided && rgba ? luminance(rgba, w, h) : null;
  const p = postProcess(D, { w, h, mask, guide, post, modelSize, now: () => performance.now() });
  const postMs = performance.now() - t0;
  if (p.flat) return { flat: true, why: p.why ?? "uniform", steps: p.steps, postMs, encodeMs: 0 };
  t0 = performance.now();
  const bytes = fmt === "png-rg16" ? await encodeDepthRG16(p.depth, maskChannel ? mask : null, w, h) : await encodeDepthPng16(p.depth, w, h);
  const maskBytes = mask && maskChannel && fmt === "png16" ? await encodeGray8(mask, w, h) : null;
  return { flat: false, depth: p.depth, steps: p.steps, bytes, maskBytes, postMs, encodeMs: performance.now() - t0 };
}

// ---- the model worker's side (ml/model-worker.mjs, engine "depth") ----
/** The model files the worker was given, as a load source (consumed: the session keeps what it needs). */
const sourceOf = (ctx, key) => async () => {
  const m = ctx.models.get(key);
  if (!m?.files) throw Object.assign(new Error("depth worker: model files not here"), { code: "noModel" });
  const files = m.files;
  m.files = null;
  return { revision: m.data?.revision, files };
};
/** Keys the worker can run now: its model while the files or a session of it are here. */
export const loaded = (ctx) => [...ctx.models].filter(([, m]) => m.files || (m.data?.pipe && pipeLoaded(m.data.pipe))).map(([k]) => k);
/** A new model replaces the last one: its sessions go first. */
export const forget = () => releasePipes();
/**
 * tasks: "depth" {step, key, img: {w, h}, rgba} -> {D, loadMs, inferMs, reused} | "depthTiles" (the same, in tiles: + tiles) | "mask" {step, key, img: {w, h}, rgba} ->
 *        {A, loadMs, inferMs} | "post" (postAndEncode's arguments) -> its result. Buffers handed back, not copied (never
 *        `rgba`: the worker may keep it for the next step, ml/pieces.mjs).
 */
export async function work(ctx, task, a, io = null) {
  if (task === "post") {
    const r = await postAndEncode(a);
    return { value: r, transfer: [r.depth?.buffer, r.bytes?.buffer, r.maskBytes?.buffer].filter(Boolean) };
  }
  if (!ctx.T) throw Object.assign(new Error("depth worker: no runtime"), { code: "noModel" });
  const pace = gpuPacer();
  const m = ctx.models.get(a.key);
  if (m?.data) m.data.pipe = pipeKey(task === "mask" ? "background-removal" : a.step.task === "da3" ? "da3" : "depth-estimation", a.step);
  const img = { ...a.img, rgba: a.rgba };
  try {
    if (task === "depth") { const r = await depthStep(ctx.T, a.step, img, sourceOf(ctx, a.key)); return { value: r, transfer: [r.D.buffer] }; }
    if (task === "depthTiles") {
      const r = await depthTiles(ctx.T, a.step, img, sourceOf(ctx, a.key), { progress: io?.progress, aborted: io?.aborted, pace: gpuPacer() });
      return { value: r, transfer: [r.D.buffer] };
    }
    if (task === "mask") { const r = await maskStep(ctx.T, a.step, img, sourceOf(ctx, a.key)); return { value: r, transfer: [r.A.buffer] }; }
  } finally { await pace(); }   // a breath for Foundry's canvas between two model runs of a batch
  throw new Error(`depth worker: unknown task ${task}`);
}
