// Cutout (background removal) of a document's portrait: run (ToonOut in this browser, an OpenAI edit or a Runware
// background-removal model), save it as
// a WebP with alpha (D195; lossless PNG only when the browser cannot encode WebP), remember it on the document, and (setting "talkingHeads") make it the Talking Heads bust picture
// with the portrait's depth map. UI: cutout-app.mjs; pure parts: cutout-core.mjs; settings: tab "Wycinanie" (cfg.cutout).
import { MODULE_ID, CUTOUT_APPLY_ID } from "../constants.mjs";
import { getConfig, fitConfig } from "../config-store.mjs";
import { getKey } from "../settings.mjs";
import * as providers from "../providers/index.mjs";
import { executeGeneration, estimateInfo } from "../generate-flow.mjs";
import { saveImageBlobEx, typeDirFor, slug, dropUsedRaw } from "../save-image.mjs";
import { settleHeld, releaseHeld } from "../batch/now-hold.mjs";
import { resolveTypeKey } from "../image-types.mjs";
import { encodePng } from "../depth/post.mjs";
import { depthIndex } from "../depth/depth-index.mjs";
import { toonoutMask } from "./toonout.mjs";
import {
  normalizeCutoutSettings, transparentModels, openaiSize, alphaOf, cutoutTarget, talkingHeadsArt, artUsesCutout, cutoutWebp,
  finishCutout, pixelsOf, TOONOUT_RES
} from "./cutout-core.mjs";
import { workerClient } from "../img/worker-client.mjs";
import { RUNWARE, CUTOUT_SEND_EDGE, sendSize, estimateTask } from "../runware/runware-core.mjs";
import { runwareTask, fitForSend } from "../runware/runware-client.mjs";
import { loc as L } from "../ui-kit/util.mjs";
import { logFreeRun, freeStatusOf } from "../call-log.mjs";
import { updateCall } from "../call-log.mjs";
import { routeUrl } from "../route.mjs";

/** Cutout methods that run in this browser for free (ToonOut; the key-colour / alpha cut of keycut-flow.mjs). */
export const FREE_CUTOUT_METHODS = ["toonout", "chroma", "alpha"];

/**
 * 2026-12-06 (owner): the call-log row of a free cutout (call-log.mjs logFreeRun; paid methods log their own call).
 * Never awaited by the caller's result and never throws: the log never breaks or slows a cutout.
 */
function logFreeCutout(doc, r, { status = "ok", error, ms } = {}) {
  try {
    logFreeRun({
      kind: "cutout", model: r?.model === "toonout" ? "ToonOut" : r?.model ?? r?.method ?? "", route: r?.method ?? "",
      status, error, durationMs: ms ?? r?.ms, size: r?.w && r?.h ? `${r.w}x${r.h}` : undefined,
      docUuid: doc?.uuid, docName: doc?.name, typeKey: resolveTypeKey(doc) ?? undefined, caller: "cutout"
    })?.catch?.(() => {});
  } catch (e) { console.warn(`${MODULE_ID} | cutout: call log`, e); }
}

export const CUTOUT_FLAG = "cutout";
export const TH_ID = "moinens-talking-heads";

/** OpenAI models that take a transparent background (catalog: transparent: true). */
export const cutoutModels = () => transparentModels(providers.listModels("openai"));

/** The type's cutout settings (tab Wycinanie). */
export function settingsFor(typeKey) {
  let raw = null;
  try { raw = typeKey ? getConfig(typeKey).cutout : null; } catch { raw = null; }
  return normalizeCutoutSettings(raw, cutoutModels());
}

/** Is the cutout entry on for this document (GM, the type's switch)? */
export function cutoutEnabled(doc) {
  if (!game.user?.isGM || !doc) return false;
  const key = resolveTypeKey(doc);
  return !!key && settingsFor(key).enabled;
}

/** The request config of the OpenAI method for a w×h portrait. */
export function openaiConfig(s, w, h) {
  return fitConfig({
    provider: "openai", model: s.model, quality: s.quality, ...openaiSize(w, h), custom: false, refs: [], transparent: true,
    outFormat: "png", outMaxEdge: 0
  });
}

/** Estimated USD of one OpenAI cutout (the same estimate the limits use), or null when it cannot be estimated. */
export function estimateOpenai(s, w = 1024, h = 1024) {
  try { return estimateInfo(openaiConfig(s, w, h), 1, "sync").limit; } catch { return null; }
}

export const hasOpenaiKey = () => !!getKey("openai");
export const hasRunwareKey = () => !!getKey(RUNWARE);

/** Estimated USD of one Runware cutout of a w×h portrait (documented price at the size sent: ≤ CUTOUT_SEND_EDGE). */
export function estimateRunware(s, w = 1024, h = 1024) {
  const z = sendSize(w, h, CUTOUT_SEND_EDGE);
  return estimateTask("cutout", { model: s.runwareModel, w: z.width, h: z.height }).usd;
}

/** Estimated USD of a paid cutout method (openai / runware) for a w×h portrait; 0 = free method, null = cannot estimate. */
export function estimateCutout(s, w, h) {
  if (s.method === "openai") return estimateOpenai(s, w, h);
  if (s.method === RUNWARE) return estimateRunware(s, w, h);
  return 0;
}

/**
 * The full-size pixels of a decoded <img> as an ImageBitmap decoded OFF the page's main thread (createImageBitmap of the
 * file's bytes; createImageBitmap(img) decodes on the page: ~70 ms of one task per upscaled portrait, lane 20 2026-12-03,
 * harness suite aig-stall-prof). The same pixels at full size (checked byte for byte on portraits, maps, PNGs, lane 20).
 * Not for a smaller draw: Chromium scales an <img> and an ImageBitmap differently (the model's input stays drawn from the <img>).
 */
export async function bitmapOf(img) {
  const res = await fetch(img.currentSrc || img.src);
  if (!res.ok) throw new Error(`${img.src}: HTTP ${res.status}`);
  return createImageBitmap(await res.blob());
}

/** Decoded picture of a path. */
export async function loadPicture(path) {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = routeUrl(path);
  await img.decode();
  return img;
}

const problemError = (code) => Object.assign(new Error(L(`AIIMG.Cutout.Problem.${code}`)), { code });

/**
 * Cut out the document's portrait. method: "toonout" | "openai" | "runware" (default: the type's setting).
 * @returns {Promise<{rgba:Uint8ClampedArray, w:number, h:number, method:string, cost:number, src:string, model?:string, ms:number}>}
 */
export async function runCutout(doc, { method, settings, signal, onStage, onProgress, noDownload = false } = {}) {
  if (!game.user?.isGM) throw new Error("Only a GM can cut out pictures.");
  const typeKey = resolveTypeKey(doc);
  const s = settings ?? settingsFor(typeKey);
  const m = method ?? s.method;
  const src = String(doc.img ?? "");
  if (!src) throw problemError("noPicture");
  const t0 = performance.now();
  const img = await loadPicture(src);
  const w = img.naturalWidth, h = img.naturalHeight;
  let A, aw = w, ah = h, cost = 0, own = null, logId = "";   // logId: the paid OpenAI call's log row
  let held = null;   // the paid picture on disk (batch/now-hold.mjs)
  // what "Use" does in Pracownia when the page went away first (applyCutoutPick)
  const resume = (model) => ({
    apply: CUTOUT_APPLY_ID,
    payload: { uuid: doc.uuid, actorUuid: doc.documentName === "Actor" ? doc.uuid : undefined, src, method: m, model, keepPixels: s.keepPixels, talkingHeads: s.talkingHeads },
    saveTo: { dir: typeDirFor(typeKey, MODULE_ID), name: `${slug(doc.name, "portrait")}-cutout-raw` }
  });
  if (m === "toonout") {
    let r;
    try { r = await toonoutMask(img, { onStage, onProgress, signal, noDownload, input: () => inputOffPage(img) }); }
    catch (e) {
      // a free run that started and failed is logged like a failed paid call; a model never downloaded never ran
      if (e?.code !== "needsDownload") logFreeCutout(doc, { method: m, model: "toonout", w, h }, { status: freeStatusOf(e), error: e?.message ?? e, ms: performance.now() - t0 });
      // a lost GPU device / a broken runtime: say what happened in plain words (the raw ONNX Runtime text goes to the console)
      if (["gpuLost", "runtimeBroken", "noModel", "badModel", "needsDownload"].includes(e?.code)) {
        console.error(`${MODULE_ID} | toonout`, e);
        throw problemError(e.code);
      }
      throw e;
    }
    if (signal?.aborted) {
      logFreeCutout(doc, { method: m, model: "toonout", w, h }, { status: "cancelled", ms: performance.now() - t0 });
      throw Object.assign(new Error("Cancelled."), { name: "AbortError" });
    }
    A = r.A; aw = ah = r.size;   // stretched onto the portrait by finishCutout
  } else if (m === RUNWARE) {
    // 2026-12-06: a Runware background-removal model; only its alpha is used, on the portrait's own pixels (keepPixels)
    if (!hasRunwareKey()) throw problemError("noRunwareKey");
    onStage?.("send");
    const fit = await fitForSend(await (await fetch(img.src)).blob(), CUTOUT_SEND_EDGE);
    const r = await runwareTask({
      tool: "cutout", model: s.runwareModel, image: fit.blob, size: { w: fit.w, h: fit.h },
      estimate: estimateTask("cutout", { model: s.runwareModel, w: fit.w, h: fit.h }).usd,
      signal, caller: "cutout", docName: `${doc.name ?? "portrait"} cutout`, docUuid: doc.uuid, typeKey, img: src, resume: resume(s.runwareModel)
    });
    cost = r.cost;
    held = r.held ?? null;
    onStage?.("mask");
    try { A = alphaOf(await onFrame(r.blob, w, h), w * h); }
    catch (e) { await releaseHeld([{ held }]); throw e; }
  } else {
    if (!hasOpenaiKey()) throw problemError("noKey");
    onStage?.("send");
    const cfg = openaiConfig(s, w, h);
    const blob = await (await fetch(img.src)).blob();
    const res = await executeGeneration({
      doc, description: "", key: typeKey, cfg, prompt: s.prompt, count: 1, extraRefs: [], signal, runKind: "fast", caller: "cutout",
      editImage: blob, resume: resume(s.model),
      meta: { system: game.system.id, docType: `${doc.documentName}-cutout`, name: `${doc.name ?? "portrait"} cutout`, typeKey, cutout: true }
    });
    const c = res.candidates?.[0];
    if (!c) throw new Error(res.failed?.[0]?.error ?? L("AIIMG.Cutout.Problem.noResult"));
    cost = res.cost ?? c.cost ?? 0;
    logId = c.logId ?? "";
    held = c.held ?? null;
    onStage?.("mask");
    try {
      const got = await onFrame(c.blob, w, h);
      A = alphaOf(got, w * h);
      if (!s.keepPixels) own = got;
    } catch (e) { await releaseHeld([{ held }]); throw e; }
  }
  // a free ToonOut run that gave no usable result is logged as failed (paid methods logged their call already)
  const failFree = (e) => { if (m === "toonout") logFreeCutout(doc, { method: m, model: "toonout", w, h }, { status: "error", error: e.message, ms: performance.now() - t0 }); return e; };
  let fin;
  try {
    if (!A) throw failFree(Object.assign(problemError("noResult"), { cost }));
    onStage?.("clean");
    // the soft edge's old background colour is cleaned from the portrait's own pixels; a repainted OpenAI picture is kept as sent
    fin = await finishOffPage({ img, rgba: own, w, h, A, aw, ah, clean: !own });
    if (fin.problem) throw failFree(Object.assign(problemError(fin.problem), { cost }));
  } catch (e) { await releaseHeld([{ held }]); throw e; }
  return { rgba: fin.rgba, w, h, method: m, cost, logId, src, model: m === "openai" ? s.model : m === RUNWARE ? s.runwareModel : "toonout", ms: performance.now() - t0, ...(held ? { held } : {}) };
}

/** A model's answer stretched back onto the portrait's frame (w x h). -> RGBA */
async function onFrame(blob, w, h) {
  const back = await createImageBitmap(blob);
  const got = pixelsOf(back, w, h);
  back.close?.();
  return got;
}

/**
 * The GM accepted, in Pracownia, a paid cutout that waited on disk (registerBatchApply CUTOUT_APPLY_ID): the same
 * cut and save as the window's "Save", from the model's picture at `path`.
 */
export async function applyCutoutPick({ path, payload } = {}) {
  const p = payload ?? {};
  const doc = await fromUuid(p.uuid);
  if (!doc) throw Object.assign(new Error(`Document not found: ${p.uuid}`), { permanent: true });
  const img = await loadPicture(p.src);
  const w = img.naturalWidth, h = img.naturalHeight;
  const res = await fetch(routeUrl(path), { cache: "no-store" });
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  const got = await onFrame(await res.blob(), w, h);
  const A = alphaOf(got, w * h);
  if (!A) throw problemError("noResult");
  const own = p.method === "openai" && !p.keepPixels ? got : null;
  const fin = await finishOffPage({ img, rgba: own, w, h, A, aw: w, ah: h, clean: !own });
  if (fin.problem) throw problemError(fin.problem);
  const out = await saveCutout(doc, { rgba: fin.rgba, w, h, method: p.method, model: p.model, cost: 0, src: p.src }, { talkingHeads: p.talkingHeads });
  await dropUsedRaw(path);   // "Keep the raw model file" off
  return { path: out.path };
}

// 2026-12-02 (owner: the cutout chokes the PC and Foundry): the CPU end of a cutout runs in a worker. Its arrays (hundreds of
// MB at an upscaled portrait) live there and go with it: ended 20 s after its last job (a batch keeps it); a crashed worker
// is started again by the next call. No worker in this browser: the same function on the page, as before.
const CUTOUT_WORKER_IDLE_MS = 20_000;
const cutWorker = workerClient(new URL("./cutout-worker.mjs", import.meta.url), {
  name: "aiimg-cutout", guard: true, sticky: false, idleMs: CUTOUT_WORKER_IDLE_MS,
  onCrash: (ev) => { ev?.preventDefault?.(); return new Error(ev?.message || "Cutout worker failed."); }
});

/**
 * ToonOut's model input, normalised (toonoutInput) in the worker. The reference pixels are the <img> drawn at TOONOUT_RES²
 * (pixelsOf, quality "high"): drawing it was a 45-78 ms page task (its decode for the canvas). Measured 2026-12-03 on lane 20
 * (harness suite aig-input-check, WebP / PNG / JPEG, portrait, landscape, up- and downscaled): Chromium draws a lazily decoded
 * <img> with plain bilinear filtering whatever the quality asked ("high" = "low"), and from a smaller decode once the short
 * side reaches 2 x TOONOUT_RES - 1. Up to BITMAP_INPUT_MAX_SIDE an ImageBitmap of the file (decoded off the page: bitmapOf)
 * drawn in the worker with quality "low" gives the SAME bytes; above it no bitmap draw matches, so the <img> is drawn here.
 * -> Float32Array | null (no worker: the caller makes it here).
 */
export const BITMAP_INPUT_MAX_SIDE = 2 * TOONOUT_RES - 2;
export async function inputOffPage(img) {
  if (!cutWorker.worker()) return null;
  if (Math.min(img.naturalWidth, img.naturalHeight) <= BITMAP_INPUT_MAX_SIDE) {
    const bitmap = await bitmapOf(img).catch(() => null);   // a file createImageBitmap cannot read (e.g. SVG): drawn here
    if (bitmap) return new Float32Array(await cutWorker.call({ op: "input", bitmap, res: TOONOUT_RES }, [bitmap]));
  }
  const px = pixelsOf(img, TOONOUT_RES, TOONOUT_RES);
  return new Float32Array(await cutWorker.call({ op: "input", rgba: px.buffer }, [px.buffer]));
}

/**
 * finishCutout of cutout-core.mjs in the worker: the portrait's pixels come from `img` there (an ImageBitmap of the file,
 * decoded off the page: bitmapOf; handed over, not copied) unless `rgba` is given. -> {problem} | {rgba: Uint8ClampedArray}.
 * `A` is handed over (unusable after).
 */
async function finishOffPage({ img, rgba = null, w, h, A, aw, ah, clean }) {
  if (cutWorker.worker()) {
    const bitmap = rgba ? null : await bitmapOf(img);
    const msg = { op: "finish", w, h, aw, ah, clean, A: A.buffer, ...(bitmap ? { bitmap } : { rgba: rgba.buffer }) };
    // a crash (e.g. out of memory) fails this cutout: never retried on the page, whose memory it would need as well
    const r = await cutWorker.call(msg, [A.buffer, bitmap ?? rgba.buffer]);
    return r.problem ? { problem: r.problem } : { rgba: new Uint8ClampedArray(r.rgba) };
  }
  return finishCutout({ rgba: rgba ?? pixelsOf(img, w, h), w, h, A, aw, ah, clean });
}

/**
 * 2026-12-03: the key-colour / alpha cut of a keyed portrait (keycut-core.mjs) in the same worker (0.3-0.5 s of one
 * main-thread task per portrait on the page). The picture goes over as an ImageBitmap (handed over, not copied; decoded off
 * the page: bitmapOf).
 * -> keyCutout / alphaCut's result, or null when this browser has no worker (the caller cuts on the page).
 */
export async function keyCutOffPage(img, { kind, key, w, h }) {
  if (!cutWorker.worker()) return null;
  const bitmap = await bitmapOf(img);
  const r = await cutWorker.call({ op: "keycut", bitmap, w, h, kind, key }, [bitmap]);
  if (r?.rgba && !(r.rgba instanceof Uint8ClampedArray)) r.rgba = new Uint8ClampedArray(r.rgba.buffer ?? r.rgba);
  return r;
}

/**
 * 2026-12-03: a picture file's RGBA (img/decode.mjs blobPixels: the depth run's read of its picture, 40-60 ms of one page task
 * per upscaled portrait) in the same worker; the bytes come back moved. -> {rgba, w, h}, or null when this browser has no
 * worker or it failed (the caller decodes on the page: the same function).
 */
export async function decodeOffPage(blob, { maxSide = 0 } = {}) {
  if (!cutWorker.worker()) return null;
  try {
    const r = await cutWorker.call({ op: "decode", blob, maxSide });
    return { rgba: new Uint8ClampedArray(r.rgba), w: r.w, h: r.h, srcW: r.srcW ?? r.w, srcH: r.srcH ?? r.h };
  } catch (e) { console.warn(`${MODULE_ID} | decode in the worker failed, decoding here`, e); return null; }
}

/** Lossless PNG (RGBA, straight alpha) of a result. */
export async function cutoutPng(r) {
  const bytes = await encodePng({ width: r.w, height: r.h, colorType: 6, bitDepth: 8, raw: new Uint8Array(r.rgba.buffer, r.rgba.byteOffset, r.rgba.byteLength) });
  return new Blob([bytes], { type: "image/png" });
}

/** D195: the file to save: WebP with alpha, else (no WebP encoder in this browser) the lossless PNG. Old PNG cutouts stay as they are. */
export async function cutoutFile(r) {
  return (await webpOffPage(r)) ?? cutoutPng(r);
}

/**
 * cutoutWebp in the cutout worker (2026-12-03: ~50-120 ms of one main-thread task per upscaled portrait on the page:
 * putImageData + convertToBlob). The pixels are copied there (the result keeps its own). No worker, or it fails: here.
 */
async function webpOffPage(r) {
  if (cutWorker.worker()) {
    try { return (await cutWorker.call({ op: "webp", rgba: r.rgba, w: r.w, h: r.h })).blob; }
    catch (e) { console.warn(`${MODULE_ID} | cutout: WebP in the worker failed, encoding here`, e); }
  }
  return cutoutWebp(r);
}

/** Object URL of a result for the preview (caller revokes it). */
export async function previewUrl(r) {
  const c = new OffscreenCanvas(r.w, r.h);
  c.getContext("2d").putImageData(new ImageData(r.rgba, r.w, r.h), 0, 0);
  return URL.createObjectURL(await c.convertToBlob({ type: "image/png" }));
}

/** The cutout record of a document: {path, src, method, model, cost, at, history:[path...]} or null. */
export function cutoutOf(doc) {
  const c = doc?.getFlag?.(MODULE_ID, CUTOUT_FLAG);
  return c && typeof c === "object" && c.path ? c : null;
}

/**
 * Save a result next to the portrait (or in ai-image-gen/_cutout), remember it on the document and, when the setting
 * is on and Talking Heads is active on an Actor, make it the bust picture there.
 * @returns {Promise<{path:string, th:{applied:boolean, reason?:string, depth?:string}}>}
 */
export async function saveCutout(doc, r, { talkingHeads } = {}) {
  const tag = Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
  const { dir, name } = cutoutTarget(r.src, tag);
  const { path } = await saveImageBlobEx(await cutoutFile(r), { dir, name, passthrough: true, exactName: true });
  await settleHeld([r]);   // the paid picture is used
  // 2026-12-06: a free cutout (ToonOut, key colour, alpha) is logged once its result is saved (paid methods logged their call)
  if (FREE_CUTOUT_METHODS.includes(r.method)) logFreeCutout(doc, r);
  if (r.logId) await updateCall(r.logId, { resultPath: path });
  const prev = cutoutOf(doc);
  const history = [prev?.path, ...(prev?.history ?? [])].filter((p) => p && p !== path).slice(0, 5);
  await doc.setFlag(MODULE_ID, CUTOUT_FLAG, { path, src: r.src, method: r.method, model: r.model ?? "", cost: r.cost ?? 0, at: Date.now(), history });
  const s = settingsFor(resolveTypeKey(doc));
  const th = (talkingHeads ?? s.talkingHeads) ? await applyToTalkingHeads(doc, path, r.src, [prev?.path, ...history]) : { applied: false, reason: "off" };
  return { path, th };
}

/** Talking Heads: the cutout becomes the actor's bust picture, with the portrait's depth map (when it has one). */
export async function applyToTalkingHeads(doc, cutout, portrait, previous = []) {
  if (doc?.documentName !== "Actor") return { applied: false, reason: "notActor" };
  if (!game.modules.get(TH_ID)?.active) return { applied: false, reason: "inactive" };
  let depth = "";
  try { depth = (await depthIndex.lookup(portrait))?.depth ?? ""; } catch { depth = ""; }
  const art = doc.getFlag(TH_ID, "art");
  const r = talkingHeadsArt(art, { portrait, cutout, depth, previous: previous.filter(Boolean) });
  if (r.skip) return { applied: false, reason: r.skip };
  // the whole art object is replaced (a merge could keep fields of another version), as Talking Heads itself writes it
  await doc.update({ [`flags.${TH_ID}.art`]: foundry.data.operators.ForcedReplacement.create(r.set) });
  // busts of this actor already on stage switch to the cutout (their default look) without hide / show
  let restaged = 0;
  const api = game.modules.get(TH_ID)?.api;
  try {
    for (const e of Object.values(api?.getState?.()?.entries ?? {})) {
      if (e.actorUuid !== doc.uuid) continue;
      await api.setExpression(e.id, e.emotion || null);
      restaged++;
    }
  } catch (e) { console.warn(`${MODULE_ID} | cutout: refresh Talking Heads stage`, e); }
  return { applied: true, depth, restaged };
}

/**
 * B3 (2026-11-30): a depth map saved for a portrait AFTER its cutout became the Talking Heads bust reaches that bust
 * (hook "moinensAiGen.depthSaved" from depth/run.mjs; this GM's page only, the one that saved the map).
 */
export async function onDepthSaved({ key } = {}) {
  if (!game.user?.isGM || !key || !game.modules.get(TH_ID)?.active) return 0;
  let n = 0;
  for (const actor of game.actors ?? []) {
    const c = cutoutOf(actor);
    if (!c?.src || depthIndex.keyOf(c.src) !== key) continue;
    if (!artUsesCutout(actor.getFlag(TH_ID, "art"), c.path)) continue;
    try {
      const r = await applyToTalkingHeads(actor, c.path, c.src, [c.path, ...(c.history ?? [])]);
      if (r.applied) n++;
    } catch (e) { console.warn(`${MODULE_ID} | cutout: depth to Talking Heads`, e); }
  }
  return n;
}
