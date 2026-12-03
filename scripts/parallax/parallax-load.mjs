// W6-L: loading for the parallax window (browser): the portrait as an ImageBitmap, depth maps in every format we meet:
// - the module's own `<name>_depth.png`: 16-bit grey (png16) or 8-bit RGB with 16 bit in R+G and the mask in B
//   (png-rg16), decoded by our own PNG reader (a canvas would cut 16 bit to 8); the `_depth.json` sidecar names the
//   encoding when it exists, otherwise parallax-core detects it;
// - plain 8-bit grey maps (Flare / reference maps, PNG / WebP / JPEG; white = near) through the browser's decoder.
// W6-T: decoding (and for sheet portraits also the conditioning) runs in a module worker (parallax-worker.mjs) with
// size limits checked from the file header first (parallax-core DEPTH_LIMITS); without a worker the same pipeline runs
// here. Fetch URLs get the depth index revision (`?v=<rev>`) and encoded path segments (depth-index `encodeDataPath`,
// when that helper exists).
import { isPng, prepareDepth, conditionDepth, withRev, DEPTH_LIMITS, tooLarge, imageSize, resolveCrop } from "./parallax-core.mjs";
import * as depthIndexModule from "../depth/depth-index.mjs";
import { workerClient } from "../img/worker-client.mjs";

/**
 * A path as documents and the FilePicker store it (`actor.img`: URL-encoded, `worlds/x/Bohater%20%C5%BC.webp`, maybe with
 * the route prefix or the page origin) -> the Data-path KEY `fetchUrl` expects (decoded once, depth-index
 * `normalizeImagePath`). data: / blob: and anything that gives no key stay as they are. Without this the raw `actor.img`
 * was encoded a second time (`%2520`) and the parallax window showed "HTTP 404" for every name with a space or a Polish
 * letter.
 */
export function imagePathKey(src) {
  const raw = String(src ?? "");
  let routePrefix = "";
  try { routePrefix = String(globalThis.foundry?.utils?.getRoute?.("/") ?? "").replace(/^\/+|\/+$/g, ""); } catch { /* no route */ }
  return depthIndexModule.normalizeImagePath?.(raw, { origin: globalThis.location?.origin ?? "", routePrefix }) || raw;
}

/** Data path KEY (decoded) / URL -> fetch URL (route prefix, encoded segments when depth-index offers `encodeDataPath`, `?v=rev`). */
export function fetchUrl(path, rev = null) {
  let p = String(path ?? "");
  if (!/^(https?:|data:|blob:)/i.test(p)) {
    p = p.replace(/^\/+/, "");
    const enc = depthIndexModule.encodeDataPath;
    if (typeof enc === "function") { try { p = enc(p) || p; } catch { /* keep the raw path */ } }
    p = foundry.utils.getRoute(p);
  }
  return withRev(p, rev);
}

async function fetchBytes(path, { rev = null, maxBytes = Infinity } = {}) {
  const res = await fetch(fetchUrl(path, rev));
  if (!res.ok) throw Object.assign(new Error(`${path}: HTTP ${res.status}`), { status: res.status });
  const len = Number(res.headers.get("content-length"));
  if (Number.isFinite(len) && len > maxBytes) {
    try { await res.body?.cancel(); } catch { /* gone */ }
    throw tooLarge(`${path}: ${Math.round(len / 1048576)} MB is over the limit of ${Math.round(maxBytes / 1048576)} MB.`);
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  if (bytes.length > maxBytes) throw tooLarge(`${path}: ${Math.round(bytes.length / 1048576)} MB is over the limit of ${Math.round(maxBytes / 1048576)} MB.`);
  return { bytes, type: res.headers.get("content-type") ?? "" };
}

/** Portrait images: decoded by the browser like an <img>; refuse absurd sizes before decoding (100 MP). */
const PORTRAIT_MAX_PIXELS = 100e6;
const PORTRAIT_MAX_BYTES = 128 * 1048576;

/**
 * Portrait → {bitmap, w, h}. `crop` as in resolveCrop (pixels / fractions / "top-square").
 * W6-Q: `colorManaged` = decode like an <img> does (embedded ICC profile / gAMA converted to sRGB); without it the raw
 * bytes are used (a Display-P3 or Adobe-RGB picture then looks washed out next to the same <img>). Sheet portraits use
 * it; the W6-L window keeps its old decoding. W6-T: `rev` = cache-busting revision; when the header says the picture is
 * bigger than `maxSide`, it is decoded straight to the smaller size.
 */
export async function loadPortrait(path, { crop = null, maxSide = 0, colorManaged = false, rev = null } = {}) {
  const { bytes, type } = await fetchBytes(path, { rev, maxBytes: PORTRAIT_MAX_BYTES });
  const sz = imageSize(bytes);
  if (sz && sz.w * sz.h > PORTRAIT_MAX_PIXELS) throw tooLarge(`${path}: ${sz.w}×${sz.h} is over the limit of 100 MP.`);
  const blob = new Blob([bytes], { type: type || "image/png" });
  const csc = colorManaged ? "default" : "none";
  const natural = sz ? { w: sz.w, h: sz.h } : null;
  let bmp;
  if (!crop && sz && maxSide > 0 && Math.max(sz.w, sz.h) > maxSide) {
    const k = maxSide / Math.max(sz.w, sz.h);
    bmp = await createImageBitmap(blob, { resizeWidth: Math.max(1, Math.round(sz.w * k)), resizeHeight: Math.max(1, Math.round(sz.h * k)), resizeQuality: "high", premultiplyAlpha: "none", colorSpaceConversion: csc });
    return { bitmap: bmp, w: bmp.width, h: bmp.height, natural };
  }
  bmp = await createImageBitmap(blob, { premultiplyAlpha: "none", colorSpaceConversion: csc });
  const nat = natural ?? { w: bmp.width, h: bmp.height };
  const rect = resolveCrop(crop, bmp.width, bmp.height);
  if (rect) {
    const full = bmp;
    bmp = await createImageBitmap(full, rect[0], rect[1], rect[2], rect[3], { premultiplyAlpha: "none", colorSpaceConversion: csc });
    full.close?.();
  }
  // W6-N: a sheet portrait shown at ~200 px does not need a 2048 px texture
  if (maxSide > 0 && Math.max(bmp.width, bmp.height) > maxSide) {
    const k = maxSide / Math.max(bmp.width, bmp.height);
    const full = bmp;
    bmp = await createImageBitmap(full, { resizeWidth: Math.max(1, Math.round(full.width * k)), resizeHeight: Math.max(1, Math.round(full.height * k)), resizeQuality: "high", premultiplyAlpha: "none", colorSpaceConversion: csc });
    full.close?.();
  }
  return { bitmap: bmp, w: bmp.width, h: bmp.height, natural: nat };
}

/** The `_depth.json` sidecar of a module depth file, or null (missing / not ours / unreadable). */
async function sidecarOf(path, rev) {
  if (!/_depth\.png$/i.test(String(path).split(/[?#]/)[0])) return null;
  try {
    const { bytes } = await fetchBytes(String(path).split(/[?#]/)[0].replace(/_depth\.png$/i, "_depth.json"), { rev, maxBytes: 1048576 });
    const meta = JSON.parse(new TextDecoder().decode(bytes));
    return meta && typeof meta === "object" ? meta : null;
  } catch { return null; }
}

// ------------------------------------------------------------------ the depth worker (one, shared, ended when idle)

// cleanup AIG-11: the plumbing (worker, ids, pending jobs, idle end) is the shared img/worker-client.mjs
const WORKER_IDLE_MS = 30000;
const depthWorker = workerClient(new URL("./parallax-worker.mjs", import.meta.url), {
  name: "aiimg-depth", guard: true, sticky: true, idleMs: WORKER_IDLE_MS,
  answer: (d) => (d.ok ? { ok: true, value: d.r } : { ok: false, error: Object.assign(new Error(d.error), d.code ? { code: d.code } : {}) }),
  onCreateError: (e) => console.warn("moinens-ai-gen | depth worker unavailable, decoding on the main thread", e),
  onCrash: (ev) => {
    // a module that failed to load / a crash: every job in flight goes to the main-thread fallback
    console.warn("moinens-ai-gen | depth worker failed, decoding on the main thread", ev?.message ?? ev);
    ev?.preventDefault?.();
    return Object.assign(new Error("worker failed"), { workerFailed: true });
  }
});
export const workerStats = { jobs: 0, fallbacks: 0, lastMs: null, state: () => depthWorker.state() };

/** Run prepareDepth in the worker (bytes transferred once the worker is known to work), else here. */
async function runPrepare(bytes, opts) {
  workerStats.jobs++;
  if (depthWorker.worker()) {
    // until the worker answered once, send a copy: if it fails to start, the bytes are still here for the fallback
    const send = depthWorker.state() === "ready" ? bytes : bytes.slice();
    try {
      const r = await depthWorker.call({ bytes: send.buffer, opts }, [send.buffer]);
      workerStats.lastMs = r.ms ?? null;
      return r;
    } catch (e) {
      if (!e?.workerFailed || bytes.byteLength === 0) throw e;
    }
  }
  workerStats.fallbacks++;
  // fallback: same pipeline on the main thread (one yield first so the caller's frame can finish)
  await new Promise((r) => setTimeout(r, 0));
  return prepareDepth(bytes, opts);
}

/**
 * 2026-12-03 (parallax perf): conditionDepth(src, opts) of an already decoded map ({D, mask, w, h, bits, format}) in the depth
 * worker, else here after a yield: the same result ({rgba, w, h, info}, Float32). The map is copied (the caller keeps it).
 */
export async function conditionInWorker(src, opts = {}) {
  if (depthWorker.worker()) {
    const D = src.D.slice(), mask = src.mask ? src.mask.slice() : null;
    try { return await depthWorker.call({ op: "condition", src: { D, mask, w: src.w, h: src.h, bits: src.bits, format: src.format }, opts }, mask ? [D.buffer, mask.buffer] : [D.buffer]); }
    catch (e) { if (!e?.workerFailed) throw e; }
  }
  workerStats.fallbacks++;
  await new Promise((r) => setTimeout(r, 0));
  return conditionDepth(src, opts);
}

/**
 * Depth map → {D, mask, w, h, bits, format, meta, path, bytes}. `spec` = {path, crop?, invert?, format?, sidecar?, rev?,
 * limits?} (format forces "png16" | "png-rg16" | "gray8"; limits = "map" (default: portraits, tokens, api) or "window"
 * (the W6-L comparison window: bigger reference maps)). Maps larger than 2048 px are box-downscaled ×2.
 * W6-N: `sidecar: false` skips the `_depth.json` request (the depth index knows it does not exist: no 404).
 */
export async function loadDepth(spec) {
  const { path, crop = null, invert = false, format = null, sidecar = true, rev = null, limits = "map" } = spec;
  const L = typeof limits === "object" && limits ? limits : DEPTH_LIMITS[limits] ?? DEPTH_LIMITS.map;
  const { bytes, type } = await fetchBytes(path, { rev, maxBytes: L.maxFileBytes });
  const png = isPng(bytes);
  const meta = png && sidecar !== false ? await sidecarOf(path, rev) : null;
  const n = bytes.length;
  const src = await runPrepare(bytes, {
    type, hint: format ?? meta?.encoding?.format ?? null, invert: invert || (png && meta?.near === "dark"), crop, limits: L
  });
  return { ...src, meta, path, bytes: n };
}

/**
 * W6-T (sheet portraits): depth map → conditioned shader map, all in the worker: {cond: {half | rgba, w, h, info}, w, h,
 * bits, format, meta, path, bytes, ms}. `maxSide` = longest side after the box downscale (the depth is smooth: ~1024
 * is plenty for a sheet portrait); `condition` = conditionDepth options; `half` = Uint16 half floats (RGBA16F upload).
 */
export async function loadDepthConditioned(spec, { maxSide = 1024, condition = {}, half = true } = {}) {
  const { path, crop = null, invert = false, format = null, sidecar = true, rev = null, limits = "map" } = spec;
  const L = typeof limits === "object" && limits ? limits : DEPTH_LIMITS[limits] ?? DEPTH_LIMITS.map;
  const t0 = performance.now();
  const { bytes, type } = await fetchBytes(path, { rev, maxBytes: L.maxFileBytes });
  const tFetch = performance.now() - t0;
  const png = isPng(bytes);
  const meta = png && sidecar !== false ? await sidecarOf(path, rev) : null;
  const n = bytes.length;
  const r = await runPrepare(bytes, {
    type, hint: format ?? meta?.encoding?.format ?? null, invert: invert || (png && meta?.near === "dark"), crop, limits: L,
    maxSide, condition: condition ?? {}, half
  });
  return { ...r, meta, path, bytes: n, fetchMs: Math.round(tFetch), totalMs: Math.round(performance.now() - t0) };
}
