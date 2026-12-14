// W6-I: "Dodaj głębię" run in the GM's browser: read the image, compute disparity (browser engine or the experimental
// generative engine), optional figure mask, post-processing (post.mjs), lossless PNG next to the image + a JSON sidecar.
//
// W6-R (store): every run writes NEW files named after the full image key, the engine and the run
// (`<base>-<ext>-<hash>.<engine>-<run>_depth.png` / `_mask.png` / `_depth.json`, depthPathsFor): no two images share a
// file, a run never overwrites another map, a paid map or a hand-made file (a listed name is never reused: the next free
// `-2`, `-3` suffix is taken), the sidecar always sits next to its own map. The index entry gets the run time as its
// revision `r`, the format actually written, and `s` only when the sidecar really was written.
// The paid picture of the generative engine is stored under `ai-image-gen/_candidates/depth/` BEFORE post-processing;
// any later failure (flat, encode, mask, upload, session lost) leaves `e.recover`, and `runDepth({recover})` saves it
// again from that picture without a new paid call.
import { MODULE_ID } from "../constants.mjs";
import { postProcess, luminance, encodeDepthPng16, encodeDepthRG16, encodeGray8, depthPathsFor, maskUsable, parseRunFile, resizeBilinear } from "./post.mjs";
import { planBrowserRun } from "./plan.mjs";
import { postAndEncode } from "./infer.mjs";
import { blobPixels } from "../img/decode.mjs";
import { rgbaShape } from "../img/alpha-shape.mjs";
import { alphaOf } from "../cutout/cutout-core.mjs";
import { depthIndex, encodeDataPath, normalizeImagePath } from "./depth-index.mjs";
import { freeStatusOf, freeRunEntry } from "../call-log-free.mjs";
import { DEPTH_CANDIDATE_DIR, NORMALS_CANDIDATE_DIR, candidateFor, candidateDecision, activeNeeds, isTombSize, isTombPicture, parseCandidate, stemsOf, normalsCandidateBase, depthCandidateBase } from "./candidates.mjs";
import { pictureToDepth, normalsPng, NORMALS_ENCODING } from "./nb3.mjs";

const FP = () => foundry.applications.apps.FilePicker.implementation;
const now = () => performance.now();
/**
 * 2026-12-06: the paid call of the Runware depth model (generative.mjs deps.runware): the picture fitted inside
 * DEPTH_SEND_EDGE, one controlNetPreprocess task through runware-client.mjs (key, limits, call log, cost).
 */
async function runwareDepthCall({ model, img, estimate, name, typeKey }) {
  const [{ runwareTask, fitForSend }, { DEPTH_SEND_EDGE }] = await Promise.all([import("../runware/runware-client.mjs"), import("../runware/runware-core.mjs")]);
  const fit = await fitForSend(img.blob, DEPTH_SEND_EDGE);
  return runwareTask({ tool: "depth", model, image: fit.blob, size: { w: fit.w, h: fit.h }, estimate, caller: "depth", docName: `${name} (depth)`, typeKey, resume: false });   // kept at once: deps.keep
}

/** 2026-12-06: the call log's writer for free runs, loaded on first use (call-log.mjs logFreeRun). */
const logFreeDefault = (entry) => import("../call-log.mjs").then((m) => m.logFreeRun(entry));

/** Where paid generative pictures are kept until their map is saved (W6-R); candidateFor: D235 moved to candidates.mjs. */
export { DEPTH_CANDIDATE_DIR, candidateFor };
/** Upload retry delays for errors that may pass (network / unknown); session and permission errors are not retried. */
export const UPLOAD_RETRY_MS = [1000, 3000];

/** D8: a note the GM sees once per browser (a saved mask this adapter cannot run is skipped quietly after that). */
function tellOnce(id) {
  const k = `${MODULE_ID}.told.${id}`;
  try { if (globalThis.localStorage?.getItem(k)) return false; globalThis.localStorage?.setItem(k, "1"); } catch { /* no storage: tell every time */ }
  return true;
}

/** The one fetch of the depth run: a Data-relative key or URL (images, and the sidecar / 16-bit map of a realign). */
async function fetchPath(path, init = undefined) {
  const url = /^(https?:|data:|blob:)/.test(path) ? path : foundry.utils.getRoute(encodeDataPath(path));
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return { res, url };
}

/** Read an image path (Data-relative key or URL) into RGBA bytes; `maxSide` (v3): at most that long (decodeBlob). */
export async function loadImage(path, { maxSide = 0 } = {}) {
  const { res, url } = await fetchPath(path);
  const blob = await res.blob();
  return { ...(await decodeBlob(blob, { maxSide })), blob, url };
}

/**
 * Blob → {rgba, w, h} (img/decode.mjs blobPixels: sRGB canvas, alpha unpremultiplied), in the cutout worker when there is one
 * (2026-12-03: a 40-60 ms page task per upscaled portrait; the bytes come back moved, not copied), else here.
 */
export async function decodeBlob(blob, { maxSide = 0 } = {}) {
  const { decodeOffPage } = await import("../cutout/cutout-flow.mjs");
  return (await decodeOffPage(blob, { maxSide })) ?? blobPixels(blob, { maxSide });
}

/** A 0..1 map as an 8-bit grey PNG object URL (preview only; the saved file is 16 bit). */
export async function previewUrl(M, w, h) {
  return URL.createObjectURL(new Blob([await encodeGray8(M, w, h)], { type: "image/png" }));
}

async function ensureDir(path) {
  let cur = "";
  for (const p of path.split("/")) {
    cur = cur ? `${cur}/${p}` : p;
    try { await FP().createDirectory("data", cur); } catch { /* exists */ }
  }
}

/** Default file I/O (Foundry). Tests pass their own. */
const foundryIO = {
  ensureDir,
  /** Normalised paths of the files in a Data folder (empty when missing). */
  async list(dir) {
    try {
      const res = await FP().browse("data", dir);
      return new Set((res?.files ?? []).map((f) => normalizeImagePath(String(f))));
    } catch { return new Set(); }
  },
  /** W6-K uploadOrThrow: real reason (session / permission / refused / network / unknown). */
  async upload(dir, file, options) {
    const { uploadOrThrow } = await import("../save-image.mjs");
    return uploadOrThrow(dir, file, options);
  },
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  /** D236: bytes of a Data file (HEAD), null when unknown. */
  async size(path) {
    const { fileBytes } = await import("../save-image.mjs");
    return fileBytes(path);
  },
  /** D235: overwrite a used paid picture with a 1x1 tombstone of the same name and type. */
  async tombstone(path) {
    const { tombstoneFile } = await import("../save-image.mjs");
    return tombstoneFile(path);
  }
};

/**
 * Upload with the W6-K error reasons: "session" / "permission" stop at once (another try cannot help), the others are
 * retried after UPLOAD_RETRY_MS. @returns {Promise<string>} the stored path (key form)
 */
export async function uploadWithRetry(io, path, bytes, type, { delays = UPLOAD_RETRY_MS } = {}) {
  const slash = path.lastIndexOf("/");
  const dir = path.slice(0, slash), name = path.slice(slash + 1);
  await io.ensureDir(dir);
  for (let attempt = 0; ; attempt++) {
    try {
      // W6-N: skipOptimize = Media Optimizer (Local) must not re-encode a 16-bit depth PNG into an 8-bit lossy WebP (it
      // also renames it to `_depth.webp`, which the depth lookup would then not find by name); seen live on lane 8
      const res = await io.upload(dir, new File([bytes], name, { type }), { notify: false, skipOptimize: true });
      if (!res?.path) throw Object.assign(new Error(`Upload failed: ${path}`), { reason: "unknown" });
      return normalizeImagePath(res.path);
    } catch (e) {
      const stop = e?.reason === "session" || e?.reason === "permission" || e?.retryable === false;
      if (stop || attempt >= delays.length) {
        throw Object.assign(e instanceof Error ? e : new Error(String(e)), { code: e?.reason === "session" ? "uploadSession" : "upload", path });
      }
      await io.sleep(delays[attempt]);
    }
  }
}

/** Run names that are free in the target folder (a listed name is never overwritten). */
export function freeRunPaths(key, engine, runId, listed) {
  for (let n = 1; n < 100; n++) {
    const p = depthPathsFor(key, { engine, run: n === 1 ? runId : `${runId}-${n}` });
    if (![p.depth, p.mask, p.meta, p.normals, warpPathOf(p.depth)].some((f) => listed.has(f))) return p;
  }
  throw new Error(`No free depth file name for ${key}`);
}

const MIME_EXT = { "image/png": "png", "image/webp": "webp", "image/jpeg": "jpg" };

/**
 * Newest map of the same image made by a local engine (browser: geometry follows the picture), from a folder
 * listing. Generative maps are never a reference. @returns {string|null}
 */
export function referenceMapPath(key, listed) {
  const prefix = depthPathsFor(key).prefix;
  let best = null;
  for (const f of listed ?? []) {
    const p = parseRunFile(f, prefix);
    if (p?.kind === "depth" && p.engine !== "generative" && (!best || p.rev > best.rev)) best = { path: f, rev: p.rev };
  }
  return best?.path ?? null;
}

/**
 * Reference + check + alignment of a generative map (align.mjs). Reference, best first: the figure mask of this run,
 * a local-engine map of the same image on disk, a fresh local depth run when that model needs no download (cached or
 * loaded, no swap), else the picture's edges (measure only). Never throws: a failing reference only lowers the level.
 * @returns {Promise<{D:Float32Array, note:string, info:object}>}
 */
export async function alignGenerative({ D, img, key, mask, plan, E, io, load, decode, deps = {} }) {
  const AL = deps.align ?? (await import("./align.mjs"));
  const { w, h } = img;
  let ref = null, reference = "none", refPath = null;
  if (Math.min(w, h) >= AL.ALIGN_LIMITS.minSide) {
    if (mask && maskUsable(mask)) { ref = { mask }; reference = "mask"; }
    if (!ref) {
      try {
        refPath = referenceMapPath(key, await io.list(depthPathsFor(key).dir));
        if (refPath) {
          const pic = await decode((await load(refPath)).blob);
          // channel R: a png16 map decodes to 8-bit grey, a png-rg16 map keeps its high byte in R
          let R = new Float32Array(pic.w * pic.h);
          for (let i = 0; i < R.length; i++) R[i] = pic.rgba[i * 4] / 255;
          if (pic.w !== w || pic.h !== h) R = AL.resample(R, pic.w, pic.h, w, h);
          ref = { depth: R }; reference = "map";
        }
      } catch (e) { console.warn(`${MODULE_ID} | depth align: reference map ${refPath ?? ""}`, e); refPath = null; }
    }
    if (!ref && plan?.primary && !plan.error && !plan.swap) {
      try {
        const s = plan.primary;
        const ready = (await E.isCached(s.repo, s.dtype, s.file)) || E.isLoaded?.(s.repo, s.dtype, s.device, s.task ?? "depth-estimation");
        if (ready) {
          const r = await E.estimateDepth({ primary: s, fallbacks: [] }, img, {});
          if (r?.D?.length === w * h) { ref = { depth: r.D }; reference = "local"; refPath = s.label; }
        }
      } catch (e) { console.warn(`${MODULE_ID} | depth align: local reference run failed`, e); }
    }
  }
  const r = AL.alignDepth(D, w, h, { ref, L: luminance(img.rgba, w, h) });
  const pct = (v) => (v == null ? "" : `${(v * 100).toFixed(1)}%`);
  const info = {
    status: r.status, reference, referencePath: refPath, warped: r.warped, reason: r.reason ?? null,
    before: r.before, after: r.after, global: r.global ?? null, field: r.field ?? null, ms: Math.round(r.ms),
    summary: AL.alignSummary(r),
    // for the localized texts
    iou: (r.after ?? r.before)?.iou?.toFixed?.(3) ?? "", edgePx: (r.after ?? r.before)?.edgeMeanPx?.toFixed?.(1) ?? "",
    edgePct: pct((r.after ?? r.before)?.edge), edgeHit: pct(r.before?.edgeHit)
  };
  const note = { ok: "alignOk", aligned: "aligned", warn: "alignWarn", unchecked: "alignUnchecked" }[r.status] ?? "alignUnchecked";
  return { D: r.D, note, info, warp: r.warped && r.warp ? { args: r.warp.args, AL } : null };
}

/**
 * The whole run. `ui` callbacks: status(code, data), progress({file, loaded, total}), confirmDownload(items) → bool,
 * confirmPaid(estimate) → bool. `signal` (the window): cancels before the paid call / before post-processing.
 * `recover` ({blob?, candidatePath?, cost?, estimate?, model?}): save a generative result again from its stored picture
 * (no generation, no cost). `deps` (tests): {loadImage, decode, engine, generative, io, index, now, log}.
 * `subject` ({uuid?, name?, target?, caller?}): what the map is for, named in the call log's row of a free run.
 * @returns {Promise<object>} result for the window (paths, timings, model, preview data)
 */
/**
 * 2026-12-09: is `path` a token's picture? With `document`: that document's (an actor's prototype token, a token); without:
 * any world actor's prototype token or any token of the viewed scene. Decides subject.target "token" for runs that do not say.
 */
export function isTokenPicture(path, document = null) {
  const key = normalizeImagePath(path);
  if (!key) return false;
  const same = (src) => !!src && normalizeImagePath(src) === key;
  const of = (d) => same(d?.prototypeToken?.texture?.src) || (d?.documentName === "Token" && same(d.texture?.src));
  if (document) return of(document) || of(document.document);
  try {
    return (globalThis.game?.actors?.some?.(of) ?? false) || !!globalThis.canvas?.tokens?.placeables?.some?.((t) => of(t.document));
  } catch { return false; }
}

/**
 * v7 (NB3 normals): the kept normals picture of a kept depth picture (same `<stem>.<run>` in NORMALS_CANDIDATE_DIR), or null.
 * A tombstone (emptied after its map was saved) does not count.
 */
export async function normalsCandidateOf(depthCandidate, io) {
  const base = normalsCandidateBase(depthCandidate);
  if (!base) return null;
  const listed = await io.list(NORMALS_CANDIDATE_DIR);
  for (const ext of ["png", "webp", "jpg", "jpeg"]) {
    const p = `${base}.${ext}`;
    if (listed.has(p) && !isTombSize(await sizeOf(io, p))) return p;
  }
  return null;
}

/**
 * v7: write the normals picture `blob` next to the map `paths` (its run names) at the map's size (w x h). Never throws.
 * `warp` ({args, AL}): the depth was warped onto its picture (alignGenerative, at generation or "Align to picture"): the
 * normals get the very same warp. `map` ({w, h, fn}, 2026-12-09): the depth is a map derived from another one (a crop, a
 * composite): the normals are read at w x h and `fn(F, w, h, c)` gives each component at the map's size (nb3 normalsPng).
 * @returns {Promise<{path:string, facing:number, generated:number[]}|{error:string}>}
 */
async function saveNormals({ io, decode, blob, paths, w, h, warp = null, map = null }) {
  try {
    const pic = await decode(blob);
    if (!(pic?.w > 0 && pic?.h > 0) || isTombPicture(pic)) throw new Error("The normals picture could not be read.");
    const n = map ? await normalsPng(pic.rgba, pic.w, pic.h, map.w, map.h, undefined, { warp: map.fn, out: [w, h] })
      : await normalsPng(pic.rgba, pic.w, pic.h, w, h, undefined, warp ? { warp: (F, fw, fh) => warp.AL.warpFull(F, fw, fh, ...warp.args) } : {});
    const path = await uploadWithRetry(io, paths.normals, n.bytes, "image/png");
    return { path, facing: Math.round(n.facing * 1000) / 1000, generated: [pic.w, pic.h], ...(warp ? { warped: true } : {}) };
  } catch (e) {
    console.warn(`${MODULE_ID} | depth normals not saved: ${paths.normals}`, e);
    return { error: String(e?.message ?? e) };
  }
}

/** 2026-12-09: where the align warp of a map is kept (`…_depth.png` -> `…_warp.json`, align.mjs warpRecord). */
export const warpPathOf = (depthPath) => String(depthPath ?? "").replace(/_depth\.png$/i, "_warp.json");

/**
 * 2026-12-09: keep the warp (alignGenerative `{args, AL}`) of a map warped onto its picture whose NB3 normals may still come
 * (a batch's normals line applied after its depth line): attachNormals gives them the very same geometry from it. Written
 * only for a map that names its kept paid picture (the pairing is by that name) and got no normals. Never throws: path or null.
 */
async function keepWarp(io, depthPath, warp, w, h) {
  if (!warp?.args || typeof warp.AL?.warpRecord !== "function") return null;
  try {
    const rec = warp.AL.warpRecord(warp.args, w, h);
    return await uploadWithRetry(io, warpPathOf(depthPath), new TextEncoder().encode(JSON.stringify(rec)), "application/json", { delays: [] });
  } catch (e) {
    console.warn(`${MODULE_ID} | depth align warp not kept: ${warpPathOf(depthPath)}`, e);
    return null;
  }
}

/** v7: the sidecar's record of a saved normals file (Map Parallax reads `path` and `encoding`). */
const normalsMeta = (n, candidate) => ({ path: n.path, encoding: NORMALS_ENCODING.id, decode: NORMALS_ENCODING.decode, size: null, generated: n.generated, facing: n.facing, candidate: candidate ?? null, ...(n.warped ? { warped: true } : {}) });

/** v7: a sidecar's normals record when it is a usable one (a path, our encoding), else null. */
const normalsRecordOf = (meta) => {
  const n = meta && typeof meta === "object" ? meta.normals : null;
  return n && typeof n === "object" && typeof n.path === "string" && n.path && n.encoding === NORMALS_ENCODING.id ? n : null;
};

/**
 * 2026-12-09 (owner: "why do we drop normals when we have them"): a NEW depth version made from an existing map (Align to
 * picture, a token's crop, a composite) gets that map's normals with exactly the depth's geometry (`warp` / `map`, saveNormals),
 * saved under the new version's names and recorded in its sidecar. `src` = the source map's normals record (normalsRecordOf).
 * Never throws: {record} (the new sidecar's `normals`, `from` = the source normals file) or {error}.
 */
async function carryNormals({ src, io, load, decode, paths, w, h, warp = null, map = null }) {
  let blob = null;
  try { blob = (await load(normalizeImagePath(src.path) || src.path))?.blob ?? null; }
  catch (e) { console.warn(`${MODULE_ID} | depth normals not read: ${src.path}`, e); }
  if (!blob) return { error: "The source map's normals file could not be read." };
  const n = await saveNormals({ io, decode, blob, paths, w, h, warp, map });
  if (!n.path) return { error: n.error };
  const warped = !!(n.warped || src.warped);
  return { record: { ...normalsMeta({ ...n, warped }, src.candidate ?? null), size: [w, h], from: normalizeImagePath(src.path) || src.path } };
}

export async function runDepth({ path, depth, typeKey = "", ui = {}, signal = null, recover = null, maskA = null, noDownload = false, maxSide = 0, tiles = false, level = false, view = "", subject = null, deps = {} }) {
  if (!game.user.isGM) throw new Error("Only a GM can add depth.");
  const io = deps.io ?? foundryIO;
  const index = deps.index ?? depthIndex;
  const load = deps.loadImage ?? loadImage;
  const decode = deps.decode ?? decodeBlob;
  const clock = deps.now ?? (() => Date.now());
  const aborted = () => !!signal?.aborted;
  const cancelled = () => Object.assign(new Error("Cancelled."), { name: "AbortError", cancelled: true });
  const t = {};
  const status = (c, d) => ui.status?.(c, d);
  const waitModel = () => status("waitModel");   // a model step waits for another model of this page (gpu-hold.mjs modelSlot)
  const key = index.keyOf(path);
  if (!key) throw new Error("No image path.");
  status("read");
  let t0 = now();
  // api.depth v3 (2026-12-04, scene maps): `maxSide` = the picture is read (and its map saved) at most that long; the map
  // keeps the picture's shape, so a consumer that stretches it over the picture (Map Parallax) needs nothing else
  const img = await load(key, maxSide > 0 ? { maxSide } : undefined);
  t.readMs = now() - t0;
  const engine = recover ? "generative" : depth.engine;
  // the paid engines share one path (estimate, the GM's yes, the kept picture, the alignment check); a Runware map is stored
  // like an image model's (file / sidecar engine "generative", D235 sweep, realign), its model label names Runware
  const paidRun = engine === "generative" || engine === "runware";
  const fileEngine = paidRun ? "generative" : engine;
  const runAt = clock();
  const runId = runAt.toString(36);
  const E = deps.engine ?? (await import("./engine.mjs"));
  // 2026-12-06 (owner): a free run (the browser engine) gets a call-log row like a paid call, so the log says which engine
  // made the map: a saved map "ok", a failure or cancel once the model has started "error" / "cancelled" (paid calls are
  // logged the same way once sent); stops before the model runs (plan, download, swap) write nothing. Test harnesses that
  // inject their own file I/O pass `deps.log` to see the row (never the real log). Never awaited: the log never slows a run.
  const freeLog = !paidRun ? (deps.log ?? (deps.io ? null : logFreeDefault)) : null;
  let freeT0 = null;
  const logFree = (status, err) => {
    if (!freeLog || freeT0 == null) return;
    const durationMs = now() - freeT0;
    freeT0 = null;   // one row per run
    try {
      Promise.resolve(freeLog(freeRunEntry({
        kind: "depth", model: res.model ?? plan?.primary?.label ?? "", route: res.device ?? plan?.primary?.device ?? "", status, error: err,
        size: `${img.w}x${img.h}`, durationMs, typeKey, docUuid: subject?.uuid, docName: subject?.name || depthPathsFor(key).base,
        target: subject?.target, caller: subject?.caller ?? "depth"
      }))).catch((e) => console.warn(`${MODULE_ID} | depth: call log`, e));
    } catch (e) { console.warn(`${MODULE_ID} | depth: call log`, e); }
  };
  const gpu = await E.probeWebGPU();
  const res = { source: key, key, engine, runId, rev: runAt, w: img.w, h: img.h, gpu, notes: [], timings: t };
  if (img.srcW && (img.srcW !== img.w || img.srcH !== img.h)) res.sourceSize = [img.srcW, img.srcH];

  // mask plan (both engines can use the local BiRefNet)
  const plan = planBrowserRun(depth, gpu);
  res.notes.push(...plan.notes.filter((n) => n !== "maskUnsupported" || tellOnce("maskUnsupported")));
  // 2026-11-30 pipeline: the caller's own figure mask (the portrait's cutout, same frame) replaces the BiRefNet mask
  // ("one ToonOut mask for the cutout and the depth"); a mask of another size is ignored
  let ownMask = maskA && maskA.length === img.w * img.h ? maskA : null;
  if (ownMask) { plan.mask = null; res.notes.push("ownMask"); }
  // 2026-12-09 (owner: cut-out tokens barely moved): a TOKEN picture (subject.target "token": the automatic token depth, the
  // readiness board, api.depth.run / the depth window on a token's picture, isTokenPicture) that is an object on a transparent
  // background (img/alpha-shape.mjs "cutout": a vehicle from above, a cut-out figure) has its own alpha as the figure mask
  // (exact: no BiRefNet run) and its map spans the object's own relief (post objectRange), not "object vs. the invisible
  // background" (the token parallax moves a cut-out's object over the ground: token-core CUTOUT). Round tokens, full pictures
  // and every other picture (portraits, Talking Heads busts, tiles, scene maps) as before.
  const cutout = !ownMask && subject?.target === "token" && rgbaShape(img.rgba, img.w, img.h).shape === "cutout";
  if (cutout) { ownMask = alphaOf(img.rgba, img.w * img.h); plan.mask = null; res.cutout = true; res.notes.push("cutout"); }

  // downloads the GM has to agree to (first use only)
  const steps = engine === "browser" ? [plan.primary, plan.mask].filter(Boolean) : [plan.mask].filter(Boolean);
  if (engine === "browser" && plan.error) throw Object.assign(new Error(plan.error), { code: plan.error });
  // the chosen model cannot run here and another one would take over: asked BEFORE any download, never silent; a caller
  // without the question (API, readiness) stops with a clear error instead
  if (engine === "browser" && plan.swap && !(await ui.confirmSwap?.(plan.swap, plan.primary))) {
    throw Object.assign(new Error(`${plan.swap.from} cannot run here (${plan.swap.reason}); ${plan.swap.to} was not used.`), { code: "modelSwapDeclined", swap: plan.swap });
  }
  let missing = [];
  for (const s of steps) if (!(await E.isCached(s.repo, s.dtype, s.file)) && !E.isLoaded?.(s.repo, s.dtype, s.device, s === plan.mask ? "background-removal" : (s.task ?? "depth-estimation"))) missing.push(s);
  // 2026-11-30 pipeline (D14): never a download from an automatic run: a missing mask model is simply left out, a missing
  // depth model stops the run with code "needsDownload" (the GM downloads it once from the depth window)
  if (missing.length && noDownload) {
    if (missing.every((s) => s === plan.mask)) { plan.mask = null; res.notes.push("maskSkipped"); missing = []; }
    else throw Object.assign(new Error("The depth model is not downloaded yet."), { code: "needsDownload", items: missing });
  }
  if (missing.length && !(await ui.confirmDownload?.(missing))) throw cancelled();
  // downloads audit step 3: only the models the GM just agreed to may come from Hugging Face (moinen-assets, pinned commit)
  const agreed = new Set(missing);
  if (aborted()) throw cancelled();

  let D, modelSize = 518, paid = null, alignWarp = null;
  if (recover) {
    // W6-R: save again from the stored paid picture: no generation, no cost
    status("post");
    // D236: a kept picture already emptied (a map from it was saved meanwhile, D235) is not decoded as a 1x1 "map": the
    // saved map made from it becomes the image's map again (no new file, no cost)
    const candPath = recover.candidatePath ? normalizeImagePath(recover.candidatePath) : null;
    const emptied = !recover.blob && candPath && parseCandidate(candPath) && isTombSize(await sizeOf(io, candPath));
    const blob = emptied ? null : recover.blob ?? (candPath ? (await load(candPath)).blob : null);
    const pic = blob ? await decode(blob) : null;
    if (emptied || (!recover.blob && blob && candPath && isTombPicture(pic))) {
      const saved = await savedMapOfCandidate({ key, cand: candPath, io, readJson: deps.readJson ?? fetchJson, loadBytes: deps.loadBytes ?? fetchBytes, img });
      if (!saved) throw Object.assign(new Error("The paid picture was emptied and no saved map made from it was found."), { code: "candidateEmptied", path: candPath });
      Object.assign(res, saved.res, { model: recover.model ?? saved.res.model ?? "generative", device: "api", cost: 0, recovered: true, candidatePath: candPath });
      res.notes.push("recoveredSavedMap");
      try { await index.remember(res.key, saved.entry); } catch (e) { console.warn(`${MODULE_ID} | depth index not updated`, e); }
      try { globalThis.Hooks?.callAll?.("moinensAiGen.depthSaved", { key, depth: res.depthPath, format: res.format }); } catch (e) { console.warn(`${MODULE_ID} | depthSaved hook`, e); }
      status("done");
      return res;
    }
    if (!blob) throw new Error("The paid picture is not available any more.");
    if (!(pic?.w > 0 && pic?.h > 0)) throw new Error("The stored picture could not be read.");
    const dec = pictureToDepth(pic.rgba, pic.w, pic.h, img.w, img.h);
    D = dec.D;
    if (dec.code === "metric") { res.code = "metric"; res.metric = dec.info; }
    modelSize = Math.min(pic.w, pic.h);
    // v7: the run's normals picture: given, else kept next to the depth picture's name (a batch line, an earlier Now run)
    let normals = recover.normals ?? null;
    if (!normals?.blob && !normals?.candidatePath && candPath) {
      try { const c = await normalsCandidateOf(candPath, io); if (c) normals = { candidatePath: c }; } catch { normals = null; }
    }
    paid = { ...recover, blob, returned: { w: pic.w, h: pic.h }, normals };
    Object.assign(res, { model: recover.model ?? (recover.estimate ? `${recover.estimate.modelLabel} (${recover.estimate.provider})` : "generative"), device: "api", dtype: recover.estimate?.quality ?? "", cost: 0, recovered: true, candidatePath: recover.candidatePath ?? null, returned: paid.returned });
    res.notes.push("recovered");
  } else if (paidRun) {
    const G = deps.generative ?? (await import("./generative.mjs"));
    const gdeps = deps.genDeps ?? (await (async () => {
      const F = await import("../generate-flow.mjs");
      const { estimateSettings } = await import("../ref-convert.mjs");
      const { updateCall } = await import("../call-log.mjs");
      return { estimate: (cfg, refCount = 1, o) => F.estimateInfo(cfg, refCount, "sync", o), execute: (args) => F.executeGeneration({ ...args, resume: false }), prices: estimateSettings(), runware: runwareDepthCall,
        note: (logId, resultPath) => updateCall(logId, { resultPath }) };
    })());
    // W6-M: optional style-example depth map (path in the Depth settings), loaded before the estimate so its size is costed
    let style = null;
    const stylePath = engine === "runware" ? "" : depth.gen?.styleRef ?? "";   // Runware takes no style example
    if (stylePath) {
      try { style = { ...(await load(normalizeImagePath(stylePath) || stylePath)), path: stylePath }; }
      catch (e) {
        console.warn(`${MODULE_ID} | depth style example ${stylePath}`, e);
        throw Object.assign(new Error(`Style example: ${e?.message ?? e}`), { code: "styleRef" });
      }
    }
    status("generate");
    const stem = depthPathsFor(key).stem;
    const r = await G.runGenerativeDepth({ depth, typeKey, name: depthPathsFor(key).base, img, style, view }, {
      ...gdeps,
      confirm: (est) => ui.confirmPaid ? ui.confirmPaid(est) : Promise.resolve(false),
      decode,
      signal,
      // W6-R: the paid picture goes to disk first (kept until a map from it is saved; the server cannot delete files)
      keep: async (blob) => {
        const ext = MIME_EXT[blob.type] ?? "png";
        const p = `${DEPTH_CANDIDATE_DIR}/${stem}.${runId}.${ext}`;
        return uploadWithRetry(io, p, new Uint8Array(await blob.arrayBuffer()), blob.type || "image/png");
      },
      // v7: the NB3 normals picture, kept under the same `<stem>.<run>` in its own folder (the depth sweep never lists it)
      keepNormals: async (blob) => {
        const ext = MIME_EXT[blob.type] ?? "png";
        return uploadWithRetry(io, `${NORMALS_CANDIDATE_DIR}/${stem}.${runId}.${ext}`, new Uint8Array(await blob.arrayBuffer()), blob.type || "image/png");
      }
    });
    D = r.D;
    if (r.code === "metric") { res.code = "metric"; res.metric = r.metric; }
    modelSize = Math.min(r.returned.w, r.returned.h);
    t.generateMs = r.ms;
    paid = { blob: r.blob, candidatePath: r.candidatePath, keepError: r.keepError, cost: r.cost, estimate: r.estimate, returned: r.returned, normals: r.normals?.blob ? { blob: r.normals.blob, candidatePath: r.normals.candidatePath } : null };
    if (r.normals?.error) { res.normalsError = r.normals.error; res.notes.push("normalsFailed"); }
    Object.assign(res, { model: `${r.estimate.modelLabel} (${r.estimate.provider})`, device: "api", dtype: r.estimate.quality, cost: r.cost, estimate: r.estimate, returned: r.returned, styleRef: style ? stylePath : null, candidatePath: r.candidatePath });
    if (r.keepError) res.notes.push("candidateNotKept");
  } else {
    status("depth");
    freeT0 = now();
    // v3 `tiles`: the whole picture + overlapping tiles (tiles.mjs) when it is big enough; status "tile" {tile, tiles} per tile
    let r;
    try {
      r = await E.estimateDepth(plan, img, { onProgress: ui.progress, onStep: (s) => status("load", s), onWait: waitModel, confirmStep: (s) => ui.confirmDownload ? ui.confirmDownload([s]) : Promise.resolve(false), allowDownload: (s) => agreed.has(s), signal,
        ...(tiles ? { tiles: true, onTile: (p) => status("tile", p) } : {}) });
    } catch (e) { logFree(freeStatusOf(e), e?.message ?? e); throw e; }
    D = r.D;
    modelSize = r.step.resolution ?? 518;
    // tiles: one model pixel covers side / resolution picture pixels (not the whole picture's short side)
    if (r.tiles) { modelSize = Math.max(1, Math.round((Math.min(img.w, img.h) * modelSize) / r.tiles.side)); res.tiles = r.tiles; }
    t.loadMs = r.loadMs; t.inferMs = r.inferMs;
    Object.assign(res, { model: r.step.label, repo: r.step.repo, device: r.step.device, dtype: r.step.dtype, resolution: r.step.resolution, reused: r.reused, fallbackErrors: r.errors });
  }
  res.raw = D;

  // W6-R: from here on a generative result is paid for: every failure carries `recover` (save again, no new call)
  const withRecover = (e) => {
    if (paid && e && typeof e === "object" && !e.recover) {
      e.recover = { blob: paid.blob, candidatePath: paid.candidatePath ?? null, cost: paid.cost ?? 0, estimate: paid.estimate ?? null, model: res.model, ...(paid.normals ? { normals: paid.normals } : {}) };
    }
    return e;
  };
  try {
    if (aborted()) throw cancelled();
    let A = ownMask;
    if (plan.mask) {
      status("mask");
      const m = await E.figureMask(plan.mask, img, { onProgress: ui.progress, onWait: waitModel, onGo: () => status("mask"), allowDownload: agreed.has(plan.mask), signal });
      A = m.A;
      t.maskLoadMs = m.loadMs; t.maskInferMs = m.inferMs;
      res.mask = { model: plan.mask.label, repo: plan.mask.repo, device: plan.mask.device, dtype: plan.mask.dtype, ok: !!A, error: m.error };
    }
    if (aborted()) throw cancelled();

    // 2026-11-29: an image model re-draws the figure, so a generative map is checked against the picture and warped onto
    // its figure when it is off (align.mjs). Never rejected (owner): a map still off is saved with a warning + numbers.
    // 2026-12-14 (owner: "stop aligning by yourself"): only when the run's tick says so (legacy, off by default)
    if (paidRun && depth.gen?.align === true) {
      status("align");
      t0 = now();
      const r = await alignGenerative({ D, img, key, mask: A, plan, E, io, load, decode, deps });
      t.alignMs = now() - t0;
      D = r.D;
      if (r.warp) alignWarp = r.warp;
      res.align = r.info;
      res.notes.push(r.note);
      // ui.quietAlign (2026-11-30, character pipeline): the caller shows the misfit in its own words (no toast with IoU / px)
      if (r.note === "alignWarn" && !ui.quietAlign) {
        try { globalThis.ui?.notifications?.warn?.(globalThis.game?.i18n?.format?.("AIIMG.DepthRun.Note.alignWarn", r.info) ?? `Depth map still misaligned: ${r.info.summary}`, { permanent: true }); } catch { /* no UI (tests) */ }
      }
    }

    status("post");
    // 2026-12-03: post-processing + the file's bytes in the depth worker when there is one (seconds of CPU and several
    // full-size float arrays at a big picture: off Foundry's main thread; engine.mjs postDepth, infer.mjs postAndEncode)
    const fmt = depth.output.format === "png-rg16" ? "png-rg16" : "png16";
    // 2026-12-06: `level` (a scene map: its sloping floor taken away) and the relief check: a map with no relief (one value,
    // or only a smooth slope) is never saved, so it never becomes the image's map (a paid one keeps `recover`)
    // 2026-12-14 (owner: walls waved): never a map an image model drew: it is straight from above, the floor fit invents a tilt
    const post = { ...depth.post, check: true, ...(level && engine !== "generative" ? { level: true } : {}), ...(cutout ? { objectRange: true } : {}) };
    const p = await (E.postDepth ?? postAndEncode)({ D, w: img.w, h: img.h, mask: A, rgba: depth.post.guided ? img.rgba : null, post, modelSize, fmt, maskChannel: !!depth.output.maskChannel }, { onWait: waitModel, onGo: () => status("post") });
    t.postMs = p.postMs;
    res.postSteps = p.steps;
    if (p.flat) throw Object.assign(new Error(p.why === "ramp" ? "The depth map has no relief (only a smooth slope); it was not saved." : "The depth map is flat (no depth difference); it was not saved."), { code: p.why === "ramp" ? "flatRamp" : "flat" });
    const lv = p.steps?.find((x) => x.name === "level")?.info;
    if (lv?.leveled) { res.leveled = lv.tilt; res.notes.push("leveled"); }

    status("save");
    const bytes = p.bytes;
    t.encodeMs = p.encodeMs;
    t0 = now();
    // W6-R: new names for every run; a name already on disk (hand-made file, earlier run) is never reused
    const dir = depthPathsFor(key).dir;
    await io.ensureDir(dir);
    const listed = await io.list(dir);
    const paths = freeRunPaths(key, fileEngine, runId, listed);
    res.paths = paths;
    res.depthPath = await uploadWithRetry(io, paths.depth, bytes, "image/png");
    if (p.maskBytes) res.maskPath = await uploadWithRetry(io, paths.mask, p.maskBytes, "image/png");
    // v7: NB3 surface normals next to the map, at its size (a failure keeps the map: note "normalsFailed")
    let normals = null;
    if (paid?.normals?.blob || paid?.normals?.candidatePath) {
      const nb = paid.normals.blob ?? (await load(paid.normals.candidatePath).then((x) => x.blob).catch(() => null));
      const n = nb ? await saveNormals({ io, decode, blob: nb, paths, w: img.w, h: img.h, warp: alignWarp }) : { error: "The normals picture is not available any more." };
      if (n.path) { normals = { ...normalsMeta(n, paid.normals.candidatePath), size: [img.w, img.h] }; res.normalsPath = n.path; }
      else { res.normalsError = n.error; res.notes.push("normalsFailed"); }
    }
    // 2026-12-09: a warped paid map keeps its warp: normals that come later (a batch's normals line, a normals-only run,
    // 2026-12-14) get the very same geometry from it (attachNormals)
    const warpFile = alignWarp && res.candidatePath ? await keepWarp(io, res.depthPath, alignWarp, img.w, img.h) : null;
    const meta = {
      v: 2, module: MODULE_ID, source: key, depth: res.depthPath, run: paths.run, rev: runAt, createdAt: new Date(runAt).toISOString(),
      size: [img.w, img.h], ...(res.sourceSize ? { sourceSize: res.sourceSize } : {}), ...(res.tiles ? { tiles: res.tiles } : {}), near: "bright",
      encoding: fmt === "png-rg16" ? { format: "png-rg16", decode: "d = (r*255*256 + g*255) / 65535", mask: A && depth.output.maskChannel ? "B" : null } : { format: "png16", decode: "d = gray / 65535", mask: res.maskPath ?? null },
      engine: fileEngine, ...(engine === "runware" ? { provider: "runware" } : {}), model: res.model, repo: res.repo, device: res.device, dtype: res.dtype, resolution: res.resolution,
      ...(paidRun ? { generated: res.returned ? [res.returned.w, res.returned.h] : null, styleRef: res.styleRef ?? null, candidate: res.candidatePath ?? null, recovered: !!recover } : {}),
      ...(res.code === "metric" ? { code: "metric", metric: res.metric } : {}), ...(normals ? { normals } : {}),
      maskModel: res.mask?.ok ? res.mask.repo : ownMask ? "cutout" : null, ...(cutout ? { cutout: true } : {}), post: depth.post, ...(res.leveled ? { leveled: res.leveled } : {}),
      ...(res.align ? { align: warpFile ? { ...res.align, warpFile } : res.align } : {}), timings: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Math.round(v ?? 0)]))
    };
    // the sidecar has a fresh name, so it is written next to its own map; if it still fails the map is fine and the
    // index records "no sidecar" (loaders then use the index format)
    try {
      res.metaPath = await uploadWithRetry(io, paths.meta, new TextEncoder().encode(JSON.stringify(meta, null, 2)), "application/json", { delays: [] });
    } catch (e) {
      console.warn(`${MODULE_ID} | depth sidecar not written: ${paths.meta}`, e);
      res.notes.push("metaFailed");
      res.metaPath = null;
    }
    t.uploadMs = now() - t0;
    res.format = fmt;
    // W6-N: remember image -> map in the shared world index: every client's sheet portrait and token finds it.
    // W6-R: rev = this run (consumers refresh), the format actually written, sidecar only when it exists.
    try {
      await index.remember(key, { depth: res.depthPath, format: fmt, mask: res.maskPath ?? null, sidecar: !!res.metaPath, rev: runAt });
    } catch (e) { console.warn(`${MODULE_ID} | depth index not updated`, e); }
    // B3 (2026-11-30): listeners (the cutout's Talking Heads bust) pick up a map made after them
    try { globalThis.Hooks?.callAll?.("moinensAiGen.depthSaved", { key, depth: res.depthPath, format: fmt }); } catch (e) { console.warn(`${MODULE_ID} | depthSaved hook`, e); }
    // D237: the image's map changed: its kept paid pictures nothing can use any more are emptied (never fails the run)
    res.candidates = await sweepDepthCandidates({ keys: [key], deps: { io, index, readJson: deps.readJson } });
    // v7: the kept normals picture is in the saved normals file now: emptied (never fails the run)
    if (normals?.candidate && res.metaPath && typeof io.tombstone === "function") {
      try { await io.tombstone(normals.candidate); } catch (e) { console.warn(`${MODULE_ID} | depth: emptying ${normals.candidate}`, e); }
    }
    res.depth = p.depth;
    res.maskA = A;
    res.bytes = bytes.length;
    logFree("ok");
    status("done");
    return res;
  } catch (e) {
    logFree(freeStatusOf(e), e?.message ?? e);
    throw withRecover(e);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// 2026-11-29: align an EXISTING generative map (made before the automatic alignment, or accepted as it was). Free:
// no paid call, no download. Source = the kept paid picture (`_candidates/depth/`) when it is still there (same
// post-processing as the original run), else the saved map itself (already post-processed: only warped). The result is
// a NEW map version (new run name, the original file stays) that becomes the image's active map. Never rejected (owner):
// a map still off after the warp is saved with a warning; when the warp does not help at all nothing new is written and
// the active map stays (with the same warning).
// ---------------------------------------------------------------------------------------------------------------

/** Sidecar path of a W6-R map (`…_depth.png` -> `…_depth.json`). */
export const sidecarPathOf = (depthPath) => String(depthPath ?? "").replace(/_depth\.png$/i, "_depth.json");

const fetchJson = async (path) => (await fetchPath(path, { cache: "no-cache" })).res.json();
const fetchBytes = async (path) => new Uint8Array(await (await fetchPath(path, { cache: "no-cache" })).res.arrayBuffer());

/**
 * The image's active map (or `depthPath`) when it is a generative one, else null. Engine from the sidecar, else from
 * the W6-R file name. @returns {Promise<{key, depthPath, metaPath, format, run, meta}|null>}  meta = sidecar or null
 */
export async function activeGenerativeMap(path, { index = depthIndex, readJson = fetchJson, depthPath = null } = {}) {
  const key = index.keyOf(path);
  if (!key) return null;
  let info = null;
  if (!depthPath) {
    info = await index.lookup(key);
    depthPath = info?.depth ?? null;
  }
  if (!depthPath) return null;
  depthPath = normalizeImagePath(depthPath);
  const parsed = parseRunFile(depthPath, depthPathsFor(key).prefix);
  // a sidecar is asked for only when it should exist (W6-R name, or the index says so): no 404 noise
  const metaPath = parsed ? sidecarPathOf(depthPath) : (info?.sidecar ? depthPathsFor(key).legacy.meta : null);
  let meta = null;
  if (metaPath && !(info && !info.sidecar)) {
    try { meta = await readJson(metaPath); } catch { meta = null; }
    if (!meta || typeof meta !== "object") meta = null;
  }
  const engine = meta?.engine ?? parsed?.engine ?? null;
  if (engine !== "generative") return null;
  return { key, depthPath, metaPath: meta ? metaPath : null, format: meta?.encoding?.format ?? info?.format ?? null, run: parsed?.run ?? meta?.run ?? null, meta };
}

/**
 * D236: the kept paid picture of a generative map that is still a real picture (candidateFor, skipping tombstones: HEAD
 * size <= CANDIDATE_TOMB_MAX_BYTES), or null.
 */
export async function liveCandidateFor(key, map, io) {
  const listed = new Set(await io.list(DEPTH_CANDIDATE_DIR));
  for (let i = 0; i < 4; i++) {
    const c = candidateFor(key, map, listed);
    if (!c) return null;
    if (!isTombSize(await sizeOf(io, c))) return c;
    listed.delete(c);
  }
  return null;
}

const sizeOf = async (io, p) => { try { return (await io.size?.(p)) ?? null; } catch { return null; } };

/**
 * Align the image's active generative map (or `depthPath`) to the picture and save the result as a new version.
 * `depth` = depth settings (only the local model, for a reference run that needs no download, and `post` for maps
 * without a sidecar). `ui.status(code)`. `deps` (tests): {loadImage, loadBytes, readJson, decode, engine, io, index,
 * now, align}.
 * @returns {Promise<object>} like runDepth's result, plus `realign` {of, from, candidatePath, saved, previous};
 *   `saved: false` = nothing new written (already lined up, nothing to compare with, or the warp did not help): the
 *   active map stays and there is no depthPath.
 */
export async function realignDepth({ path, depthPath = null, depth = {}, ui = {}, deps = {} }) {
  if (!game.user.isGM) throw new Error("Only a GM can add depth.");
  const io = deps.io ?? foundryIO;
  const index = deps.index ?? depthIndex;
  const load = deps.loadImage ?? loadImage;
  const loadBytes = deps.loadBytes ?? fetchBytes;
  const decode = deps.decode ?? decodeBlob;
  const clock = deps.now ?? (() => Date.now());
  const status = (c, d) => ui.status?.(c, d);
  const t = {};
  const key = index.keyOf(path);
  if (!key) throw new Error("No image path.");
  const map = await activeGenerativeMap(key, { index, readJson: deps.readJson ?? fetchJson, depthPath });
  if (!map) {
    throw Object.assign(new Error(depthPath ? "This depth map was not made by the generative engine." : "This image has no generative depth map."), { code: depthPath ? "realignNotGenerative" : "realignNoMap" });
  }
  const meta = map.meta ?? {};
  status("read");
  let t0 = now();
  const img = await load(key);
  t.readMs = now() - t0;
  const runAt = clock();
  const runId = runAt.toString(36);
  const res = { source: key, key, engine: "generative", runId, rev: runAt, w: img.w, h: img.h, notes: [], timings: t, model: meta.model ?? "generative", device: "api", dtype: meta.dtype ?? "", cost: 0 };

  // source: the kept paid picture (raw, post-processed like the original run) or the saved map (warp only)
  // a map already warped at generation is the aligned version of its picture: starting again from the raw picture
  // would only repeat that warp, so the saved map is the source then (a newer reference can still move it)
  // D236: a picture already emptied (tombstone: HEAD size, or a 1x1 picture when the server gave no size) is skipped:
  // the saved map is the source then, as for a picture that is gone
  let candidatePath = meta.align?.warped ? null : await liveCandidateFor(key, map, io);
  const fmtIn = map.format === "png-rg16" ? "png-rg16" : "png16";
  let D, A = null, modelSize = 518;
  if (candidatePath) {
    const pic = await decode((await load(candidatePath)).blob);
    if (isTombPicture(pic)) candidatePath = null;
    else {
      D = pictureToDepth(pic.rgba, pic.w, pic.h, img.w, img.h).D;
      const g = Array.isArray(meta.generated) && meta.generated.length === 2 && meta.generated.every((v) => v > 0) ? meta.generated : [pic.w, pic.h];
      modelSize = Math.min(...g);
      res.candidatePath = candidatePath;
    }
  }
  const from = candidatePath ? "candidate" : "map";
  // the saved map: the source when the picture is gone, and the carrier of the original figure mask (rg16 channel B)
  if (!candidatePath || (fmtIn === "png-rg16" && meta.encoding?.mask === "B")) {
    const PC = await import("../parallax/parallax-core.mjs");
    const d = PC.depthFromPng(await PC.decodePng(await loadBytes(map.depthPath)), { hint: fmtIn });
    const fit = (M) => (d.w === img.w && d.h === img.h ? M : resizeBilinear(M, d.w, d.h, img.w, img.h));
    if (!candidatePath) D = fit(d.D);
    if (d.mask) A = fit(d.mask);
  }
  // a separate mask file of the original run (png16 + mask) = the picture's figure mask (the best reference)
  const maskFile = typeof meta.encoding?.mask === "string" && meta.encoding.mask.endsWith(".png") ? meta.encoding.mask : null;
  if (!A && maskFile) {
    try {
      const m = await decode((await load(maskFile)).blob);
      const M = new Float32Array(m.w * m.h);
      for (let i = 0; i < M.length; i++) M[i] = m.rgba[i * 4] / 255;
      A = m.w === img.w && m.h === img.h ? M : resizeBilinear(M, m.w, m.h, img.w, img.h);
    } catch (e) { console.warn(`${MODULE_ID} | realign: mask ${maskFile}`, e); }
  }
  res.realign = { of: map.depthPath, from, candidatePath: candidatePath ?? null, saved: false, previous: meta.align?.status ?? null };
  res.notes.push(from === "candidate" ? "realignCandidate" : "realignMap");

  status("align");
  t0 = now();
  const E = deps.engine ?? (await import("./engine.mjs"));
  let plan = null;
  try { res.gpu = await E.probeWebGPU(); plan = planBrowserRun(depth, res.gpu); } catch { plan = null; }
  const al = await alignGenerative({ D, img, key, mask: A, plan, E, io, load, decode, deps });
  t.alignMs = now() - t0;
  res.align = al.info;
  const warn = () => {
    try { globalThis.ui?.notifications?.warn?.(globalThis.game?.i18n?.format?.("AIIMG.DepthRun.Note.alignWarn", al.info) ?? `Depth map still misaligned: ${al.info.summary}`, { permanent: true }); } catch { /* no UI (tests) */ }
  };
  if (!al.info.warped) {
    // nothing moved: no duplicate file, the active map stays; a map still off gets the owner's warning (never rejected)
    // edge check only / nothing to measure = no reference: say how to get one (a browser-engine map of the picture)
    const noRef = al.info.reference === "none" || al.info.status === "unchecked";
    res.notes.push(noRef ? "realignNoRef" : al.note === "alignWarn" ? "realignNoGain" : "realignSame");
    if (al.note === "alignWarn") warn();
    status("done");
    return res;
  }
  res.notes.push(al.note);
  if (al.note === "alignWarn") warn();
  D = al.D;

  // a cut-out's map (2026-12-09) is post-processed again over the object only, like its first run
  const post = { ...(meta.post && typeof meta.post === "object" ? meta.post : (depth.post ?? {})), ...(meta.cutout ? { objectRange: true } : {}) };
  if (from === "candidate") {
    status("post");
    t0 = now();
    const guide = post.guided ? luminance(img.rgba, img.w, img.h) : null;
    const p = postProcess(D, { w: img.w, h: img.h, mask: A, guide, post, modelSize, now });
    t.postMs = now() - t0;
    if (p.flat) throw Object.assign(new Error("The depth map is flat (no depth difference)."), { code: "flat" });
    D = p.depth;
    res.postSteps = p.steps;
  } else {
    // the saved map was post-processed already: warped values only (bilinear, never outside 0..1)
    for (let i = 0; i < D.length; i++) D[i] = D[i] < 0 ? 0 : D[i] > 1 ? 1 : D[i];
  }

  status("save");
  t0 = now();
  const fmt = fmtIn;
  const keepMask = fmt === "png-rg16" && meta.encoding?.mask === "B" ? A : null;
  const bytes = fmt === "png-rg16" ? await encodeDepthRG16(D, keepMask, img.w, img.h) : await encodeDepthPng16(D, img.w, img.h);
  t.encodeMs = now() - t0;
  t0 = now();
  const dir = depthPathsFor(key).dir;
  await io.ensureDir(dir);
  const listed = new Set(await io.list(dir));
  listed.add(map.depthPath);   // never the original's name, even when the listing missed it
  const paths = freeRunPaths(key, "generative", runId, listed);
  res.paths = paths;
  res.depthPath = await uploadWithRetry(io, paths.depth, bytes, "image/png");
  const maskPath = fmt === "png16" && maskFile ? maskFile : null;   // the original mask file still fits the picture
  // 2026-12-09: the source map's normals (NB3) get the very same warp and go with the new version (never the old file: it
  // fits the old geometry); one that cannot be carried is left out (note "normalsFailed"), never kept stale
  const srcNormals = normalsRecordOf(meta);
  let normals = null;
  if (srcNormals) {
    const c = await carryNormals({ src: srcNormals, io, load, decode, paths, w: img.w, h: img.h, warp: al.warp ?? null });
    if (c.record) { normals = c.record; res.normalsPath = c.record.path; }
    else { res.normalsError = c.error; res.notes.push("normalsFailed"); }
  }
  // 2026-12-09: the warp is kept for normals that come later (attachNormals: a batch's normals line, a normals-only run)
  const warpFile = candidatePath ?? meta.candidate ? await keepWarp(io, res.depthPath, al.warp, img.w, img.h) : null;
  const side = {
    ...meta, v: 2, module: MODULE_ID, source: key, depth: res.depthPath, run: paths.run, rev: runAt, createdAt: new Date(runAt).toISOString(),
    size: [img.w, img.h], near: "bright",
    encoding: fmt === "png-rg16" ? { format: "png-rg16", decode: "d = (r*255*256 + g*255) / 65535", mask: keepMask ? "B" : null } : { format: "png16", decode: "d = gray / 65535", mask: maskPath },
    engine: "generative", candidate: candidatePath ?? meta.candidate ?? null, recovered: false, post,
    align: warpFile ? { ...al.info, warpFile } : al.info, realign: { of: map.depthPath, from, at: new Date(runAt).toISOString() },
    timings: Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Math.round(v ?? 0)]))
  };
  if (normals) side.normals = normals;
  else delete side.normals;
  try {
    res.metaPath = await uploadWithRetry(io, paths.meta, new TextEncoder().encode(JSON.stringify(side, null, 2)), "application/json", { delays: [] });
  } catch (e) {
    console.warn(`${MODULE_ID} | depth sidecar not written: ${paths.meta}`, e);
    res.notes.push("metaFailed");
    res.metaPath = null;
  }
  t.uploadMs = now() - t0;
  res.format = fmt;
  res.maskPath = maskPath;
  res.realign.saved = true;
  try {
    await index.remember(key, { depth: res.depthPath, format: fmt, mask: maskPath, sidecar: !!res.metaPath, rev: runAt });
  } catch (e) { console.warn(`${MODULE_ID} | depth index not updated`, e); }
  // 2026-12-09: listeners learn of the new version like of any saved map; `of` = the version it replaces (Map Parallax moves the
  // scenes still on it to the new one, map-depth.mjs followNewVersion)
  try { globalThis.Hooks?.callAll?.("moinensAiGen.depthSaved", { key, depth: res.depthPath, format: fmt, of: map.depthPath, ...(normals ? { normals: normals.path } : {}) }); } catch (e) { console.warn(`${MODULE_ID} | depthSaved hook`, e); }
  // D237: a warped version is active now: the picture it was made from is not needed any more (never fails the realign)
  res.candidates = await sweepDepthCandidates({ keys: [key], deps: { io, index, readJson: deps.readJson ?? fetchJson } });
  res.depth = D;
  res.maskA = A;
  res.bytes = bytes.length;
  status("done");
  return res;
}

// ---------------------------------------------------------------------------------------------------------------
// 2026-11-30 pipeline (D6): a map made from another map without any model run, e.g. the token cut from the portrait:
// the token's map is the same crop of the portrait's map (free, no download, no paid call); phase 2: the composite
// with a background (engine "composite"). Saved like a run of the engine "crop" / "composite" (new names, sidecar with the source map) and remembered in the shared index.
// ---------------------------------------------------------------------------------------------------------------
/**
 * `normals` (2026-12-09): how this map was made from the map `from`, for its normals (NB3) when that map has them:
 * {w, h, fn(F, w, h, c)} = the source map's size and each normals component (w x h) -> this map's size (the same crop / blend
 * as the depth; carryNormals). Without it, or when `from` has no normals, nothing is read and the map has none (as before).
 * `deps` (tests): {io, index, now, readJson, loadImage, decode}.
 * @returns {Promise<{depthPath:string, metaPath:string|null, normalsPath?:string, normalsError?:string}>}
 */
export async function saveDerivedDepth({ path, D, w, h, from = "", crop = null, engine = "crop", normals: carry = null, deps = {} }) {
  if (!game.user.isGM) throw new Error("Only a GM can add depth.");
  const io = deps.io ?? foundryIO;
  const index = deps.index ?? depthIndex;
  const key = index.keyOf(path);
  if (!key) throw new Error("No image path.");
  const runAt = (deps.now ?? (() => Date.now()))();
  const bytes = await encodeDepthPng16(D, w, h);
  const dir = depthPathsFor(key).dir;
  await io.ensureDir(dir);
  const paths = freeRunPaths(key, engine, runAt.toString(36), await io.list(dir));
  const depthPath = await uploadWithRetry(io, paths.depth, bytes, "image/png");
  const out = { depthPath, metaPath: null };
  let normals = null;
  if (carry && typeof carry.fn === "function" && from) {
    const src = await normalsOfMap(from, { readJson: deps.readJson ?? fetchJson });
    if (src) {
      const c = await carryNormals({ src, io, load: deps.loadImage ?? loadImage, decode: deps.decode ?? decodeBlob, paths, w, h, map: carry });
      if (c.record) { normals = c.record; out.normalsPath = c.record.path; }
      else out.normalsError = c.error;
    }
  }
  const meta = { v: 2, module: MODULE_ID, source: key, depth: depthPath, run: paths.run, rev: runAt, createdAt: new Date(runAt).toISOString(),
    size: [w, h], near: "bright", encoding: { format: "png16", decode: "d = gray / 65535", mask: null }, engine, from, crop, ...(normals ? { normals } : {}) };
  try { out.metaPath = await uploadWithRetry(io, paths.meta, new TextEncoder().encode(JSON.stringify(meta, null, 2)), "application/json", { delays: [] }); }
  catch (e) { console.warn(`${MODULE_ID} | depth sidecar not written: ${paths.meta}`, e); }
  await index.remember(key, { depth: depthPath, format: "png16", mask: null, sidecar: !!out.metaPath, rev: runAt });
  try { globalThis.Hooks?.callAll?.("moinensAiGen.depthSaved", { key, depth: depthPath, format: "png16", ...(normals ? { normals: normals.path } : {}) }); } catch { /* no hooks (tests) */ }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// D235-D238 (2026-12-01): kept paid pictures (`_candidates/depth/`) that nothing can use any more are emptied
// (tombstones, rule in candidates.mjs). GM only. After every saved map / realign for that image, and once per page load
// for the whole folder when the depth window opens (sweepDepthCandidatesOnce).
// ---------------------------------------------------------------------------------------------------------------

/** Sidecars of the image's generative maps (rev >= `minRev`) in its depth folder: [{path, rev, n, meta}]. */
async function generativeSidecars(key, io, readJson, minRev = 0) {
  const paths = depthPathsFor(key);
  const out = [];
  for (const f of await io.list(paths.dir)) {
    const p = parseRunFile(f, paths.prefix);
    if (!p || p.kind !== "meta" || p.engine !== "generative" || p.rev < minRev) continue;
    let meta = null;
    try { meta = await readJson(f); } catch { meta = null; }
    if (meta && typeof meta === "object") out.push({ path: f, rev: p.rev, n: p.n, meta });
  }
  return out;
}

/**
 * D236: the newest saved map of `key` made from the kept picture `cand` (a sidecar names it and its map is listed), read
 * back for the window's preview. @returns {Promise<{res:object, entry:object}|null>}
 */
async function savedMapOfCandidate({ key, cand, io, readJson, loadBytes, img }) {
  const files = new Set(await io.list(depthPathsFor(key).dir));
  const found = (await generativeSidecars(key, io, readJson))
    .filter((s) => typeof s.meta.candidate === "string" && normalizeImagePath(s.meta.candidate) === cand)
    .map((s) => ({ ...s, depth: normalizeImagePath(typeof s.meta.depth === "string" ? s.meta.depth : s.path.replace(/_depth\.json$/i, "_depth.png")) }))
    .filter((s) => files.has(s.depth))
    .sort((a, b) => b.rev - a.rev || b.n - a.n)[0];
  if (!found) return null;
  const meta = found.meta;
  const format = meta.encoding?.format === "png-rg16" ? "png-rg16" : "png16";
  const mask = format === "png16" && typeof meta.encoding?.mask === "string" && meta.encoding.mask.endsWith(".png") ? meta.encoding.mask : null;
  const PC = await import("../parallax/parallax-core.mjs");
  const bytes = await loadBytes(found.depth);
  const d = PC.depthFromPng(await PC.decodePng(bytes), { hint: format });
  const fit = (M) => (d.w === img.w && d.h === img.h ? M : resizeBilinear(M, d.w, d.h, img.w, img.h));
  return {
    res: { depthPath: found.depth, metaPath: found.path, format, maskPath: mask, depth: fit(d.D), maskA: d.mask ? fit(d.mask) : null, bytes: bytes.length, model: meta.model, ...(meta.align ? { align: meta.align } : {}) },
    entry: { depth: found.depth, format, mask, sidecar: true, rev: found.rev }
  };
}

/**
 * D235/D237: empty the kept paid pictures of `keys` (default: every image of this world's depth index) that nothing can
 * use any more. Never throws. `deps` (tests): {io, index, readJson}.
 * @returns {Promise<{cleared:number, bytes:number, results:{path:string, why:string}[]}>}
 */
export async function sweepDepthCandidates({ keys = null, deps = {} } = {}) {
  const out = { cleared: 0, bytes: 0, results: [] };
  if (!globalThis.game?.user?.isGM) return out;
  const io = deps.io ?? foundryIO;
  const index = deps.index ?? depthIndex;
  const readJson = deps.readJson ?? fetchJson;
  if (typeof io.tombstone !== "function" || typeof io.list !== "function") return out;
  try {
    const cands = [...(await io.list(DEPTH_CANDIDATE_DIR))].map((f) => parseCandidate(f)).filter(Boolean);
    if (!cands.length) return out;
    const stems = stemsOf((keys ?? (index.entries?.() ?? []).map((e) => e.image)).map((k) => index.keyOf?.(k) ?? k));
    const sidecars = new Map();   // key -> sidecars (read once per key)
    for (const c of cands) {
      const key = stems.get(c.stem) ?? null;
      if (!key) { if (!keys) out.results.push({ path: c.path, why: "no-image" }); continue; }
      const size = await sizeOf(io, c.path);
      const active = await activeGenerativeMap(key, { index, readJson }).catch(() => null);
      if (!sidecars.has(key)) sidecars.set(key, await generativeSidecars(key, io, readJson).catch(() => []));
      const d = candidateDecision({ cand: c.path, key, active, sidecars: sidecars.get(key).filter((s) => s.rev >= c.rev).map((s) => s.meta), size });
      if (d.clear) {
        // the active map once more right before emptying (another page may have saved or switched it meanwhile)
        if (activeNeeds(key, await activeGenerativeMap(key, { index, readJson }).catch(() => null), c.path)) { out.results.push({ path: c.path, why: "active-unwarped" }); continue; }
        try { await io.tombstone(c.path); } catch (e) { console.warn(`${MODULE_ID} | depth: emptying ${c.path}`, e); out.results.push({ path: c.path, why: "tombstone-failed" }); continue; }
        out.cleared++; out.bytes += size ?? 0;
      }
      out.results.push({ path: c.path, why: d.why });
    }
    if (out.cleared) console.info(`${MODULE_ID} | depth: ${out.cleared} kept paid picture(s) emptied (${(out.bytes / 1048576).toFixed(1)} MB): a map from them is saved and not needed for "Align to picture" any more`);
  } catch (e) { console.warn(`${MODULE_ID} | depth: kept pictures clean-up`, e); }
  return out;
}

/**
 * v7 (NB3 normals through the Batch API): the normals line's picture `normalsPath` (kept in NORMALS_CANDIDATE_DIR under the
 * depth line's `<stem>.<run>`) arrives after its depth map was already saved: it is written next to every version of that map
 * (each sidecar naming the depth picture of the same run, without normals yet), each sidecar records it, and when one of them is
 * the image's active map its index entry gets a new revision (consumers reload). When no such map exists yet nothing is done:
 * the depth line's apply finds the normals picture by its name (runDepth recover). GM only. Never touches another run's map.
 * 2026-12-09 (geometry): each version gets exactly what the Now path would have given it: the run's own map = the picture
 * through the map's align warp (saveNormals, as runDepth); an "Align to picture" version = its source version's normals through
 * its own warp (carryNormals, as realignDepth), oldest first. The warps come from the `align.warpFile` the map kept (keepWarp);
 * a warped version without one (made before 2026-12-09) gets NO normals (never misaligned ones), and the normals picture is kept.
 * @returns {Promise<{attached:boolean, why:string, normalsPath?:string, error?:string, versions:object[]}>}
 *   versions: [{depth, normalsPath} | {depth, why, error?}] oldest first; why "has" = it had normals already
 * 2026-12-14: `depthPath` = the normals were made ON THEIR OWN for that existing map (attachNormalsTo), not as a run's pair.
 */
export async function attachNormals({ path, normalsPath, depthPath = null, deps = {} }) {
  if (!game.user.isGM) throw new Error("Only a GM can add depth.");
  if (depthPath) return attachNormalsTo({ path, normalsPath, depthPath, deps });
  const io = deps.io ?? foundryIO;
  const index = deps.index ?? depthIndex;
  const load = deps.loadImage ?? loadImage;
  const decode = deps.decode ?? decodeBlob;
  const readJson = deps.readJson ?? fetchJson;
  const key = index.keyOf(path);
  const base = depthCandidateBase(normalsPath);
  if (!key || !base) return { attached: false, why: "name", versions: [] };
  const all = await generativeSidecars(key, io, readJson);
  const depthOf = (s) => (typeof s.meta.depth === "string" ? normalizeImagePath(s.meta.depth) : s.path.replace(/_depth\.json$/i, "_depth.png"));
  const ofRun = (s) => typeof s.meta.candidate === "string" && normalizeImagePath(s.meta.candidate).replace(/\.[a-z0-9]+$/i, "") === base;
  const byDepth = new Map(all.map((s) => [depthOf(s), s]));
  const hits = all.filter(ofRun).sort((a, b) => a.rev - b.rev || a.n - b.n);
  if (!hits.length) return { attached: false, why: "noMap", versions: [] };
  const AL = deps.align ?? (await import("./align.mjs"));
  let picture = null;
  const raw = async () => (picture ??= (await load(normalsPath)).blob);
  const done = new Map();   // sidecar path -> {record, had?, saved?} | {why, error?}
  const normalsFor = async (s, seen = new Set()) => {
    if (done.has(s.path)) return done.get(s.path);
    if (seen.has(s.path)) return { why: "chain" };
    seen.add(s.path);
    const r = await (async () => {
      const had = normalsRecordOf(s.meta);
      if (had) return { record: had, had: true };
      const size = Array.isArray(s.meta.size) && s.meta.size.length === 2 && s.meta.size.every((v) => v > 0) ? s.meta.size : null;
      if (!size) return { why: "size" };
      let warp = null;
      if (s.meta.align?.warped) {
        try {
          if (typeof s.meta.align.warpFile !== "string" || !s.meta.align.warpFile) throw new Error("the map kept no warp");
          warp = { AL, args: AL.warpArgsOf(await readJson(s.meta.align.warpFile), size[0], size[1]) };
        } catch (e) { return { why: "warp", error: String(e?.message ?? e) }; }
      }
      const paths = { normals: depthOf(s).replace(/_depth\.png$/i, "_normals.png") };
      const of = typeof s.meta.realign?.of === "string" ? normalizeImagePath(s.meta.realign.of) : "";
      if (of) {
        const prev = byDepth.get(of);
        if (!prev) return { why: "chain", error: `source version ${of} not found` };
        const p = await normalsFor(prev, seen);
        if (!p.record) return { why: p.why, ...(p.error ? { error: p.error } : {}) };
        const c = await carryNormals({ src: p.record, io, load, decode, paths, w: size[0], h: size[1], warp });
        return c.record ? { record: c.record, saved: true } : { why: "save", error: c.error };
      }
      if (!ofRun(s)) return { why: "chain", error: `${depthOf(s)} was made from another picture` };
      let blob;
      try { blob = await raw(); } catch (e) { return { why: "save", error: String(e?.message ?? e) }; }
      const n = await saveNormals({ io, decode, blob, paths, w: size[0], h: size[1], warp });
      return n.path ? { record: { ...normalsMeta(n, normalsPath), size }, saved: true } : { why: "save", error: n.error };
    })();
    if (r.saved) {
      try { await uploadWithRetry(io, s.path, new TextEncoder().encode(JSON.stringify({ ...s.meta, normals: r.record }, null, 2)), "application/json", { delays: [] }); }
      catch (e) { done.set(s.path, { why: "save", error: `sidecar: ${e?.message ?? e}` }); return done.get(s.path); }
    }
    done.set(s.path, r);
    return r;
  };
  for (const s of hits) await normalsFor(s);
  const versions = hits.map((s) => {
    const r = done.get(s.path);
    return r.record ? { depth: depthOf(s), normalsPath: r.record.path, ...(r.had ? { why: "has" } : {}) } : { depth: depthOf(s), why: r.why, ...(r.error ? { error: r.error } : {}) };
  });
  const saved = hits.filter((s) => done.get(s.path).saved);
  if (!saved.length) {
    const fail = versions.find((v) => !v.normalsPath);
    if (fail?.why === "warp") console.warn(`${MODULE_ID} | depth normals not attached to ${fail.depth}: ${fail.error} (kept: ${normalsPath})`);
    return fail ? { attached: false, why: fail.why, ...(fail.error ? { error: fail.error } : {}), versions } : { attached: false, why: "has", versions };
  }
  for (const v of versions) if (!v.normalsPath) console.warn(`${MODULE_ID} | depth normals not attached to ${v.depth}: ${v.why} ${v.error ?? ""}`);
  const info = await index.lookup(key).catch(() => null);
  const active = info?.depth ? saved.find((s) => depthOf(s) === normalizeImagePath(info.depth)) : null;
  if (active) {
    try { await index.remember(key, { depth: info.depth, format: info.format, mask: info.mask, sidecar: true, rev: (deps.now ?? Date.now)() }); }
    catch (e) { console.warn(`${MODULE_ID} | depth index not updated`, e); }
    try { globalThis.Hooks?.callAll?.("moinensAiGen.depthSaved", { key, depth: depthOf(active), format: info.format, normals: done.get(active.path).record.path }); } catch { /* no hooks (tests) */ }
  }
  // the picture is emptied only when every version has its normals (one left out can still get them from "Save again")
  if (versions.every((v) => v.normalsPath) && typeof io.tombstone === "function") {
    try { await io.tombstone(normalsPath); } catch (e) { console.warn(`${MODULE_ID} | depth: emptying ${normalsPath}`, e); }
  }
  return { attached: true, why: "", normalsPath: done.get(saved.at(-1).path).record.path, versions };
}

/**
 * v7: the saved normals of a depth map ({path, encoding, decode, size, ...}) from its sidecar (`…_depth.png` -> `…_depth.json`
 * field `normals`), or null (no sidecar, no normals, not ours). For other modules: api.depthMaps.normalsOf (Map Parallax's light).
 */
export async function normalsOfMap(depthPath, { readJson = fetchJson } = {}) {
  const p = normalizeImagePath(String(depthPath ?? "").split(/[?#]/)[0]);
  if (!/_depth\.png$/i.test(p)) return null;
  let meta = null;
  try { meta = await readJson(sidecarPathOf(p)); } catch { return null; }
  const n = normalsRecordOf(meta);
  if (!n) return null;
  return { path: normalizeImagePath(n.path), encoding: n.encoding, decode: n.decode ?? NORMALS_ENCODING.decode, size: Array.isArray(n.size) ? n.size : null, facing: n.facing ?? null };
}

let candidatesSwept = null;
/** D238: the whole-folder sweep, once per page load (GM, in the background). @returns {Promise|null} */
export function sweepDepthCandidatesOnce() {
  if (!globalThis.game?.user?.isGM || candidatesSwept) return candidatesSwept;
  candidatesSwept = sweepDepthCandidates();
  return candidatesSwept;
}

// ---------------------------------------------------------------------------------------------------------------
// 2026-12-14: the surface normals on their own, for a depth map that exists (the run windows' "Normals" tab). They go to the
// image's active map (or the map the batch was sent for), whatever engine made it; a map warped onto its picture gives them
// the same warps (its own and, for an "Align to picture" version, those of the versions before it). Whether that can be done
// is known BEFORE the paid call (normalsTarget).
// ---------------------------------------------------------------------------------------------------------------

/**
 * The map normals made on their own would be attached to. `why` when there is none: "noMap" (no depth map yet), "noSidecar"
 * (the map has no description file to record them in), "warp" (the map was warped onto its picture and kept no warp).
 * @returns {Promise<{ok:boolean, why:string, key?:string, depthPath?:string, metaPath?:string, meta?:object, size?:number[], warps?:any[][], hasNormals?:boolean}>}
 */
export async function normalsTarget({ path, depthPath = null, deps = {} }) {
  const index = deps.index ?? depthIndex;
  const readJson = deps.readJson ?? fetchJson;
  const key = index.keyOf(path);
  const info = key ? await index.lookup(key).catch(() => null) : null;
  const target = normalizeImagePath(depthPath ?? info?.depth ?? "");
  if (!key || !target) return { ok: false, why: "noMap" };
  const no = (why) => ({ ok: false, why, key, depthPath: target });
  if (!/_depth\.png$/i.test(target) || (!depthPath && info && !info.sidecar)) return no("noSidecar");
  const AL = deps.align ?? (await import("./align.mjs"));
  const sized = (m) => Array.isArray(m?.size) && m.size.length === 2 && m.size.every((v) => v > 0);
  let meta = null;
  const warps = [], seen = new Set();
  for (let cur = target; cur && !seen.has(cur);) {
    seen.add(cur);
    let m = null;
    try { m = await readJson(sidecarPathOf(cur)); } catch { m = null; }
    if (!m || typeof m !== "object" || !sized(m)) return no(meta ? "warp" : "noSidecar");
    meta ??= m;
    if (m.align?.warped) {
      try { warps.unshift(AL.warpArgsOf(await readJson(m.align.warpFile), m.size[0], m.size[1])); }
      catch { return no("warp"); }
    }
    cur = typeof m.realign?.of === "string" ? normalizeImagePath(m.realign.of) : "";
  }
  return { ok: true, why: "", key, depthPath: target, metaPath: sidecarPathOf(target), meta, size: meta.size, warps, hasNormals: !!normalsRecordOf(meta) };
}

/**
 * Write the normals picture (`normalsPath`, or `blob`) next to the map normalsTarget names, record it in its sidecar, bump the
 * index revision when that map is the image's active one. Normals the map had are replaced (under a new file name: a saved file
 * is never overwritten). Same result shape as attachNormals.
 */
export async function attachNormalsTo({ path, depthPath = null, normalsPath = null, blob = null, deps = {} }) {
  if (!game.user.isGM) throw new Error("Only a GM can add depth.");
  const io = deps.io ?? foundryIO;
  const index = deps.index ?? depthIndex;
  const load = deps.loadImage ?? loadImage;
  const decode = deps.decode ?? decodeBlob;
  const t = await normalsTarget({ path, depthPath, deps });
  if (!t.ok) return { attached: false, why: t.why, versions: [] };
  const had = normalsRecordOf(t.meta);
  // the same picture applied again (a retried batch result): nothing to do
  if (had && normalsPath && t.meta.normals.candidate === normalsPath) return { attached: true, why: "has", normalsPath: had.path, versions: [{ depth: t.depthPath, normalsPath: had.path, why: "has" }] };
  const fail = (error) => ({ attached: false, why: "save", error, versions: [{ depth: t.depthPath, why: "save", error }] });
  try { blob ??= (await load(normalsPath)).blob; } catch (e) { return fail(String(e?.message ?? e)); }
  const AL = deps.align ?? (await import("./align.mjs"));
  const warp = t.warps.length ? { args: [], AL: { warpFull: (F, w, h) => t.warps.reduce((X, a) => AL.warpFull(X, w, h, ...a), F) } } : null;
  const listed = new Set(await io.list(t.depthPath.slice(0, t.depthPath.lastIndexOf("/"))));
  const stem = t.depthPath.replace(/_depth\.png$/i, "_normals");
  let file = `${stem}.png`;
  for (let n = 2; listed.has(file) || file === had?.path; n++) file = `${stem}-${n}.png`;
  const [w, h] = t.size;
  const n = await saveNormals({ io, decode, blob, paths: { normals: file }, w, h, warp });
  if (!n.path) return fail(n.error);
  const record = { ...normalsMeta(n, normalsPath), size: [w, h] };
  try { await uploadWithRetry(io, t.metaPath, new TextEncoder().encode(JSON.stringify({ ...t.meta, normals: record }, null, 2)), "application/json", { delays: [] }); }
  catch (e) { return fail(`sidecar: ${e?.message ?? e}`); }
  const info = await index.lookup(t.key).catch(() => null);
  if (info?.depth && normalizeImagePath(info.depth) === t.depthPath) {
    try { await index.remember(t.key, { depth: info.depth, format: info.format, mask: info.mask, sidecar: true, rev: (deps.now ?? Date.now)() }); }
    catch (e) { console.warn(`${MODULE_ID} | depth index not updated`, e); }
    try { globalThis.Hooks?.callAll?.("moinensAiGen.depthSaved", { key: t.key, depth: t.depthPath, format: info.format, normals: n.path }); } catch { /* no hooks (tests) */ }
  }
  if (normalsPath && typeof io.tombstone === "function") {
    try { await io.tombstone(normalsPath); } catch (e) { console.warn(`${MODULE_ID} | depth: emptying ${normalsPath}`, e); }
  }
  return { attached: true, why: "", normalsPath: n.path, versions: [{ depth: t.depthPath, normalsPath: n.path }] };
}

/** The error code of a normalsTarget `why` (lang AIIMG.DepthRun.Err.*). */
export const NORMALS_WHY_CODE = Object.freeze({ noMap: "normalsNoMap", noSidecar: "normalsNoSidecar", warp: "normalsWarp" });

/**
 * A normals-only run: the map is checked first (no paid call for one that cannot take them), then ONE call (the GM's yes:
 * ui.confirmPaid), the picture kept, then attached. `depth` = generative.mjs normalsDepthOf's settings. `recover`
 * ({candidatePath, depthPath}) attaches a picture already paid for. A failure after the call carries `e.recover`.
 * `deps` (tests): {loadImage, decode, generative, genDeps, io, index, readJson, align, now}.
 * @returns {Promise<{normalsOnly:true, key, depthPath, normalsPath, cost:number, model:string, w:number, h:number}>}
 */
export async function runNormals({ path, depth, typeKey = "", ui = {}, signal = null, recover = null, maxSide = 0, view = "", deps = {} }) {
  if (!game.user.isGM) throw new Error("Only a GM can add depth.");
  const io = deps.io ?? foundryIO;
  const index = deps.index ?? depthIndex;
  const load = deps.loadImage ?? loadImage;
  const status = (c) => ui.status?.(c);
  const key = index.keyOf(path);
  if (!key) throw new Error("No image path.");
  status("read");
  const target = await normalsTarget({ path: key, depthPath: recover?.depthPath ?? null, deps });
  if (!target.ok) throw Object.assign(new Error(`Normals cannot be added: ${target.why}.`), { code: NORMALS_WHY_CODE[target.why] });
  let normalsPath = recover?.candidatePath ?? null, blob = recover?.blob ?? null, cost = 0, model = "";
  const [w, h] = target.size;
  if (!normalsPath && !blob) {
    // read no bigger than the map they are for: they are saved at its size (passes.mjs normalsSource prices the same)
    const side = Math.min(maxSide > 0 ? maxSide : Infinity, Math.max(w, h));
    const img = await load(key, { maxSide: side });
    const G = deps.generative ?? (await import("./generative.mjs"));
    const gdeps = deps.genDeps ?? (await (async () => {
      const F = await import("../generate-flow.mjs");
      const { estimateSettings } = await import("../ref-convert.mjs");
      return { estimate: (cfg, refCount = 1, o) => F.estimateInfo(cfg, refCount, "sync", o), execute: (args) => F.executeGeneration({ ...args, resume: false }), prices: estimateSettings() };
    })());
    const runId = (deps.now ?? Date.now)().toString(36);
    status("generate");
    const r = await G.runGenerativeNormals({ depth, typeKey, name: depthPathsFor(key).base, img, view }, {
      ...gdeps, signal,
      confirm: (est) => (ui.confirmPaid ? ui.confirmPaid(est) : Promise.resolve(false)),
      keepNormals: async (b) => uploadWithRetry(io, `${NORMALS_CANDIDATE_DIR}/${depthPathsFor(key).stem}.${runId}.${MIME_EXT[b.type] ?? "png"}`, new Uint8Array(await b.arrayBuffer()), b.type || "image/png")
    });
    normalsPath = r.candidatePath; blob = r.blob; cost = r.cost;
    model = `${r.estimate.modelLabel} (${r.estimate.provider})`;
  }
  status("save");
  const a = await attachNormalsTo({ path: key, depthPath: target.depthPath, normalsPath, blob, deps });
  if (!a.attached) {
    throw Object.assign(new Error(a.error ?? `Normals not saved: ${a.why}.`), {
      code: NORMALS_WHY_CODE[a.why] ?? "normalsSave", recover: { normalsOnly: true, candidatePath: normalsPath, blob, cost, depthPath: target.depthPath }
    });
  }
  status("done");
  return { normalsOnly: true, key, depthPath: target.depthPath, normalsPath: a.normalsPath, cost, model, w, h };
}
