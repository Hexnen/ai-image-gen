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
// 2026-12-09 (real NB3 8K Batch test; owner "Potrzebujemy 3 presetów"): the shape lists the aspects the chosen model takes
// (9:16 and the rest), the first row picks one of three views (flat top-down map, top-down map in central perspective with the
// sketch window's lean / centre rows, theatre of the mind; a map's view recorded as the sketch's VIEW_FLAG), the template's look
// words yield to an art style and its camera sentence to the view (scenePrompt), and a Batch run records the size the caption
// promised (the type's limit at sending), applied with it when the result arrives.
// 2026-12-14: the same window makes a theatre picture of an EXISTING scene (generateTheatre, the tile's "Teatr" list): locked
// to theatre of the mind, filled from the scene (name, style, description), 16:9, the scene's map sent as the model's guide;
// the result is a new level of that scene (theatre.mjs addTheatrePicture), Now or Batch.
import { MODULE_ID, SCENE_GEN_APPLY_ID } from "../constants.mjs";
import { normalizeSceneMode, sceneTypeKey, mapLevelOf } from "./scene-mode.mjs";
import { pictureName, levelOfJob } from "./theatre-core.mjs";
import { addTheatrePicture, pictureDepth, hasPicture } from "./theatre.mjs";
import { SQUARES_RANGE, SQUARES_DEFAULT, MODE_SHAPE, SCENE_VIEWS, viewChoice, sceneShapes, fitShape, shapeKind, sceneSizeArgs, savedSize, gridSizeFor, sceneData, scenePrompt, SCENE_DESCRIPTION_FLAG } from "./scene-gen-plan.mjs";
import { esc, hintTip, fmtSafe as F, loc as L } from "../ui-kit/util.mjs";
import { fmtUsd } from "../ref-convert.mjs";
import { getConfig } from "../config-store.mjs";
import { outputOptsFromConfig, optimizeEnabled } from "../optimize.mjs";
import { saveImageBlobEx, slugWith, typeDirFor, dropUsedRaw, isTombBlob, keepRawFiles } from "../save-image.mjs";
import { batchOffKey, sizeTierChoices, SIZE_AUTO, parseModelChoice } from "../model-choice.mjs";
import { runChoiceRows, runIn, wireRunChoice } from "../run-choice-ui.mjs";
import { normalizeView } from "../sketch/sketch-layout.mjs";
import { perspRowsHtml, perspIn } from "../sketch/sketch-view-ui.mjs";
import { pickStyle, styleList, STYLE_FLAG } from "../sketch/sketch-styles.mjs";
import { openStyleEditor, styleOptionsHtml, savedStyles } from "../sketch/sketch-styles-app.mjs";
import { routeUrl } from "../route.mjs";

export { SCENE_SHAPES, SCENE_VIEWS, SQUARES_RANGE, SQUARES_DEFAULT, MODE_SHAPE, gridSizeFor, sceneData } from "./scene-gen-plan.mjs";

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
const typeDir = (typeKey) => typeDirFor(typeKey, MODULE_ID);

/**
 * Price and size of one run (no call). `o` = the window's answers: mode, view (a map's paint view), shape, squares, description
 * (the GM's words), style (the style object, or null), provider / model / thinkingLevel (the run's model; default the mode's
 * type's), run "fast" | "batch".
 * -> estimateGeneration's estimate + typeKey, sizeArgs (what the call gets), `prompt` {description, promptTemplate?} (what the
 * call gets: scenePrompt), `maxEdge` (the type's saved-file limit now) and `saved` {width, height, pxPerSquare (map only)}.
 */
export function estimateScene(o = {}) {
  const mode = normalizeSceneMode(o.mode);
  const typeKey = sceneTypeKey(mode);
  const cfg = getConfig(typeKey);
  const out = outputOptsFromConfig(cfg);
  const sizeArgs = sceneSizeArgs(o.provider ?? cfg.provider, { mode, shape: o.shape, squares: o.squares, maxEdge: out.maxEdge, tier: o.tier });
  const prompt = scenePrompt({ template: cfg.promptTemplate, description: o.description, style: o.style ?? null, mode, view: o.view, reference: !!o.reference });
  const api = game.modules.get(MODULE_ID)?.api;
  const e = api.estimateGeneration({ typeKey, count: 1, mode: o.run === "batch" ? "batch" : "sync", ...(o.reference ? { refsCount: 1 } : {}), ...sizeArgs, ...modelOf(o), ...prompt });
  const s = savedSize(e.width, e.height, out.maxEdge, optimizeEnabled());
  return { ...e, typeKey, sizeArgs, prompt, maxEdge: out.maxEdge, saved: { ...s, pxPerSquare: mode === "map" ? gridSizeFor(s.width, o.squares) : 0 } };
}

/** Width and height of a Data picture (the browser's decoder). */
async function pictureSize(src) {
  if (sceneGenTestHooks.size) return sceneGenTestHooks.size(src);
  const img = new Image();
  img.src = routeUrl(src);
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
/** The shape options: each aspect the model takes, by its kind ("Portrait 9:16"); `sel` selected. */
export const shapeOptionsHtml = (list, sel) => list.map((a) => `<option value="${a}"${a === sel ? " selected" : ""}>${esc(L(`AIIMG.SceneMap.Shape.${shapeKind(a)}`))} ${a}</option>`).join("");
/**
 * Theatre of the mind's Size row (2026-12-09): the Gemini tiers of `pick` ({provider, model}) up to the type's saved-file limit,
 * "auto" first (the type's budget, as before); null = no row (a map, or a model without tiers). Shared list: model-choice.mjs.
 */
const tierChoices = (pick, current) => sizeTierChoices(pick?.provider, pick?.model, current || SIZE_AUTO,
  { autoLabel: L("AIIMG.SceneMap.TierAuto"), maxEdge: outputOptsFromConfig(getConfig(sceneTypeKey("totm"))).maxEdge });
const tierOptionsHtml = (list) => (list ?? []).map((o) => `<option value="${esc(o.id)}"${o.selected ? " selected" : ""}>${esc(o.label)}</option>`).join("");
export const priceLine = (e) => (e ? F("AIIMG.SceneMap.GenPrice", { provider: esc(e.providerLabel), model: esc(e.modelLabel), w: e.width, h: e.height, price: fmtUsd(e.perImage) }) : "");

/**
 * The dialog: view (flat map / perspective map with its lean and centre / theatre of the mind), name, description, style, shape
 * (the model's aspects), squares across (a map only), model, thinking, Now / Batch; the price. -> the answers or null.
 * `theatre` = the scene the picture is for: locked to theatre of the mind, filled from that scene, with "the map as a guide".
 */
async function ask({ theatre = null } = {}) {
  const { DialogV2 } = foundry.applications.api;
  const c0 = theatre ? "totm" : SCENE_VIEWS[0], m0 = viewChoice(c0).mode;
  const p0 = normalizeView({});
  const own = theatre?.flags?.[MODULE_ID] ?? {};
  const last = (theatre && styleOf(own[STYLE_FLAG]) ? own[STYLE_FLAG] : "") || (game.user?.flags?.[MODULE_ID]?.[LAST_STYLE_FLAG] ?? "");
  const name0 = theatre ? pictureName(theatre, theatre.name) : nameDefault(m0);
  const description0 = theatre ? String(own[SCENE_DESCRIPTION_FLAG] ?? "") : "";
  const guide = !!theatre && hasPicture(theatre);
  const shape0 = theatre ? "16:9" : MODE_SHAPE[m0];
  const styleOpts = () => styleOptionsHtml(styleList(savedStyles(), localizeOr), styleOf(last), L("AIIMG.Sketch.StyleNone"));
  // the window's own inputs -> estimateScene's options (the first price: the defaults)
  // (runIn's `mode` is the run mode: it goes as `run`, the scene mode stays `mode`)
  const optsIn = (f) => {
    if (!f) return { ...viewChoice(c0), shape: shape0, squares: SQUARES_DEFAULT, description: description0, style: styleOf(last), reference: guide };
    const r = runIn(f);
    return { ...viewChoice(f.view?.value, perspIn(f)), shape: f.shape?.value, squares: Number(f.squares?.value), description: String(f.description?.value ?? "").trim(),
      style: styleOf(f.style?.value), ...modelOf(r), run: r.mode, reference: !!f.reference?.checked, ...(f.tier?.value ? { tier: f.tier.value } : {}) };
  };
  const est = (o) => { try { return estimateScene(o); } catch (e) { console.warn(`${MODULE_ID} | scene estimate`, e); return null; } };
  const e0 = est(optsIn(null));
  const typeOf = (mode) => getConfig(sceneTypeKey(mode));
  const choice0 = { provider: e0?.provider ?? typeOf(m0).provider, model: e0?.model ?? typeOf(m0).model };
  const shapes0 = sceneShapes(choice0.provider, choice0.model);
  const tiers0 = tierChoices(choice0, SIZE_AUTO);
  const keyWarn = (e) => (e && !e.hasKey ? F("AIIMG.SceneMap.GenNoKey", { provider: esc(e.providerLabel) }) : "");
  const content = `
    <div class="form-group"${theatre ? " hidden" : ""}><label>${esc(L("AIIMG.SceneMap.GenMode"))}${hintTip(L(`AIIMG.SceneMap.ViewHint.${c0}`), "aiimg-scene-mode-hint")}</label><div class="form-fields"><select name="view">${SCENE_VIEWS.map((k) => `<option value="${k}"${k === c0 ? " selected" : ""}>${esc(L(`AIIMG.SceneMap.View.${k}`))}</option>`).join("")}</select></div></div>
    ${perspRowsHtml(p0, "aiimg-scene-persp")}
    <div class="aiimg-pair"><div class="form-group"><label>${esc(L("AIIMG.SceneMap.GenName"))}</label><div class="form-fields"><input type="text" name="name" value="${esc(name0)}"></div></div>
    <div class="form-group aiimg-wide"><label>${esc(L("AIIMG.Sketch.Style"))}${hintTip(L("AIIMG.SceneMap.GenStyleHint"))}</label><div class="form-fields"><select name="style">${styleOpts()}</select><button type="button" data-aiimg-edit-styles data-tooltip="${esc(L("AIIMG.Sketch.StylesEdit"))}" aria-label="${esc(L("AIIMG.Sketch.StylesEdit"))}" style="flex:0 0 2.2em"><i class="fa-solid fa-palette" inert></i></button></div></div></div>
    <div class="form-group stacked"><label>${esc(L("AIIMG.SceneMap.GenDescription"))}</label><textarea name="description" rows="3" placeholder="${esc(L("AIIMG.SceneMap.GenDescriptionHint"))}">${esc(description0)}</textarea></div>
    ${guide ? `<div class="form-group"><label>${esc(L("AIIMG.Theatre.MapGuide"))}${hintTip(L("AIIMG.Theatre.MapGuideHint"))}</label><div class="form-fields"><input type="checkbox" name="reference" checked></div></div>` : ""}
    <div class="aiimg-pair"><div class="form-group"><label>${esc(L("AIIMG.SceneMap.GenShape"))}</label><div class="form-fields"><select name="shape">${shapeOptionsHtml(shapes0, fitShape(shape0, shapes0))}</select></div></div>
    <div class="form-group aiimg-scene-tier"${m0 === "totm" && tiers0 ? "" : " hidden"}><label>${esc(L("AIIMG.Depth.GenSize"))}${hintTip(L("AIIMG.SceneMap.TierHint"))}</label><div class="form-fields"><select name="tier">${tierOptionsHtml(tiers0)}</select></div></div>
    <div class="form-group aiimg-scene-squares"${m0 === "totm" ? " hidden" : ""}><label>${esc(L("AIIMG.SceneMap.GenSquares"))}${hintTip(L("AIIMG.SceneMap.GenSquaresHint"))}</label><div class="form-fields"><input type="number" name="squares" min="${SQUARES_RANGE[0]}" max="${SQUARES_RANGE[1]}" step="1" value="${SQUARES_DEFAULT}"></div></div></div>
    ${runChoiceRows({ cls: "aiimg-scene", choice: choice0, thinking: e0?.thinkingLevel || typeOf(m0).thinkingLevel })}
    <p class="hint aiimg-scene-size">${sizeText(e0)}</p>
    <p class="hint aiimg-scene-price">${priceLine(e0)}</p>
    <p class="hint aiimg-scene-nokey">${keyWarn(e0)}</p>
    <p class="hint"><a data-aiimg-open-type><i class="fa-solid fa-sliders" inert></i> <span class="aiimg-scene-settings">${esc(settingsText(m0))}</span></a></p>`;
  return DialogV2.prompt({
    // 2026-12-09 compact (the perspective view did not fit a 1080p window): pairs of rows, hints as (?) tooltips (hintTip)
    window: theatre ? { title: F("AIIMG.Theatre.NewTitle", { name: theatre.name }), icon: "fa-solid fa-masks-theater" } : { title: L("AIIMG.SceneMap.Generate"), icon: "fa-solid fa-map" }, classes: ["aiimg-compact"], position: { width: 500 }, content, rejectClose: false,
    ok: { label: L("AIIMG.SceneMap.GenRun"), icon: "fa-solid fa-wand-magic-sparkles", callback: (ev, b) => {
      const f = b.form.elements;
      const { mode, view } = viewChoice(f.view.value, perspIn(f));
      const r = runIn(f);
      return {
        mode, ...(view ? { view } : {}), name: f.name.value.trim() || nameDefault(mode), description: f.description.value.trim(), shape: f.shape.value, squares: Number(f.squares.value),
        style: f.style?.value ?? "", ...modelOf(r), run: r.mode, ...(mode === "totm" && f.tier?.value ? { tier: f.tier.value } : {}),
        ...(theatre ? { sceneUuid: theatre.uuid, reference: !!f.reference?.checked } : {})
      };
    } },
    render: (ev, dlg) => {
      const el = dlg.element;
      const form = el.matches?.("form") ? el : el.querySelector("form");
      const f = form?.elements ?? {};
      const runBtn = el.querySelector('button[data-action="ok"]');
      const modeNow = () => viewChoice(f.view?.value).mode;
      const run = wireRunChoice({ el, f, cls: "aiimg-scene", typeThink: () => typeOf(modeNow()).thinkingLevel,
        estimate: (pick, mode) => est({ ...optsIn(f), ...pick, run: mode }) });
      // price, Batch on / off, key, caption for the run as chosen; a run without a price (an error) cannot be started
      const refresh = () => {
        const { cur } = run.refresh();
        el.querySelector(".aiimg-scene-size").innerHTML = sizeText(cur);
        el.querySelector(".aiimg-scene-price").innerHTML = priceLine(cur);
        el.querySelector(".aiimg-scene-nokey").innerHTML = keyWarn(cur);
        if (runBtn) runBtn.disabled = !cur;
      };
      // the shapes the chosen model takes: the GM's shape kept, else the nearest it has
      const shapesNow = () => { const r = runIn(f); return sceneShapes(r.provider, r.model); };
      const setShapes = () => {
        if (!f.shape) return;
        const list = shapesNow(), keep = fitShape(f.shape.value, list);
        f.shape.innerHTML = shapeOptionsHtml(list, keep);
        f.shape.value = keep;
      };
      const showPersp = () => el.querySelectorAll(".aiimg-scene-persp").forEach((g) => { g.hidden = f.view?.value !== "perspective"; });
      // theatre of the mind's Size row: the chosen model's tiers (the GM's tier kept where the model has it); maps: hidden
      const setTiers = () => {
        if (!f.tier) return;
        const list = tierChoices(parseModelChoice(f.model?.value), f.tier.value);
        f.tier.innerHTML = tierOptionsHtml(list);
        f.tier.value = list?.find((o) => o.selected)?.id ?? SIZE_AUTO;
        el.querySelector(".aiimg-scene-tier").hidden = modeNow() !== "totm" || !list;
      };
      showPersp();
      setTiers();
      refresh();
      // every input that changes the prompt or the size reprices: the GM's words (as typed), the style, shape, squares, the view
      f.description?.addEventListener("input", refresh);
      f.reference?.addEventListener("change", refresh);
      for (const k of ["shape", "squares", "thinking", "strength", "cx", "cy"]) f[k]?.addEventListener("change", refresh);
      f.squares?.addEventListener("input", refresh);
      el.querySelectorAll('input[name="run"]').forEach((r) => r.addEventListener("change", refresh));
      // the model (and its thinking levels, its shapes) is the GM's per run; untouched, it follows the mode's type
      let modelTouched = false;
      f.model?.addEventListener("change", () => { modelTouched = true; run.setThinking(); setShapes(); setTiers(); refresh(); });
      f.tier?.addEventListener("change", refresh);
      f.style?.addEventListener("change", refresh);
      let mode = modeNow();
      f.view?.addEventListener("change", () => {
        const prev = mode;
        mode = modeNow();
        if (mode !== prev) {
          // the name / shape the GM left at the other mode's default follow the mode; own choices stay
          if (f.name.value.trim() === nameDefault(prev)) f.name.value = nameDefault(mode);
          if (!modelTouched && f.model) {
            const t = typeOf(mode);
            f.model.value = `${t.provider}|${t.model}`;
            if (f.thinking) f.thinking.value = "";
            run.setThinking();
            setShapes();
          }
          const list = shapesNow();
          if (f.shape.value === fitShape(MODE_SHAPE[prev], list)) f.shape.value = fitShape(MODE_SHAPE[mode], list);
          el.querySelector(".aiimg-scene-squares").hidden = mode === "totm";
          el.querySelector(".aiimg-scene-settings").textContent = settingsText(mode);
        }
        // the view's hint is the (?) tooltip after the View label
        const hint = el.querySelector(".aiimg-scene-mode-hint"), ht = L(`AIIMG.SceneMap.ViewHint.${f.view.value}`);
        if (hint) { hint.dataset.tooltip = ht; hint.setAttribute?.("aria-label", ht); }
        showPersp();
        setTiers();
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
      el.querySelector("[data-aiimg-open-type]")?.addEventListener("click", () => import("../config-app.mjs").then((m) => m.ImageConfigApp.open({ typeKey: sceneTypeKey(modeNow()) })));
    }
  }).catch(() => null);
}

/**
 * Create the scene from a saved picture, then its thumbnail and depth. `paintView` = a map's view (sceneData), `view` = show it
 * (Now; a batch result arriving later never moves the GM's view). @returns {Promise<Scene|null>}
 */
export async function createGeneratedScene({ src, name, squares, mode, style = "", paintView = null, jobId = "", view = true, description = "" }) {
  const { w, h } = await pictureSize(src);
  const data = sceneData({ name, src, w, h, squares, mode, style, view: paintView, description });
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

/** The generated picture as a theatre picture of `scene` (+ its depth), the GM told. @returns {Promise<Level|null>} */
async function addGenerated(scene, { src, name, jobId }) {
  const level = await addTheatrePicture(scene, { src, name, job: jobId });
  if (!level) return null;
  ui.notifications.info(F("AIIMG.Theatre.Added", { name: esc(level.name), scene: esc(scene.name) }));
  pictureDepth(scene, level);
  return level;
}

/** "+ Nowy obraz" of a scene's "Teatr" list: the window locked to theatre of the mind, then the run. */
export async function generateTheatre(scene) {
  if (!game.user?.isGM || !scene) return null;
  const a = await ask({ theatre: scene });
  if (!a) return null;
  return runSceneGen(a);
}

/** "Generuj scenę": ask, then run. @returns {Promise<Scene|{mode:"batch", batch:object}|null>} */
export async function generateScene() {
  if (!game.user?.isGM) return null;
  const a = await ask();
  if (!a) return null;
  return runSceneGen(a);
}

/**
 * One run from the window's answers (`a`: mode, view (a map's paint view; none = flat), name, description, shape, squares, style
 * id, provider / model / thinkingLevel, run "fast" | "batch"; sceneUuid = a theatre picture of that scene, reference = its map
 * goes along). Now: the picker, then the scene (or the scene's new level). Batch: sent; the scene is created
 * when the result arrives, saved at the size the window showed (the record keeps the type's limit at sending).
 */
export async function runSceneGen(a) {
  if (!game.user?.isGM) return null;
  const api = game.modules.get(MODULE_ID)?.api;
  if (!a.description) { ui.notifications.warn(L("AIIMG.SceneMap.GenNeedDescription")); return null; }
  const target = a.sceneUuid ? await fromUuid(a.sceneUuid).catch(() => null) : null;
  if (a.sceneUuid && !target) return null;
  const mode = target ? "totm" : normalizeSceneMode(a.mode);
  const reference = target && a.reference && hasPicture(target) ? mapLevelOf(target).background.src : "";
  const refs = reference ? { refs: [reference] } : {};
  // the job's record (and a held Now picture) names the target scene only: the GM's words stay out of records players can read
  const extra = target ? { sceneUuid: target.uuid } : {};
  const title = target ? F("AIIMG.Theatre.NewTitle", { name: target.name }) : L("AIIMG.SceneMap.Generate");
  const paintView = mode === "map" ? normalizeView(a.view ?? {}) : null;
  const style = styleOf(a.style);
  const styleId = style?.id ?? "";
  const batch = a.run === "batch";
  let e;
  try { e = estimateScene({ ...a, mode, view: paintView, style, run: a.run, reference: !!reference }); }
  catch (err) { ui.notifications.error(F("AIIMG.SceneMap.GenFailed", { error: esc(err?.message ?? err) })); return null; }
  if (!e.hasKey && !sceneGenTestHooks.generate && !sceneGenTestHooks.submit) { ui.notifications.warn(F("AIIMG.SceneMap.GenNoKey", { provider: e.providerLabel })); return null; }
  if (batch && !e.canBatch) { ui.notifications.warn(F(batchOffKey(e.noBatchReason, "list"), { model: esc(e.modelLabel), provider: esc(e.providerLabel) })); return null; }
  // the window starts on this style next time
  if ((game.user.flags?.[MODULE_ID]?.[LAST_STYLE_FLAG] ?? "") !== styleId) game.user.update?.({ [`flags.${MODULE_ID}.${LAST_STYLE_FLAG}`]: styleId })?.catch?.(() => {});
  const { description, promptTemplate } = e.prompt;
  const tpl = promptTemplate ? { promptTemplate } : {};
  const { imageSize, ...size } = e.sizeArgs;
  if (batch) {
    const jobId = (globalThis.foundry?.utils?.randomID?.() ?? Math.random().toString(36).slice(2, 18)).replace(/[^A-Za-z0-9]/g, "").slice(0, 16);
    // the saved size as the window showed it: the type's limit at sending (maxEdge) is what the result is saved with
    const payload = { jobId, mode, name: a.name, squares: Number(a.squares) || SQUARES_DEFAULT, styleId, ...(paintView ? { view: paintView } : {}), ...extra,
      maxEdge: e.maxEdge, saved: { width: e.saved.width, height: e.saved.height, pxPerSquare: e.saved.pxPerSquare } };
    const submit = sceneGenTestHooks.submit ?? api.submitImageBatch;
    let rec;
    try {
      rec = await submit({
        typeKey: e.typeKey, apply: SCENE_GEN_APPLY_ID, caller: MODULE_ID, ...modelOf(a), ...(imageSize ? { imageSize } : {}), ...tpl,
        items: [{ id: `${jobId}-0`, description, name: a.name, ...size, ...refs, saveTo: { dir: typeDir(e.typeKey), name: `${slugWith(a.name, "-raw", "scene")}-${jobId}` }, payload }]
      });
    } catch (err) {
      console.error(`${MODULE_ID} | generate scene (batch)`, err);
      ui.notifications.error(F("AIIMG.SceneMap.GenFailed", { error: esc(err?.message ?? err) }));
      return null;
    }
    ui.notifications.info(F("AIIMG.SceneMap.GenBatchSent", { name: esc(a.name) }));
    return { mode: "batch", batch: rec };
  }
  // the picture is on disk when the provider answers; accepting it after a reload does what this run would (applyJob below)
  const jobId = (globalThis.foundry?.utils?.randomID?.() ?? Math.random().toString(36).slice(2, 18)).replace(/[^A-Za-z0-9]/g, "").slice(0, 16);
  const resume = {
    apply: SCENE_GEN_APPLY_ID,
    payload: { jobId, mode, name: a.name, squares: Number(a.squares) || SQUARES_DEFAULT, styleId, ...(paintView ? { view: paintView } : {}), ...extra, maxEdge: e.maxEdge },
    saveTo: { dir: typeDir(e.typeKey), name: `${slugWith(a.name, "-raw", "scene")}-${jobId}` }
  };
  let res;
  try {
    const gen = sceneGenTestHooks.generate ?? api.generateImage;
    res = await gen({
      typeKey: e.typeKey, description, name: a.name, count: 1, pick: true, ...size, ...refs, ...(imageSize ? { imageSize } : {}), ...modelOf(a), ...tpl,
      caller: MODULE_ID, title, resume
    });
  } catch (err) {
    if (!err?.cancelled) { console.error(`${MODULE_ID} | generate scene`, err); ui.notifications.error(F("AIIMG.SceneMap.GenFailed", { error: esc(err?.message ?? err) })); }
    return null;
  }
  if (!res?.path) return null;
  let scene = null;
  try {
    scene = target ? (await addGenerated(target, { src: res.path, name: a.name, jobId })) && target
      : await createGeneratedScene({ src: res.path, name: a.name, squares: a.squares, mode, style: styleId, paintView, jobId, description: String(a.description).slice(0, 2000) });
  }
  catch (err) {
    console.error(`${MODULE_ID} | generate scene: creating the scene`, err);
    ui.notifications.error(F("AIIMG.SceneMap.GenFailed", { error: esc(err?.message ?? err) }));
  }
  if (scene) await res.settle?.();
  else await res.release?.();   // the picture waits in Pracownia: accepting it creates the scene
  return scene;
}

/** The scene a batch job made, or null. */
export const sceneOfJob = (jobId) => (jobId ? game.scenes?.find?.((s) => s.flags?.[MODULE_ID]?.[JOB_FLAG] === jobId) ?? null : null);

/**
 * A batch result (registerBatchApply SCENE_GEN_APPLY_ID, scene-gen-entry.mjs; any GM page the batch machinery picks, also after
 * a reload): the provider's picture (saved untouched by the batch) is saved like a Now result (the type's format), at the limit
 * recorded when it was sent (fix 2026-12-09: the type's limit at arrival decided the size, not the one the window showed; an
 * older record without it: the type's limit now), then the scene is created (not viewed) and the GM told. A job already made
 * (handled twice) is not made again.
 */
export function applySceneGenBatchItem(args = {}) {
  // 2026-12-09: one apply of a job at a time on this page. The "made already?" check (sceneOfJob) and the create are apart by a
  // fetch, an encode and an upload: a second call for the same job meanwhile (the batch check and "Ponów zapis" / a pick on
  // the same page) saw no scene yet and made a second one. It now gets the running call's result.
  const job = String(args?.payload?.jobId ?? "");
  if (!job) return applyJob(args);
  const running = applying.get(job);
  if (running) return running;
  const p = applyJob(args).finally(() => applying.delete(job));
  applying.set(job, p);
  return p;
}
const applying = new Map();   // job id -> the apply running on this page

async function applyJob({ path, payload } = {}) {
  const p = payload ?? {};
  const target = p.sceneUuid ? await fromUuid(p.sceneUuid).catch(() => null) : null;
  if (p.sceneUuid && !target) throw Object.assign(new Error(`Scene ${p.sceneUuid} not found.`), { permanent: true });
  const done = target ? levelOfJob(target, p.jobId) && target : sceneOfJob(p.jobId);
  if (done) return { scene: done };
  const mode = normalizeSceneMode(p.mode);
  const typeKey = sceneTypeKey(mode);
  const res = await fetch((await import("../upscale/upscale-flow.mjs")).fileUrl(path), { cache: "no-store" });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${path}`);
  const name = String(p.name ?? "") || nameDefault(mode);
  const planned = Number(p.maxEdge);
  const optimize = { ...outputOptsFromConfig(getConfig(typeKey)), ...(p.maxEdge != null && Number.isFinite(planned) && planned >= 0 ? { maxEdge: planned } : {}) };
  const blob = await res.blob();
  // a raw emptied after an earlier apply ("Keep the raw model file" off, the scene deleted since): never a scene from a 1x1 picture
  if (!keepRawFiles() && isTombBlob(blob)) throw Object.assign(new Error(`The raw picture ${path} was emptied after use.`), { permanent: true, code: "rawEmptied" });
  const { path: src, stats: saved } = await saveImageBlobEx(blob, { dir: typeDir(typeKey), name: slugWith(name, "-map", "scene"), optimize });
  const scene = target ? (await addGenerated(target, { src, name, jobId: p.jobId })) && target
    : await createGeneratedScene({ src, name, squares: p.squares, mode, style: p.styleId ?? "", paintView: mode === "map" ? p.view ?? null : null, jobId: p.jobId, view: false });
  // the scene's map is saved: the raw the batch saved first is emptied when the GM keeps no raw files (a pick candidate stays)
  if (scene) await dropUsedRaw(path);
  // 2026-12-09: the map's own save (bytes / via) for the batch log row (apply.mjs handlerSaveStats; the raw save's size kept apart)
  const { blob: _b, ...stats } = saved ?? {};
  return { scene, path: src, ...(saved ? { stats } : {}) };
}

/** The batches window's "open" of a job: its scene when made, else the generator window. */
export async function openGenerated(payload) {
  if (payload?.sceneUuid) {
    const target = await fromUuid(payload.sceneUuid).catch(() => null);
    if (!target) return null;
    const level = levelOfJob(target, payload.jobId);
    return level ? target.view({ level: level.id }) : generateTheatre(target);
  }
  const scene = sceneOfJob(payload?.jobId);
  if (scene) return scene.view();
  return generateScene();
}
