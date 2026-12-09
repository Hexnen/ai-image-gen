// Zapis wygenerowanego obrazu do Data/ i podpięcie go pod dokument (wspólne dla fast i batch).
import { DATA_ROOT, MODULE_ID } from "./constants.mjs";
import { optimizeForSave, optimizeEnabled, REF_OUTPUT, fmtBytes, isCanvasSource, canvasToBlob } from "./optimize.mjs";
import { TOMB_MAX_BYTES } from "./upscale/upscale-core.mjs";

const FP = () => foundry.applications.apps.FilePicker.implementation;

/** Nazwy zastrzeżone przez Windows (jako katalog/plik tworzyłyby kłopoty): dostają prefiks. */
const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/;

/** Longest slug (file and folder names). */
export const SLUG_MAX = 48;
/** Letters NFKD does not decompose (Polish ł, Nordic ø, German ß…): spelled out, never dropped ("Mała" -> "mala"). */
const SPELL = Object.freeze({ "ł": "l", "ø": "o", "đ": "d", "ð": "d", "ß": "ss", "æ": "ae", "œ": "oe", "þ": "th", "ı": "i", "ħ": "h", "ŀ": "l" });

export const slug = (s, fallback = "image", max = SLUG_MAX) => {
  const v = String(s ?? "").toLowerCase().replace(/[łøđðßæœþıħŀ]/g, (c) => SPELL[c]).normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, Math.max(1, max)).replace(/-+$/, "") || fallback;
  return RESERVED.test(v) ? `_${v}` : v;
};

/**
 * The folder an image type's pictures go to: `<DATA_ROOT>/<owner>/<the type key without its first part>` (generateImage's default
 * for a caller, "Generuj scenę", a picture dropped on the Scenes tab). One copy (was in api.mjs, scene-gen.mjs and scene-drop.mjs).
 */
export const typeDirFor = (typeKey, owner) => `${DATA_ROOT}/${slug(owner, "module")}/${slug(String(typeKey ?? "").split(".").slice(1).join("-"), "image")}`;

/** A slug with a fixed suffix ("-map", "-raw") that survives the SLUG_MAX cut: the base is cut first, never the suffix. */
export const slugWith = (s, suffix, fallback = "image") => `${slug(s, fallback, SLUG_MAX - String(suffix).length)}${suffix}`;

/** Typ obrazu po magic bytes (nie ufamy file.type ani MIME z odpowiedzi): png | jpeg | webp | gif | avif | null. */
export function sniffMime(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const ascii = (from, to) => String.fromCharCode(...b.subarray(from, to));
  if (b.length >= 8 && b[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (b.length >= 6 && (ascii(0, 6) === "GIF87a" || ascii(0, 6) === "GIF89a")) return "image/gif";
  if (b.length >= 12 && ascii(4, 8) === "ftyp" && /^(avif|avis)$/.test(ascii(8, 12))) return "image/avif";
  return null;
}

const sniffBlob = async (blob) => sniffMime(await blob.slice(0, 16).arrayBuffer());

const EXT = { "image/png": "png", "image/webp": "webp", "image/jpeg": "jpg" };

/** Re-encode to WebP via canvas. Any failure (no canvas, decode error) returns the original blob. A canvas (isCanvasSource) is
 *  encoded straight; one the browser cannot encode as WebP becomes a lossless PNG. */
export async function blobToWebp(blob, quality = 0.92) {
  if (isCanvasSource(blob)) {
    const out = await canvasToBlob(blob, "image/webp", quality).catch(() => null);
    return out?.type === "image/webp" ? out : canvasToBlob(blob, "image/png");
  }
  try {
    if (blob.type === "image/webp") return blob;
    const bmp = await createImageBitmap(blob);
    const canvas = document.createElement("canvas");
    canvas.width = bmp.width;
    canvas.height = bmp.height;
    canvas.getContext("2d").drawImage(bmp, 0, 0);
    const out = await new Promise((res) => canvas.toBlob(res, "image/webp", quality));
    return out?.type === "image/webp" ? out : blob;
  } catch {
    return blob;
  }
}

/**
 * W6-K: upload error with the real reason. `reason`: "session" (the server did not accept this browser's HTTP login
 * session: the cookie is missing/expired, while the game socket still works), "permission" (no FILES_UPLOAD),
 * "refused" (the server answered with an error, shown in a Foundry notification), "network" (the request threw),
 * "unknown". `retryable`: worth retrying later / from another client.
 */
export class UploadError extends Error {
  constructor(message, { reason = "unknown", status, retryable = true } = {}) {
    super(message);
    this.name = "UploadError";
    this.reason = reason;
    this.status = status;
    this.retryable = retryable;
  }
}

/**
 * Foundry's FilePicker.upload hands the server's error text (`response.error`, HTTP 200 body) only to
 * ui.notifications.error and returns false. While our uploads run we tee those messages (still shown as before) so the
 * real reason reaches the batch record. No extra request: an HTTP probe would itself set a new session cookie and could
 * log out another tab of the same host.
 */
let sessionWarned = false;
let capturing = 0;
let captured = [];
let origError = null;
function beginCapture() {
  const n = globalThis.ui?.notifications;
  if (!n || typeof n.error !== "function") return () => [];
  if (capturing++ === 0) {
    origError = n.error;
    captured = [];
    n.error = function (msg, ...rest) { try { captured.push(String(msg ?? "")); } catch { /* ignore */ } return origError.call(this, msg, ...rest); };
  }
  const from = captured.length;
  return () => {
    const mine = captured.slice(from);
    if (--capturing === 0 && origError) { n.error = origError; origError = null; }
    return mine;
  };
}

/** Classify the server's upload error text. "User [] does not have permission" = no user on the HTTP session. */
export function classifyUploadMessage(msg) {
  const m = String(msg ?? "");
  if (/User \[\s*\] does not have permission to upload/i.test(m)) return "session";
  if (/does not have permission to upload/i.test(m)) return "permission";
  return m ? "refused" : "unknown";
}

const SESSION_HINT = "the server did not see a logged-in user on this browser's HTTP session (session cookie missing, expired or " +
  "overwritten, e.g. by another Foundry tab on the same host with a different port; the game socket still works). " +
  "Reload this page or log in again, then use Retry save.";

/**
 * FilePicker.upload with a real error. Foundry's upload swallows the reason: a server error becomes `false` (the text
 * goes only to a notification), a thrown fetch becomes `{}`. This keeps going through FilePicker.upload (other modules
 * wrap it, e.g. local-media-optimizer) and only explains the failure.
 * Throws UploadError {reason: "session" | "permission" | "refused" | "network" | "unknown", retryable}.
 * @returns {Promise<{path:string}>}
 */
export async function uploadOrThrow(dir, file, options = {}) {
  let res, thrown = null;
  const end = beginCapture();
  let msgs;
  try { res = await FP().upload("data", dir, file, {}, { notify: false, ...options }); }
  catch (e) { thrown = e; }
  finally { msgs = end(); }
  if (res?.path) return res;
  const where = `${dir}/${file?.name ?? "file"}`;
  const server = msgs.find((m) => /upload|permission|file/i.test(m)) ?? msgs[0] ?? "";
  const kind = classifyUploadMessage(server);
  if (kind === "session") {
    if (!sessionWarned) {   // once per page load: Foundry's own text ("User [] does not have permission") is cryptic
      sessionWarned = true;
      try { ui.notifications.warn(`Moinens AI Gen: ${SESSION_HINT}`, { permanent: true }); } catch { /* UI not ready */ }
    }
    throw new UploadError(`Upload failed for ${where}: ${SESSION_HINT} (server: "${server}")`, { reason: "session", retryable: false });
  }
  if (kind === "permission" || (game.user && typeof game.user.can === "function" && !game.user.can("FILES_UPLOAD"))) {
    throw new UploadError(`Upload failed for ${where}: user "${game.user?.name ?? "?"}" may not upload files${server ? ` (server: "${server}")` : ""}`,
      { reason: "permission", retryable: false });
  }
  if (thrown) throw new UploadError(`Upload failed for ${where}: ${thrown?.message ?? thrown}`, { reason: "network" });
  if (server) throw new UploadError(`Upload failed for ${where}: server said "${server}"`, { reason: "refused" });
  throw new UploadError(`Upload failed for ${where}: no path in the server response (network error, or a response that was not JSON)`, { reason: "unknown" });
}

export async function ensureDir(path) {
  let cur = "";
  for (const p of path.split("/")) {
    cur = cur ? `${cur}/${p}` : p;
    try { await FP().createDirectory("data", cur); }
    catch { /* already exists */ }
  }
}

/** A caller-chosen file stem (saveTo.exactName): letters, digits, `.`, `_`, `-`; no leading dot, no `..`. */
export const EXACT_NAME_RE = /^(?!\.)(?!.*\.\.)[A-Za-z0-9._-]{1,120}$/;

/**
 * File name for `exactName` saves: the caller's stem exactly (no slug, no time/random suffix) + the extension of the
 * real image type (sniffed from the bytes). Throws for a stem that is not a safe single file name.
 */
export function exactFileName(name, type) {
  const stem = String(name ?? "");
  if (!EXACT_NAME_RE.test(stem)) throw new Error(`exactName: "${stem.slice(0, 60)}" is not a safe file name (letters, digits, . _ - only).`);
  return `${stem}.${EXT[type] ?? "png"}`;
}

/** Does `dir` already hold a file called `filename`? (socket browse, no HTTP 404 noise; false when the folder cannot be read) */
async function fileInDir(dir, filename) {
  try {
    const res = await FP().browse("data", dir);
    return (res?.files ?? []).some((f) => decodeURIComponent(String(f).split("/").pop() ?? "") === filename);
  } catch { return false; }
}

/**
 * Upload a blob to `ai-image-gen/<system>/<docType>/` in the user Data folder (or to `dir` when given). `blob` may also be a
 * finished canvas (OffscreenCanvas / <canvas>, fix 2026-12-09): it is encoded once, straight to the saved format (no PNG in
 * between; `passthrough` = a lossless PNG of it).
 * With `optimize` ({maxEdge, quality, format}) the image is shrunk/re-encoded first (see optimize.mjs; skipped when
 * the world setting "Optimize AI images" is off, then the old plain WebP re-encode applies). `preOptimized` is an
 * earlier optimizeForSave result for this same blob (the picker measures candidates up front).
 * `passthrough: true` saves the provider's bytes as they are (no resize, no re-encode, no WebP: OpenAI's PNG stays a
 * lossless PNG) and still marks the upload `optimized` so local-media-optimizer leaves it alone.
 * `exactName: true` uses `name` as the file stem exactly (see exactFileName); an existing file of that name is an error
 * (Foundry would overwrite it), unless `ifExists: "reuse"` (a resumed batch save whose earlier upload landed).
 * @returns {Promise<{path:string, stats:object}>} stored path and the optimization stats (bytes before/after, via)
 */
export async function saveImageBlobEx(blob, { system = "core", docType = "Document", name = "image", webp = true, dir: dirOverride, optimize, preOptimized, passthrough = false, exactName = false, ifExists = "error" } = {}) {
  let data, stats = null;
  const canvasSrc = isCanvasSource(blob);
  if (passthrough) data = canvasSrc ? await canvasToBlob(blob, "image/png") : blob;
  else if (preOptimized && preOptimized.via !== "error" && !canvasSrc) { stats = preOptimized; data = stats.blob; }
  else if (optimize && optimizeEnabled()) { stats = await optimizeForSave(blob, optimize); data = stats.blob; }
  else data = webp ? await blobToWebp(blob) : canvasSrc ? await canvasToBlob(blob, "image/png") : blob;
  const type = (await sniffBlob(data)) ?? (data.type || "image/png");
  const dir = dirOverride ?? `${DATA_ROOT}/${slug(system, "core")}/${slug(docType, "doc")}`;
  const filename = exactName ? exactFileName(name, type)
    : `${slug(name)}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}.${EXT[type] ?? "png"}`;
  await ensureDir(dir);
  const statsOut = () => stats ?? { changed: data !== blob, bytesBefore: canvasSrc ? null : blob.size, bytesAfter: data.size, via: passthrough ? "passthrough" : "off", blob: data };
  if (exactName && (await fileInDir(dir, filename))) {
    if (ifExists === "reuse") return { path: `${dir}/${filename}`, stats: statsOut(), reused: true };
    throw new Error(`exactName: ${dir}/${filename} already exists (it would be overwritten).`);
  }
  const file = new File([data], filename, { type });
  // `optimized: true` tells local-media-optimizer's upload hook not to encode the file a second time.
  const res = await uploadOrThrow(dir, file, passthrough || (stats && stats.via !== "error") ? { optimized: true } : {});
  return { path: res.path, stats: statsOut() };
}

// ---------- nagrobki (D190): Foundry nie kasuje plików z przeglądarki ----------
// Serwer Foundry nie ma trasy do usuwania plików (FilePicker umie tylko browse / upload / createDirectory). Jedyny
// sposób, by odzyskać miejsce bez dostępu do dysku, to nadpisać plik tą samą nazwą czymś malutkim: upload zastępuje
// istniejący plik. Zostaje nazwa (~40-100 B), znikają megabajty. Ten sam wzorzec: moinen-maps net/stream.mjs TOMB.

/** 1×1 przezroczysty PNG (68 B), jak TOMB w moinen-maps. */
export const TOMB_PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (c) => c.charCodeAt(0));
const TOMB_TYPE = { png: "image/png", webp: "image/webp", jpg: "image/jpeg", jpeg: "image/jpeg" };

/** Bajty nagrobka dla rozszerzenia pliku (ten sam typ co nazwa: serwer i przeglądarki nie dostaną PNG w .webp). */
export async function tombBlob(ext) {
  const type = TOMB_TYPE[String(ext ?? "").toLowerCase()];
  if (!type) throw new Error(`No tombstone for ".${ext}" files.`);
  if (type === "image/png") return new Blob([TOMB_PNG], { type });
  const c = new OffscreenCanvas(1, 1);
  c.getContext("2d").clearRect(0, 0, 1, 1);
  const b = await c.convertToBlob({ type, quality: 0.1 });
  if (b?.type !== type) throw new Error(`This browser cannot encode ${type}.`);
  return b;
}

/** Rozmiar pliku z Data w bajtach (HEAD, bez pobierania), albo null, gdy serwer go nie podał. */
export async function fileBytes(path) {
  try {
    const res = await fetch(foundry.utils.getRoute(String(path).replace(/^\/+/, "")), { method: "HEAD", cache: "no-store" });
    if (!res.ok) return null;
    const n = Number(res.headers.get("content-length"));
    return Number.isFinite(n) && res.headers.has("content-length") ? n : null;
  } catch { return null; }
}

/**
 * Zastąp plik `path` (w Data) nagrobkiem tej samej nazwy. Rzuca UploadError, gdy serwer odmówi.
 * Wołający odpowiada za to, że plik nie jest już potrzebny.
 */
export async function tombstoneFile(path) {
  const p = String(path ?? "").replace(/^\/+/, "");
  const i = p.lastIndexOf("/");
  if (i <= 0) throw new Error(`tombstone: "${p}" is not a file in a folder.`);
  const dir = p.slice(0, i), name = p.slice(i + 1);
  const blob = await tombBlob(name.split(".").pop());
  // `optimized: true`: local-media-optimizer must not re-encode (or rename) the tombstone
  return uploadOrThrow(dir, new File([blob], name, { type: blob.type }), { optimized: true });
}

// ---------- raw model files (2026-12-09, world setting "Keep the raw model file") ----------
// A flow that turns the provider's picture into another file (the sketch painting: cropped / scaled to the scene; a batch scene:
// re-encoded at the type's limit) saved the provider's bytes too, next to the result ("<name>-raw-…": NB3 at 4K / 8K = 11-44 MB
// each). With the setting off (default ON = as before): the Now path holds the raw in memory only (a blob: URL for this page,
// released after use: never uploaded); a batch raw must be on disk first (the batch saves it before the handler, so a reload or a
// retry still has it), so it is emptied (tombstoneFile: Foundry cannot delete files) once the flow saved its result. A raw in the
// batch candidates folder (a version still to pick) is never emptied here.

/** The world setting "Keep the raw model file" (default on; unreadable / not registered = on, the old behaviour). */
export function keepRawFiles() {
  try { return game.settings.get(MODULE_ID, "keepRawFiles") !== false; } catch { return true; }
}

/** A raw held in this page's memory (saveRawImageEx with the setting off): a blob: URL, never a Data path. */
export const isMemoryPath = (p) => /^blob:/i.test(String(p ?? ""));

/** A path in a batch's candidates folder (batch/apply.mjs candidateDir: versions waiting for the GM's pick). */
const inCandidates = (p) => String(p ?? "").replace(/^\/+/, "").startsWith(`${DATA_ROOT}/_candidates/`);

/** Does this raw stay on disk after its flow used it? (a memory raw: no; the setting on or a pick candidate: yes) */
export const rawStays = (p) => !!p && !isMemoryPath(p) && (keepRawFiles() || inCandidates(p));

/**
 * Save a raw model file: with the setting on, saveImageBlobEx with these options (unchanged); off, nothing is uploaded: the
 * blob is held in memory and its blob: URL is the path (fetch / createImageBitmap read it; release it with dropUsedRaw).
 * @returns {Promise<{path:string, stats:object, memory?:true}>}
 */
export async function saveRawImageEx(blob, opts = {}) {
  if (keepRawFiles()) return saveImageBlobEx(blob, opts);
  const data = isCanvasSource(blob) ? await canvasToBlob(blob, "image/png") : blob;
  return { path: URL.createObjectURL(data), stats: { changed: false, bytesBefore: data.size, bytesAfter: null, via: "not-kept", blob: data }, memory: true };
}

/**
 * After a flow saved its result from a raw: a memory raw is released; a raw on disk is emptied (tombstone) when the setting is
 * off and it is not a pick candidate. Never throws. @returns {Promise<boolean>} true = a file was emptied
 */
export async function dropUsedRaw(path) {
  if (isMemoryPath(path)) { try { URL.revokeObjectURL(path); } catch { /* gone already */ } return false; }
  if (!path || rawStays(path)) return false;
  try { await tombstoneFile(path); return true; }
  catch (e) { console.warn(`${MODULE_ID} | raw model file ${path} not emptied`, e); return false; }
}

/** A Data file emptied already (a tombstone: HEAD size <= TOMB_MAX_BYTES); false when unknown. */
export async function isEmptiedFile(path) {
  if (!path || isMemoryPath(path)) return false;
  const n = await fileBytes(path);
  return n != null && n <= TOMB_MAX_BYTES;
}

/** A downloaded picture that is a tombstone (a real picture is 100s of KB). */
export const isTombBlob = (blob) => Number.isFinite(blob?.size) && blob.size <= TOMB_MAX_BYTES;

export const MAX_REF_BYTES = 20 * 1024 * 1024;
// Stałe referencje trafiają później do dostawców, którzy przyjmują tylko png/jpeg/webp.
const REF_EXT = { "image/png": "png", "image/webp": "webp", "image/jpeg": "jpg" };

/** Folder for the permanent references of an image type key (`<system>.<Doc>.<type>`). */
export function refsDirFor(typeKey) {
  const [system = "core", ...rest] = String(typeKey).split(".");
  return `${DATA_ROOT}/_refs/${slug(system, "core")}/${slug(rest.join("-"), "type")}`;
}

/** Folder for saved test samples of an image type key (`ai-image-gen/_tests/<system>/<type>`). */
export function testsDirFor(typeKey) {
  const [system = "core", ...rest] = String(typeKey).split(".");
  return `${DATA_ROOT}/_tests/${slug(system, "core")}/${slug(rest.join("-"), "type")}`;
}

/** Save one test-drawer result (only on the user's explicit click). @returns {Promise<{path:string, stats:object}>} */
export function saveTestExampleEx(blob, typeKey, name = "test", optimize) {
  return saveImageBlobEx(blob, { dir: testsDirFor(typeKey), name, optimize });
}

/**
 * Upload original bytes (no re-encoding) of a reference image to `ai-image-gen/_refs/<system>/<type>/`.
 * Throws for non-images and files over 20 MB.
 * @returns {Promise<string>} stored path
 */
export async function saveRefFile(file, typeKey) {
  if (!file) throw new Error("No file");
  if (file.size > MAX_REF_BYTES) throw new Error(`${file.name}: larger than ${MAX_REF_BYTES / 1048576} MB`);
  // Typ z zawartości, nie z file.type (SVG/HTML przebrany za .png nie przejdzie).
  const type = await sniffBlob(file);
  if (!type || !REF_EXT[type]) throw new Error(`${file.name ?? "file"}: not a PNG, JPEG or WebP image`);
  const dir = refsDirFor(typeKey);
  await ensureDir(dir);
  const base = (file.name ?? "").replace(/\.[^.]+$/, "");
  // Oversized references only cost upload bandwidth and tokens: shrink them (never enlarge; keep the original when not smaller).
  let data = file, outType = type, flag = false;
  if (optimizeEnabled()) {
    const stats = await optimizeForSave(file, { ...REF_OUTPUT, kind: "ref" });
    if (stats.via !== "error") flag = true;
    if (stats.changed) {
      const t = (await sniffBlob(stats.blob)) ?? stats.blob.type;
      if (REF_EXT[t]) { data = stats.blob; outType = t; }
    }
  }
  const filename = `${slug(base, "ref")}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}.${REF_EXT[outType]}`;
  const res = await uploadOrThrow(dir, new File([data], filename, { type: outType }), flag ? { optimized: true } : {});
  return res.path;
}
