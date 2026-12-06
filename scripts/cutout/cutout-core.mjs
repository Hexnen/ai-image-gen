// Cutout (background removal of a portrait, 2026-11-29): the pure parts, no Foundry globals (node-tested in
// dev/test-cutout.mjs). Two methods:
//   toonout  ToonOut (BiRefNet Swin-L fine-tuned on anime / comic art, MIT) run in this browser on WebGPU from ONNX
//            files on the Foundry server (made locally by tools/export-toonout-onnx.py + tools/split-onnx.py, $0): a
//            chain of small graphs ("segments") run one at a time, the big weights once in a shared file;
//   openai   an OpenAI image edit with background "transparent" (paid; only models whose catalog entry says
//            transparent: true). By default only its ALPHA is used, on the portrait's own pixels ("keepPixels"), so the
//            cutout lines up pixel for pixel with the portrait and its depth map.
// Settings live per image type under cfg.cutout (tab "Wycinanie" of the type editor).
import { boxMean } from "../depth/post.mjs";
import { DATA_ROOT } from "../constants.mjs";
import { fitRunwareModel } from "../runware/runware-core.mjs";

//   runware  (2026-12-06) a Runware background-removal model (BiRefNet / RemBG / Bria; paid, cents): only its alpha is
//            used, on the portrait's own pixels, like "openai" with keepPixels (runware/runware-core.mjs).
export const CUTOUT_METHODS = Object.freeze(["toonout", "openai", "runware"]);
/** Paid cutout methods (the pipeline asks before them, the windows show the estimate and the wallet). */
export const PAID_CUTOUT = Object.freeze(["openai", "runware"]);
export const isPaidCutout = (method) => PAID_CUTOUT.includes(method);
/**
 * Where the ToonOut model lives (served by Foundry from the Data folder): the manifest TOONOUT_FILE names the weight
 * file (float16 weights, float32 maths) and the segment graphs. Why segments: ONNX Runtime Web keeps every buffer of a
 * run until the run ends, so the whole graph in one run held ~6 GB of an 8 GB card (2026-11-29) and the GPU device was
 * lost on the owner's machine; each segment's run is bounded (tools/split-onnx.py --budget). Same weights, maths, mask.
 */
export const TOONOUT_DIR = `${DATA_ROOT}/_models/toonout`;
export const TOONOUT_FILE = "toonout.segments.json";
export const TOONOUT_SIZE_MB = 451;
/** The ONNX input edge (fixed). */
export const TOONOUT_RES = 1024;
/**
 * Check a segment manifest (tools/split-onnx.py). -> "" or what is wrong (for the console; the UI says "noModel").
 */
export function segmentProblem(man) {
  if (!man || typeof man !== "object") return "no manifest";
  const w = man.weights;
  if (!w || typeof w.file !== "string" || !w.tensors || typeof w.tensors !== "object") return "no weight file";
  if (!Array.isArray(man.segments) || !man.segments.length) return "no segments";
  if (typeof man.input !== "string" || typeof man.output !== "string") return "no input / output";
  const have = new Set([man.input]);
  for (const [i, s] of man.segments.entries()) {
    if (typeof s?.file !== "string" || !/^[\w.-]+\.onnx$/.test(s.file)) return `segment ${i}: bad file`;
    for (const k of s.inputs ?? []) if (!have.has(k)) return `segment ${i}: input ${k} is made by no earlier segment`;
    for (const k of s.weights ?? []) if (!w.tensors[k]) return `segment ${i}: weight ${k} is not in the weight file`;
    for (const k of s.outputs ?? []) have.add(k);
  }
  return have.has(man.output) ? "" : "the output is made by no segment";
}

/**
 * The segment manifest of a loaded model (files: Map name -> Uint8Array) parsed and checked against the files; throws
 * code "badModel". Runs in the model worker when there is one (2026-12-03: decoding + parsing the 1.4 MB manifest was a
 * 32 ms page task, and posting the parsed object a structured clone; aig-stall-prof together), on the page otherwise.
 */
export function toonoutManifest(files) {
  let man;
  try { man = JSON.parse(new TextDecoder().decode(files.get(TOONOUT_FILE))); }
  catch (e) { throw Object.assign(new Error(`${TOONOUT_FILE}: ${e?.message ?? e}`), { code: "badModel" }); }
  const bad = segmentProblem(man)
    || (!files.has(man.weights.file) ? `${man.weights.file} is not in assets.json` : "")
    || (files.get(man.weights.file).byteLength !== Number(man.weights.bytes) ? "the weight file size differs from the segment manifest" : "")
    || (man.segments.find((x) => !files.has(x.file))?.file ?? "");
  if (bad) throw Object.assign(new Error(`ToonOut: ${bad}`), { code: "badModel" });
  return man;
}

/** Bytes to download for a run: the weight file + every segment graph. */
export const segmentBytes = (man) => (Number(man?.weights?.bytes) || 0) + (man?.segments ?? []).reduce((a, s) => a + (Number(s.bytes) || 0), 0);

/** Tensors no later segment needs once segment i has run (free them at once). */
export const freeAfter = (man, i) => freePlan(man).get(i) ?? [];
/** freeAfter of every segment in one pass: Map(segment index -> names) (2026-12-02: asked per segment it walked the whole
 * lastUse table 151 times, ~0.8 s of main thread per cutout). */
export function freePlan(man) {
  const m = new Map();
  for (const [k, last] of Object.entries(man?.lastUse ?? {})) {
    if (k === man.output) continue;
    if (!m.has(last)) m.set(last, []);
    m.get(last).push(k);
  }
  return m;
}
/**
 * ToonOut: is a WebGPU `lost` a real device loss? ONNX Runtime destroys its device on purpose when the last session on it
 * is released (reason "destroyed"); that is not a loss when we had released the device's session ourselves. A destroy
 * while our session still runs on it, or any other reason ("unknown": OOM, driver reset, GPU process), is.
 */
export const realLoss = (reason, wasReleased) => !(reason === "destroyed" && wasReleased);

/**
 * The status line of a run: stage + honest progress. p = {loaded, total, unit: "bytes" | "steps"}; no percentage
 * unless the total is known (a download whose size is unknown shows the MB received so far).
 */
export function progressParts(p) {
  if (!p || !(p.loaded >= 0)) return null;
  if (p.unit === "steps") return p.total > 0 ? { pct: Math.min(100, Math.floor((p.loaded / p.total) * 100)), step: p.loaded, steps: p.total } : null;
  const mb = (n) => Math.round(n / 2 ** 20);
  return p.total > 0
    ? { pct: Math.min(100, Math.floor((p.loaded / p.total) * 100)), mb: mb(p.loaded), totalMb: mb(p.total) }
    : { mb: mb(p.loaded) };
}

export const OPENAI_QUALITIES = Object.freeze(["low", "medium", "high"]);
/** Default OpenAI model: transparency is verified for 2.5 (Talking Heads proposal §7), not yet for 2.6. */
export const PREFERRED_CUTOUT_MODEL = "gpt-image-2.5-flare";
/** Prompt of the OpenAI method (the portrait is the edited image). */
export const DEFAULT_CUTOUT_PROMPT = "Remove the background completely and leave it fully transparent. Keep the character exactly as it is in the image: the same pose, outline, size and position in the frame, the same colours and every strand of hair. Do not add a shadow, a glow, a frame or anything new.";

/**
 * cfg.cutout: { enabled, method, model, quality, keepPixels, talkingHeads, prompt, runwareModel }
 * `models` = the OpenAI model ids that take a transparent background (the first is the default).
 */
export function normalizeCutoutSettings(raw, models = [], base = null) {
  const r = raw && typeof raw === "object" ? raw : {};
  const b = base ?? {};
  const pick = (v, list, d) => (list.includes(v) ? v : d);
  const defModel = models.includes(PREFERRED_CUTOUT_MODEL) ? PREFERRED_CUTOUT_MODEL : models[0] ?? "";
  return {
    enabled: typeof r.enabled === "boolean" ? r.enabled : typeof b.enabled === "boolean" ? b.enabled : true,
    method: pick(r.method, CUTOUT_METHODS, pick(b.method, CUTOUT_METHODS, "toonout")),
    model: models.length ? pick(r.model, models, pick(b.model, models, defModel)) : String(r.model ?? b.model ?? ""),
    quality: pick(r.quality, OPENAI_QUALITIES, pick(b.quality, OPENAI_QUALITIES, "low")),
    keepPixels: typeof r.keepPixels === "boolean" ? r.keepPixels : typeof b.keepPixels === "boolean" ? b.keepPixels : true,
    talkingHeads: typeof r.talkingHeads === "boolean" ? r.talkingHeads : typeof b.talkingHeads === "boolean" ? b.talkingHeads : true,
    prompt: typeof r.prompt === "string" && r.prompt.trim() ? r.prompt.slice(0, 4000) : typeof b.prompt === "string" && b.prompt.trim() ? b.prompt : DEFAULT_CUTOUT_PROMPT,
    runwareModel: fitRunwareModel("cutout", r.runwareModel ?? b.runwareModel)
  };
}

/** OpenAI models that take background "transparent" (from a model list: [{id, transparent}]). */
export const transparentModels = (list) => (list ?? []).filter((m) => m?.transparent === true).map((m) => m.id);

/** The OpenAI request size closest to the portrait's aspect (1024², 1024×1536, 1536×1024). */
export function openaiSize(w, h) {
  const r = w / Math.max(1, h);
  if (r > 1.25) return { width: 1536, height: 1024 };
  if (r < 0.8) return { width: 1024, height: 1536 };
  return { width: 1024, height: 1024 };
}

/** ImageNet-normalised CHW float32 from RGBA bytes that are already TOONOUT_RES² . */
export function toonoutInput(rgba, n = TOONOUT_RES) {
  const N = n * n, x = new Float32Array(3 * N);
  const M = [0.485, 0.456, 0.406], S = [0.229, 0.224, 0.225];
  for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) x[c * N + i] = (rgba[i * 4 + c] / 255 - M[c]) / S[c];
  return x;
}

/** Bilinear resize of a one-channel float map (sw×sh -> dw×dh, pixel centres aligned). */
export function resizeMap(src, sw, sh, dw, dh) {
  if (sw === dw && sh === dh) return Float32Array.from(src);
  const out = new Float32Array(dw * dh);
  const fx = sw / dw, fy = sh / dh;
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(sh - 1, Math.max(0, (y + 0.5) * fy - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(sh - 1, y0 + 1), ty = sy - y0;
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(sw - 1, Math.max(0, (x + 0.5) * fx - 0.5));
      const x0 = Math.floor(sx), x1 = Math.min(sw - 1, x0 + 1), tx = sx - x0;
      const a = src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx;
      const b = src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx;
      out[y * dw + x] = a * (1 - ty) + b * ty;
    }
  }
  return out;
}

/**
 * Clear small isolated islands of the mask (background specks): 8-connected components of alpha > `thr` smaller than
 * `frac` of the picture. Returns a new array.
 * 2026-12-02 (owner: the cutout chokes the PC / Foundry ran out of memory): the members of every component were kept in a
 * plain JS array (millions of entries for the figure); now the component sizes are counted and the small ones cleared in a
 * second pass over the labels. The same result.
 */
export function dropSpecks(A, w, h, { thr = 0.05, frac = 0.0002 } = {}) {
  const N = w * h;
  const out = Float32Array.from(A);
  const lab = new Int32Array(N);
  const min = frac * N;
  const stack = new Int32Array(N);
  const sizes = [0];
  for (let s = 0; s < N; s++) {
    if (lab[s] || out[s] <= thr) continue;
    const id = sizes.length;
    let top = 0, n = 0;
    stack[top++] = s; lab[s] = id;
    while (top) {
      const p = stack[--top];
      n++;
      const px = p % w, py = (p - px) / w;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = py + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = px + dx;
          if ((!dx && !dy) || xx < 0 || xx >= w) continue;
          const q = yy * w + xx;
          if (!lab[q] && out[q] > thr) { lab[q] = id; stack[top++] = q; }
        }
      }
    }
    sizes.push(n);
  }
  if (sizes.some((n, i) => i && n < min)) for (let p = 0; p < N; p++) if (lab[p] && sizes[lab[p]] < min) out[p] = 0;
  return out;
}

/**
 * Foreground colour in the soft edge without the old background (blur-fusion estimate, Germer et al. 2020; the same
 * maths as tools/cutout.py). rgb: Float32 0..1 interleaved RGB (w*h*3), A: alpha 0..1. Opaque pixels (a >= .98 ramp)
 * keep their exact colour. Returns Float32 RGB.
 * 2026-12-02 (memory): one channel at a time IN PLACE (a channel's new F / B depend only on that channel's old ones),
 * the box means into reused buffers, no B after the last radius. Before, every radius and channel made ~10 new w*h
 * arrays: ~1 GB at a 6 MP portrait (an upscaled one), now ~13 w*h floats in all. The same numbers.
 */
export function decontaminate(rgb, A, w, h, radii = [90, 6]) {
  const N = w * h;
  const F = Float32Array.from(rgb);
  let B = rgb;   // read only until the first radius writes its own
  const ba = new Float32Array(N), fa = new Float32Array(N), bb = new Float32Array(N), tmp = new Float32Array(N);
  for (const [ri, r] of radii.entries()) {
    const lastR = ri === radii.length - 1;
    const nB = lastR ? null : B === rgb ? new Float32Array(N * 3) : B;   // in place from the second radius on
    boxMean(A, w, h, r, ba, tmp);
    for (let c = 0; c < 3; c++) {
      for (let i = 0; i < N; i++) { fa[i] = F[i * 3 + c] * A[i]; bb[i] = B[i * 3 + c] * (1 - A[i]); }
      const bF = boxMean(fa, w, h, r, fa, tmp), bB = boxMean(bb, w, h, r, bb, tmp);
      for (let i = 0; i < N; i++) {
        const f = bF[i] / (ba[i] + 1e-5), b = bB[i] / ((1 - ba[i]) + 1e-5), a = A[i];
        F[i * 3 + c] = Math.min(1, Math.max(0, f + a * (rgb[i * 3 + c] - a * f - (1 - a) * b)));
        if (nB) nB[i * 3 + c] = b;
      }
    }
    if (nB) B = nB;
  }
  for (let i = 0; i < N; i++) {
    const k = Math.min(1, Math.max(0, (A[i] - 0.98) / 0.02));
    for (let c = 0; c < 3; c++) F[i * 3 + c] = F[i * 3 + c] * (1 - k) + rgb[i * 3 + c] * k;
  }
  return F;
}

/**
 * The cutout's RGBA bytes: the portrait's pixels (`rgba`, w×h) with alpha A (0..1, w×h); specks dropped and the soft
 * edge's colour cleaned unless `clean` is false.
 */
export function composeCutout(rgba, A, w, h, { clean = true } = {}) {
  const N = w * h;
  const a = clean ? dropSpecks(A, w, h) : A;
  let rgb = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) for (let c = 0; c < 3; c++) rgb[i * 3 + c] = rgba[i * 4 + c] / 255;
  if (clean) rgb = decontaminate(rgb, a, w, h);
  const out = new Uint8ClampedArray(N * 4);
  for (let i = 0; i < N; i++) {
    out[i * 4] = Math.round(rgb[i * 3] * 255);
    out[i * 4 + 1] = Math.round(rgb[i * 3 + 1] * 255);
    out[i * 4 + 2] = Math.round(rgb[i * 3 + 2] * 255);
    out[i * 4 + 3] = Math.round(Math.min(1, Math.max(0, a[i])) * 255);
  }
  return out;
}

/**
 * The end of every cutout (2026-12-02: in the cutout worker, cutout-worker.mjs; on the page only when there is no worker):
 * the mask (aw×ah, e.g. ToonOut's 1024²) stretched onto the portrait's w×h, checked, then composed with the portrait's
 * `rgba`. -> {problem} (maskProblem's code: nothing composed) | {rgba}.
 */
export function finishCutout({ rgba, w, h, A, aw = w, ah = h, clean = true }) {
  const M = aw === w && ah === h ? A : resizeMap(A, aw, ah, w, h);
  const problem = maskProblem(M);
  if (problem) return { problem };
  return { rgba: composeCutout(rgba, M, w, h, { clean }) };
}

/** Draw `img` (an HTMLImageElement / ImageBitmap / canvas) to w×h and return its RGBA bytes (page or worker). */
export function pixelsOf(img, w, h, quality = "high") {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext("2d", { willReadFrequently: true });
  g.imageSmoothingEnabled = true;
  g.imageSmoothingQuality = quality;
  g.drawImage(img, 0, 0, w, h);
  return g.getImageData(0, 0, w, h).data;
}

/** Alpha channel (0..1) of RGBA bytes. */
export function alphaOf(rgba, N) {
  const A = new Float32Array(N);
  for (let i = 0; i < N; i++) A[i] = rgba[i * 4 + 3] / 255;
  return A;
}

/** Share of (nearly) transparent pixels (alpha < 10/255), the same test as Talking Heads' "already a cutout". */
export function clearShare(A) {
  let n = 0;
  for (let i = 0; i < A.length; i++) if (A[i] < 10 / 255) n++;
  return A.length ? n / A.length : 0;
}

/** Is a mask usable as a cutout (some background removed, the figure kept)? -> "" or a reason code. */
export function maskProblem(A) {
  const c = clearShare(A);
  if (c < 0.02) return "noTransparency";
  if (c > 0.97) return "empty";
  return "";
}

const stemOf = (p) => {
  let s = String(p ?? "").split("?")[0].split("/").pop() ?? "";
  try { s = decodeURIComponent(s); } catch { /* keep */ }
  return s.replace(/\.[A-Za-z0-9]+$/, "");
};
const safeStem = (s) => s.replace(/ł/g, "l").replace(/Ł/g, "L").normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[.-]+|[.-]+$/g, "").slice(0, 80) || "portrait";

/**
 * Where a cutout of `src` is saved: next to it when it already lives in the module's data folder, else in
 * ai-image-gen/_cutout/. File stem `<portrait stem>_cutout-<tag>` (a fresh tag each run: Foundry's upload would
 * overwrite a same-named file and browsers would keep showing the cached old one).
 */
export function cutoutTarget(src, tag) {
  const path = String(src ?? "").split("?")[0];
  const inData = path.startsWith(`${DATA_ROOT}/`) && !path.slice(DATA_ROOT.length + 1).startsWith("_");
  const dir = inData ? path.slice(0, path.lastIndexOf("/")) : `${DATA_ROOT}/_cutout`;
  return { dir, name: `${safeStem(stemOf(path))}_cutout-${tag}` };
}

/**
 * Talking Heads (flags["moinens-talking-heads"].art): the change that makes this cutout the actor's bust picture, with
 * the portrait's depth map. Returns {set: {...}} (the art object to store), or {skip: reason}.
 *   no art yet          -> v1 {base: portrait, cutout, depth} (TH migrates v1 lazily: neutral = cutout + depth)
 *   v1                  -> same with the new cutout / depth (bust fields kept)
 *   v2 (expressions)    -> the default expression's picture is replaced only when it still shows this portrait or an
 *                          earlier cutout of it (origin "anchor" / "upload"); generated expressions are never touched
 */
export function talkingHeadsArt(art, { portrait, cutout, depth = "", previous = [] }) {
  const a = art && typeof art === "object" ? art : null;
  if (!a || a.v !== 2) {
    const out = { ...(a ?? {}), base: portrait, cutout };
    if (depth) out.depth = depth;
    else if (a?.base && a.base !== portrait) delete out.depth;   // a map of another picture would not line up
    return { set: out };
  }
  const set = a.sets?.base;
  const key = set?.default;
  const it = key ? set?.items?.[key] : null;
  if (!it) return { skip: "noDefault" };
  const mine = [portrait, ...previous].filter(Boolean);
  if (!mine.includes(it.img) || !["anchor", "upload", undefined].includes(it.origin)) return { skip: "expressions" };
  const items = { ...set.items, [key]: { ...it, img: cutout, ...(depth ? { depth } : {}) } };
  return { set: { ...a, sets: { ...a.sets, base: { ...set, items } } } };
}

/**
 * B3 (2026-11-30): does the Talking Heads art show this cutout as its default bust picture? (A depth map saved for the
 * portrait after the cutout then belongs in that bust.)
 */
export function artUsesCutout(art, cutout) {
  if (!art || typeof art !== "object" || !cutout) return false;
  if (art.v !== 2) return art.cutout === cutout;
  const set = art.sets?.base;
  const it = set?.default ? set.items?.[set.default] : null;
  return !!it && it.img === cutout;
}

/**
 * D195 (2026-12-01): the cutout file is a WebP with alpha instead of a lossless PNG (1-1.7 MB each). Chromium encodes
 * canvas WebP at quality 1 as LOSSLESS (VP8L), below 1 as lossy colour + a losslessly coded alpha plane. Measured on
 * three real cutouts (dev/disk-space-notes.md): 0.95 = ~18 % of the PNG, alpha bit-exact (browser and Pillow decode),
 * colour over grey mean 0.7-0.9 / 255, p99 4-5, PSNR 45-47 dB, no visible change at 3x zoom; lossless only ~70 %.
 */
export const CUTOUT_WEBP_QUALITY = 0.95;

/**
 * WebP (with alpha) of a cutout result {rgba, w, h}, or null when this browser cannot make one (no OffscreenCanvas,
 * a size past WebP's 16383 px, an encoder that hands back PNG): the caller then saves the lossless PNG as before.
 * A 2D canvas keeps colour premultiplied: alpha is exact, colour under fully transparent pixels is not kept (nothing
 * reads it: every consumer draws or uploads the cutout premultiplied).
 */
export async function cutoutWebp(r, { quality = CUTOUT_WEBP_QUALITY, makeCanvas, makeImageData } = {}) {
  try {
    const mk = makeCanvas ?? ((w, h) => new OffscreenCanvas(w, h));
    const id = makeImageData ?? ((d, w, h) => new ImageData(d, w, h));
    const px = r.rgba instanceof Uint8ClampedArray ? r.rgba : new Uint8ClampedArray(r.rgba.buffer, r.rgba.byteOffset, r.rgba.byteLength);
    if (px.length !== r.w * r.h * 4) return null;
    const c = mk(r.w, r.h);
    c.getContext("2d").putImageData(id(px, r.w, r.h), 0, 0);
    const b = await c.convertToBlob({ type: "image/webp", quality });
    return b && b.type === "image/webp" && b.size > 0 ? b : null;
  } catch { return null; }
}
