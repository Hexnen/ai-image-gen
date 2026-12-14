// 2026-12-04 (owner: "mamy całą konfigurację generowania całych map, upscale i robienia głębi w ai gen opcjach … to trzeba
// dopiąć"): ONE pipeline for a scene map, driven by the image type "Scene map" (UPSCALE_TYPE_KEY: its Image tab generates the
// map, its Upscale tab upscales it, its Depth tab makes its depth map). Here:
//  - sceneMapOf: the map of a scene = the background of a level (the viewed one, else the first; upscale-flow targetFor);
//  - sceneDepth: its depth map by the type's Depth settings (engine, model, precision, resolution, post: the engine the
//    Scene map type's Depth tab names, nothing else), never a figure mask (a map has no figure), its sloping floor levelled,
//    read at most MAP_DEPTH_MAX_SIDE long and run in tiles (depth/tiles.mjs) when it is big;
//    paid / download questions are ai-gen's own (entry.mjs runDepthAsked). Then the hook SCENE_DEPTH_HOOK: Map Parallax
//    attaches the new map to the scene at once (its flags; every client reloads it);
//  - relinkDepth: an upscale keeps the framing, so the old picture's map is the new picture's map too (owner 2026-12-04:
//    carried over, never made again by itself); the per-path index entry is copied;
//  - carryMapDepth (before "Use as the map" / "Restore" sets the new picture): relink + the hook MAP_REPLACED_HOOK, where Map
//    Parallax carries its own per-map values (found file, bake, hand-painted edits) to the new picture;
//  - ensureMapDepth (after an upscale or a generated scene): no map yet and the type has depth on -> one is made in the
//    background, without any download.
// 2026-12-09 (owner "dodaj nb3 do generowania głębi"): a run the GM starts may choose its own engine and image model (Nano
// Banana 3 with its size tier and thinking: scene-depth-run.mjs, the Scenes tab's button), Now or through the Batch API
// (submitSceneDepthBatch; the result comes back to applySceneDepthBatchItem, which saves it like a Now run). The automatic run
// (ensureMapDepth) still takes only the type's settings.
// 2026-12-09 (NB3 dense perception, schema v7): a map's run on Nano Banana 3 asks for its metric depth as a top-down battle map
// (`view` "top"; a theatre-of-the-mind picture: any picture) and its surface normals (a second call / batch line); both are saved
// together (run.mjs), the normals next to the map for Map Parallax's relief light.
// 2026-12-08: the scene's mode (scene-mode.mjs) picks the type: a theatre-of-the-mind scene uses the "Theatre of the mind"
// type's Depth tab and its floor is NOT levelled (an eye-level picture's floor really runs away from the camera); the hook
// carries the mode, so Map Parallax may treat the picture as a scene, not a map.
import { MODULE_ID } from "../constants.mjs";
import { getConfig } from "../config-store.mjs";
import { isVideoPath } from "../upscale/upscale-core.mjs";
import { sceneModeOf, scenePlaceOf, normalizeScenePlace, sceneTypeKey, levelsFloor } from "./scene-mode.mjs";
import { depthIndex } from "../depth/depth-index.mjs";
import { depthOnFor, withRunChoice, normalizeDepth } from "../depth-settings.mjs";
import { fmtSafe as F, loc as L } from "../ui-kit/util.mjs";

/** Longest side of a scene map's depth: what Map Parallax shows at most (its DEPTH_MAX_SIDE); a 7680 px map is read at 4096. */
export const MAP_DEPTH_MAX_SIDE = 4096;
/** Batch handler id of a scene map's depth (registered at every start: depth/entry.mjs). */
export const SCENE_DEPTH_APPLY_ID = "aiimg.scene-depth";
/** After a scene map's depth was saved: {scene, levelId, src, depth, rev, format, why, mode} (mode: scene-mode.mjs). */
export const SCENE_DEPTH_HOOK = "moinensAiGen.sceneDepthSaved";
/** A scene level gets another map of the same framing: {scene, levelId, from, to, kind: "upscale" | "restore", relinked, wait}
 *  (a listener pushes a promise into `wait` when the new map must wait for its write). */
export const MAP_REPLACED_HOOK = "moinensAiGen.mapReplaced";

/** A real picture file (not empty, not a video, not an SVG icon). */
export const isMapPicture = (src) => !!src && !isVideoPath(src) && !/\.svg(\?|$)/i.test(src);

/** The map of `scene` (level `levelId`, else the viewed / first one): {target, levelId, src}. */
export async function sceneMapOf(scene, levelId = "") {
  const U = await import("../upscale/upscale-flow.mjs");
  const target = U.targetFor(scene, { levelId });
  return { target, levelId: target.levelId, src: U.sourceOf(target) };
}

/** The depth settings of the scene's type (its Depth tab; no scene = the Scene map type's). */
export const mapDepthSettings = (scene = null, levelId = "") => getConfig(sceneTypeKey(scene, levelId)).depth ?? {};

/**
 * The scene map's depth by the Scene map type's settings. GM only. `noDownload`: an automatic run never downloads (code
 * "needsDownload"). `why`: "button" | "auto" | "batch" (passed on in the hook). Big arrays are dropped from the result.
 * 2026-12-09: `engine` / `gen` = the GM's choice for this run ("" / null = the type's; depth-settings.mjs withRunChoice);
 * `recover` = a paid picture already on disk ({candidatePath}: a batch result, no new call); `src` = the map it was made for
 * (a batch result the GM picked after the level got another map).
 * @returns {Promise<object>} runDepth's result + {src, levelId}
 */
export async function sceneDepth({ scene, levelId = "", engine = "", gen = null, recover = null, src = "", signal = null, onStatus = null, onProgress = null, noDownload = false, why = "button" } = {}) {
  if (!game.user?.isGM) throw new Error("Only a GM can add depth.");
  const map = await sceneMapOf(scene, levelId);
  if (src) map.src = src;
  if (!isMapPicture(map.src)) throw Object.assign(new Error("This scene has no map picture."), { code: "noMap" });
  const { runDepthAsked } = await import("../depth/entry.mjs");
  const mode = sceneModeOf(scene, map.levelId);
  // `level` (2026-12-06, "map 3d"): a map drawn from an oblique camera reads as a ground plane running away from it; its
  // sloping floor is taken away, so the saved map holds heights over the ground (what Map Parallax shows). Only on a map:
  // a theatre-of-the-mind picture keeps its real perspective depth (levelsFloor)
  const r = await runDepthAsked({ path: map.src, typeKey: sceneTypeKey(mode), document: scene, engine, gen, recover, signal, onStatus, onProgress, noDownload, maxSide: MAP_DEPTH_MAX_SIDE, tiles: true, mask: false, level: levelsFloor(mode), view: viewOf(mode, scenePlaceOf(scene)) });
  delete r.raw; delete r.depth; delete r.maskA;
  Object.assign(r, { src: map.src, levelId: map.levelId, mode });
  try { Hooks.callAll(SCENE_DEPTH_HOOK, { scene, levelId: map.levelId, src: map.src, depth: r.depthPath, rev: r.rev, format: r.format, why, mode }); }
  catch (e) { console.warn(`${MODULE_ID} | ${SCENE_DEPTH_HOOK}`, e); }
  return r;
}

/** v7: what the depth prompts are told about a scene's picture: "top" (seen from above) unless theatre of the mind, and the GM's indoor / outdoor. */
export const viewOf = (mode, place = "") => [levelsFloor(mode) ? "top" : "", normalizeScenePlace(place)].filter(Boolean).join(":");

/**
 * 2026-12-09: the depth settings of one scene-map run: the scene type's, with the GM's choice (`engine`, `gen`), never a mask.
 * Normalised (a model the provider lacks falls back, "auto" stays for genDepthConfig).
 */
export function sceneRunDepth(scene, { engine = "", gen = null, levelId = "" } = {}) {
  return normalizeDepth(withRunChoice(getConfig(sceneTypeKey(scene, levelId)).depth ?? {}, { engine, gen, mask: false }), { webgpu: !!globalThis.navigator?.gpu });
}

/**
 * 2026-12-09: a scene map's depth through the provider's Batch API (half price, within 24 h): ONE item, the same request as a
 * Now run (the map read at MAP_DEPTH_MAX_SIDE, so the Gemini "auto" tier is the same), the image model of `gen` over the type's.
 * The returned picture is kept losslessly in the depth candidates folder under the name a Now run gives it, and turned into the
 * map by applySceneDepthBatchItem. The CALLER shows the cost and gets the GM's yes first.
 * @returns {Promise<object>} the batch record
 */
export async function submitSceneDepthBatch({ scene, levelId = "", gen = null, run = "" } = {}) {
  if (!game.user?.isGM) throw new Error("Only a GM can add depth.");
  const map = await sceneMapOf(scene, levelId);
  if (!isMapPicture(map.src)) throw Object.assign(new Error("This scene has no map picture."), { code: "noMap" });
  const [{ submitGenerativeDepthBatch }, { depthPathsFor }, { DEPTH_CANDIDATE_DIR }] = await Promise.all([
    import("../depth/gen-batch.mjs"), import("../depth/post.mjs"), import("../depth/candidates.mjs")
  ]);
  const depth = sceneRunDepth(scene, { engine: "generative", gen, levelId: map.levelId });
  run ||= Date.now().toString(36);
  return submitGenerativeDepthBatch({
    depth, apply: SCENE_DEPTH_APPLY_ID, typeKey: sceneTypeKey(scene, map.levelId), caller: "sceneDepth", maxSide: MAP_DEPTH_MAX_SIDE,
    view: viewOf(sceneModeOf(scene, map.levelId), scenePlaceOf(scene)), normals: true,
    items: [{
      id: `sd-${run}`, path: map.src, name: scene.name ?? "",
      saveTo: { dir: DEPTH_CANDIDATE_DIR, name: `${depthPathsFor(depthIndex.keyOf(map.src)).stem}.${run}` },
      payload: { kind: "depth", sceneUuid: scene.uuid, levelId: map.levelId ?? "", src: map.src, ...(depth.gen.align ? { align: true } : {}) }
    }]
  });
}

/**
 * 2026-12-14: only the surface normals of a scene map through the Batch API: ONE line. `depthPath` = the existing map they are
 * for (attachNormalsTo); without it they pair by name with a depth batch of the same `run` (a depth model that draws no
 * normals). `gen` = the normals model's {model, imageSize, thinkingLevel}. The CALLER shows the cost and gets the GM's yes.
 */
export async function submitSceneNormalsBatch({ scene, levelId = "", gen = null, depthPath = "", run = "", maxSide = 0 } = {}) {
  if (!game.user?.isGM) throw new Error("Only a GM can add depth.");
  const map = await sceneMapOf(scene, levelId);
  if (!isMapPicture(map.src)) throw Object.assign(new Error("This scene has no map picture."), { code: "noMap" });
  const [{ submitGenerativeDepthBatch }, { depthPathsFor }, { DEPTH_CANDIDATE_DIR }, { normalsDepthOf }] = await Promise.all([
    import("../depth/gen-batch.mjs"), import("../depth/post.mjs"), import("../depth/candidates.mjs"), import("../depth/generative.mjs")
  ]);
  run ||= Date.now().toString(36);
  return submitGenerativeDepthBatch({
    depth: normalsDepthOf(sceneRunDepth(scene, { levelId: map.levelId }), gen), apply: SCENE_DEPTH_APPLY_ID, typeKey: sceneTypeKey(scene, map.levelId), caller: "sceneDepth",
    // no bigger than the map they are for
    maxSide: maxSide > 0 ? Math.min(maxSide, MAP_DEPTH_MAX_SIDE) : MAP_DEPTH_MAX_SIDE, view: viewOf(sceneModeOf(scene, map.levelId), scenePlaceOf(scene)), normalsOnly: true,
    items: [{
      id: `sd-${run}`, path: map.src, name: scene.name ?? "",
      saveTo: { dir: DEPTH_CANDIDATE_DIR, name: `${depthPathsFor(depthIndex.keyOf(map.src)).stem}.${run}` },
      payload: { kind: "depth", sceneUuid: scene.uuid, levelId: map.levelId ?? "", src: map.src, ...(depthPath ? { depthPath } : {}) }
    }]
  });
}

/**
 * 2026-12-14: only the surface normals of a scene map, now, attached to its active depth map (run.mjs runNormals: the map is
 * checked before the paid question). `gen` = the normals model's {model, imageSize, thinkingLevel}.
 */
export async function sceneNormals({ scene, levelId = "", gen = null, signal = null, onStatus = null } = {}) {
  if (!game.user?.isGM) throw new Error("Only a GM can add depth.");
  const map = await sceneMapOf(scene, levelId);
  if (!isMapPicture(map.src)) throw Object.assign(new Error("This scene has no map picture."), { code: "noMap" });
  const [{ runNormals }, { normalsDepthOf }] = await Promise.all([import("../depth/run.mjs"), import("../depth/generative.mjs")]);
  const r = await runNormals({
    path: map.src, depth: normalsDepthOf(sceneRunDepth(scene, { levelId: map.levelId }), gen), typeKey: sceneTypeKey(scene, map.levelId), signal,
    maxSide: MAP_DEPTH_MAX_SIDE, view: viewOf(sceneModeOf(scene, map.levelId), scenePlaceOf(scene)),
    ui: {
      ...(typeof onStatus === "function" ? { status: onStatus } : {}),
      confirmPaid: (est) => import("../depth/depth-app.mjs").then((m) => m.confirmPaid(est))
    }
  });
  return { ...r, src: map.src, levelId: map.levelId };
}

/**
 * Batch handler (SCENE_DEPTH_APPLY_ID): the provider's picture (saved at `path`) becomes the scene map's depth exactly like a Now
 * run's (alignment, levelling, saved map, index, the hook Map Parallax attaches from); no new call, no cost. A level that shows
 * another map now: parked for the GM's pick in the batches window; a picked one is saved for the map it was made for.
 */
export async function applySceneDepthBatchItem({ path, payload, batch = {}, picked = false } = {}) {
  // v7: the NB3 normals line: joined to its map when that map is saved already, else the map's own line finds it by name
  if (payload?.normals === true) {
    const { attachNormals } = await import("../depth/run.mjs");
    const own = typeof payload.depthPath === "string" && payload.depthPath ? payload.depthPath : null;
    const r = await attachNormals({ path: payload.src, normalsPath: path, depthPath: own });
    if (!r.attached && r.why === "save") throw new Error(`Normals not saved: ${r.error ?? "?"}`);
    // normals made on their own have no depth line that would pick the picture up: a map that cannot take them is a failure
    if (!r.attached && own) throw Object.assign(new Error(`[module] ${F(`AIIMG.DepthRun.Err.${{ noMap: "normalsNoMap", warp: "normalsWarp" }[r.why] ?? "normalsNoSidecar"}`, {})}`), { permanent: true });
    if (own) ui.notifications?.info(F("AIIMG.SceneMap.NormalsDone", { name: payload.sceneUuid ? (await fromUuid(payload.sceneUuid).catch(() => null))?.name ?? "" : "" }));
    return null;
  }
  const scene = payload?.sceneUuid ? await fromUuid(payload.sceneUuid).catch(() => null) : null;
  if (!scene) throw Object.assign(new Error(`Scene ${payload?.sceneUuid ?? "?"} not found.`), { permanent: true });
  const map = await sceneMapOf(scene, payload.levelId ?? "");
  if (payload.src && map.src !== payload.src && !picked) return { park: "changed" };
  const { getModel } = await import("../providers/models.mjs");
  const model = batch.model ? `${getModel(batch.provider, batch.model)?.label ?? batch.model} (${batch.provider})` : undefined;
  await sceneDepth({ scene, levelId: map.levelId, src: payload.src || map.src, gen: { align: payload.align === true }, recover: { candidatePath: path, ...(model ? { model } : {}) }, noDownload: true, why: "batch" });
  ui.notifications?.info(F("AIIMG.SceneMap.DepthBatchDone", { name: scene.name ?? "" }));
  return null;
}

/**
 * What the pick window says about a waiting depth / normals picture of a scene map (registerBatchUi `context`,
 * depth/entry.mjs). The words follow applySceneDepthBatchItem: a picked map is saved for the picture it was made from.
 */
export async function sceneDepthPickContext(item) {
  const p = item?.meta?.payload ?? {};
  const scene = p.sceneUuid ? await fromUuid(p.sceneUuid).catch(() => null) : null;
  const normals = p.normals === true;
  const K = "AIIMG.SceneMap.Pick";
  const head = `${K}.${normals ? "NormalsSubject" : "DepthSubject"}`;
  if (!scene) return { subject: F(head, { name: item?.meta?.name ?? "?" }), use: L(`${K}.SceneGone`), pictures: p.src ? [{ label: L(`${K}.MadeFrom`), path: p.src }] : [] };
  const map = await sceneMapOf(scene, p.levelId ?? "");
  const level = (scene.levels?.size ?? 0) > 1 ? scene.levels.get(map.levelId)?.name ?? "" : "";
  const same = map.src === p.src;
  return {
    subject: F(head, { name: scene.name ?? "" }) + (level ? ` · ${F(`${K}.Level`, { level })}` : ""),
    candidate: L(`${K}.${normals ? "NewNormals" : "NewDepth"}`),
    use: L(`${K}.${normals ? "UseNormals" : same ? "UseSame" : "UseOld"}`),
    parked: same ? "" : L(`${K}.Parked`),
    note: L(`${K}.${normals ? "NoteNormals" : "NoteDepth"}`),
    pictures: same ? [{ label: L(`${K}.MadeFromNow`), path: p.src }]
      : [{ label: L(`${K}.MadeFrom`), path: p.src }, { label: L(`${K}.Now`), path: isMapPicture(map.src) ? map.src : "" }]
  };
}

/**
 * The depth map of picture `from` becomes the map of picture `to` too (the same framing: an upscale), unless `to` has its own.
 * @returns {Promise<boolean>} relinked
 */
export async function relinkDepth(from, to, { index = depthIndex } = {}) {
  if (!from || !to || index.keyOf(from) === index.keyOf(to)) return false;
  const info = await index.lookup(from).catch(() => null);
  if (!info?.depth) return false;
  const own = await index.lookup(to).catch(() => null);
  if (own?.depth) return false;
  return index.remember(to, { depth: info.depth, format: info.format, mask: info.mask, sidecar: info.sidecar, rev: info.rev || undefined });
}

/** A Foundry progress notification when this version has them (v13+: `update({pct, message})`), else a plain one. */
function progressNote(message) {
  try {
    const n = ui.notifications.info(message, { progress: true });
    if (typeof n?.update === "function") return n;
  } catch { /* older notifications */ }
  return { update: () => {}, plain: true };
}

/** Status line of a depth run (the depth window's own texts; "tile" = one more tile of a big map). */
export function depthStatusText(code, data = {}) {
  if (code === "tile") return F("AIIMG.SceneMap.Tile", { tile: data?.tile ?? 0, tiles: data?.tiles ?? 0 });
  if (code === "load") return F("AIIMG.DepthRun.S.load", { model: data?.label ?? "", device: data?.device ?? "", dtype: data?.dtype ?? "" });
  const k = `AIIMG.DepthRun.S.${code}`;
  return game.i18n.has(k) ? L(k) : "";
}

/**
 * BEFORE a level gets a new map of the same framing (upscale "Use as the map" / "Restore"): the old map's depth is carried
 * over (relink) and Map Parallax hears it (MAP_REPLACED_HOOK: it carries its own per-map values), so the first load of the
 * new map already finds everything. Never throws. @returns {Promise<boolean>} relinked
 */
export async function carryMapDepth({ scene, levelId = "", from = "", to, kind = "upscale" } = {}) {
  if (!game.user?.isGM || !scene || !isMapPicture(to) || !from || from === to) return false;
  let relinked = false;
  try { relinked = await relinkDepth(from, to); } catch (e) { console.warn(`${MODULE_ID} | depth relink`, e); }
  try { await Promise.all(collectReplaced({ scene, levelId, from, to, kind, relinked })); } catch (e) { console.warn(`${MODULE_ID} | ${MAP_REPLACED_HOOK}`, e); }
  return relinked;
}

/**
 * MAP_REPLACED_HOOK listeners may return work to wait for: they push a promise into `data.wait` (so the new map is set only
 * after they wrote what it needs). @returns {Promise[]}
 */
function collectReplaced(data) {
  const wait = [];
  Hooks.callAll(MAP_REPLACED_HOOK, { ...data, wait });
  return wait;
}

/**
 * AFTER a level got a new map (an upscale, a generated scene): when it has no depth map and the scene's type has depth on,
 * one is made in the background (free engine: never a download; paid engine: ai-gen's price question). Never throws.
 * @returns {Promise<{made:boolean, error?:Error}>}
 */
export async function ensureMapDepth({ scene, levelId = "" } = {}) {
  if (!game.user?.isGM || !scene) return { made: false };
  const map = await sceneMapOf(scene, levelId);
  if (!depthOnFor(getConfig(sceneTypeKey(scene, map.levelId)))) return { made: false };
  if (!isMapPicture(map.src)) return { made: false };
  const own = await depthIndex.lookup(map.src).catch(() => null);
  if (own?.depth) return { made: false };
  const note = progressNote(F("AIIMG.SceneMap.AutoDepth", { name: scene.name ?? "" }));
  try {
    await sceneDepth({
      scene, levelId: map.levelId, noDownload: true, why: "auto",
      onStatus: (c, d) => { const t = depthStatusText(c, d); if (t) note.update({ message: `${scene.name}: ${t}`, pct: c === "tile" && d?.tiles ? 0.1 + 0.8 * (d.tile / d.tiles) : c === "done" ? 1 : undefined }); }
    });
    note.update({ pct: 1, message: F("AIIMG.SceneMap.DepthDone", { name: scene.name ?? "" }) });
    if (note.plain) ui.notifications.info(F("AIIMG.SceneMap.DepthDone", { name: scene.name ?? "" }));
    return { made: true };
  } catch (e) {
    note.update({ pct: 1 });
    const why = e?.code === "needsDownload" ? L("AIIMG.SceneMap.AutoNeedsDownload") : e?.cancelled ? "" : String(e?.message ?? e);
    if (why) ui.notifications.warn(F("AIIMG.SceneMap.AutoFailed", { name: scene.name ?? "", why }));
    return { made: false, error: e };
  }
}
