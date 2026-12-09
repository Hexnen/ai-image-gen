// Optymalizacja obrazów AI PRZED zapisem: zmniejszenie dłuższego boku + WebP. Obrazy od AI bywają niepotrzebnie duże
// (2K/4K PNG po kilka MB), a na tokenie czy portrecie liczy się ułamek tego. Nie zmienia tego, co idzie do API,
// tylko to, co zapisujemy do Data/.
//
// Współpraca z modułem local-media-optimizer (>= 1.1.0): jeśli jest aktywny, delegujemy do jego API
// (jedna implementacja i jedne ustawienia kodowania), a w ready rejestrujemy w nim profil folderu `ai-image-gen/`.
// Wgrywamy z `{ optimized: true }`, żeby jego hook uploadu nie kodował pliku drugi raz. Bez niego działa
// wbudowany fallback (canvas -> WebP/JPEG/PNG). Nigdy nie powiększa; gdy wynik nie jest mniejszy, zostaje oryginał.
import { MODULE_ID, DATA_ROOT } from "./constants.mjs";
import { settingGet } from "./sync/settings.mjs";
import { imageSize } from "./img/png.mjs";

export const OPTIMIZER_ID = "local-media-optimizer";
export const PROFILE_ID = DATA_ROOT; // profile id in local-media-optimizer: unchanged by the rename
export const MIN_OPTIMIZER_VERSION = "1.1.0";

export const DEFAULT_OUTPUT = Object.freeze({ maxEdge: 0, quality: 0.85, format: "webp" });
/** Upper safety cap of the folder profile registered in local-media-optimizer: it only applies to uploads that
 *  did not go through our own flow (those carry the per-type limit and `optimized: true`). */
export const PROFILE_EDGE = 2048;
/** Referencje wgrywane do _refs/ trzymamy trochę większe: to materiał wejściowy dla modelu. */
export const REF_OUTPUT = Object.freeze({ maxEdge: 2048, quality: 0.9, format: "webp" });
/** Wartości z listy w konfiguracji typu; 0 = bez zmniejszania.
 *  (fix 2026-12-09, real NB3 4K / 8K sketch paints: the list ended at 3072, so config-store nearestEdge turned every type
 *  default of 4096 (sketch, AI Tile, scene map, theatre of the mind, map variants) into 3072 and the paid 4K / 8K maps were
 *  saved at 3072; 4096 / 6144 / 8192 are real choices now, 8192 = the sketch map's own cap, sketch-frame PAINT_MAX_EDGE) */
export const MAX_EDGES = Object.freeze([0, 128, 256, 512, 768, 1024, 1536, 2048, 3072, 4096, 6144, 8192]);
export const FORMATS = Object.freeze(["webp", "jpeg", "png"]);
/** Big pictures (owner 2026-12-09, measured on real NB3 4K / 8K maps: WebP q0.92 against q0.85 = +2.5 dB PSNR, the worst 64 px
 *  tile 34 -> 37 dB, 1.4-1.8x the bytes): a picture SAVED with its longer side >= BIG_EDGE px is encoded at least at BIG_QUALITY,
 *  unless the GM set the type's quality (explicit wins, also when lower). Applied in optimizeForSave (saveQuality), the one
 *  save path of every type: sketch maps, generated scenes (Now and Batch), AI Tile, portraits... */
export const BIG_EDGE = 4096;
export const BIG_QUALITY = 0.92;

const MIME = { webp: "image/webp", jpeg: "image/jpeg", png: "image/png" };
const NO_LIMIT_EDGE = 16384;

const versionParts = (v) => String(v ?? "0").split(".").map((n) => parseInt(n, 10) || 0);
export function versionAtLeast(have, min) {
  const a = versionParts(have), b = versionParts(min);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d) return d > 0;
  }
  return true;
}

/** API local-media-optimizer, jeśli moduł jest aktywny i dość nowy; inaczej null. */
export function optimizerApi() {
  try {
    const m = game.modules?.get(OPTIMIZER_ID);
    if (!m?.active || !versionAtLeast(m.version, MIN_OPTIMIZER_VERSION)) return null;
    const api = m.api;
    return typeof api?.optimizeImage === "function" ? api : null;
  } catch { return null; }
}

/** Ustawienie świata „Optimize AI images” (domyślnie włączone). */
export function optimizeEnabled() {
  return !!settingGet("optimizeImages", true);
}

/**
 * Is a type's file quality the default ("auto": raised to BIG_QUALITY for big saves) rather than the GM's choice? The saved
 * flag `outQualityAuto` decides; a config without it (saves before 2026-12-09, which always stored the slider's value) counts
 * as auto when its quality is missing or equals the type's default `base` (an untouched slider), explicit otherwise.
 */
export function qualityIsAuto(cfg = {}, base = DEFAULT_OUTPUT.quality) {
  if (typeof cfg.outQualityAuto === "boolean") return cfg.outQualityAuto;
  const q = Number(cfg.outQuality);
  return !(Number.isFinite(q) && q > 0) || Math.round(q * 100) === Math.round(Number(base) * 100);
}

/** Longer side of the file as saved: the picture's, shrunk to `maxEdge` (0 = no limit), never enlarged. */
export const savedLongest = (longest, maxEdge = 0) => (Number(maxEdge) > 0 ? Math.min(Number(longest) || 0, Number(maxEdge)) : Number(longest) || 0);

/** The encoder quality of one save: an explicit quality as it is; auto = the base, at least BIG_QUALITY when the saved longer
 *  side (`longest`, savedLongest) is >= BIG_EDGE. */
export function saveQuality({ quality = DEFAULT_OUTPUT.quality, qualityAuto = false } = {}, longest = 0) {
  const q = Math.min(1, Math.max(0.1, Number(quality) || DEFAULT_OUTPUT.quality));
  return qualityAuto && Number(longest) >= BIG_EDGE ? Math.max(q, BIG_QUALITY) : q;
}

/** What a type's quality means, for the Output tab and the generate dialog: {pct} explicit / below BIG_EDGE, {bigPct} the auto
 *  quality from BIG_EDGE px on (null when explicit, when equal to pct, or when the type's limit keeps every file below it). */
export function qualityInfo(cfg = {}) {
  const o = outputOptsFromConfig(cfg);
  const pct = Math.round(o.quality * 100);
  const bigPct = Math.round(saveQuality(o, savedLongest(Infinity, o.maxEdge)) * 100);
  return { pct, auto: o.qualityAuto, bigPct: bigPct !== pct ? bigPct : null, bigEdge: BIG_EDGE };
}

/** Opcje optymalizacji z konfiguracji typu (stare zapisy bez pól dostają domyślne). `qualityAuto`: qualityIsAuto. */
export function outputOptsFromConfig(cfg = {}, kind = "result") {
  const edge = Number(cfg.outMaxEdge);
  const q = Number(cfg.outQuality);
  return {
    maxEdge: Number.isFinite(edge) && edge >= 0 ? edge : DEFAULT_OUTPUT.maxEdge,
    quality: Number.isFinite(q) && q > 0 ? Math.min(1, q) : DEFAULT_OUTPUT.quality,
    qualityAuto: qualityIsAuto(cfg),
    format: FORMATS.includes(cfg.outFormat) ? cfg.outFormat : DEFAULT_OUTPUT.format,
    ...(cfg.transparent ? { alpha: true } : {}),
    kind
  };
}

/**
 * 2026-12-09 (a real 6-token batch saved with the type's settings of the moment it arrived, not the run's): the saved-file
 * settings a run uses, recorded at submit in its meta (`meta.output`): format, size limit, quality (+ auto) and alpha.
 */
export function recordedOutput(cfg = {}) {
  const { kind, ...o } = outputOptsFromConfig(cfg);
  return o;
}

/**
 * The saved-file settings for a result: the ones recorded at submit (`meta.output`), else the type's saved ones now
 * (`cfgOf(typeKey)`, results recorded before 2026-12-09); alpha also from the run's `meta.transparent`.
 */
export function outputOptsFor(meta, cfgOf, kind = "result") {
  const rec = meta?.output && typeof meta.output === "object" ? meta.output : null;
  const base = rec ? { ...outputOptsFromConfig({}, kind), ...pickOutput(rec), kind } : outputOptsFromConfig(meta?.typeKey ? cfgOf(meta.typeKey) : {}, kind);
  return meta?.transparent ? { ...base, alpha: true } : base;
}

/** Only the known output fields of a recorded set, in range (a record is world data: never trusted as is). */
function pickOutput(o) {
  const out = {};
  const edge = Number(o.maxEdge), q = Number(o.quality);
  if (Number.isFinite(edge) && edge >= 0) out.maxEdge = edge;
  if (Number.isFinite(q) && q > 0) out.quality = Math.min(1, q);
  if (typeof o.qualityAuto === "boolean") out.qualityAuto = o.qualityAuto;
  if (FORMATS.includes(o.format)) out.format = o.format;
  if (o.alpha) out.alpha = true;
  if (o.passthrough) out.passthrough = true;
  return out;
}

/** Pola wpisu logu z wyniku optymalizacji. */
export const statsPatch = (s) => (s ? {
  bytesBefore: s.bytesBefore, bytesAfter: s.bytesAfter, optimizedVia: s.via,
  // 2026-12-09: the saved file's format and, when a handler re-saved a raw file (apply.mjs handlerSaveStats), the raw's size
  ...(s.format ? { savedFormat: s.format } : {}), ...(s.rawBytes != null ? { rawBytes: s.rawBytes } : {})
} : {});

export function fmtBytes(n) {
  const v = Number(n);
  if (!Number.isFinite(v) || v < 0) return "";
  if (v < 1024) return `${v} B`;
  if (v < 1048576) return `${(v / 1024).toFixed(v < 10240 ? 1 : 0)} KB`;
  return `${(v / 1048576).toFixed(1)} MB`;
}

const unchanged = (blob, via, extra = {}) => ({
  blob, changed: false, bytesBefore: blob.size, bytesAfter: blob.size, width: null, height: null, via,
  format: (blob.type || "").replace("image/", "") || null, ...extra
});

/** A canvas (OffscreenCanvas or <canvas>) handed to the saver instead of a file: encoded straight, no PNG in between. */
export const isCanvasSource = (x) => !!x && typeof x.getContext === "function" && Number(x.width) > 0 && !(typeof Blob !== "undefined" && x instanceof Blob);

/** Encode a canvas (OffscreenCanvas.convertToBlob or <canvas>.toBlob). */
export function canvasToBlob(c, type = "image/png", quality) {
  if (typeof c.convertToBlob === "function") return c.convertToBlob({ type, quality });
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("toBlob failed"))), type, quality));
}

/** Draw `src` (bitmap / canvas) at w x h on a new canvas and encode it. */
async function encodeCanvas(src, w, h, mime, quality) {
  const c = typeof OffscreenCanvas !== "undefined" ? new OffscreenCanvas(w, h) : Object.assign(document.createElement("canvas"), { width: w, height: h });
  const ctx = c.getContext("2d");
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(src, 0, 0, w, h);
  return canvasToBlob(c, mime, quality);
}

/** Longer side of an encoded picture from its header (PNG / JPEG / WebP / GIF), no decoding; 0 when unknown. */
async function headerLongest(blob) {
  try {
    const s = imageSize(new Uint8Array(await blob.slice(0, 262144).arrayBuffer()));
    return s ? Math.max(s.w, s.h) : 0;
  } catch { return 0; }
}

/** Wbudowany fallback (bez local-media-optimizer). */
async function builtin(blob, { maxEdge, quality, qualityAuto, format }) {
  const mime = MIME[format] ?? MIME.webp;
  const bmp = await createImageBitmap(blob);
  try {
    const longest = Math.max(bmp.width, bmp.height);
    const scale = maxEdge > 0 ? Math.min(1, maxEdge / longest) : 1;
    if (scale === 1 && blob.type === mime) return unchanged(blob, "builtin", { width: bmp.width, height: bmp.height });
    const w = Math.max(1, Math.round(bmp.width * scale)), h = Math.max(1, Math.round(bmp.height * scale));
    const q = saveQuality({ quality, qualityAuto }, Math.max(w, h));
    const out = await encodeCanvas(bmp, w, h, mime, q);
    if (!out || out.type !== mime) return unchanged(blob, "builtin", { width: bmp.width, height: bmp.height });
    if (scale === 1 && out.size >= blob.size) return unchanged(blob, "builtin", { width: bmp.width, height: bmp.height });
    return {
      blob: out, changed: true, bytesBefore: blob.size, bytesAfter: out.size, width: w, height: h,
      via: "builtin", format, quality: q
    };
  } finally { bmp.close?.(); }
}

/**
 * A finished canvas (sketch map, AI Tile, composite): encoded straight from its pixels (fix 2026-12-09: the callers made a PNG
 * first that the saver decoded again, ~2.5 s + 1 s for an 8K map, same output pixels). The same canvas encode as
 * local-media-optimizer's (draw, convertToBlob), which only takes files, so it is not asked. There is no "before" file
 * (bytesBefore null). A format the browser cannot encode falls back to a lossless PNG of the same pixels.
 */
async function fromCanvas(c, { maxEdge, quality, qualityAuto, format }) {
  const mime = MIME[format] ?? MIME.webp;
  const longest = Math.max(c.width, c.height);
  const scale = maxEdge > 0 ? Math.min(1, maxEdge / longest) : 1;
  const w = Math.max(1, Math.round(c.width * scale)), h = Math.max(1, Math.round(c.height * scale));
  const q = saveQuality({ quality, qualityAuto }, Math.max(w, h));
  const enc = (type, qq) => (scale === 1 ? canvasToBlob(c, type, qq) : encodeCanvas(c, w, h, type, qq));
  let out = await enc(mime, q), fmt = format;
  if (!out || out.type !== mime) { out = await enc(MIME.png); fmt = "png"; }
  return { blob: out, changed: true, bytesBefore: null, bytesAfter: out.size, width: w, height: h, via: "canvas", format: fmt, quality: fmt === "png" ? null : q };
}

/**
 * Zmniejsz/rekoduj obraz przed zapisem. NIE rzuca: przy błędzie zwraca oryginał z `via: "error"` i `error` (a canvas: its
 * lossless PNG).
 * @param {Blob|OffscreenCanvas|HTMLCanvasElement} blob  a file, or a finished canvas (encoded straight: fromCanvas)
 * @param {{maxEdge?:number, quality?:number, qualityAuto?:boolean, format?:"webp"|"jpeg"|"png", kind?:string}} [opts]
 *   maxEdge 0 = bez zmniejszania; qualityAuto (outputOptsFromConfig; default: true only when no quality is given) = the quality
 *   is the type's default and rises to BIG_QUALITY for a saved longer side >= BIG_EDGE (saveQuality)
 * @returns {Promise<{blob:Blob, changed:boolean, bytesBefore:number|null, bytesAfter:number, width:number|null,
 *   height:number|null, via:"local-media-optimizer"|"builtin"|"canvas"|"error", format:string|null, quality?:number, error?:string}>}
 */
export async function optimizeForSave(blob, opts = {}) {
  const o = { ...DEFAULT_OUTPUT, ...opts };
  // `alpha: true` (transparent background): JPEG would turn transparent areas black, so use WebP instead.
  if (o.alpha && o.format === "jpeg") o.format = "webp";
  const maxEdge = Number(o.maxEdge) > 0 ? Number(o.maxEdge) : 0;
  const quality = Math.min(1, Math.max(0.1, Number(o.quality) || DEFAULT_OUTPUT.quality));
  const qualityAuto = typeof opts.qualityAuto === "boolean" ? opts.qualityAuto : !(Number(opts.quality) > 0);
  const format = FORMATS.includes(o.format) ? o.format : "webp";
  const canvasSrc = isCanvasSource(blob);
  try {
    if (canvasSrc) return await fromCanvas(blob, { maxEdge, quality, qualityAuto, format });
    const api = optimizerApi();
    if (api) {
      // the auto quality needs the saved size first: read from the file's header (no decoding)
      const q = qualityAuto ? saveQuality({ quality, qualityAuto }, savedLongest(await headerLongest(blob), maxEdge)) : quality;
      const r = await api.optimizeImage(blob, { maxEdge: maxEdge || NO_LIMIT_EDGE, quality: q, format, keepIfLarger: true });
      return {
        blob: r.blob ?? blob, changed: !!r.changed, bytesBefore: r.bytesBefore ?? blob.size, bytesAfter: r.bytesAfter ?? (r.blob ?? blob).size,
        width: r.width ?? null, height: r.height ?? null, via: "local-media-optimizer", format: r.format ?? format, quality: q
      };
    }
    return await builtin(blob, { maxEdge, quality, qualityAuto, format });
  } catch (e) {
    console.warn(`${MODULE_ID} | optimization failed, saving the original`, e);
    if (canvasSrc) {
      const png = await canvasToBlob(blob, MIME.png);
      return { ...unchanged(png, "error", { error: String(e?.message ?? e), width: blob.width, height: blob.height }), bytesBefore: null };
    }
    return unchanged(blob, "error", { error: String(e?.message ?? e) });
  }
}

/**
 * Zarejestruj (albo zdejmij) profil folderu `ai-image-gen/` w local-media-optimizer: uploady do tego folderu, których
 * sami nie optymalizowaliśmy (np. ręcznie z file pickera), dostają ostrożny górny limit (PROFILE_EDGE). Limit per typ
 * stosujemy sami w optimizeForSave i wgrywamy z `optimized: true`. Wołać w ready i przy zmianie ustawienia.
 */
export function syncOptimizerProfile() {
  try {
    const api = optimizerApi();
    if (!api?.registerProfile) return false;
    if (!optimizeEnabled()) { api.unregisterProfile?.(PROFILE_ID); return false; }
    api.registerProfile(PROFILE_ID, {
      label: "Moinens AI Gen", prefix: `${DATA_ROOT}/`,
      maxEdge: PROFILE_EDGE, quality: DEFAULT_OUTPUT.quality, format: DEFAULT_OUTPUT.format
    });
    return true;
  } catch (e) {
    console.warn(`${MODULE_ID} | could not register the optimizer profile`, e);
    return false;
  }
}
