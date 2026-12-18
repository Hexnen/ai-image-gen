// 2026-12-09 (owner: "Czy upuszczenie obrazka na puste miejsce w zakładce Sceny tworzy mapę? Jak nie, dodaj to"): Foundry v14
// core does NOT make a scene from a dropped picture: SceneDirectory has no drop handler of its own, DocumentDirectory._onDrop
// reads only the JSON in text/plain and takes only {type: "Folder"} and {type: "Scene"}; an OS file (no JSON) and the
// FilePicker's drag ({type: "Tile", texture: {src}, fromFilePicker: true}, which core lets start only while the Tiles layer is
// active) are silently ignored. Here (GM only, a user who may create scenes): a picture dropped on the Scenes tab's list (empty
// space, a folder, a scene) becomes a NEW scene with that picture as its background, in the folder it was dropped in (on a
// scene: that scene's folder; empty space: the root):
//  - a file from the OS: checked by its bytes (PNG / JPEG / WebP / GIF / AVIF), uploaded into the module's scene-map folder
//    (the folder "Generuj scenę" saves to) at its own size, never shrunk (the GM's own map); a lossy file (JPEG / WebP / GIF /
//    AVIF) is uploaded byte for byte (no second lossy pass), a PNG goes through the type's save rules (optimize.mjs: the
//    type's format and quality, the big-map quality rule) with no size limit; the world setting "Optimize AI images" off =
//    every file byte for byte;
//  - a Data path (the FilePicker's drag, or any module's drag payload with texture.src / src / path that is a local image
//    path): used where it is, nothing uploaded.
// A small window (skippable: world setting SKIP_SETTING) asks the name (from the file name), mode (battle map / theatre of
// the mind), squares across (a "30x20" in the file name, else picture width / MAP_PX_PER_SQUARE; px per square shown live)
// and whether to open the depth run window afterwards (api.depth.scene.choose; unchecked). Enter = create. The scene: the
// same create data as a generated scene (scene-gen-plan.mjs sceneData: the grid exactly `squares` across, the mode flag, a
// map's flat view), then its thumbnail. Everything else (scenes, folders, compendium entries, actors...) goes to core
// untouched: the listener only steps in for a picture.
import { MODULE_ID } from "../constants.mjs";
import { normalizeSceneMode, sceneTypeKey } from "./scene-mode.mjs";
import { SQUARES_RANGE, SQUARES_DEFAULT, MAP_PX_PER_SQUARE, gridSizeFor, sceneData } from "./scene-gen-plan.mjs";
import { slugWith, sniffMime, typeDirFor } from "../save-image.mjs";
import { imageSize } from "../img/png.mjs";
import { routeUrl } from "../route.mjs";

/** World setting: create at once with the defaults, no window. */
export const SKIP_SETTING = "sceneDropSkipDialog";
/** Scene flag: where the picture came from ("file" = uploaded from the OS, "path" = a Data path). */
export const DROP_FLAG = "sceneDrop";
/** Image extensions taken from a path (Foundry's own list without SVG: an icon is no map). */
export const PATH_EXT = Object.freeze(["apng", "avif", "bmp", "gif", "jpeg", "jpg", "png", "tiff", "webp"]);
/** Types an OS file may have (sniffed from its bytes, save-image.mjs sniffMime). */
const FILE_TYPES = Object.freeze(["image/png", "image/jpeg", "image/webp", "image/gif", "image/avif"]);
/** Already lossy: uploaded byte for byte (a second lossy pass only loses detail). */
const LOSSY = Object.freeze(["image/jpeg", "image/webp", "image/gif", "image/avif"]);

const clampSquares = (n) => Math.min(SQUARES_RANGE[1], Math.max(SQUARES_RANGE[0], Math.round(Number(n) || SQUARES_DEFAULT)));

/** A local Data image path (no scheme, no protocol-relative URL, an image extension, not SVG), else "". */
export function localImagePath(src) {
  const s = String(src ?? "").trim();
  if (!s || /^[a-z][a-z0-9+.-]*:/i.test(s) || s.startsWith("//")) return "";
  const ext = s.split(/[?#]/)[0].split(".").pop()?.toLowerCase() ?? "";
  return PATH_EXT.includes(ext) ? s : "";
}

/**
 * The picture a drag payload (the parsed text/plain JSON) carries, or "" (not ours: core or nobody handles it). A document or
 * folder drop (type Scene / Folder, anything with a uuid) is never a picture; a picture is texture.src (the FilePicker's Tile
 * drag), src or path, when it is a local image path.
 */
export function payloadImage(data) {
  if (!data || typeof data !== "object") return "";
  if (data.uuid || data.type === "Scene" || data.type === "Folder") return "";
  return localImagePath(data.texture?.src ?? data.src ?? data.path ?? "");
}

/** The image files of a drop (by their MIME type or extension; the bytes are checked again before upload). */
export function imageFiles(files) {
  return [...(files ?? [])].filter((f) => f && (/^image\//.test(f.type ?? "") ? !/svg/i.test(f.type) : !!localImagePath(f.name)));
}

/**
 * What a drop holds for us: {files: File[]} (OS files), {paths: string[]} (a payload's picture) or null (not a picture: core's).
 * `dt` = the event's DataTransfer.
 */
export function dropSources(dt) {
  if (!dt) return null;
  const files = imageFiles(dt.files);
  if (files.length) return { files };
  let data = null;
  try { data = JSON.parse(dt.getData("text/plain")); } catch { return null; }
  const p = payloadImage(data);
  return p ? { paths: [p] } : null;
}

/** Save times a module suffix may carry (2020 .. 2100): `Date.now()` in base 36 is 8 letters now, 9 from 2059. */
const SAVE_TIME = [Date.UTC(2020, 0, 1), Date.UTC(2100, 0, 1)];
const UUID_TAIL = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `n` without the module's own save suffix: save-image.mjs names a file `${slug}-${Date.now().toString(36)}${up to 3 random}`
 * (saveImageBlobEx, the reference copies too). Only a tail whose first 8 or 9 letters read as such a save time is cut, so a
 * UUID's last group ("7bdeb7af-...-a112aed2221f": hex reads as a time before 2008) and other words stay (live check 2026-12-09).
 */
export function stripSaveSuffix(n) {
  const s = String(n ?? "");
  const m = /-([a-z0-9]{8,12})$/.exec(s);
  if (!m || UUID_TAIL.test(s)) return s;
  for (const t of [8, 9]) {
    const rnd = m[1].length - t;
    if (rnd < 0 || rnd > 3) continue;
    const ms = parseInt(m[1].slice(0, t), 36);
    if (ms >= SAVE_TIME[0] && ms < SAVE_TIME[1]) return s.slice(0, m.index);
  }
  return s;
}

/** A scene name from a file name or path: no folder, no extension, the module's own "-<time><rnd>" save suffix dropped, words. */
export function nameFromFile(file) {
  let n = String(file ?? "").split(/[?#]/)[0].split(/[\\/]/).pop() ?? "";
  try { n = decodeURIComponent(n); } catch { /* keep as is */ }
  n = n.replace(/\.[a-z0-9]{2,5}$/i, "");
  n = stripSaveSuffix(n);
  n = n.replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  return n ? n[0].toUpperCase() + n.slice(1) : "";
}

/** Squares across named in a file name ("tavern 30x20", "map_32×24_day"), or 0. */
export function squaresFromName(name) {
  const m = String(name ?? "").match(/(?:^|[^0-9])(\d{1,3})\s*[x×]\s*(\d{1,3})(?![0-9])/i);
  const n = m ? Number(m[1]) : 0;
  return n >= SQUARES_RANGE[0] && n <= SQUARES_RANGE[1] ? n : 0;
}

/** The squares a dropped picture starts with: the file name's, else width / MAP_PX_PER_SQUARE (within SQUARES_RANGE). */
export const defaultSquares = (w, name = "") => squaresFromName(name) || clampSquares((Number(w) || MAP_PX_PER_SQUARE * SQUARES_DEFAULT) / MAP_PX_PER_SQUARE);

/** Px per square of a map `w` px wide with `squares` across (theatre of the mind: 0). */
export const pxPerSquare = (w, squares, mode = "map") => (normalizeSceneMode(mode) === "map" ? gridSizeFor(Number(w) || 1, squares) : 0);

/** The scene's create data: a generated scene's (sceneData), in `folder` (id or null), with the drop's source recorded. */
export function dropSceneData({ name, src, w, h, squares, mode = "map", folder = null, from = "path" }) {
  const data = sceneData({ name, src, w, h, squares: clampSquares(squares), mode: normalizeSceneMode(mode) });
  data.folder = folder || null;
  data.flags[MODULE_ID][DROP_FLAG] = from;
  return data;
}

/** The folder a drop lands in: a folder row's id; a scene row: that scene's folder; empty space: null. */
export function dropFolderId(target, scenes = globalThis.game?.scenes) {
  const row = target?.closest?.(".directory-item") ?? null;
  if (!row) return null;
  const entryId = row.dataset?.entryId;
  if (entryId) { const s = scenes?.get?.(entryId); return s?.folder?.id ?? s?.folder ?? null; }
  const folder = row.closest?.(".directory-item.folder") ?? row;
  const uuid = folder.dataset?.uuid ?? "";
  return folder.dataset?.folderId ?? (uuid.startsWith("Folder.") ? uuid.slice(7) : null);
}

/** The folder an OS file is uploaded to: the scene type's own (where "Generuj scenę" saves; scene-gen.mjs typeDir). */
export const uploadDir = (mode) => typeDirFor(sceneTypeKey(normalizeSceneMode(mode)), MODULE_ID);

/** May this user make scenes from a drop? GM and Scene creation allowed. */
export function canDrop(user = globalThis.game?.user) {
  if (!user?.isGM) return false;
  const cls = globalThis.getDocumentClass?.("Scene");
  return cls?.canUserCreate ? !!cls.canUserCreate(user) : true;
}

// ---------- Foundry side ----------

const L = (k, fb = k) => (globalThis.game?.i18n?.has?.(k) ? game.i18n.localize(k) : fb);
const F = (k, d = {}) => (globalThis.game?.i18n?.has?.(k) ? game.i18n.format(k, d) : k);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * saveImageBlobEx options of an OS file of sniffed `type`: lossy, or optimizing off -> byte for byte (passthrough); else the
 * type's save options (`typeOpts()`: format, quality incl. the big-map rule) at the picture's own size (maxEdge 0).
 */
export function uploadOptions(type, optimizeOn, typeOpts) {
  if (LOSSY.includes(type) || !optimizeOn) return { passthrough: true };
  return { optimize: { ...typeOpts(), maxEdge: 0 } };
}

/** Width / height of a File (its header, else the browser's decoder). */
async function fileSize(file) {
  const s = imageSize(new Uint8Array(await file.slice(0, 262144).arrayBuffer()));
  if (s?.w && s?.h) return { w: s.w, h: s.h };
  const bmp = await createImageBitmap(file);
  try { return { w: bmp.width, h: bmp.height }; } finally { bmp.close?.(); }
}

/** Width / height of a Data picture (the browser's decoder). */
async function pathSize(src) {
  const img = new Image();
  img.src = routeUrl(src);
  await img.decode();
  return { w: img.naturalWidth, h: img.naturalHeight };
}

/**
 * Upload an OS file into the scene type's folder. Lossy files and "Optimize AI images" off: byte for byte; a PNG: the type's
 * save rules (format, quality incl. the big-map rule) at its own size (maxEdge 0). @returns {Promise<string>} the Data path
 */
async function uploadFile(file, { name, mode }) {
  const type = sniffMime(await file.slice(0, 16).arrayBuffer());
  if (!FILE_TYPES.includes(type)) throw new Error(F("AIIMG.SceneDrop.NotImage", { file: file.name ?? "?" }));
  const [{ saveImageBlobEx }, { outputOptsFromConfig, optimizeEnabled }, { getConfig }] = await Promise.all([
    import("../save-image.mjs"), import("../optimize.mjs"), import("../config-store.mjs")
  ]);
  const opts = uploadOptions(type, optimizeEnabled(), () => outputOptsFromConfig(getConfig(sceneTypeKey(mode))));
  const { path } = await saveImageBlobEx(file, { dir: uploadDir(mode), name: slugWith(name, "-map", "scene"), ...opts });
  return path;
}

/** The window: name, mode, squares across (a map; px per square live), depth afterwards. -> answers or null (closed). */
async function ask({ name, w, h, squares }) {
  const { DialogV2 } = foundry.applications.api;
  const ppsText = (sq, mode) => (mode === "map" ? `${w}×${h} px · ${pxPerSquare(w, sq)} px / ${esc(L("AIIMG.Sketch.Square", "square"))}` : `${w}×${h} px`);
  const content = `
    <div class="form-group"><label>${esc(L("AIIMG.SceneMap.GenName"))}</label><div class="form-fields"><input type="text" name="name" value="${esc(name)}" autofocus></div></div>
    <div class="form-group"><label>${esc(L("AIIMG.SceneDrop.Mode"))}</label><div class="form-fields"><select name="mode">
      <option value="map" selected>${esc(L("AIIMG.SceneDrop.ModeMap"))}</option><option value="totm">${esc(L("AIIMG.SceneMap.View.totm"))}</option></select></div></div>
    <div class="form-group aiimg-drop-squares"><label>${esc(L("AIIMG.SceneMap.GenSquares"))}</label><div class="form-fields"><input type="number" name="squares" min="${SQUARES_RANGE[0]}" max="${SQUARES_RANGE[1]}" step="1" value="${squares}"></div></div>
    <p class="hint aiimg-drop-pps">${ppsText(squares, "map")}</p>
    <div class="form-group"><label>${esc(L("AIIMG.SceneDrop.Depth"))}</label><div class="form-fields"><input type="checkbox" name="depth"></div><p class="hint">${esc(L("AIIMG.SceneDrop.DepthHint"))}</p></div>`;
  return DialogV2.prompt({
    window: { title: L("AIIMG.SceneDrop.Title"), icon: "fa-solid fa-map" }, position: { width: 420 }, content, rejectClose: false,
    ok: { label: L("AIIMG.SceneDrop.Create"), icon: "fa-solid fa-check", callback: (ev, b) => {
      const f = b.form.elements;
      return { name: f.name.value.trim() || name, mode: normalizeSceneMode(f.mode.value), squares: clampSquares(f.squares.value), depth: !!f.depth.checked };
    } },
    render: (ev, dlg) => {
      const el = dlg.element;
      const f = (el.matches?.("form") ? el : el.querySelector("form"))?.elements ?? {};
      const upd = () => {
        const mode = f.mode?.value ?? "map";
        el.querySelector(".aiimg-drop-squares").hidden = mode !== "map";
        el.querySelector(".aiimg-drop-pps").innerHTML = ppsText(clampSquares(f.squares?.value), mode);
        dlg.setPosition?.({ height: "auto" });
      };
      f.mode?.addEventListener("change", upd);
      f.squares?.addEventListener("input", upd);
    }
  }).catch(() => null);
}

/**
 * Test seam (node tests, live checks): replace the window (`ask(info)` -> answers | null), the picture sizes, the upload, the
 * scene creation, the depth window. Never a paid call anywhere here.
 */
export const sceneDropDeps = { ask, fileSize, pathSize, uploadFile, create: null, depth: null, skip: null };

const skipDialog = () => {
  if (typeof sceneDropDeps.skip === "function") return !!sceneDropDeps.skip();
  try { return !!game.settings.get(MODULE_ID, SKIP_SETTING); } catch { return false; }
};

/**
 * One picture -> one scene. `src` = {file} or {path}; `folder` = folder id or null. @returns {Promise<Scene|null>}
 */
export async function sceneFromPicture({ file = null, path = "" } = {}, { folder = null } = {}) {
  if (!canDrop()) return null;
  const D = sceneDropDeps;
  const label = file?.name ?? path;
  const { w, h } = file ? await D.fileSize(file) : await D.pathSize(path);
  if (!(w > 0 && h > 0)) throw new Error(F("AIIMG.SceneDrop.NotImage", { file: label }));
  const name0 = nameFromFile(label) || L("AIIMG.SceneMap.GenNameDefault", "New map");
  const info = { name: name0, w, h, squares: defaultSquares(w, label), mode: "map", depth: false };
  const a = skipDialog() ? info : await D.ask(info);
  if (!a) return null;
  const mode = normalizeSceneMode(a.mode);
  const src = file ? await D.uploadFile(file, { name: a.name, mode }) : path;
  const data = dropSceneData({ name: a.name, src, w, h, squares: a.squares ?? info.squares, mode, folder, from: file ? "file" : "path" });
  const scene = D.create ? await D.create(data) : await getDocumentClass("Scene").create(data);
  if (!scene) return null;
  ui.notifications.info(F("AIIMG.SceneDrop.Done", { name: esc(scene.name) }));
  if (!D.create) {
    try { const t = await scene.createThumbnail(); if (t?.thumb) await scene.update({ thumb: t.thumb }); } catch (e) { console.warn(`${MODULE_ID} | scene thumbnail`, e); }
  }
  if (a.depth) {
    const run = D.depth ?? ((s) => game.modules.get(MODULE_ID)?.api?.depth?.scene?.choose?.(s));
    Promise.resolve().then(() => run(scene)).catch((e) => console.error(`${MODULE_ID} | dropped scene depth`, e));
  }
  return scene;
}

/** Every picture of a drop, one after another (each its own window). Errors are told, never thrown. */
export async function scenesFromDrop(sources, { folder = null } = {}) {
  const out = [];
  const items = [...(sources?.files ?? []).map((file) => ({ file })), ...(sources?.paths ?? []).map((path) => ({ path }))];
  for (const it of items) {
    try { const s = await sceneFromPicture(it, { folder }); if (s) out.push(s); }
    catch (e) {
      console.error(`${MODULE_ID} | scene from dropped picture`, e);
      ui.notifications.error(F("AIIMG.SceneDrop.Failed", { error: esc(e?.message ?? e) }));
    }
  }
  return out;
}

/**
 * The drop listener (capture phase on the Scenes tab, so it runs before core's handler on `.directory-list`): a picture
 * dropped on the list -> stopped here and turned into scenes; anything else -> left to core, untouched.
 * @returns {boolean} taken
 */
export function onSceneDirectoryDrop(event) {
  if (!event?.target?.closest?.(".directory-list") || !canDrop()) return false;
  const sources = dropSources(event.dataTransfer);
  if (!sources) return false;
  event.preventDefault();
  event.stopPropagation();
  event.stopImmediatePropagation?.();
  const folder = dropFolderId(event.target);
  event.currentTarget?.querySelectorAll?.(".droptarget").forEach((n) => n.classList.remove("droptarget"));
  scenesFromDrop(sources, { folder });
  return true;
}

/**
 * The world setting, registered by settings.mjs registerSettings like the other world settings, so it moves into the hub
 * (moveSettingsToHub: Zaawansowane, "files" group) instead of showing in Foundry's own list (live check 2026-12-09: registered
 * later from registerSceneDrop, it stayed there).
 */
export function registerSceneDropSetting() {
  game.settings.register(MODULE_ID, SKIP_SETTING, {
    name: "AIIMG.SceneDrop.SkipName", hint: "AIIMG.SceneDrop.SkipHint",
    // a DataField (not the Boolean constructor): the hub renders only DataField settings (hub-app.mjs #field)
    scope: "world", config: true, restricted: true, type: new foundry.data.fields.BooleanField({ initial: false })
  });
}

let registered = false;
/** init: the Scenes tab listener (bound once per tab element); the setting: registerSceneDropSetting. */
export function registerSceneDrop() {
  if (registered) return;
  registered = true;
  Hooks.on("renderSceneDirectory", (app, html) => {
    const el = html instanceof HTMLElement ? html : app?.element;
    if (!el || el.dataset.aiimgSceneDrop) return;
    el.dataset.aiimgSceneDrop = "1";
    el.addEventListener("drop", onSceneDirectoryDrop, { capture: true });
  });
}
