// 2026-12-04 (owner): buttons at the bottom of the Scenes sidebar tab (SceneDirectory's footer, under the scene list),
// GM only: "Generuj scenę" (scene-gen.mjs), "Upscale" (the Upscale window, upscale/), "Generuj głębię" (scene-map.mjs
// sceneDepth, the Scene map type's Depth settings) and "Kafelek AI" (tile/tile-app.mjs startAiTile, the left toolbar's own
// start). Nothing of those flows is copied here: the buttons only pick the scene and call them.
// Which scene: Upscale and depth ask with a small list of the scenes that have a map picture, the viewed scene first (else
// the active one); the AI Tile is drawn on the canvas, so it works on the viewed scene as from the toolbar (no scene: its
// own message AIIMG.Tile.ErrScene). Footer buttons of Foundry and of other modules are left as they are (ours go in their
// own row, added again after every render of the footer).
import { MODULE_ID } from "../constants.mjs";
import { SCENE_MODES, SCENE_MODE_FLAG, SCENE_PLACES, SCENE_PLACE_FLAG, sceneModeOf, scenePlaceOf, mapLevelOf } from "./scene-mode.mjs";
import { esc, fmtSafe as F, loc as L } from "../ui-kit/util.mjs";

const ROW = "aiimg-scene-tools";

/** The level map of a scene used for the list (never a theatre picture: scene-mode mapLevelOf). */
const mapOf = (s) => mapLevelOf(s)?.background?.src ?? "";
/** A still map picture on that level (a video or an SVG is none). */
export const pictureOf = (s) => { const p = mapOf(s); return !!p && !/\.(webm|mp4|m4v|ogv|ogg|mov|svg)(\?|$)/i.test(p); };

/** Ask which scene (scenes with a map picture; the viewed one, else the active one, preselected). -> Scene | null */
export async function pickScene(title) {
  const list = game.scenes.contents.filter(pictureOf).sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
  if (!list.length) { ui.notifications.warn(L("AIIMG.SceneMap.NoScenes")); return null; }
  const pre = [canvas?.scene, game.scenes.active].find((s) => s && list.includes(s)) ?? list[0];
  const { DialogV2 } = foundry.applications.api;
  const id = await DialogV2.prompt({
    window: { title, icon: "fa-solid fa-map" }, position: { width: 420 }, rejectClose: false,
    content: `<div class="form-group"><label>${esc(L("AIIMG.SceneMap.PickScene"))}</label><div class="form-fields"><select name="scene">${list.map((s) => `<option value="${s.id}"${s === pre ? " selected" : ""}>${esc(s.name)}${s === canvas?.scene ? ` (${esc(L("AIIMG.SceneMap.Viewed"))})` : ""}</option>`).join("")}</select></div></div>`,
    ok: { label: L("AIIMG.SceneMap.PickOk"), callback: (ev, b) => b.form.elements.scene.value }
  }).catch(() => null);
  return id ? game.scenes.get(id) ?? null : null;
}

/**
 * "Generuj głębię" for a scene: a small window with the status, a bar and Cancel while the run goes on (closing it cancels too).
 * The map is attached by Map Parallax (hook moinensAiGen.sceneDepthSaved).
 * 2026-12-09: `engine` / `gen` = the GM's choice in the run window (scene-depth-run.mjs; "" / null = the type's settings).
 */
export async function sceneDepthWithProgress(scene, { levelId = "", engine = "", gen = null, normalsOnly = false } = {}) {
  const SM = await import("./scene-map.mjs");
  const { DialogV2 } = foundry.applications.api;
  const ctl = new AbortController();
  let finished = false;
  const dlg = new DialogV2({
    window: { title: F("AIIMG.SceneMap.DepthTitle", { name: scene.name }), icon: "fa-solid fa-mountain" }, position: { width: 420 },
    content: `<p class="aiimg-sd-status">${esc(L("AIIMG.DepthRun.S.read"))}</p><progress class="aiimg-sd-bar" max="1" style="width:100%"></progress>
      <p class="hint">${esc(F("AIIMG.SceneMap.DepthHint", { type: L(sceneModeOf(scene, levelId || (globalThis.canvas?.scene === scene ? globalThis.canvas?.level?.id : "")) === "totm" ? "AIIMG.Upscale.TypeLabelTotm" : "AIIMG.Upscale.TypeLabel") }))}</p>`,
    buttons: [{ action: "cancel", label: L("AIIMG.SceneMap.Cancel"), icon: "fa-solid fa-xmark", default: true }],
    submit: () => { if (!finished) ctl.abort(); }
  });
  dlg.addEventListener?.("close", () => { if (!finished) ctl.abort(); });
  await dlg.render({ force: true });
  const set = (text, pct) => {
    const el = dlg.element;
    if (!el) return;
    if (text) el.querySelector(".aiimg-sd-status").textContent = text;
    const bar = el.querySelector(".aiimg-sd-bar");
    if (pct === null) bar.removeAttribute("value"); else if (pct !== undefined) bar.value = pct;
  };
  const t0 = performance.now();
  try {
    // 2026-12-14 `normalsOnly`: the surface normals of the map's existing depth (`gen` = the normals model's choice)
    const r = await (normalsOnly ? SM.sceneNormals : SM.sceneDepth)({
      scene, levelId, engine, gen, signal: ctl.signal,
      onStatus: (c, d) => set(SM.depthStatusText(c, d), c === "tile" && d?.tiles ? d.tile / d.tiles : c === "done" ? 1 : null),
      onProgress: (p) => { if (p?.total) set(F("AIIMG.DepthRun.Downloading", { file: p.file ?? "", done: `${Math.round(p.loaded / 1048576)} MB`, total: `${Math.round(p.total / 1048576)} MB` }), p.loaded / p.total); }
    });
    finished = true;
    ui.notifications.info(F(normalsOnly ? "AIIMG.SceneMap.NormalsDone" : "AIIMG.SceneMap.DepthDoneIn", { name: esc(scene.name), s: ((performance.now() - t0) / 1000).toFixed(1) }));
    // the depth is saved, the normals are not: said (they can be run on their own)
    if (r?.normalsError) ui.notifications.warn(L("AIIMG.DepthRun.Note.normalsFailed"));
    return r;
  } catch (e) {
    finished = true;
    if (e?.cancelled || e?.name === "AbortError" || ctl.signal.aborted) ui.notifications.info(L("AIIMG.SceneMap.Cancelled"));
    else {
      const k = e?.code ? `AIIMG.DepthRun.Err.${e.code}` : "";
      ui.notifications.error(k && game.i18n.has(k) ? L(k) : F("AIIMG.SceneMap.DepthFailed", { error: esc(e?.message ?? e) }));
      console.error(`${MODULE_ID} | scene depth`, e);
    }
    return null;
  } finally {
    finished = true;
    dlg.close().catch(() => {});
  }
}

/** 2026-12-14 (owner): one "Generuj scenę" button; the two ways to make the picture are picked in a small window. */
const GENERATE_WAYS = [
  { id: "new", icon: "fa-solid fa-map", label: "AIIMG.SceneMap.WayNew", hint: "AIIMG.SceneMap.WayNewHint", run: () => import("./scene-gen.mjs").then((m) => m.generateScene()) },
  // 2026-12-08: paint the viewed scene's sketch (walls, doors, lights, labelled shapes) into its map (sketch/sketch-app.mjs)
  { id: "sketch", icon: "fa-solid fa-pen-ruler", label: "AIIMG.Sketch.Button", hint: "AIIMG.SceneMap.WaySketchHint", run: () => import("../sketch/sketch-app.mjs").then((m) => m.openSketch()) }
];

/** Ask which way, then run it (closed: nothing). */
async function chooseGenerate() {
  const { DialogV2 } = foundry.applications.api;
  const viewed = globalThis.canvas?.scene?.name ?? L("AIIMG.SceneMap.WayNoScene");
  const id = await DialogV2.wait({
    window: { title: L("AIIMG.SceneMap.Generate"), icon: "fa-solid fa-map" }, position: { width: 440 }, rejectClose: false,
    content: GENERATE_WAYS.map((w) => `<p><b><i class="${w.icon}" inert></i> ${esc(L(w.label))}</b><br>${esc(F(w.hint, { scene: viewed }))}</p>`).join(""),
    buttons: GENERATE_WAYS.map((w, i) => ({ action: w.id, label: L(w.label), icon: w.icon, default: i === 0 }))
  }).catch(() => null);
  return GENERATE_WAYS.find((w) => w.id === id)?.run() ?? null;
}

const BUTTONS = [
  { id: "generate", icon: "fa-solid fa-map", label: "AIIMG.SceneMap.Generate", run: chooseGenerate },
  { id: "upscale", icon: "fa-solid fa-up-right-and-down-left-from-center", label: "AIIMG.Upscale.Title", run: async () => {
    const s = await pickScene(L("AIIMG.Upscale.Title"));
    if (s) await import("../upscale/upscale-app.mjs").then((m) => m.UpscaleApp.open({ doc: s }));
  } },
  { id: "depth", icon: "fa-solid fa-mountain", label: "AIIMG.SceneMap.Depth", run: async () => {
    const s = await pickScene(L("AIIMG.SceneMap.Depth"));
    // 2026-12-09: the run window first (engine, image model, size tier, thinking, Now / Batch, price), then the run
    if (s) await import("./scene-depth-run.mjs").then((m) => m.chooseAndRunSceneDepth(s));
  } },
  { id: "tile", icon: "fa-solid fa-vector-square", label: "AIIMG.Tile.Title", run: () => import("../tile/tile-app.mjs").then((m) => m.startAiTile()) },
  // 2026-12-08: night / winter / another style… of a scene's map, same framing (variant/variant-app.mjs)
  { id: "variants", icon: "fa-solid fa-cloud-moon", label: "AIIMG.Variant.Button", run: async () => {
    const s = await pickScene(L("AIIMG.Variant.Title"));
    if (s) await import("../variant/variant-app.mjs").then((m) => m.VariantApp.open({ scene: s }));
  } },
  // 2026-12-08: every map picture a level has shown, one click back to any; the pasted AI tiles (maphistory/map-history-app.mjs)
  { id: "history", icon: "fa-solid fa-clock-rotate-left", label: "AIIMG.MapHistory.Button", run: async () => {
    const s = await pickScene(L("AIIMG.MapHistory.Title"));
    if (s) await import("../maphistory/map-history-app.mjs").then((m) => m.MapHistoryApp.open({ scene: s }));
  } }
];

/** renderSceneDirectory: our row at the end of the footer (once per render; GM only). */
function addRow(app, element) {
  if (!game.user?.isGM) return;
  const root = element instanceof HTMLElement ? element : element?.[0];
  const footer = root?.querySelector(".directory-footer");
  if (!footer || footer.querySelector(`.${ROW}`)) return;
  const row = document.createElement("div");
  row.className = ROW;
  for (const b of BUTTONS) {
    const el = document.createElement("button");
    el.type = "button";
    el.dataset.aiimgScene = b.id;
    el.innerHTML = `<i class="${b.icon}" inert></i><span>${esc(L(b.label))}</span>`;
    el.addEventListener("click", async (ev) => {
      ev.preventDefault();
      el.disabled = true;
      try { await b.run(); } catch (e) { console.error(`${MODULE_ID} | scene ${b.id}`, e); ui.notifications.error(String(e?.message ?? e)); }
      finally { el.disabled = false; }
    });
    row.append(el);
  }
  footer.append(row);
}

/**
 * 2026-12-08: renderSceneConfig: the scene's mode (scene-mode.mjs) as a field at the end of the Basics tab, GM only, saved by
 * the window's own Save (flags.moinens-ai-gen.sceneMode): a scene made outside "Generuj scenę" (an uploaded illustration)
 * can be marked as theatre of the mind, so upscale, depth and AI Tile treat it as a picture, not a map.
 */
function addModeField(app, element) {
  if (!game.user?.isGM) return;
  const doc = app?.document;
  const root = element instanceof HTMLElement ? element : element?.[0];
  if (doc?.documentName !== "Scene" || !root || root.querySelector(".aiimg-scene-mode")) return;
  const tab = root.querySelector('[data-application-part="basics"]') ?? root.querySelector('.tab[data-tab="basics"]');
  const fields = foundry.applications?.fields;
  if (!tab || !fields?.createSelectInput) return;
  const input = fields.createSelectInput({
    name: `flags.${MODULE_ID}.${SCENE_MODE_FLAG}`, value: sceneModeOf(doc),
    options: SCENE_MODES.map((m) => ({ value: m, label: L(`AIIMG.SceneMap.Mode.${m}`) }))
  });
  const group = fields.createFormGroup({ label: L("AIIMG.SceneMap.GenMode"), hint: L("AIIMG.SceneMap.ModeHintScene"), input });
  group.classList.add("aiimg-scene-mode");
  tab.append(group);
  const placeInput = fields.createSelectInput({
    name: `flags.${MODULE_ID}.${SCENE_PLACE_FLAG}`, value: scenePlaceOf(doc), blank: false,
    options: SCENE_PLACES.map((p) => ({ value: p, label: L(`AIIMG.SceneMap.Place.${p || "any"}`) }))
  });
  tab.append(fields.createFormGroup({ label: L("AIIMG.SceneMap.PlaceLabel"), hint: L("AIIMG.SceneMap.PlaceHint"), input: placeInput }));
}

let registered = false;
/** init: the hooks (they add nothing for players). */
export function registerSceneButtons() {
  if (registered) return;
  registered = true;
  Hooks.on("renderSceneDirectory", addRow);
  Hooks.on("renderSceneConfig", addModeField);
}
