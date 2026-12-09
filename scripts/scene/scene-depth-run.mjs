// 2026-12-09 (owner: "I dodaj nb3 do generowania głębi"): the run window of a scene map's depth, opened by the Scenes tab's
// "Generuj głębię" (scene-buttons.mjs) and api.depth.scene.choose. The GM picks THIS run's engine (browser / Runware / image
// model) and, for the image model, its model, thinking level and Now / Batch with their prices (the shared run-choice rows of
// the sketch and scene windows: run-choice-ui.mjs), its quality (OpenAI) and size tier ("auto" = from the map's size, or a
// fixed one: config-depth.mjs depthSizeChoices, the Depth tab's list). Nothing is saved: the type's Depth tab stays as it is
// (depth-settings.mjs withRunChoice). Now runs through scene-map.mjs sceneDepth (ai-gen's paid question with the estimate);
// Batch is asked with the same question (depth-app.mjs confirmPaid) and sent by scene-map.mjs submitSceneDepthBatch.
// The planning part (sceneDepthEstimate, runChoiceOf) is pure enough for Node (dev/test-depth-nb3.mjs).
import { MODULE_ID } from "../constants.mjs";
import { ENGINES, GEN_PROVIDERS, GEN_IMAGE_SIZE_AUTO } from "../depth-settings.mjs";
import { genDepthConfig, genEstimate, genCalls, genCallsEstimate, genStyleUsed, perceptionOf, isRunwareDepth, runwareDepthEstimate } from "../depth/generative.mjs";
import { estimateInfo } from "../generate-flow.mjs";
import { supportsBatchFor, noBatchReason, getModel } from "../providers/index.mjs";
import { parseModelChoice } from "../model-choice.mjs";
import { sceneModeOf, sceneTypeKey } from "./scene-mode.mjs";
import { dialogObject, esc, fmtSafe as F, loc as L } from "../ui-kit/util.mjs";

/** The size a style example is costed at before it is read (as the Depth tab does: a square 1024). */
const STYLE_SAMPLE = Object.freeze({ width: 1024, height: 1024 });

/**
 * The price of one depth run of `depth` (normalised, the run's choice applied) for a source of `src` size, Now or Batch:
 * the request the engine sends (generative.mjs genDepthConfig / genPrompt: model, quality, Gemini tier and thinking, the
 * prompt's length), priced by estimateInfo (learned median or table). Browser = free; Runware = its documented price.
 * @returns {object} genEstimate's object + {paid, mode, limit, canBatch, noBatchReason} (browser: {paid:false, usd:0})
 */
export function sceneDepthEstimate(depth, src, mode = "now", { estimate = estimateInfo, prices, view = "" } = {}) {
  if (depth?.engine === "browser") return { paid: false, usd: 0, mode: "now", canBatch: false };
  if (isRunwareDepth(depth)) return { ...runwareDepthEstimate(depth, src), paid: true, mode: "now", canBatch: false, noBatchReason: "provider" };
  const cfg = genDepthConfig(depth, src);
  const style = genStyleUsed(depth, cfg) ? STYLE_SAMPLE : null;
  const batch = mode === "batch";
  // v7: every call of the map (NB3: the depth and the normals), each with its own prompt's length
  const info = genCallsEstimate(estimate, cfg, genCalls(depth, cfg, { style: !!style, view }), batch ? "batch" : "sync");
  const est = genEstimate(cfg, src, info.display, prices, style);
  const perc = perceptionOf(depth, cfg);
  return {
    ...est, paid: true, mode: batch ? "batch" : "now", limit: info.limit, source: info.source, samples: info.n,
    ...(perc.metric ? { metric: true } : {}), ...(perc.normals ? { normals: true, calls: info.calls } : {}),
    ...(batch && est.tokensUSD != null ? { tokensUSD: est.tokensUSD / 2 } : {}),
    canBatch: supportsBatchFor(cfg.provider, cfg.model), noBatchReason: noBatchReason(cfg.provider, cfg.model)
  };
}

/**
 * The window's fields -> this run's choice: {engine, gen, mode}. `gen` only for the image model (provider, model, and the
 * fields that model reads: quality for OpenAI, size tier and thinking for Gemini); mode "batch" only for the image model.
 * @param {{engine?:string, model?:string, quality?:string, size?:string, thinking?:string, run?:string}} f  plain values
 */
export function runChoiceOf(f = {}) {
  const engine = ENGINES.includes(f.engine) ? f.engine : "";
  if (engine !== "generative") return { engine, gen: null, mode: "now" };
  const pick = parseModelChoice(f.model);
  const gen = GEN_PROVIDERS.includes(pick.provider) ? { provider: pick.provider, model: pick.model } : {};
  if (gen.provider === "openai" && f.quality) gen.quality = f.quality;
  if (gen.provider === "gemini") {
    if (f.size) gen.imageSize = f.size;
    if (f.thinking) gen.thinkingLevel = f.thinking;
  }
  return { engine, gen: Object.keys(gen).length ? gen : null, mode: f.run === "batch" ? "batch" : "now" };
}

/** Picture size of a Data path / URL (an <img> reads only what it needs), else the scene's own size. */
async function pictureSize(src, scene) {
  try {
    const img = new Image();
    img.src = /^(https?:|data:|blob:)/.test(src) ? src : foundry.utils.getRoute(src);
    await img.decode();
    if (img.naturalWidth > 0 && img.naturalHeight > 0) return { width: img.naturalWidth, height: img.naturalHeight };
  } catch { /* fall back to the scene */ }
  const d = scene?.dimensions ?? {};
  return { width: d.sceneWidth || scene?.width || 4096, height: d.sceneHeight || scene?.height || 4096 };
}

/** `size` read at most `max` long (what the run reads: scene-map.mjs MAP_DEPTH_MAX_SIDE). */
export const readSize = ({ width, height }, max) => {
  const k = max > 0 ? Math.min(1, max / Math.max(width, height)) : 1;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
};

/**
 * The window, then the run: Now = scene-buttons.mjs sceneDepthWithProgress (status, Cancel; the paid question inside), Batch =
 * the paid question, then submitSceneDepthBatch. GM only. The Model / Thinking / Mode rows and their pricing are the shared
 * run-choice rows of the sketch and scene windows (run-choice-ui.mjs); Engine, Quality and Size tier are this window's own.
 * @returns {Promise<object|null>} the run's result, {batch: record}, or null (closed, refused or failed: said in a notification)
 */
export async function chooseAndRunSceneDepth(scene, { levelId = "" } = {}) {
  if (!game.user?.isGM || !scene) return null;
  const SM = await import("./scene-map.mjs");
  const [{ getKey }, { depthSizeChoices }, { estimateSettings, fmtUsd }, { confirmPaid }, RC] = await Promise.all([
    import("../settings.mjs"), import("../config-depth.mjs"), import("../ref-convert.mjs"), import("../depth/depth-app.mjs"), import("../run-choice-ui.mjs")
  ]);
  const map = await SM.sceneMapOf(scene, levelId);
  if (!SM.isMapPicture(map.src)) { ui.notifications.warn(L("AIIMG.SceneMap.NoScenes")); return null; }
  const src = readSize(await pictureSize(map.src, scene), SM.MAP_DEPTH_MAX_SIDE);
  const typeDepth = SM.sceneRunDepth(scene);
  const view = SM.viewOf(sceneModeOf(scene));
  const prices = estimateSettings();
  const typeCfg = (() => { try { return genDepthConfig({ ...typeDepth, engine: "generative" }, src); } catch { return null; } })();
  const choice0 = { provider: typeCfg?.provider ?? typeDepth.gen.provider, model: typeCfg?.model ?? typeDepth.gen.model };
  const CLS = "aiimg-sdr";
  const opt = (list) => list.map((o) => `<option value="${esc(o.id)}"${o.selected ? " selected" : ""}>${esc(o.label)}</option>`).join("");
  const engineHtml = ENGINES.map((id) => `<option value="${id}"${id === typeDepth.engine ? " selected" : ""}>${esc(L(`AIIMG.Depth.Engine.${id}`))}</option>`).join("");
  const think0 = RC.thinkingFor(choice0, typeDepth.gen.thinkingLevel);
  const typeLabel = L(sceneModeOf(scene) === "totm" ? "AIIMG.Upscale.TypeLabelTotm" : "AIIMG.Upscale.TypeLabel");
  const content = `
    <p class="hint">${esc(F("AIIMG.SceneDepthRun.Intro", { w: src.width, h: src.height }))}</p>
    <div class="form-group"><label>${esc(L("AIIMG.SceneDepthRun.Engine"))}</label><div class="form-fields"><select name="engine">${engineHtml}</select></div></div>
    <div class="${CLS}-gen">
      <div class="form-group"><label>${esc(L("AIIMG.Config.Model"))}</label><div class="form-fields"><select name="model">${RC.modelOptionsHtml(choice0)}</select></div></div>
      <div class="form-group ${CLS}-quality"><label>${esc(L("AIIMG.Depth.GenQuality"))}</label><div class="form-fields"><select name="quality"></select></div></div>
      <div class="form-group ${CLS}-size"><label>${esc(L("AIIMG.Depth.GenSize"))}</label><div class="form-fields"><select name="size"></select></div><p class="hint">${esc(L("AIIMG.Depth.GenSizeHint"))}</p></div>
      <div class="form-group ${CLS}-think"${think0.length ? "" : " hidden"}><label>${esc(L("AIIMG.Config.Thinking"))}</label><div class="form-fields"><select name="thinking">${RC.thinkingHtml(think0)}</select></div></div>
      <div class="form-group"><label>${esc(L("AIIMG.GenUi.When"))}</label><div class="form-fields ${CLS}-run">${RC.runRadiosHtml()}</div><p class="hint ${CLS}-runhint"></p></div>
    </div>
    <p class="hint ${CLS}-price"></p>
    <p class="hint ${CLS}-block"></p>
    <p class="hint"><a data-aiimg-open-type><i class="fa-solid fa-sliders" inert></i> ${esc(F("AIIMG.SceneMap.Settings", { type: typeLabel }))}</a></p>`;
  const values = (f) => ({ engine: f.engine?.value, model: f.model?.value, quality: f.quality?.value, size: f.size?.value, thinking: f.thinking?.value, run: f.run?.value });
  const depthOf = (c) => SM.sceneRunDepth(scene, { engine: c.engine, gen: c.gen });
  // the shared rows' price contract: {cost, canBatch, noBatchReason, modelLabel, providerLabel}
  const priced = (e) => (e ? { ...e, cost: e.usd ?? 0, providerLabel: e.providerLabel ?? e.provider } : null);
  const { DialogV2 } = foundry.applications.api;
  // Cancel / X = nothing runs: the Cancel button answers its action "cancel" (DialogV2 fallback), so only the Run object counts
  const picked = dialogObject(await DialogV2.wait({
    window: { title: F("AIIMG.SceneMap.DepthTitle", { name: scene.name }), icon: "fa-solid fa-mountain" }, position: { width: 500 }, content, rejectClose: false,
    buttons: [
      { action: "run", label: L("AIIMG.SceneDepthRun.Run"), icon: "fa-solid fa-mountain", default: true, callback: (ev, b) => runChoiceOf(values(b.form.elements)) },
      { action: "cancel", label: L("AIIMG.SceneMap.Cancel"), icon: "fa-solid fa-xmark" }
    ],
    render: (ev, dlg) => {
      const el = dlg.element;
      const f = (el.matches?.("form") ? el : el.querySelector("form"))?.elements ?? {};
      const show = (sel, on) => { const n = el.querySelector(sel); if (n) n.hidden = !on; };
      const runBtn = el.querySelector('button[data-action="run"]');
      // the image model's run: the window's choice with the shared rows' pick (model, thinking) and mode
      const choiceFor = (mode) => runChoiceOf({ ...values(f), engine: "generative", run: mode === "batch" ? "batch" : "fast" });
      const rows = RC.wireRunChoice({
        el, f, cls: CLS, typeThink: () => typeDepth.gen.thinkingLevel,
        estimate: (pick, mode) => { try { return priced(sceneDepthEstimate(depthOf(choiceFor(mode)), src, mode === "batch" ? "batch" : "now", { prices, view })); } catch (e) { console.warn(`${MODULE_ID} | scene depth estimate`, e); return null; } }
      });
      // this window's own fields of the model (quality for OpenAI, size tier for Gemini), the GM's pick kept where the new model has it
      const fill = () => {
        const { provider, model } = parseModelChoice(f.model?.value);
        const g = typeDepth.gen;
        const m = getModel(provider, model);
        const q = provider === "openai" ? (m?.qualities ?? []).filter((x) => x !== "auto") : [];
        const qCur = f.quality?.value || g.quality;
        f.quality.innerHTML = opt(q.map((id) => ({ id, label: game.i18n.has(`AIIMG.Quality.${id}`) ? L(`AIIMG.Quality.${id}`) : id, selected: id === (q.includes(qCur) ? qCur : m?.defaultQuality) })));
        show(`.${CLS}-quality`, q.length > 0);
        let tier = "";
        try { tier = genDepthConfig({ ...typeDepth, engine: "generative", gen: { ...g, provider, model, imageSize: GEN_IMAGE_SIZE_AUTO } }, src).imageSize; } catch { /* no tier */ }
        const sizes = depthSizeChoices(provider, model, f.size?.value || g.imageSize, tier) ?? [];
        if (sizes.length && !sizes.some((x) => x.selected)) sizes[0].selected = true;
        f.size.innerHTML = opt(sizes);
        show(`.${CLS}-size`, sizes.length > 0);
        rows.setThinking();
      };
      const refresh = () => {
        const c = runChoiceOf(values(f));
        const gen = c.engine === "generative";
        show(`.${CLS}-gen`, gen);
        // the image model: the shared rows price Now / Batch; browser / Runware: this window prices its one mode
        const cur = gen ? rows.refresh().cur : priced(sceneDepthEstimate(depthOf(c), src, "now", { prices, view }));
        el.querySelector(`.${CLS}-price`).innerHTML = !cur?.paid ? esc(L("AIIMG.SceneDepthRun.Free"))
          : esc(F("AIIMG.SceneDepthRun.Price", { model: cur.modelLabel ?? "", w: cur.size?.width ?? "", h: cur.size?.height ?? "", usd: fmtUsd(cur.usd ?? 0) })
            + (cur.provider === "gemini" ? ` · ${F("AIIMG.Depth.GenTierLine", { tier: cur.imageSize })}` : "")
          + (cur.normals ? ` · ${L("AIIMG.Depth.GenNormalsLine")}` : ""));
        const prov = gen ? parseModelChoice(f.model?.value).provider : c.engine;
        const noKey = !!cur?.paid && !!prov && !getKey(prov);
        el.querySelector(`.${CLS}-block`).innerHTML = noKey ? F("AIIMG.SceneMap.GenNoKey", { provider: esc(cur.providerLabel ?? prov) }) : "";
        if (runBtn) runBtn.disabled = noKey || (gen && !cur);
      };
      const safe = () => { try { refresh(); } catch (e) { console.warn(`${MODULE_ID} | scene depth estimate`, e); } };
      fill();
      safe();
      f.engine?.addEventListener("change", safe);
      f.model?.addEventListener("change", () => { fill(); safe(); });
      for (const k of ["quality", "size", "thinking"]) f[k]?.addEventListener("change", safe);
      el.querySelectorAll('input[name="run"]').forEach((r) => r.addEventListener("change", safe));
      el.querySelector("[data-aiimg-open-type]")?.addEventListener("click", () => import("../config-app.mjs").then((m) => m.ImageConfigApp.open({ typeKey: sceneTypeKey(scene), tab: "depth" })));
    }
  }).catch(() => null));
  if (!picked) return null;
  if (picked.mode === "batch") {
    try {
      const est = sceneDepthEstimate(depthOf(picked), src, "batch", { prices, view });
      if ((await confirmPaid(est)) !== true) return null;
      const rec = await SM.submitSceneDepthBatch({ scene, levelId: map.levelId, gen: picked.gen });
      ui.notifications.info(F("AIIMG.SceneMap.DepthBatchSent", { name: esc(scene.name) }));
      return { batch: rec };
    } catch (e) {
      console.error(`${MODULE_ID} | scene depth batch`, e);
      ui.notifications.error(F("AIIMG.SceneMap.DepthFailed", { error: esc(e?.message ?? e) }));
      return null;
    }
  }
  const { sceneDepthWithProgress } = await import("./scene-buttons.mjs");
  return sceneDepthWithProgress(scene, { levelId: map.levelId, engine: picked.engine, gen: picked.gen });
}
