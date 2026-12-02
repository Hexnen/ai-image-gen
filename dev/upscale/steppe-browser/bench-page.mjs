// Steppe in the browser: the page side of the benchmark (loaded by run-bench.mjs into a blank page, or by test.html).
// ONNX Runtime Web (the copy bundled in the vendored transformers.js 4.3.2, WebGPU EP) runs the segment chains made by
// export_onnx.py: VAE encoder -> Steppe 1-step (x1 or x2 passes) -> VAE decoder, one fixed-size tile at a time. Tensors
// stay on the GPU between segments (preferredOutputLocation "gpu-buffer"); only the tile in and the tile out cross.
// Noise = torch.randn(seed) re-made in JS (torch-randn.mjs), so the same seed gives ComfyUI's noise.
import { torchRandn } from "./torch-randn.mjs";

const VENDOR = "/vendor/transformers/";
const ONNX_DIR = "/dev/upscale/steppe-browser/models/";
let T = null, Session = null;
const sessions = new Map();   // manifest name -> [{seg, s}]
const manifests = new Map();

const now = () => performance.now();

async function lib() {
  if (T) return T;
  T = await import(VENDOR + "transformers.min.js");
  T.env.backends.onnx.wasm.wasmPaths = VENDOR;
  T.env.allowRemoteModels = false;
  return T;
}

/** ORT's InferenceSession class: transformers.js does not export it, so it is taken from a session it made. */
async function sessionClass(bytes, file) {
  if (Session) return Session;
  const env = T.env;
  const prev = { allowLocalModels: env.allowLocalModels, localModelPath: env.localModelPath, useBrowserCache: env.useBrowserCache, fetch: env.fetch };
  env.localModelPath = location.origin + "/";
  env.allowLocalModels = true;
  env.useBrowserCache = false;
  env.fetch = (url, o) => (String(url).endsWith("/" + file) ? Promise.resolve(new Response(bytes)) : prev.fetch(url, o));
  try {
    const m = await T.AutoModel.from_pretrained("boot", { config: { model_type: "custom" }, subfolder: "", model_file_name: file.replace(/\.onnx$/, ""),
      dtype: "fp32", device: "webgpu", local_files_only: true });
    const s = m.sessions?.model ?? Object.values(m.sessions ?? {})[0];
    Session = s.constructor;
    await m.dispose?.();
  } finally { Object.assign(env, prev); }
  return Session;
}

export async function limits() {
  const a = await navigator.gpu?.requestAdapter({ powerPreference: "high-performance" });
  if (!a) return { webgpu: false };
  const info = a.info ?? (await a.requestAdapterInfo?.()) ?? {};
  const L = a.limits;
  return {
    webgpu: true, vendor: info.vendor, architecture: info.architecture, device: info.device, description: info.description,
    f16: a.features.has("shader-f16"), maxBufferSize: L.maxBufferSize, maxStorageBufferBindingSize: L.maxStorageBufferBindingSize,
    maxStorageBuffersPerShaderStage: L.maxStorageBuffersPerShaderStage, maxComputeWorkgroupStorageSize: L.maxComputeWorkgroupStorageSize,
    maxComputeInvocationsPerWorkgroup: L.maxComputeInvocationsPerWorkgroup, ua: navigator.userAgent
  };
}

/** Download every segment of the named manifests and make their sessions. Returns timings. */
export async function load(names, { opt = "all" } = {}) {
  await lib();
  const out = { fetchMs: 0, createMs: 0, bytes: 0, perSeg: [] };
  for (const name of names) {
    if (sessions.has(name)) continue;
    const man = await (await fetch(ONNX_DIR + name + ".json", { cache: "no-store" })).json();
    manifests.set(name, man);
    const list = [];
    for (const seg of man.segments) {
      let t = now();
      const bytes = new Uint8Array(await (await fetch(ONNX_DIR + seg.file, { cache: "no-store" })).arrayBuffer());
      const f = now() - t;
      out.fetchMs += f;
      out.bytes += bytes.byteLength;
      const S = await sessionClass(bytes, seg.file);
      t = now();
      const s = await S.create(bytes, { executionProviders: ["webgpu"], graphOptimizationLevel: opt, preferredOutputLocation: "gpu-buffer" });
      const c = now() - t;
      out.createMs += c;
      out.perSeg.push({ file: seg.file, fetchMs: Math.round(f), createMs: Math.round(c) });
      list.push({ seg, s });
    }
    sessions.set(name, list);
  }
  out.fetchMs = Math.round(out.fetchMs);
  out.createMs = Math.round(out.createMs);
  return out;
}

export async function release() {
  for (const list of sessions.values()) for (const { s } of list) await s.release?.();
  sessions.clear();
  manifests.clear();
}

/** Run one chain. feeds: {name: ort.Tensor}. Tensors made inside are disposed after their last use. */
async function chain(name, feeds, times) {
  const list = sessions.get(name);
  if (!list) throw new Error("not loaded: " + name);
  const vals = { ...feeds };
  const own = new Set();
  const lastUse = {};
  list.forEach(({ seg }, i) => seg.inputs.forEach((k) => { lastUse[k] = i; }));
  const man = manifests.get(name);
  for (const [i, { seg, s }] of list.entries()) {
    const t = now();
    const f = {};
    const names = s.inputNames ?? seg.inputs;
    for (const k of seg.inputs) if (names.includes(k)) f[k] = vals[k];
    const r = await s.run(f);
    for (const k of seg.outputs) { vals[k] = r[k]; own.add(k); }
    for (const k of seg.inputs) if (own.has(k) && lastUse[k] === i && k !== man.output) { vals[k].dispose?.(); delete vals[k]; own.delete(k); }
    if (times) times.push({ seg: seg.file, ms: 0, t0: t });
  }
  return vals[man.output];
}

/** Steppe's Swin shift mask (flux_transformer.shifted_window_mask, window 8, shift 4) as a bool tensor [windows, 64, 64]. */
export function shiftMask(H, W, ws = 8, shift = 4) {
  const lab = (v, n) => (v < n - ws ? 0 : v < n - shift ? 1 : 2);
  const rows = H / ws, cols = W / ws, t = ws * ws;
  const out = new Uint8Array(rows * cols * t * t);
  const l = new Uint8Array(t);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    for (let i = 0; i < ws; i++) for (let j = 0; j < ws; j++) l[i * ws + j] = lab(r * ws + i, H) * 3 + lab(c * ws + j, W);
    const base = (r * cols + c) * t * t;
    for (let a = 0; a < t; a++) for (let b = 0; b < t; b++) out[base + a * t + b] = l[a] === l[b] ? 1 : 0;
  }
  return out;
}
const needsMask = (man) => man.segments.some((s) => s.inputs.includes("mask"));

/** Read a GPU tensor back as Float32Array (float16 converted). */
async function toF32(t) {
  const d = await t.getData();
  if (d instanceof Float32Array) return d;
  if (typeof Float16Array !== "undefined" && d instanceof Float16Array) return Float32Array.from(d);
  if (d instanceof Uint16Array) { const o = new Float32Array(d.length); for (let i = 0; i < d.length; i++) o[i] = h2f(d[i]); return o; }
  return Float32Array.from(d);
}
function h2f(h) {
  const s = h & 0x8000 ? -1 : 1, e = (h >> 10) & 31, m = h & 1023;
  if (e === 0) return s * m * 2 ** -24;
  if (e === 31) return m ? NaN : s * Infinity;
  return s * (1 + m / 1024) * 2 ** (e - 15);
}

const imgCache = new Map();
async function bitmap(url) {
  if (!imgCache.has(url)) imgCache.set(url, await createImageBitmap(await (await fetch(url)).blob()));
  return imgCache.get(url);
}

/** RGB float planes [3, S, S] 0..1 of rect (x, y, w, h) of the picture, padded to S x S by repeating the last row / column. */
function tileInput(bmp, rect, S) {
  const c = new OffscreenCanvas(S, S);
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(bmp, rect.x, rect.y, rect.w, rect.h, 0, 0, rect.w, rect.h);
  const px = g.getImageData(0, 0, S, S).data;
  const out = new Float32Array(3 * S * S);
  for (let y = 0; y < S; y++) {
    const sy = Math.min(y, rect.h - 1);
    for (let x = 0; x < S; x++) {
      const sx = Math.min(x, rect.w - 1), p = (sy * S + sx) * 4, q = y * S + x;
      out[q] = px[p] / 255; out[S * S + q] = px[p + 1] / 255; out[2 * S * S + q] = px[p + 2] / 255;
    }
  }
  return out;
}

async function planesToPng(d, W, H) {
  const c = new OffscreenCanvas(W, H);
  const g = c.getContext("2d");
  const im = g.createImageData(W, H);
  const n = W * H;
  for (let i = 0; i < n; i++) {
    im.data[4 * i] = Math.round(Math.min(1, Math.max(0, d[i])) * 255);
    im.data[4 * i + 1] = Math.round(Math.min(1, Math.max(0, d[n + i])) * 255);
    im.data[4 * i + 2] = Math.round(Math.min(1, Math.max(0, d[2 * n + i])) * 255);
    im.data[4 * i + 3] = 255;
  }
  g.putImageData(im, 0, 0);
  return c.convertToBlob({ type: "image/png" });
}

/**
 * One tile end to end. cfg: {enc, steppe: [names per pass], dec, S, url, rect, seed, hff, save}
 * Returns stage timings (ms, measured with a GPU read-back fence only at the end; stages are timed by awaiting run()).
 */
export async function tile(cfg) {
  const t = { start: now() };
  const T_ = T;
  const bmp = await bitmap(cfg.url);
  const input = new T_.Tensor("float32", tileInput(bmp, cfg.rect, cfg.S), [1, 3, cfg.S, cfg.S]);
  t.prep = now();
  let lat = await chain(cfg.enc, { image: input });
  t.enc = now();
  for (const [i, name] of cfg.steppe.entries()) {
    const man = manifests.get(name);
    const H = 2 * lat.dims[2], W = 2 * lat.dims[3];
    const noise = new T_.Tensor("float32", torchRandn(cfg.seed, 32 * H * W), [1, 32, H, W]);
    const hff = new T_.Tensor("float32", new Float32Array([cfg.hff]), [1]);
    const feeds = { source: lat, noise, hff };
    if (needsMask(man)) feeds.mask = new T_.Tensor("bool", shiftMask(H, W), [(H / 8) * (W / 8), 64, 64]);
    const nl = await chain(name, feeds);
    lat.dispose?.();
    lat = nl;
    t["steppe" + i] = now();
  }
  if (cfg.saveLatent) {
    const ld = await toF32(lat);
    await fetch("/save/" + cfg.saveLatent, { method: "POST", body: ld.buffer });
  }
  const img = await chain(cfg.dec, { latent: lat });
  lat.dispose?.();
  const d = await toF32(img);
  t.dec = now();
  const [, , H, W] = img.dims;
  img.dispose?.();
  if (cfg.save) {
    const blob = await planesToPng(d, W, H);
    await fetch("/save/" + cfg.save, { method: "POST", body: blob });
  }
  t.save = now();
  const r = { W, H, prepMs: t.prep - t.start, encMs: t.enc - t.prep, decMs: t.dec - (t["steppe" + (cfg.steppe.length - 1)] ?? t.enc), saveMs: t.save - t.dec, totalMs: t.save - t.start };
  cfg.steppe.forEach((_, i) => { r["steppe" + i + "Ms"] = t["steppe" + i] - (i ? t["steppe" + (i - 1)] : t.enc); });
  for (const k of Object.keys(r)) if (typeof r[k] === "number") r[k] = Math.round(r[k]);
  let nan = 0;
  for (let i = 0; i < d.length; i += 97) if (!Number.isFinite(d[i])) nan++;
  r.nanSamples = nan;
  return r;
}

/** Time one chain alone on random input (memory probing). */
export async function probeChain(name, iters = 2) {
  const man = manifests.get(name);
  const ms = [];
  for (let k = 0; k < iters; k++) {
    const feeds = {};
    const t0 = now();
    if (name.startsWith("steppe")) {
      const s = man.segments[0].outShapes.t0;
      const H = s[1], h = H / 2;
      feeds.source = new T.Tensor("float32", torchRandn(1, 32 * h * h), [1, 32, h, h]);
      feeds.noise = new T.Tensor("float32", torchRandn(2, 32 * H * H), [1, 32, H, H]);
      feeds.hff = new T.Tensor("float32", new Float32Array([0.9]), [1]);
    } else if (name.startsWith("enc")) {
      const S = Number(name.match(/enc(\d+)/)[1]);
      feeds.image = new T.Tensor("float32", new Float32Array(3 * S * S).fill(0.5), [1, 3, S, S]);
    } else {
      const L = Number(name.match(/dec(\d+)/)[1]);
      feeds.latent = new T.Tensor("float32", torchRandn(3, 32 * L * L), [1, 32, L, L]);
    }
    const o = await chain(name, feeds);
    const d = await toF32(o);
    o.dispose?.();
    ms.push(Math.round(now() - t0));
    let bad = 0;
    for (let i = 0; i < d.length; i += 101) if (!Number.isFinite(d[i])) bad++;
    if (bad) return { ms, bad };
  }
  return { ms };
}
