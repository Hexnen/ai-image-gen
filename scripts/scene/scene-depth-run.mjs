// 2026-12-09 (owner: "I dodaj nb3 do generowania głębi"): the run window of a scene map's depth, opened by the Scenes tab's
// "Generuj głębię" (scene-buttons.mjs) and api.depth.scene.choose. The GM picks THIS run's engine (browser / Runware / image
// model) and, for the image model, its model, thinking level and Now / Batch with their prices (the shared run-choice rows of
// the sketch and scene windows: run-choice-ui.mjs), its quality (OpenAI) and size tier ("auto" = from the map's size, or a
// fixed one: config-depth.mjs depthSizeChoices, the Depth tab's list). Nothing is saved: the type's Depth tab stays as it is
// (depth-settings.mjs withRunChoice). Now runs through scene-map.mjs sceneDepth (ai-gen's paid question with the estimate);
// Batch is asked with the same question (depth-app.mjs confirmPaid) and sent by scene-map.mjs submitSceneDepthBatch.
// The planning part (sceneDepthEstimate, runChoiceOf) is pure enough for Node (dev/test-depth-nb3.mjs).
// 2026-12-14 (owner): two generations, two tabs: the depth map and the surface normals, each saying what it is, what it is for
// and what it costs, run alone or both (depth/passes.mjs). Normals alone go to the map's active depth map (run.mjs normalsTarget:
// no map = said here, nothing is paid).
import { MODULE_ID } from "../constants.mjs";
import { ENGINES, GEN_PROVIDERS, GEN_IMAGE_SIZE_AUTO } from "../depth-settings.mjs";
import { genDepthConfig, normalsModels, normalsDepthOf } from "../depth/generative.mjs";
import { sceneDepthEstimate, planPasses, drawsNormals, normalsByDefault, passCostText, passBadge, passSummary, normalsTargetText, normalsSource, pictureSize } from "../depth/passes.mjs";
import { getModel } from "../providers/index.mjs";
import { parseModelChoice } from "../model-choice.mjs";
import { sceneModeOf, sceneTypeKey, scenePlaceOf, normalizeScenePlace, SCENE_PLACES, SCENE_PLACE_FLAG } from "./scene-mode.mjs";
import { dialogObject, esc, fmtSafe as F, loc as L } from "../ui-kit/util.mjs";

export { sceneDepthEstimate };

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

/** `size` read at most `max` long (what the run reads: scene-map.mjs MAP_DEPTH_MAX_SIDE). */
export const readSize = ({ width, height }, max) => {
  const k = max > 0 ? Math.min(1, max / Math.max(width, height)) : 1;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
};

/**
 * The window, then the run: Now = scene-buttons.mjs sceneDepthWithProgress (status, Cancel; the paid question inside), Batch =
 * the paid question, then submitSceneDepthBatch / submitSceneNormalsBatch. GM only. The Model / Thinking / Mode rows and their
 * pricing are the shared run-choice rows of the sketch and scene windows (run-choice-ui.mjs); the tabs, Engine, Quality, Size
 * tier and the normals' own model are this window's.
 * @returns {Promise<object|null>} the run's result, {batch: record}, or null (closed, refused or failed: said in a notification)
 */
export async function chooseAndRunSceneDepth(scene, { levelId = "" } = {}) {
  if (!game.user?.isGM || !scene) return null;
  const SM = await import("./scene-map.mjs");
  const [{ getKey }, { depthSizeChoices }, { estimateSettings, fmtUsd }, { confirmPaid }, RC, { normalsTarget }] = await Promise.all([
    import("../settings.mjs"), import("../config-depth.mjs"), import("../ref-convert.mjs"), import("../depth/depth-app.mjs"), import("../run-choice-ui.mjs"), import("../depth/run.mjs")
  ]);
  const map = await SM.sceneMapOf(scene, levelId);
  if (!SM.isMapPicture(map.src)) { ui.notifications.warn(L("AIIMG.SceneMap.NoScenes")); return null; }
  const dims = scene.dimensions ?? {};
  const src = readSize(await pictureSize(map.src, { width: dims.sceneWidth || scene.width || 4096, height: dims.sceneHeight || scene.height || 4096 }), SM.MAP_DEPTH_MAX_SIDE);
  const target = await normalsTarget({ path: map.src }).catch((e) => { console.warn(`${MODULE_ID} | normals target`, e); return { ok: false, why: "noMap" }; });
  const typeDepth = SM.sceneRunDepth(scene, { levelId: map.levelId });
  const place0 = scenePlaceOf(scene);
  let view = SM.viewOf(sceneModeOf(scene, map.levelId), place0);
  const placeHtml = SCENE_PLACES.map((p) => `<option value="${p}"${p === place0 ? " selected" : ""}>${esc(L(`AIIMG.SceneMap.Place.${p || "any"}`))}</option>`).join("");
  const prices = estimateSettings();
  const typeCfg = (() => { try { return genDepthConfig({ ...typeDepth, engine: "generative" }, src); } catch { return null; } })();
  const choice0 = { provider: typeCfg?.provider ?? typeDepth.gen.provider, model: typeCfg?.model ?? typeDepth.gen.model };
  const CLS = "aiimg-sdr";
  const opt = (list) => list.map((o) => `<option value="${esc(o.id)}"${o.selected ? " selected" : ""}>${esc(o.label)}</option>`).join("");
  const engineHtml = ENGINES.map((id) => `<option value="${id}"${id === typeDepth.engine ? " selected" : ""}>${esc(L(`AIIMG.Depth.Engine.${id}`))}</option>`).join("");
  const think0 = RC.thinkingFor(choice0, typeDepth.gen.thinkingLevel);
  const typeLabel = L(sceneModeOf(scene, map.levelId) === "totm" ? "AIIMG.Upscale.TypeLabelTotm" : "AIIMG.Upscale.TypeLabel");
  // the normals' own model (used when they are not drawn in the depth's run)
  const n0 = normalsDepthOf(typeDepth).gen;
  const nModelHtml = opt(normalsModels().map((m) => ({ id: `${m.provider}|${m.id}`, label: m.label, selected: m.id === n0.model })));
  const tabHtml = (id, key, icon, on) => `<button type="button" class="aiimg-tab" role="tab" data-pass-tab="${id}" aria-selected="${on}"><i class="${icon}" inert></i> ${esc(L(`AIIMG.Pass.${key}.Tab`))} <span class="aiimg-pass-badge" data-pass-badge="${id}"></span></button>`;
  const headHtml = (id, key, name, on) => `
      <p class="aiimg-pass-what">${esc(L(`AIIMG.Pass.${key}.What`))}</p>
      <p class="aiimg-pass-use">${esc(L(`AIIMG.Pass.${key}.Use`))}</p>
      <label class="aiimg-pass-on"><input type="checkbox" name="${name}"${on ? " checked" : ""}> ${esc(L(`AIIMG.Pass.${key}.On`))}</label>
      <p class="aiimg-pass-cost" data-pass-cost="${id}"></p>`;
  const content = `
    <p class="hint">${esc(F("AIIMG.SceneDepthRun.Intro", { w: src.width, h: src.height }))}</p>
    <div class="aiimg-tabs" role="tablist">${tabHtml("depth", "Depth", "fa-solid fa-mountain", true)}${tabHtml("normals", "Normals", "fa-solid fa-compass", false)}</div>
    <section class="aiimg-pass" role="tabpanel" data-pass-panel="depth">${headHtml("depth", "Depth", "doDepth", true)}
      <div class="aiimg-pass-opts ${CLS}-depth">
        <div class="form-group"><label>${esc(L("AIIMG.SceneDepthRun.Engine"))}</label><div class="form-fields"><select name="engine">${engineHtml}</select></div></div>
        <div class="${CLS}-gen">
          <div class="form-group"><label>${esc(L("AIIMG.SceneMap.PlaceLabel"))}</label><div class="form-fields"><select name="place">${placeHtml}</select></div></div>
          <div class="form-group"><label>${esc(L("AIIMG.Config.Model"))}</label><div class="form-fields"><select name="model">${RC.modelOptionsHtml(choice0)}</select></div></div>
          <div class="form-group ${CLS}-quality"><label>${esc(L("AIIMG.Depth.GenQuality"))}</label><div class="form-fields"><select name="quality"></select></div></div>
          <div class="form-group ${CLS}-size"><label>${esc(L("AIIMG.Depth.GenSize"))}</label><div class="form-fields"><select name="size"></select></div><p class="hint">${esc(L("AIIMG.Depth.GenSizeHint"))}</p></div>
          <div class="form-group ${CLS}-think"${think0.length ? "" : " hidden"}><label>${esc(L("AIIMG.Config.Thinking"))}</label><div class="form-fields"><select name="thinking">${RC.thinkingHtml(think0)}</select></div></div>
          <label class="aiimg-pass-on"><input type="checkbox" name="align"${typeDepth.gen.align ? " checked" : ""}> ${esc(L("AIIMG.Pass.Depth.Align"))}</label>
        </div>
      </div>
    </section>
    <section class="aiimg-pass" role="tabpanel" data-pass-panel="normals" hidden>${headHtml("normals", "Normals", "doNormals", normalsByDefault(typeDepth, src))}
      <p class="aiimg-pass-target"></p>
      <div class="aiimg-pass-opts ${CLS}-normals">
        <p class="hint ${CLS}-same">${esc(L("AIIMG.Pass.Normals.Same"))}</p>
        <div class="${CLS}-nset">
          <div class="form-group"><label>${esc(L("AIIMG.Config.Model"))}</label><div class="form-fields"><select name="nmodel">${nModelHtml}</select></div></div>
          <div class="form-group"><label>${esc(L("AIIMG.Depth.GenSize"))}</label><div class="form-fields"><select name="nsize"></select></div></div>
          <div class="form-group"><label>${esc(L("AIIMG.Config.Thinking"))}</label><div class="form-fields"><select name="nthinking"></select></div></div>
        </div>
      </div>
    </section>
    <div class="form-group ${CLS}-when"><label>${esc(L("AIIMG.GenUi.When"))}</label><div class="form-fields ${CLS}-run">${RC.runRadiosHtml()}</div><p class="hint ${CLS}-runhint"></p></div>
    <p class="aiimg-pass-total" role="status"></p>
    <p class="aiimg-warn ${CLS}-block" hidden></p>
    <p class="hint"><a data-aiimg-open-type><i class="fa-solid fa-sliders" inert></i> ${esc(F("AIIMG.SceneMap.Settings", { type: typeLabel }))}</a></p>`;
  const values = (f) => ({ engine: f.engine?.value, model: f.model?.value, quality: f.quality?.value, size: f.size?.value, thinking: f.thinking?.value, run: f.run?.value });
  const normalsGenOf = (f) => ({ model: parseModelChoice(f.nmodel?.value).model, imageSize: f.nsize?.value, thinkingLevel: f.nthinking?.value });
  const choiceOf = (f) => ({ ...runChoiceOf(values(f)), place: normalizeScenePlace(f.place?.value), depthOn: !!f.doDepth?.checked, normalsOn: !!f.doNormals?.checked, normalsGen: normalsGenOf(f), align: !!f.align?.checked });
  const depthOf = (c) => SM.sceneRunDepth(scene, { engine: c.engine, gen: c.gen, levelId: map.levelId });
  const planOf = (c, mode) => planPasses({ depth: depthOf(c), src, mode, view: SM.viewOf(sceneModeOf(scene, map.levelId), c.place), depthOn: c.depthOn, normalsOn: c.normalsOn, normalsGen: c.normalsGen, normalsSrc: normalsSource(src, target, c.depthOn), prices });
  const { DialogV2 } = foundry.applications.api;
  // Cancel / X = nothing runs: the Cancel button answers its action "cancel" (DialogV2 fallback), so only the Run object counts
  const picked = dialogObject(await DialogV2.wait({
    window: { title: F("AIIMG.SceneMap.DepthTitle", { name: scene.name }), icon: "fa-solid fa-mountain" }, position: { width: 500 }, content, rejectClose: false,
    classes: ["aiimg-passes"],
    buttons: [
      { action: "run", label: L("AIIMG.Pass.Run"), icon: "fa-solid fa-play", default: true, callback: (ev, b) => choiceOf(b.form.elements) },
      { action: "cancel", label: L("AIIMG.SceneMap.Cancel"), icon: "fa-solid fa-xmark" }
    ],
    render: (ev, dlg) => {
      const el = dlg.element;
      const f = (el.matches?.("form") ? el : el.querySelector("form"))?.elements ?? {};
      const q = (sel) => el.querySelector(sel);
      const show = (sel, on) => { const n = q(sel); if (n) n.hidden = !on; };
      const runBtn = q('button[data-action="run"]');
      // the normals tick follows the depth model until the GM sets it
      let ownNormals = false;
      // the shared rows' price contract, over every ticked call: {cost, canBatch, noBatchReason, modelLabel, providerLabel}
      const rows = RC.wireRunChoice({
        el, f, cls: CLS, typeThink: () => typeDepth.gen.thinkingLevel,
        estimate: (pick, mode) => {
          try {
            const p = planOf(choiceOf(f), mode === "batch" ? "batch" : "now");
            if (!p.depth && !p.normals) return null;
            const b = p.blocker ?? p.asks[0] ?? {};
            return { cost: p.usd, canBatch: p.canBatch, noBatchReason: p.blocker?.noBatchReason ?? "provider", modelLabel: b.modelLabel ?? "", providerLabel: b.providerLabel ?? b.provider ?? "" };
          } catch (e) { console.warn(`${MODULE_ID} | scene depth estimate`, e); return null; }
        }
      });
      // this window's own fields of the model (quality for OpenAI, size tier for Gemini), the GM's pick kept where the new model has it
      const tiers = (provider, model, current, gen) => {
        let tier = "";
        try { tier = genDepthConfig({ ...typeDepth, engine: "generative", gen: { ...gen, provider, model, imageSize: GEN_IMAGE_SIZE_AUTO } }, src).imageSize; } catch { /* no tier */ }
        const sizes = depthSizeChoices(provider, model, current, tier) ?? [];
        if (sizes.length && !sizes.some((x) => x.selected)) sizes[0].selected = true;
        return sizes;
      };
      const fill = () => {
        const { provider, model } = parseModelChoice(f.model?.value);
        const g = typeDepth.gen;
        const m = getModel(provider, model);
        const qs = provider === "openai" ? (m?.qualities ?? []).filter((x) => x !== "auto") : [];
        const qCur = f.quality?.value || g.quality;
        f.quality.innerHTML = opt(qs.map((id) => ({ id, label: game.i18n.has(`AIIMG.Quality.${id}`) ? L(`AIIMG.Quality.${id}`) : id, selected: id === (qs.includes(qCur) ? qCur : m?.defaultQuality) })));
        show(`.${CLS}-quality`, qs.length > 0);
        const sizes = tiers(provider, model, f.size?.value || g.imageSize, g);
        f.size.innerHTML = opt(sizes);
        show(`.${CLS}-size`, sizes.length > 0);
        rows.setThinking();
        const nm = parseModelChoice(f.nmodel?.value);
        f.nsize.innerHTML = opt(tiers(nm.provider, nm.model, f.nsize?.value || n0.imageSize, n0));
        f.nthinking.innerHTML = RC.thinkingHtml(RC.thinkingFor(nm, f.nthinking?.value || n0.thinkingLevel));
      };
      const refresh = () => {
        view = SM.viewOf(sceneModeOf(scene, map.levelId), f.place?.value);
        if (!ownNormals) f.doNormals.checked = normalsByDefault(depthOf(runChoiceOf(values(f))), src);
        const c = choiceOf(f);
        const gen = c.engine === "generative";
        show(`.${CLS}-depth`, c.depthOn);
        show(`.${CLS}-gen`, gen);
        const together = c.depthOn && drawsNormals(depthOf(c), src);
        show(`.${CLS}-normals`, c.normalsOn);
        show(`.${CLS}-same`, together);
        show(`.${CLS}-nset`, !together);
        const imageCall = (c.depthOn && gen) || c.normalsOn;
        show(`.${CLS}-when`, imageCall);
        if (imageCall) rows.refresh();
        const plan = planOf(c, imageCall && f.run?.value === "batch" ? "batch" : "now");
        for (const k of ["depth", "normals"]) {
          q(`[data-pass-cost="${k}"]`).textContent = passCostText(plan[k], fmtUsd);
          const badge = q(`[data-pass-badge="${k}"]`);
          badge.textContent = passBadge(plan[k], fmtUsd);
          badge.hidden = !plan[k];
        }
        const to = normalsTargetText(target, { depthOn: c.depthOn });
        q(".aiimg-pass-target").textContent = c.normalsOn || !c.depthOn ? to.text : "";
        q(".aiimg-pass-total").textContent = passSummary(plan, fmtUsd);
        // why Run is off: nothing ticked, no key, or normals alone with no map to take them
        const need = plan.asks.map((e) => e.provider).find((p) => p && !getKey(p));
        const noTarget = c.normalsOn && !c.depthOn && to.blocked;
        const block = q(`.${CLS}-block`);
        block.innerHTML = need ? F("AIIMG.SceneMap.GenNoKey", { provider: esc(need === "gemini" ? "Gemini" : need) }) : noTarget ? esc(to.text) : "";
        block.hidden = !block.textContent;
        if (runBtn) runBtn.disabled = !!need || noTarget || (!c.depthOn && !c.normalsOn);
      };
      const safe = () => { try { refresh(); } catch (e) { console.warn(`${MODULE_ID} | scene depth estimate`, e); } };
      fill();
      safe();
      el.querySelectorAll("[data-pass-tab]").forEach((b) => b.addEventListener("click", () => {
        el.querySelectorAll("[data-pass-tab]").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
        el.querySelectorAll("[data-pass-panel]").forEach((x) => { x.hidden = x.dataset.passPanel !== b.dataset.passTab; });
      }));
      f.engine?.addEventListener("change", safe);
      f.model?.addEventListener("change", () => { fill(); safe(); });
      f.nmodel?.addEventListener("change", () => { fill(); safe(); });
      f.doDepth?.addEventListener("change", safe);
      f.doNormals?.addEventListener("change", () => { ownNormals = true; safe(); });
      for (const k of ["place", "quality", "size", "thinking", "nsize", "nthinking"]) f[k]?.addEventListener("change", safe);
      el.querySelectorAll('input[name="run"]').forEach((r) => r.addEventListener("change", safe));
      el.querySelector("[data-aiimg-open-type]")?.addEventListener("click", () => import("../config-app.mjs").then((m) => m.ImageConfigApp.open({ typeKey: sceneTypeKey(scene, map.levelId), tab: "depth" })));
    }
  }).catch(() => null));
  if (!picked || (!picked.depthOn && !picked.normalsOn)) return null;
  // kept on the scene: the run below (and every later one) reads it from there
  view = SM.viewOf(sceneModeOf(scene, map.levelId), picked.place);
  if (picked.depthOn && picked.engine === "generative" && picked.place !== place0) await scene.setFlag(MODULE_ID, SCENE_PLACE_FLAG, picked.place);
  const plan = planOf(picked, picked.mode);
  // the depth run draws the normals too only when they are "together"; otherwise they are a run of their own, after it
  const gen = picked.engine === "generative" ? { ...(picked.gen ?? {}), normals: plan.together, align: picked.align } : null;
  const ownRun = picked.normalsOn && !plan.together;
  const { sceneDepthWithProgress } = await import("./scene-buttons.mjs");
  const depthNow = () => sceneDepthWithProgress(scene, { levelId: map.levelId, engine: picked.engine, gen });
  if (picked.mode === "batch" && plan.canBatch) {
    const imageDepth = picked.depthOn && picked.engine === "generative";
    try {
      // every call that goes as a batch is asked before anything is sent; a free / Runware depth runs now with its own question
      for (const est of imageDepth ? plan.asks : [plan.normals]) if ((await confirmPaid(est)) !== true) return null;
      const run = Date.now().toString(36);
      let rec = null, depthPath = "";
      if (imageDepth) rec = await SM.submitSceneDepthBatch({ scene, levelId: map.levelId, gen, run });
      else if (picked.depthOn) {
        const r = await depthNow();
        if (!r) return null;
        depthPath = r.depthPath;
      } else depthPath = target.depthPath;
      // with a depth batch of a model that draws no normals: paired with it by the run's name
      if (ownRun) rec = await SM.submitSceneNormalsBatch({ scene, levelId: map.levelId, gen: picked.normalsGen, depthPath, run: imageDepth ? run : "", maxSide: picked.depthOn ? 0 : Math.max(...target.size) });
      ui.notifications.info(F(imageDepth ? "AIIMG.SceneMap.DepthBatchSent" : "AIIMG.SceneMap.NormalsBatchSent", { name: esc(scene.name) }));
      return { batch: rec };
    } catch (e) {
      console.error(`${MODULE_ID} | scene depth batch`, e);
      ui.notifications.error(F("AIIMG.SceneMap.DepthFailed", { error: esc(e?.message ?? e) }));
      return null;
    }
  }
  let result = null;
  if (picked.depthOn) {
    result = await depthNow();
    if (!result) return null;
  }
  if (ownRun) {
    const n = await sceneDepthWithProgress(scene, { levelId: map.levelId, normalsOnly: true, gen: picked.normalsGen });
    if (!picked.depthOn) return n;
  }
  return result;
}
