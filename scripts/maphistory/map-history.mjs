// The map's version history, the Foundry part (rules and the design: map-history-core.mjs; window: map-history-app.mjs). GM only.
//  - recording: the level-update hook of the GM who changed a level's map (any tool, a Restore, a picture set in the Level
//    config, a jump) adds / moves the timeline entry (core withShown: the flatten record as it is at that moment); a debounced
//    settle (after the tool wrote its own flags) finds what each new picture is (core settled), then small WebP thumbnails are
//    made from the pictures (saved under ai-image-gen/history/<scene>/, never data URLs);
//  - jumpTo: the one-click jump (core jumpPlan + alignTiles): the flatten record the version was shown with first (as flatten
//    itself: whatever fails later, the record says what is hidden), then the depth carried within one frame (scene-map
//    carryMapDepth: relink + moinensAiGen.mapReplaced), then the picture (upscale-flow setSource), then the tiles hidden / shown
//    (flatten-core tileFlattenPatch / tileRestorePatch). Nothing is deleted; the other tools' records stay;
//  - recordSketch / restoreLayout: the sketch a GM sends to be painted, kept as "version 0" (layout JSON in squares + the
//    schematic as its thumbnail); restoring it re-creates its documents (sketch-flow applySpec) after the level's current sketch
//    documents were saved as another version, so nothing is lost;
//  - AI tiles: the createTile hook records each pasted AI tile with before / after thumbnails of its place (tile-image
//    renderPrimary, the AI Tile's own capture, without the new tile; "after" = the tile's picture drawn over it); revertTile /
//    reshowTile take the tile off the scene (its data kept in the entry) and bring it back.
import { MODULE_ID, DATA_ROOT } from "../constants.mjs";
import * as H from "./map-history-core.mjs";
import * as C from "../flatten/flatten-core.mjs";
import { readChain } from "../scene/map-chain.mjs";
import { saveImageBlobEx, uploadOrThrow, ensureDir, slug } from "../save-image.mjs";
import { TILE_FLAG } from "../tile/tile-fade.mjs";
import { OWN } from "./map-history-entry.mjs";

const U = () => import("../upscale/upscale-flow.mjs");
const SM = () => import("../scene/scene-map.mjs");
const err = (code, message = code) => Object.assign(new Error(message), { code });
const isGM = () => !!game.user?.isGM;
/** Debounce of settle after the last change (a tool writes its flags right after the picture). */
const SETTLE_MS = 700;


/** Folder of a scene's history files (thumbnails, sketch layouts). */
export const historyDir = (scene) => `${DATA_ROOT}/history/${slug(scene?.name ?? "scene", "scene")}`;
const newId = () => foundry.utils.randomID(10);
const isPicture = (src) => !!src && !C.isVideoSrc(src) && !/\.svg(\?|$)/i.test(src);

// ---------- writes, one at a time per scene ----------

const queues = new Map();
/** Run `fn` after the scene's earlier history writes (read-modify-write never interleaves on this page). */
function enqueue(scene, fn) {
  const prev = queues.get(scene.id) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  queues.set(scene.id, next.catch(() => {}));
  return next;
}

/** Write level `lid`'s timeline: fn(record) -> the new one (the same object = nothing to write). @returns the record */
function writeLevel(scene, lid, fn) {
  return enqueue(scene, async () => {
    const rec = H.recordOf(scene, lid);
    const next = fn(rec);
    if (next && next !== rec) await scene.update({ [`flags.${MODULE_ID}.${H.HISTORY_FLAG}.${lid}`]: next }, { [OWN]: true });
    return next ?? rec;
  });
}

/** Write the scene's AI tile list. */
function writeTiles(scene, fn) {
  return enqueue(scene, async () => {
    const rec = H.tileRecordOf(scene);
    const next = fn(rec);
    if (next && next !== rec) await scene.update({ [`flags.${MODULE_ID}.${H.TILE_HISTORY_FLAG}`]: next }, { [OWN]: true });
    return next ?? rec;
  });
}

// ---------- thumbnails ----------

/** A small WebP of a picture (Blob, canvas or a file path): at most THUMB_EDGE on its longer side. */
export async function thumbBlob(src) {
  let bmp;
  if (src instanceof Blob) bmp = await createImageBitmap(src);
  else if (typeof src === "string") {
    const res = await fetch((await U()).fileUrl(src), { cache: "no-store" });
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${src}`);
    bmp = await createImageBitmap(await res.blob());
  } else bmp = src;
  const W = bmp.width, H_ = bmp.height, k = Math.min(1, H.THUMB_EDGE / Math.max(W, H_, 1));
  const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H_ * k));
  let small = bmp;
  if (typeof createImageBitmap === "function" && k < 1) small = await createImageBitmap(bmp, { resizeWidth: w, resizeHeight: h, resizeQuality: "high" });
  const c = new OffscreenCanvas(w, h);
  c.getContext("2d").drawImage(small, 0, 0, w, h);
  if (small !== bmp) small.close?.();
  if (bmp !== src) bmp.close?.();
  return c.convertToBlob({ type: "image/webp", quality: H.THUMB_QUALITY });
}

/** Save a thumbnail into the scene's history folder. @returns {Promise<string>} its path */
async function saveThumb(scene, blob, name) {
  const { path } = await saveImageBlobEx(blob, { dir: historyDir(scene), name: `${slug(name, "thumb").slice(0, 40)}-thumb`, passthrough: true });
  return path;
}

const tried = new Set();
/** Thumbnails for the level's entries that have none (each picture tried once per page load). */
async function ensureThumbs(scene, lid) {
  const rec = H.recordOf(scene, lid);
  for (const e of rec?.items ?? []) {
    if (e.kind === "layout" || e.thumb || !isPicture(e.path) || tried.has(e.path)) continue;
    tried.add(e.path);
    try {
      const thumb = await saveThumb(scene, await thumbBlob(e.path), e.path.split("/").pop().replace(/\.[^.]+$/, ""));
      await writeLevel(scene, lid, (r) => {
        const cur = r?.items?.find((x) => x.id === e.id);
        return cur && !cur.thumb ? H.withEntry(r, e.id, { thumb }) : r;
      });
    } catch (x) { console.warn(`${MODULE_ID} | map history: thumbnail of ${e.path}`, x); }
  }
}

// ---------- recording ----------

const timers = new Map();   // scene id -> settle timer
const busy = new Set();     // scene ids with a jump under way (its record goes before its picture: settle waits)

/** Find what the new pictures are once the tools wrote their records (debounced), then thumbnails. */
function scheduleSettle(scene) {
  clearTimeout(timers.get(scene.id));
  timers.set(scene.id, setTimeout(() => {
    timers.delete(scene.id);
    if (busy.has(scene.id)) return scheduleSettle(scene);
    settle(scene).catch((e) => console.warn(`${MODULE_ID} | map history: settle`, e));
  }, SETTLE_MS));
}

/** Settle every level timeline of the scene now (core settled), then make the missing thumbnails. */
export async function settle(scene) {
  const all = scene.flags?.[MODULE_ID]?.[H.HISTORY_FLAG] ?? {};
  for (const lid of Object.keys(all)) {
    const level = scene.levels?.get?.(lid);
    const chain = await readChain(scene, lid);
    await writeLevel(scene, lid, (rec) => H.settled(rec, { current: level?.background?.src ?? "", ...chain }));
    await ensureThumbs(scene, lid);
  }
}

/**
 * A level's map changed on this GM's page (map-history-entry.mjs updateLevel: `from` = the picture before, `flat` = the level's
 * flatten record read at once, as it is NOW: flatten writes it before the picture; a Restore drops it after, settle corrects that).
 */
export function onLevelPicture(doc, { from = "", flat = null } = {}) {
  const scene = doc.parent, lid = doc.id, path = doc.background?.src ?? "";
  if (!scene || !path) return;
  writeLevel(scene, lid, (rec) => H.withShown(rec, { path, from, flat, at: Date.now(), id: newId }))
    .catch((e) => console.warn(`${MODULE_ID} | map history: record`, e));
  scheduleSettle(scene);
}

/** One of our flags changed on this GM's page (not a history write): the timelines are checked again (debounced). */
export function onSceneFlags(scene) {
  if (scene.flags?.[MODULE_ID]?.[H.HISTORY_FLAG]) scheduleSettle(scene);
}

// ---------- the jump ----------

/**
 * Show version `id` of level `levelId` (core jumpPlan / alignTiles; the rules at the top of map-history-core.mjs). GM only.
 * Throws {code}: gm | notFound | layout | noPicture | unknown. @returns {Promise<{changed, tiles: {shown, hidden}, carried}>}
 */
export async function jumpTo(scene, { levelId = "", id } = {}) {
  if (!isGM()) throw err("gm", "Only a GM can switch the map.");
  const Uf = await U();
  const t = Uf.targetFor(scene, { levelId });
  const lid = t.levelId;
  const rec = H.recordOf(scene, lid);
  const v = rec?.items?.find((e) => e.id === id) ?? null;
  const current = Uf.sourceOf(t);
  const plan = H.jumpPlan(rec, v, { current, flat: C.recordOf(scene, lid) });
  if (plan.refuse) throw err(plan.refuse);
  if (plan.same) return { changed: false, tiles: { shown: 0, hidden: 0 }, carried: false };
  const { show, hide } = H.alignTiles(scene.tiles.contents, lid, plan.flat);
  busy.add(scene.id);
  try {
    // 1) the flatten record first (a replaced one stays in `flats`; never merged into: delete, then set)
    if (plan.flatChanged) {
      if (C.recordOf(scene, lid)) await scene.update({ [`flags.${MODULE_ID}.${C.FLATTEN_FLAG}.-=${lid}`]: null });
      if (plan.flat) await scene.update({ [`flags.${MODULE_ID}.${C.FLATTEN_FLAG}.${lid}`]: plan.flat });
    }
    // 2) the depth (and Map Parallax's per-map values) go with the picture within one frame only
    if (plan.carry && current) await (await SM()).carryMapDepth({ scene, levelId: lid, from: current, to: v.path, kind: "history" });
    // 3) the picture, 4) the tiles to match it (hidden with the flatten flag, or back as they were; never deleted)
    await Uf.setSource(t, v.path);
    const at = Date.now();
    const patches = [...show.map((d) => C.tileRestorePatch(d)), ...hide.map((d) => C.tileFlattenPatch(d, lid, at))];
    if (patches.length) await scene.updateEmbeddedDocuments("Tile", patches);
  } finally { busy.delete(scene.id); }
  if (!plan.carry) SM().then((m) => m.ensureMapDepth({ scene, levelId: lid })).catch(() => {});
  return { changed: true, tiles: { shown: show.length, hidden: hide.length }, carried: !!plan.carry };
}

/** The level's timeline for the window: {levelId, level, current, record, entries (oldest first)}. */
export async function historyOf(scene, levelId = "") {
  const Uf = await U();
  const t = Uf.targetFor(scene, { levelId });
  const rec = H.recordOf(scene, t.levelId);
  return { levelId: t.levelId, level: t.level, current: Uf.sourceOf(t), record: rec, entries: H.entriesOf(rec) };
}

// ---------- the sketch as version 0 ----------

/** Upload a JSON object as a file into the scene's history folder. @returns {Promise<string>} its path */
async function saveJson(scene, obj, name) {
  const dir = historyDir(scene);
  await ensureDir(dir);
  const file = new File([JSON.stringify(obj)], `${slug(name, "sketch")}-${Date.now().toString(36)}.json`, { type: "application/json" });
  return (await uploadOrThrow(dir, file, { optimized: true })).path;
}

/**
 * Keep a sketch as a version of the level's map history ("version 0" of the painting it is sent to): its layout (sketch-layout
 * readLayout's, kept in grid squares in a JSON file) and its schematic picture (a Blob; its thumbnail). GM only.
 * Call it when the GM sends the sketch to be painted (sketch-flow paintFromSketch, after the schematic is drawn).
 * A sketch sent again unchanged (core sameLayout: the same fingerprint, whatever its document order) is the same version: its
 * `seen` moves, no new file, thumbnail or entry (fix 2026-12-09: three paints of one sketch made three identical versions).
 * @param {Scene} scene
 * @param {object} layout  readLayout / sketch-flow layoutOf result (canvas px)
 * @param {Blob} [schematic]  the schematic sent to the painter
 * @param {{levelId?: string, note?: string, auto?: boolean}} [o]
 * @returns {Promise<object>} the new entry (or the existing one of the same sketch)
 */
export async function recordSketch(scene, layout, schematic = null, { levelId = "", note = "", auto = false } = {}) {
  if (!isGM()) throw err("gm", "Only a GM can record a sketch.");
  if (!scene || !layout) throw err("noLayout", "No sketch layout.");
  const lid = levelId || (await U()).targetFor(scene).levelId;
  const spec = H.layoutToSpec(layout);
  const file = H.layoutFile(layout, spec), fp = H.layoutFingerprint(file);
  if (H.sameLayout(H.recordOf(scene, lid), fp)) {
    const at = Date.now();
    const rec = await writeLevel(scene, lid, (r) => { const e = H.sameLayout(r, fp); return e ? H.withLayoutSeen(r, e.id, at) : r; });
    const e = H.sameLayout(rec, fp);
    if (e) return e;
  }
  const layoutPath = await saveJson(scene, file, `${scene.name}-sketch`);
  let thumb = "";
  if (schematic) {
    try { thumb = await saveThumb(scene, await thumbBlob(schematic), `${scene.name}-sketch`); }
    catch (e) { console.warn(`${MODULE_ID} | map history: sketch thumbnail`, e); }
  }
  const id = newId(), at = Date.now();
  // (written one at a time per scene: a twin recorded meanwhile wins, this one's files stay unused)
  const rec = await writeLevel(scene, lid, (r) => {
    const twin = H.sameLayout(r, fp);
    return twin ? H.withLayoutSeen(r, twin.id, at) : H.withLayout(r, { id, layout: layoutPath, thumb, at, note, fp, info: { ...H.specCounts(spec), ...(auto ? { auto: true } : {}) } });
  });
  return H.sameLayout(rec, fp);
}

/**
 * Bring back sketch version `id` of level `levelId`: the level's current sketch documents (walls, doors, windows, lights,
 * placeholders, rooms, and the placeholders a painting put away) are first saved as another version, then replaced by the
 * version's (sketch-flow applySpec, in squares). The walls painting put around objects stay. The painting's own record no
 * longer lists put-away placeholders (they are on the scene again: its Restore would make them twice). GM only.
 * @returns {Promise<{created: number, removed: number, saved: object|null}>}
 */
export async function restoreLayout(scene, { levelId = "", id } = {}) {
  if (!isGM()) throw err("gm", "Only a GM can restore a sketch.");
  const Uf = await U();
  const lid = Uf.targetFor(scene, { levelId }).levelId;
  const e = H.recordOf(scene, lid)?.items?.find((x) => x.id === id && x.kind === "layout");
  if (!e?.layout) throw err("notFound");
  const res = await fetch(Uf.fileUrl(e.layout), { cache: "no-store" });
  if (!res.ok) throw err("noFile", `HTTP ${res.status} for ${e.layout}`);
  const file = await res.json();
  if (!file?.spec) throw err("noFile", "Not a sketch layout file.");
  const SL = await import("../sketch/sketch-layout.mjs");
  const Sk = await import("../sketch/sketch-flow.mjs");
  const st = scene.flags?.[MODULE_ID]?.[SL.SKETCH_FLAG] ?? null;
  const stored = st && (!st.levelId || st.levelId === lid) ? st.removed ?? [] : [];
  // 1) what is there now becomes a version too (nothing is lost)
  let saved = null;
  const now = SL.readLayout(scene, { levelId: lid, extraObjects: stored });
  if (!SL.layoutEmpty(now) || now.lights?.length || now.rooms?.length) {
    let pic = null;
    try { pic = (await Sk.renderSchematic(scene, { width: 640, height: Math.max(64, Math.round(640 * (now.rect.h / Math.max(1, now.rect.w)))), levelId: lid })).blob; }
    catch (x) { console.warn(`${MODULE_ID} | map history: schematic of the current sketch`, x); }
    saved = await recordSketch(scene, now, pic, { levelId: lid, auto: true });
  }
  // 2) the level's sketch documents go, 3) the version's come
  const ids = H.layoutDocIds(SL.readLayout(scene, { levelId: lid }));
  let removed = 0;
  for (const [cls, list] of Object.entries(ids)) {
    const live = list.filter((x) => scene.getEmbeddedDocument(cls, x));
    if (live.length) { await scene.deleteEmbeddedDocuments(cls, live, { [OWN]: true }); removed += live.length; }
  }
  const multi = (scene.levels?.size ?? 0) > 1;
  const made = await Sk.applySpec(scene, file.spec, { units: "squares", levelId: multi ? lid : "" });
  // 4) the painting's put-away placeholders are on the scene again (they were part of the restored sketch or saved in step 1)
  if (stored.length || (st?.hidden?.length && (!st.levelId || st.levelId === lid))) {
    await scene.update({ [`flags.${MODULE_ID}.${SL.SKETCH_FLAG}.removed`]: [], [`flags.${MODULE_ID}.${SL.SKETCH_FLAG}.hidden`]: [] });
  }
  return { created: Object.values(made).reduce((n, a) => n + a.length, 0), removed, saved };
}

// ---------- AI tiles ----------

/** Before / after canvases of a new AI tile's place (the viewed scene only): the map + tiles without it, then its picture over. */
async function tileShots(doc) {
  const scene = doc.parent;
  if (!globalThis.canvas?.ready || canvas.scene?.id !== scene?.id) return null;
  const { renderPrimary } = await import("../tile/tile-image.mjs");
  const { captureInclude } = await import("../tile/tile-core.mjs");
  const r = C.tileRect(doc), pad = Math.max(r.w, r.h) * 0.25;
  const reg = { x: r.x - pad, y: r.y - pad, w: r.w + 2 * pad, h: r.h + 2 * pad };
  const k = H.THUMB_EDGE / Math.max(reg.w, reg.h), w = Math.max(1, Math.round(reg.w * k)), h = Math.max(1, Math.round(reg.h * k));
  const m = new PIXI.Matrix(k, 0, 0, k, -reg.x * k, -reg.y * k);
  const base = renderPrimary(m, w, h, { include: (x) => !x.flat && captureInclude(x) && !(x.kind === "tile" && x.id === doc.id) });
  const after = new OffscreenCanvas(w, h), ctx = after.getContext("2d");
  ctx.drawImage(base, 0, 0);
  try {
    const res = await fetch((await U()).fileUrl(doc.texture.src), { cache: "no-store" });
    const bmp = await createImageBitmap(await res.blob());
    ctx.globalAlpha = Number(doc.alpha ?? 1);
    ctx.drawImage(bmp, (r.x - reg.x) * k, (r.y - reg.y) * k, r.w * k, r.h * k);
    bmp.close?.();
  } catch (e) { console.warn(`${MODULE_ID} | map history: tile picture`, e); }
  return { before: base, after };
}

/** An AI tile was pasted on this GM's page (map-history-entry.mjs createTile): its entry, with before / after thumbnails. */
export async function onAiTile(doc) {
  if (!doc.flags?.[MODULE_ID]?.[TILE_FLAG]) return;
  const scene = doc.parent;
  try {
    const shots = await tileShots(doc).catch((e) => { console.warn(`${MODULE_ID} | map history: tile shots`, e); return null; });
    const name = `tile-${doc.id}`;
    const save = async (c) => (c ? saveThumb(scene, await thumbBlob(c instanceof OffscreenCanvas ? await c.convertToBlob({ type: "image/png" }) : c), name) : "");
    const before_ = shots ? await save(shots.before).catch(() => "") : "";
    const after = shots ? await save(shots.after).catch(() => "") : await saveThumb(scene, await thumbBlob(doc.texture.src), name).catch(() => "");
    const r = C.tileRect(doc), f = doc.flags[MODULE_ID][TILE_FLAG];
    const lv = doc.levels ? [...doc.levels][0] ?? "" : "";
    await writeTiles(scene, (rec) => H.withTile(rec, { id: newId(), tile: doc.id, src: doc.texture.src, rect: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.w), h: Math.round(r.h) }, before: before_, after, at: Date.now(), note: f.prompt ?? "", level: lv }));
  } catch (e) { console.warn(`${MODULE_ID} | map history: AI tile`, e); }
}

/** The scene's AI tiles for the window: entries (newest first) with their document and state. */
export function tilesOf(scene) {
  const rec = H.tileRecordOf(scene);
  return [...(rec?.items ?? [])].sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).map((e) => {
    const doc = scene.tiles.get(e.tile) ?? null;
    return { ...e, doc, state: H.tileState(e, doc), blocked: H.revertBlock(e, doc) };
  });
}

/** Take AI tile entry `id` off the scene (its document data kept in the entry; the file stays). Throws {code} flattened | reverted | gone. */
export async function revertTile(scene, { id } = {}) {
  if (!isGM()) throw err("gm");
  const e = H.tileRecordOf(scene)?.items?.find((x) => x.id === id);
  if (!e) throw err("notFound");
  const doc = scene.tiles.get(e.tile) ?? null;
  const b = H.revertBlock(e, doc);
  if (b) throw err(b);
  const data = H.keptTileData(doc.toObject());
  // the entry first: whatever fails later, the data to bring it back is kept
  await writeTiles(scene, (rec) => ({ ...rec, items: rec.items.map((x) => (x.id === id ? { ...x, data, off: Date.now() } : x)) }));
  await scene.deleteEmbeddedDocuments("Tile", [doc.id], { [OWN]: true });
  return true;
}

/** Bring reverted AI tile entry `id` back (its kept data, as it was). @returns {Promise<TileDocument>} */
export async function reshowTile(scene, { id } = {}) {
  if (!isGM()) throw err("gm");
  const e = H.tileRecordOf(scene)?.items?.find((x) => x.id === id);
  if (!e?.data) throw err("notReverted");
  if (scene.tiles.get(e.tile)) throw err("onScene");
  const [doc] = await scene.createEmbeddedDocuments("Tile", [e.data], { [OWN]: true });
  await writeTiles(scene, (rec) => ({ ...rec, items: rec.items.map((x) => (x.id === id ? { ...x, tile: doc.id, data: null, off: 0 } : x)) }));
  return doc;
}
