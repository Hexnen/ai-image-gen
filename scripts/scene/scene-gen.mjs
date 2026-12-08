// 2026-12-04 "Generuj scenę" (Scenes directory footer, scene-buttons.mjs): a NEW scene from one generated map. Before this
// there was no flow that made a whole map: the "Scene map" type (UPSCALE_TYPE_KEY) had an Image tab, used by nothing but
// the upscale (which has its own prompt). Now its Image tab generates the map: the type's provider, model, quality, size,
// references and prompt template (default MAP_GENERATE_PROMPT, upscale-core.mjs), through the public generateImage (price
// shown first, the picker window for the result, the call log). The scene: the picture's own size in px, a square grid of
// `squares` across (the GM's choice), one level with the picture as its background. Then its depth when the type has
// depth on (scene-map.mjs ensureMapDepth: never a download).
// 2026-12-08 (owner: "nie mamy też rozróżnienia na top down i theater of the mind. powinno zmieniać prompty"): the dialog's
// "Mode" picks a top-down battle map or a theatre-of-the-mind scene (an eye-level illustration). The mode picks the image
// type (scene-mode.mjs sceneTypeKey: its provider, prompt, price, settings link), is recorded on the scene (flag sceneMode)
// for the later tools (upscale, depth, AI Tile), and a theatre-of-the-mind scene is gridless (no "squares across").
// 2026-12-09 (owner "Tak", then "I styl?"): in line with the sketch window: per-run model, thinking level and mode Now /
// Batch (run-choice-ui.mjs, the same rows), the art style (sketch-styles.mjs, the same list and editor), the Gemini size tier
// picked from the wanted map (scene-gen-plan.mjs), a caption with the saved picture's size and px per square, a price that
// follows every choice. Batch: the module's batch system, handler SCENE_GEN_APPLY_ID (scene-gen-entry.mjs) creates the scene
// when the result arrives. Pure parts: scene-gen-plan.mjs.
import { MODULE_ID, DATA_ROOT, SCENE_GEN_APPLY_ID } from "../constants.mjs";
import { SCENE_MODES, normalizeSceneMode, sceneTypeKey } from "./scene-mode.mjs";
import { SCENE_SHAPES, SQUARES_RANGE, SQUARES_DEFAULT, MODE_SHAPE, sceneSizeArgs, savedSize, gridSizeFor, sceneData, sceneDescription } from "./scene-gen-plan.mjs";
import { esc, fmtSafe as F, loc as L } from "../ui-kit/util.mjs";
import { fmtUsd } from "../ref-convert.mjs";
import { getConfig } from "../config-store.mjs";
import { outputOptsFromConfig, optimizeEnabled } from "../optimize.mjs";
import { saveImageBlobEx, slug, slugWith } from "../save-image.mjs";
import { batchOffKey } from "../model-choice.mjs";
import { runChoiceRows, runIn, wireRunChoice } from "../run-choice-ui.mjs";
import { pickStyle, styleList } from "../sketch/sketch-styles.mjs";
import { openStyleEditor, styleOptionsHtml, savedStyles } from "../sketch/sketch-styles-app.mjs";

export { SCENE_SHAPES, SQUARES_RANGE, SQUARES_DEFAULT, MODE_SHAPE, gridSizeFor, sceneData } from "./scene-gen-plan.mjs";

/**
 * Tests / live checks, never a paid call: `generate` replaces api.generateImage, `submit` api.submitImageBatch (same arguments);
 * `size(src)` replaces the browser's picture decoder ({w, h}).
 */
export const sceneGenTestHooks = { generate: null, submit: null, size: null };
/** User flag: the art style this GM last generated a scene in (the window starts on it; "" = none). */
export const LAST_STYLE_FLAG = "sceneGenStyle";
/** Scene flag: the batch job a scene was made from (a result handled twice never makes a second scene). */
export const JOB_FLAG = "sceneGenJob";

const localizeOr = (k, fb) => (game.i18n?.has?.(k) ? game.i18n.localize(k) : fb);
/** The style of an id (current text; null = none or deleted). */
const styleOf = (id) => pickStyle(String(id ?? ""), savedStyles(), null, localizeOr);
/** The run's model choice as call overrides (none = the type's own). */
const modelOf = (o) => ({ ...(o.provider ? { provider: o.provider } : {}), ...(o.model ? { model: o.model } : {}), ...(o.thinkingLevel ? { thinkingLevel: o.thinkingLevel } : {}) });
/** The folder the type's pictures go to (generateImage's default for the module's types). */
const typeDir = (typeKey) => `${DATA_ROOT}/${slug(MODULE_ID, "module")}/${slug(typeKey.split(".").slice(1).join("-"), "image")}`;

/**
 * Price and size of one run (no call). `o` = the window's answers: mode, shape, squares, description (the GM's words), style
 * (the style object, or null), provider / model / thinkingLevel (the run's model; default the mode's type's), run "fast" | "batch".
 * -> estimateGeneration's estimate + typeKey, sizeArgs (what the call gets) and `saved` {width, height, pxPerSquare (map only)}.
 */
export function estimateScene(o = {}) {
  const mode = normalizeSceneMode(o.mode);
  const typeKey = sceneTypeKey(mode);
  const cfg = getConfig(typeKey);
  const out = outputOptsFromConfig(cfg);
  const sizeArgs = sceneSizeArgs(o.provider ?? cfg.provider, { mode, shape: o.shape, squares: o.squares, maxEdge: out.maxEdge });
  const api = game.modules.get(MODULE_ID)?.api;
  const e = api.estimateGeneration({
    typeKey, count: 1, mode: o.run === "batch" ? "batch" : "sync", ...sizeArgs, ...modelOf(o),
    description: sceneDescription(o.description, o.style ?? null, mode)
  });
  const s = savedSize(e.width, e.height, out.maxEdge, optimizeEnabled());
  return { ...e, typeKey, sizeArgs, saved: { ...s, pxPerSquare: mode === "map" ? gridSizeFor(s.width, o.squares) : 0 } };
}

/** Width and height of a Data picture (the browser's decoder). */
async function pictureSize(src) {
  if (sceneGenTestHooks.size) return sceneGenTestHooks.size(src);
  const img = new Image();
  img.src = foundry.utils.getRoute(src);
  await img.decode();
  return { w: img.naturalWidth, h: img.naturalHeight };
}

/** Default name of a new scene of `mode`. */
const nameDefault = (mode) => L(mode === "totm" ? "AIIMG.SceneMap.GenNameDefaultTotm" : "AIIMG.SceneMap.GenNameDefault");
/** The settings link's text: the mode's type by name. */
const settingsText = (mode) => F("AIIMG.SceneMap.Settings", { type: L(mode === "totm" ? "AIIMG.Upscale.TypeLabelTotm" : "AIIMG.Upscale.TypeLabel") });
/** The caption: the picture as saved (the type's limit), with px per square on a map. */
const sizeText = (e) => (e ? `${esc(L(e.saved.pxPerSquare ? "AIIMG.Sketch.SavedMap" : "AIIMG.SceneMap.GenSaved"))} · ${e.saved.width}×${e.saved.height} px`
  + (e.saved.pxPerSquare ? ` · ${e.saved.pxPerSquare} px / ${esc(L("AIIMG.Sketch.Square"))}` : "") : "");
const priceLine = (e) => (e ? F("AIIMG.SceneMap.GenPrice", { provider: esc(e.providerLabel), model: esc(e.modelLabel), w: e.width, h: e.height, price: fmtUsd(e.perImage) }) : "");

/** The dialog: mode, name, description, style, shape, squares across (a map only), model, thinking, Now / Batch; the price. -> the answers or null. */
async function ask() {
  const { DialogV2 } = foundry.applications.api;
  const m0 = "map";
  const last = game.user?.flags?.[MODULE_ID]?.[LAST_STYLE_FLAG] ?? "";
  const styleOpts = () => styleOptionsHtml(styleList(savedStyles(), localizeOr), styleOf(last), L("AIIMG.Sketch.StyleNone"));
  // the window's own inputs -> estimateScene's options (the first price: the defaults)
  // (runIn's `mode` is the run mode: it goes as `run`, the scene mode stays `mode`)
  const optsIn = (f) => (f ? {
    mode: normalizeSceneMode(f.mode?.value), shape: f.shape?.value, squares: Number(f.squares?.value), description: String(f.description?.value ?? "").trim(),
    style: styleOf(f.style?.value), ...modelOf(runIn(f)), run: runIn(f).mode
  } : { mode: m0, shape: MODE_SHAPE[m0], squares: SQUARES_DEFAULT, description: "", style: styleOf(last) });
  const est = (o) => { try { return estimateScene(o); } catch (e) { console.warn(`${MODULE_ID} | scene estimate`, e); return null; } };
  const e0 = est(optsIn(null));
  const typeOf = (mode) => getConfig(sceneTypeKey(mode));
  const choice0 = { provider: e0?.provider ?? typeOf(m0).provider, model: e0?.model ?? typeOf(m0).model };
  const keyWarn = (e) => (e && !e.hasKey ? F("AIIMG.SceneMap.GenNoKey", { provider: esc(e.providerLabel) }) : "");
  const content = `
    <div class="form-group"><label>${esc(L("AIIMG.SceneMap.GenMode"))}</label><div class="form-fields"><select name="mode">${SCENE_MODES.map((k) => `<option value="${k}"${k === m0 ? " selected" : ""}>${esc(L(`AIIMG.SceneMap.Mode.${k}`))}</option>`).join("")}</select></div><p class="hint aiimg-scene-mode-hint">${esc(L(`AIIMG.SceneMap.ModeHint.${m0}`))}</p></div>
    <div class="form-group"><label>${esc(L("AIIMG.SceneMap.GenName"))}</label><div class="form-fields"><input type="text" name="name" value="${esc(nameDefault(m0))}"></div></div>
    <div class="form-group stacked"><label>${esc(L("AIIMG.SceneMap.GenDescription"))}</label><textarea name="description" rows="4" placeholder="${esc(L("AIIMG.SceneMap.GenDescriptionHint"))}"></textarea></div>
    <div class="form-group"><label>${esc(L("AIIMG.Sketch.Style"))}</label><div class="form-fields"><select name="style">${styleOpts()}</select><button type="button" data-aiimg-edit-styles data-tooltip="${esc(L("AIIMG.Sketch.StylesEdit"))}" aria-label="${esc(L("AIIMG.Sketch.StylesEdit"))}" style="flex:0 0 2.2em"><i class="fa-solid fa-palette" inert></i></button></div><p class="hint">${esc(L("AIIMG.SceneMap.GenStyleHint"))}</p></div>
    <div class="form-group"><label>${esc(L("AIIMG.SceneMap.GenShape"))}</label><div class="form-fields"><select name="shape">${Object.keys(SCENE_SHAPES).map((k) => `<option value="${k}"${k === MODE_SHAPE[m0] ? " selected" : ""}>${esc(L(`AIIMG.SceneMap.Shape.${k}`))}</option>`).join("")}</select></div></div>
    <div class="form-group aiimg-scene-squares"><label>${esc(L("AIIMG.SceneMap.GenSquares"))}</label><div class="form-fields"><input type="number" name="squares" min="${SQUARES_RANGE[0]}" max="${SQUARES_RANGE[1]}" step="1" value="${SQUARES_DEFAULT}"></div><p class="hint">${esc(L("AIIMG.SceneMap.GenSquaresHint"))}</p></div>
    ${runChoiceRows({ cls: "aiimg-scene", choice: choice0, thinking: e0?.thinkingLevel || typeOf(m0).thinkingLevel })}
    <p class="hint aiimg-scene-size">${sizeText(e0)}</p>
    <p class="hint aiimg-scene-price">${priceLine(e0)}</p>
    <p class="hint aiimg-scene-nokey">${keyWarn(e0)}</p>
    <p class="hint"><a data-aiimg-open-type><i class="fa-solid fa-sliders" inert></i> <span class="aiimg-scene-settings">${esc(settingsText(m0))}</span></a></p>`;
  return DialogV2.prompt({
    window: { title: L("AIIMG.SceneMap.Generate"), icon: "fa-solid fa-map" }, position: { width: 500 }, content, rejectClose: false,
    ok: { label: L("AIIMG.SceneMap.GenRun"), icon: "fa-solid fa-wand-magic-sparkles", callback: (ev, b) => {
      const f = b.form.elements;
      const mode = normalizeSceneMode(f.mode.value);
      const r = runIn(f);
      return {
        mode, name: f.name.value.trim() || nameDefault(mode), description: f.description.value.trim(), shape: f.shape.value, squares: Number(f.squares.value),
        style: f.style?.value ?? "", ...modelOf(r), run: r.mode
      };
    } },
    render: (ev, dlg) => {
      const el = dlg.element;
      const form = el.matches?.("form") ? el : el.querySelector("form");
      const f = form?.elements ?? {};
      const runBtn = el.querySelector('button[data-action="ok"]');
      const run = wireRunChoice({ el, f, cls: "aiimg-scene", typeThink: () => typeOf(f.mode?.value).thinkingLevel,
        estimate: (pick, mode) => est({ ...optsIn(f), ...pick, run: mode }) });
      // price, Batch on / off, key, caption for the run as chosen; a run without a price (an error) cannot be started
      const refresh = () => {
        const { cur } = run.refresh();
        el.querySelector(".aiimg-scene-size").innerHTML = sizeText(cur);
        el.querySelector(".aiimg-scene-price").innerHTML = priceLine(cur);
        el.querySelector(".aiimg-scene-nokey").innerHTML = keyWarn(cur);
        if (runBtn) runBtn.disabled = !cur;
      };
      refresh();
      // every input that changes the prompt or the size reprices: the GM's words (as typed), the style, shape, squares
      f.description?.addEventListener("input", refresh);
      for (const k of ["shape", "squares", "thinking"]) f[k]?.addEventListener("change", refresh);
      f.squares?.addEventListener("input", refresh);
      el.querySelectorAll('input[name="run"]').forEach((r) => r.addEventListener("change", refresh));
      // the model (and its thinking levels) is the GM's per run; untouched, it follows the mode's type
      let modelTouched = false;
      f.model?.addEventListener("change", () => { modelTouched = true; run.setThinking(); refresh(); });
      f.style?.addEventListener("change", refresh);
      f.mode?.addEventListener("change", () => {
        const mode = normalizeSceneMode(f.mode.value);
        const prev = mode === "totm" ? "map" : "totm";
        // the name / shape the GM left at the other mode's default follow the mode; own choices stay
        if (f.name.value.trim() === nameDefault(prev)) f.name.value = nameDefault(mode);
        if (f.shape.value === MODE_SHAPE[prev]) f.shape.value = MODE_SHAPE[mode];
        if (!modelTouched && f.model) {
          const t = typeOf(mode);
          f.model.value = `${t.provider}|${t.model}`;
          if (f.thinking) f.thinking.value = "";
          run.setThinking();
        }
        el.querySelector(".aiimg-scene-squares").hidden = mode === "totm";
        el.querySelector(".aiimg-scene-mode-hint").textContent = L(`AIIMG.SceneMap.ModeHint.${mode}`);
        el.querySelector(".aiimg-scene-settings").textContent = settingsText(mode);
        refresh();
        dlg.setPosition?.({ height: "auto" });
      });
      el.querySelector("[data-aiimg-edit-styles]")?.addEventListener("click", async () => {
        if (!(await openStyleEditor().catch((e) => { console.error(`${MODULE_ID} | scene styles`, e); return false; }))) return;
        // the list may have changed (own style added / removed): the selection stays when it still exists
        const keep = f.style.value;
        f.style.innerHTML = styleOpts();
        if ([...f.style.options].some((o) => o.value === keep)) f.style.value = keep;
        refresh();   // the chosen style's text may have been edited
      });
      el.querySelector("[data-aiimg-open-type]")?.addEventListener("click", () => import("../config-app.mjs").then((m) => m.ImageConfigApp.open({ typeKey: sceneTypeKey(f.mode?.value) })));
    }
  }).catch(() => null);
}

/**
 * Create the scene from a saved picture, then its thumbnail and depth. `view` = show it (Now; a batch result arriving later
 * never moves the GM's view). @returns {Promise<Scene|null>}
 */
export async function createGeneratedScene({ src, name, squares, mode, style = "", jobId = "", view = true }) {
  const { w, h } = await pictureSize(src);
  const data = sceneData({ name, src, w, h, squares, mode, style });
  if (jobId) data.flags[MODULE_ID][JOB_FLAG] = jobId;
  const scene = await getDocumentClass("Scene").create(data);
  if (!scene) return null;
  ui.notifications.info(F("AIIMG.SceneMap.GenDone", { name: esc(scene.name) }));
  if (view) await scene.view();
  // the directory's thumbnail
  try { const t = await scene.createThumbnail(); if (t?.thumb) await scene.update({ thumb: t.thumb }); } catch (e) { console.warn(`${MODULE_ID} | scene thumbnail`, e); }
  import("./scene-map.mjs").then((m) => m.ensureMapDepth({ scene })).catch(() => {});
  return scene;
}

/** "Generuj scenę": ask, then run. @returns {Promise<Scene|{mode:"batch", batch:object}|null>} */
export async function generateScene() {
  if (!game.user?.isGM) return null;
  const a = await ask();
  if (!a) return null;
  return runSceneGen(a);
}

/**
 * One run from the window's answers (`a`: mode, name, description, shape, squares, style id, provider / model / thinkingLevel,
 * run "fast" | "batch"). Now: the picker, then the scene. Batch: sent; the scene is created when the result arrives.
 */
export async function runSceneGen(a) {
  if (!game.user?.isGM) return null;
  const api = game.modules.get(MODULE_ID)?.api;
  if (!a.description) { ui.notifications.warn(L("AIIMG.SceneMap.GenNeedDescription")); return null; }
  const mode = normalizeSceneMode(a.mode);
  const style = styleOf(a.style);
  const styleId = style?.id ?? "";
  const batch = a.run === "batch";
  let e;
  try { e = estimateScene({ ...a, mode, style, run: a.run }); }
  catch (err) { ui.notifications.error(F("AIIMG.SceneMap.GenFailed", { error: esc(err?.message ?? err) })); return null; }
  if (!e.hasKey && !sceneGenTestHooks.generate && !sceneGenTestHooks.submit) { ui.notifications.warn(F("AIIMG.SceneMap.GenNoKey", { provider: e.providerLabel })); return null; }
  if (batch && !e.canBatch) { ui.notifications.warn(F(batchOffKey(e.noBatchReason, "list"), { model: esc(e.modelLabel), provider: esc(e.providerLabel) })); return null; }
  // the window starts on this style next time
  if ((game.user.flags?.[MODULE_ID]?.[LAST_STYLE_FLAG] ?? "") !== styleId) game.user.update?.({ [`flags.${MODULE_ID}.${LAST_STYLE_FLAG}`]: styleId })?.catch?.(() => {});
  const description = sceneDescription(a.description, style, mode);
  const { imageSize, ...size } = e.sizeArgs;
  if (batch) {
    const jobId = (globalThis.foundry?.utils?.randomID?.() ?? Math.random().toString(36).slice(2, 18)).replace(/[^A-Za-z0-9]/g, "").slice(0, 16);
    const payload = { jobId, mode, name: a.name, squares: Number(a.squares) || SQUARES_DEFAULT, styleId };
    const submit = sceneGenTestHooks.submit ?? api.submitImageBatch;
    let rec;
    try {
      rec = await submit({
        typeKey: e.typeKey, apply: SCENE_GEN_APPLY_ID, caller: MODULE_ID, ...modelOf(a), ...(imageSize ? { imageSize } : {}),
        items: [{ id: `${jobId}-0`, description, name: a.name, ...size, saveTo: { dir: typeDir(e.typeKey), name: `${slugWith(a.name, "-raw", "scene")}-${jobId}` }, payload }]
      });
    } catch (err) {
      console.error(`${MODULE_ID} | generate scene (batch)`, err);
      ui.notifications.error(F("AIIMG.SceneMap.GenFailed", { error: esc(err?.message ?? err) }));
      return null;
    }
    ui.notifications.info(F("AIIMG.SceneMap.GenBatchSent", { name: esc(a.name) }));
    return { mode: "batch", batch: rec };
  }
  let res;
  try {
    const gen = sceneGenTestHooks.generate ?? api.generateImage;
    res = await gen({
      typeKey: e.typeKey, description, name: a.name, count: 1, pick: true, ...size, ...(imageSize ? { imageSize } : {}), ...modelOf(a),
      caller: MODULE_ID, title: L("AIIMG.SceneMap.Generate")
    });
  } catch (err) {
    if (!err?.cancelled) { console.error(`${MODULE_ID} | generate scene`, err); ui.notifications.error(F("AIIMG.SceneMap.GenFailed", { error: esc(err?.message ?? err) })); }
    return null;
  }
  if (!res?.path) return null;
  return createGeneratedScene({ src: res.path, name: a.name, squares: a.squares, mode, style: styleId });
}

/** The scene a batch job made, or null. */
export const sceneOfJob = (jobId) => (jobId ? game.scenes?.find?.((s) => s.flags?.[MODULE_ID]?.[JOB_FLAG] === jobId) ?? null : null);

/**
 * A batch result (registerBatchApply SCENE_GEN_APPLY_ID, scene-gen-entry.mjs; any GM page the batch machinery picks, also after
 * a reload): the provider's picture (saved untouched by the batch) is saved like a Now result (the type's format and limit),
 * then the scene is created (not viewed) and the GM told. A job already made (handled twice) is not made again.
 */
export async function applySceneGenBatchItem({ path, payload } = {}) {
  const p = payload ?? {};
  const done = sceneOfJob(p.jobId);
  if (done) return { scene: done };
  const mode = normalizeSceneMode(p.mode);
  const typeKey = sceneTypeKey(mode);
  const res = await fetch((await import("../upscale/upscale-flow.mjs")).fileUrl(path), { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
  const name = String(p.name ?? "") || nameDefault(mode);
  const { path: src } = await saveImageBlobEx(await res.blob(), { dir: typeDir(typeKey), name: slugWith(name, "-map", "scene"), optimize: outputOptsFromConfig(getConfig(typeKey)) });
  const scene = await createGeneratedScene({ src, name, squares: p.squares, mode, style: p.styleId ?? "", jobId: p.jobId, view: false });
  return { scene, path: src };
}

/** The batches window's "open" of a job: its scene when made, else the generator window. */
export async function openGenerated(payload) {
  const scene = sceneOfJob(payload?.jobId);
  if (scene) return scene.view();
  return generateScene();
}
