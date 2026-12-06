// 2026-12-04 "Generuj scenę" (Scenes directory footer, scene-buttons.mjs): a NEW scene from one generated map. Before this
// there was no flow that made a whole map: the "Scene map" type (UPSCALE_TYPE_KEY) had an Image tab, used by nothing but
// the upscale (which has its own prompt). Now its Image tab generates the map: the type's provider, model, quality, size,
// references and prompt template (default MAP_GENERATE_PROMPT, upscale-core.mjs), through the public generateImage (price
// shown first, the picker window for the result, the call log). The scene: the picture's own size in px, a square grid of
// `squares` across (the GM's choice), one level with the picture as its background. Then its depth when the type has
// depth on (scene-map.mjs ensureMapDepth: never a download).
import { MODULE_ID } from "../constants.mjs";
import { UPSCALE_TYPE_KEY } from "../upscale/upscale-core.mjs";
import { esc, fmtSafe as F, loc as L } from "../ui-kit/util.mjs";
import { fmtUsd } from "../ref-convert.mjs";

/** Map shapes offered (width : height). */
export const SCENE_SHAPES = Object.freeze({ square: 1, landscape: 3 / 2, portrait: 2 / 3 });
/** Squares across: range and default. */
export const SQUARES_RANGE = Object.freeze([6, 80]);
export const SQUARES_DEFAULT = 24;
/** Foundry's smallest grid size (px). */
const GRID_MIN = 50;

/** Grid size (px) for a picture `w` px wide with `squares` across (whole px, at least GRID_MIN). */
export function gridSizeFor(w, squares) {
  const n = Math.min(SQUARES_RANGE[1], Math.max(SQUARES_RANGE[0], Math.round(Number(squares) || SQUARES_DEFAULT)));
  return Math.max(GRID_MIN, Math.round(w / n));
}

/** The scene's create data: picture size, grid, one level with the map. */
export function sceneData({ name, src, w, h, squares }) {
  return { name, width: w, height: h, grid: { size: gridSizeFor(w, squares) }, levels: [{ name, background: { src } }] };
}

/** Width and height of a Data picture (the browser's decoder). */
async function pictureSize(src) {
  const img = new Image();
  img.src = foundry.utils.getRoute(src);
  await img.decode();
  return { w: img.naturalWidth, h: img.naturalHeight };
}

/** The dialog: name, description, shape, squares across, with the price of one picture. -> the answers or null. */
async function ask(api) {
  const { DialogV2 } = foundry.applications.api;
  const est = (shape) => { try { return api.estimateGeneration({ typeKey: UPSCALE_TYPE_KEY, aspectRatio: SCENE_SHAPES[shape] ?? 1 }); } catch { return null; } };
  const line = (e) => (e ? F("AIIMG.SceneMap.GenPrice", { provider: esc(e.providerLabel), model: esc(e.modelLabel), w: e.width, h: e.height, price: fmtUsd(e.cost) }) : "");
  const e0 = est("square");
  if (e0 && !e0.hasKey) { ui.notifications.warn(F("AIIMG.SceneMap.GenNoKey", { provider: e0.providerLabel })); return null; }
  const content = `
    <div class="form-group"><label>${esc(L("AIIMG.SceneMap.GenName"))}</label><div class="form-fields"><input type="text" name="name" value="${esc(L("AIIMG.SceneMap.GenNameDefault"))}"></div></div>
    <div class="form-group stacked"><label>${esc(L("AIIMG.SceneMap.GenDescription"))}</label><textarea name="description" rows="4" placeholder="${esc(L("AIIMG.SceneMap.GenDescriptionHint"))}"></textarea></div>
    <div class="form-group"><label>${esc(L("AIIMG.SceneMap.GenShape"))}</label><div class="form-fields"><select name="shape">${Object.keys(SCENE_SHAPES).map((k) => `<option value="${k}">${esc(L(`AIIMG.SceneMap.Shape.${k}`))}</option>`).join("")}</select></div></div>
    <div class="form-group"><label>${esc(L("AIIMG.SceneMap.GenSquares"))}</label><div class="form-fields"><input type="number" name="squares" min="${SQUARES_RANGE[0]}" max="${SQUARES_RANGE[1]}" step="1" value="${SQUARES_DEFAULT}"></div><p class="hint">${esc(L("AIIMG.SceneMap.GenSquaresHint"))}</p></div>
    <p class="hint aiimg-scene-price">${line(e0)}</p>
    <p class="hint"><a data-aiimg-open-type><i class="fa-solid fa-sliders" inert></i> ${esc(L("AIIMG.SceneMap.Settings"))}</a></p>`;
  return DialogV2.prompt({
    window: { title: L("AIIMG.SceneMap.Generate"), icon: "fa-solid fa-map" }, position: { width: 480 }, content, rejectClose: false,
    ok: { label: L("AIIMG.SceneMap.GenRun"), icon: "fa-solid fa-wand-magic-sparkles", callback: (ev, b) => {
      const f = b.form.elements;
      return { name: f.name.value.trim() || L("AIIMG.SceneMap.GenNameDefault"), description: f.description.value.trim(), shape: f.shape.value, squares: Number(f.squares.value) };
    } },
    render: (ev, dlg) => {
      const el = dlg.element;
      el.querySelector("[name=shape]")?.addEventListener("change", (e) => { el.querySelector(".aiimg-scene-price").innerHTML = line(est(e.target.value)); });
      el.querySelector("[data-aiimg-open-type]")?.addEventListener("click", () => import("../config-app.mjs").then((m) => m.ImageConfigApp.open({ typeKey: UPSCALE_TYPE_KEY })));
    }
  }).catch(() => null);
}

/** "Generuj scenę": ask, generate one map (pick window), create the scene, show it, then its depth. @returns {Promise<Scene|null>} */
export async function generateScene() {
  if (!game.user?.isGM) return null;
  const api = game.modules.get(MODULE_ID)?.api;
  const a = await ask(api);
  if (!a) return null;
  if (!a.description) { ui.notifications.warn(L("AIIMG.SceneMap.GenNeedDescription")); return null; }
  let res;
  try {
    res = await api.generateImage({
      typeKey: UPSCALE_TYPE_KEY, description: a.description, name: a.name, aspectRatio: SCENE_SHAPES[a.shape] ?? 1, count: 1, pick: true,
      caller: MODULE_ID, title: L("AIIMG.SceneMap.Generate")
    });
  } catch (e) {
    if (!e?.cancelled) { console.error(`${MODULE_ID} | generate scene`, e); ui.notifications.error(F("AIIMG.SceneMap.GenFailed", { error: esc(e?.message ?? e) })); }
    return null;
  }
  const src = res?.path;
  if (!src) return null;
  const { w, h } = await pictureSize(src);
  const scene = await getDocumentClass("Scene").create(sceneData({ name: a.name, src, w, h, squares: a.squares }));
  if (!scene) return null;
  ui.notifications.info(F("AIIMG.SceneMap.GenDone", { name: esc(scene.name) }));
  await scene.view();
  // the directory's thumbnail (Foundry makes it from the viewed scene)
  try { const t = await scene.createThumbnail(); if (t?.thumb) await scene.update({ thumb: t.thumb }); } catch (e) { console.warn(`${MODULE_ID} | scene thumbnail`, e); }
  (await import("./scene-map.mjs")).ensureMapDepth({ scene });
  return scene;
}
