// 2026-12-08 "Mapa ze szkicu": the GM's window (Scenes tab footer button "Ze szkicu", api.sketch.open). Works on the VIEWED
// scene (the sketch is drawn on the canvas, like AI Tile). Shows what is sent (the schematic), the counts, the price; the
// GM writes a description and paints. A painted scene offers "Restore sketch". The flow: sketch-flow.mjs.
import { MODULE_ID } from "../constants.mjs";
import { esc, fmtSafe as F, loc as L } from "../ui-kit/util.mjs";
import { fmtUsd } from "../ref-convert.mjs";
import { layoutCounts, layoutEmpty, normalizeView, PAINT_MODES, STRENGTH_RANGE, VIEW_FLAG } from "./sketch-layout.mjs";
import { SKETCH_TYPE_KEY, PAINT_GRID } from "./sketch-render.mjs";
import { PLACEHOLDER_MODES, RUN_MODES, estimateSketch, paintDescription, paintFromSketch, renderSchematic, restoreSketch, sketchRefs, sketchState, savedStyles, styleFor } from "./sketch-flow.mjs";
import { getKey } from "../settings.mjs";
import { getConfig } from "../config-store.mjs";
import { modelGroups, parseModelChoice, batchOffKey, thinkingOptions } from "../model-choice.mjs";
import { STYLE_FLAG, sceneStyleId, styleList } from "./sketch-styles.mjs";
import { openStyleEditor, styleOptionsHtml } from "./sketch-styles-app.mjs";

/** Px per square below which the GM is pointed at Upscale. */
const SHARP_PX = 100;

const errText = (e) => {
  const k = e?.code ? `AIIMG.Sketch.Err.${e.code}` : "";
  return k && game.i18n.has(k) ? L(k) : F("AIIMG.Sketch.Failed", { error: esc(e?.message ?? e) });
};

/** Open the window for `scene` (default: the viewed one). @returns {Promise<object|null>} the paint result, or null */
export async function openSketch({ scene = globalThis.canvas?.scene } = {}) {
  if (!game.user?.isGM) return null;
  if (!scene) { ui.notifications.warn(L("AIIMG.Sketch.Err.noScene")); return null; }
  const { DialogV2 } = foundry.applications.api;
  const first = await renderSchematic(scene).catch((e) => { console.error(`${MODULE_ID} | sketch schematic`, e); return null; });
  if (!first) { ui.notifications.error(F("AIIMG.Sketch.Failed", { error: "schematic" })); return null; }
  const counts = layoutCounts(first.layout);
  // the price prices the long sketch prompt too (its text input): the description as it would go NOW, from the window's own
  // inputs (the GM's words, the art style, the paint view; preparePaint builds the same), per run mode and model (the window's
  // choice: the type's model by default, any model the module lists; Now or the provider's Batch API). Without the window's
  // inputs (the first price, before render): the scene's own style and view. (fix 2026-12-10: the price was built once from the
  // style the scene had when the window opened; picking Comic kept showing the old price)
  const descNow = (f) => {
    if (!f) return paintDescription(first.layout, "", styleFor(scene));
    const layout = { ...first.layout, view: normalizeView({ ...first.layout.view, ...viewIn(f) }) };
    return paintDescription(layout, String(f.description?.value ?? "").trim(), styleFor(scene, f.style?.value ?? sceneStyleId(scene)));
  };
  const estOf = (c = {}, f = null) => { try { return estimateSketch(scene, { description: descNow(f), ...c }); } catch (e) { console.warn(`${MODULE_ID} | sketch estimate`, e); return null; } };
  const est = estOf();
  const choice0 = { provider: est?.provider ?? getConfig(SKETCH_TYPE_KEY).provider, model: est?.model ?? getConfig(SKETCH_TYPE_KEY).model };
  const priceLine = (e) => (e ? F("AIIMG.SceneMap.GenPrice", { provider: esc(e.providerLabel), model: esc(e.modelLabel), w: e.width, h: e.height, price: fmtUsd(e.perImage) }) : "");
  const modelOpts = modelGroups(choice0, { hasKey: (id) => !!getKey(id), noKey: L("AIIMG.GenUi.NoKey") })
    .map((g) => `<optgroup label="${esc(g.label)}">${g.models.map((m) => `<option value="${esc(m.value)}"${m.selected ? " selected" : ""}>${esc(m.label)}</option>`).join("")}</optgroup>`).join("");
  // the thinking level (2026-12-08, owner): a per-run choice, offered only for a model whose catalog entry has levels (Nano
  // Banana 3: minimal / medium / high), starting on the type's saved level (the model's default when it lacks that one);
  // another model keeps the GM's pick when it has it. The same list and words as the type settings window (thinkingOptions).
  const typeThink = () => getConfig(SKETCH_TYPE_KEY).thinkingLevel;
  const thinkOpts = (pick, current) => thinkingOptions(pick.provider, pick.model, current, L);
  const thinkHtml = (opts) => opts.map((o) => `<option value="${esc(o.id)}"${o.selected ? " selected" : ""}>${esc(o.label)}</option>`).join("");
  const think0 = thinkOpts(choice0, est?.thinkingLevel || typeThink());
  const runOpts = RUN_MODES.map((m) => `<label class="aiimg-seg-opt" data-tooltip="${esc(L(`AIIMG.GenUi.ModeTip.${m}`))}"><input type="radio" name="run" value="${m}"${m === "fast" ? " checked" : ""}> <b>${esc(L(`AIIMG.GenUi.Mode.${m}`))}</b> <small data-run-price="${m}"></small></label>`).join(" ");
  const st = sketchState(scene);
  // the paint view starts as the scene's own (scene flag, the agent's set_paint_mode or an earlier painting)
  const v0 = first.layout.view;
  // the preview's size line: the picture the CHOSEN model returns (redrawn when the model changes; fix 2026-12-08: it kept
  // saying 2416×1744 (GPT) after Nano Banana 3 was picked, which paints 2336×1752 / 1152×864)
  // (fix 2026-12-09, real NB3 4K / 8K paints: it promised the returned picture's 130 / 260 px per square, the saved map had 85)
  // the MAP as it will be saved: the painted scene under the type's saved-file limit (sketch-frame plannedMap); the picture
  // the model returns (the one priced) is in the price line. The caption says so (fix 2026-12-09, real NB3 4K paint: it kept
  // "Sent picture" over the saved map's 4672x3374, the picture was 4672x3504); the image's alt stays the sent schematic
  const sizeText = (r) => `${r.map.width}×${r.map.height} px · ${r.map.pxPerSquare} px / ${esc(L("AIIMG.Sketch.Square"))}`;
  const urls = [];
  const urlOf = (blob) => { const u = URL.createObjectURL(blob); urls.push(u); return u; };
  // the art style (sketch-styles.mjs): the scene's, else its last painting's; "" = none (painted as before)
  const styleOpts = () => styleOptionsHtml(styleList(savedStyles(), (k, fb) => (game.i18n.has(k) ? L(k) : fb)), styleFor(scene), L("AIIMG.Sketch.StyleNone"));
  const when = st?.at ? new Date(st.at).toLocaleString(game.i18n.lang) : "";
  const content = `
    <p class="hint">${esc(L("AIIMG.Sketch.Intro"))}</p>
    <p class="aiimg-sketch-counts">${esc(F("AIIMG.Sketch.Counts", counts))}</p>
    ${st ? `<p class="hint aiimg-sketch-painted"><i class="fa-solid fa-paintbrush" inert></i> ${esc(F("AIIMG.Sketch.Painted", { date: when }))}</p>` : ""}
    <figure class="aiimg-sketch-preview" style="margin:0 0 .5em;text-align:center">
      <img alt="${esc(L("AIIMG.Sketch.Preview"))}" style="max-width:100%;max-height:300px;border:1px solid var(--color-border, #888);background:#fff">
      <figcaption class="hint">${esc(L("AIIMG.Sketch.SavedMap"))} · <span class="aiimg-sketch-size">${sizeText(first)}</span><span class="aiimg-sketch-busy" hidden> · <i class="fa-solid fa-spinner fa-spin" inert></i> ${esc(L("AIIMG.Sketch.Redrawing"))}</span></figcaption>
    </figure>
    <div class="form-group stacked"><label>${esc(L("AIIMG.Sketch.Description"))}</label><textarea name="description" rows="3" placeholder="${esc(L("AIIMG.Sketch.DescriptionHint"))}"></textarea></div>
    <div class="form-group"><label>${esc(L("AIIMG.Sketch.Style"))}</label><div class="form-fields"><select name="style">${styleOpts()}</select><button type="button" data-aiimg-edit-styles data-tooltip="${esc(L("AIIMG.Sketch.StylesEdit"))}" aria-label="${esc(L("AIIMG.Sketch.StylesEdit"))}" style="flex:0 0 2.2em"><i class="fa-solid fa-palette" inert></i></button></div><p class="hint">${esc(L("AIIMG.Sketch.StyleHint"))}</p></div>
    <div class="form-group"><label>${esc(L("AIIMG.Sketch.Mode"))}</label><div class="form-fields"><select name="mode">${PAINT_MODES.map((m) => `<option value="${m}"${m === v0.mode ? " selected" : ""}>${esc(L(m === "perspective" ? "AIIMG.Sketch.ModePerspective" : "AIIMG.Sketch.ModeFlat"))}</option>`).join("")}</select></div><p class="hint">${esc(L("AIIMG.Sketch.ModeHint"))}</p></div>
    <div class="form-group aiimg-sketch-persp"><label>${esc(L("AIIMG.Sketch.Strength"))}</label><div class="form-fields"><input type="number" name="strength" min="${STRENGTH_RANGE[0] * 100}" max="${STRENGTH_RANGE[1] * 100}" step="1" value="${Math.round(v0.strength * 100)}"></div><p class="hint">${esc(L("AIIMG.Sketch.StrengthHint"))}</p></div>
    <div class="form-group aiimg-sketch-persp"><label>${esc(L("AIIMG.Sketch.Centre"))}</label><div class="form-fields"><input type="number" name="cx" min="0" max="100" step="1" value="${Math.round(v0.cx * 100)}"><input type="number" name="cy" min="0" max="100" step="1" value="${Math.round(v0.cy * 100)}"></div></div>
    <div class="form-group"><label>${esc(L("AIIMG.Sketch.Grid"))}</label><div class="form-fields"><input type="checkbox" name="grid" checked></div></div>
    <div class="form-group"><label>${esc(L("AIIMG.Sketch.Lights"))}</label><div class="form-fields"><input type="checkbox" name="lights" checked></div></div>
    <div class="form-group"><label>${esc(L("AIIMG.Sketch.ObjectWalls"))}</label><div class="form-fields"><input type="checkbox" name="objectWalls" checked></div><p class="hint">${esc(L("AIIMG.Sketch.ObjectWallsHint"))}</p></div>
    <div class="form-group"><label>${esc(L("AIIMG.Sketch.AfterLabel"))}</label><div class="form-fields"><select name="placeholders">${PLACEHOLDER_MODES.map((m) => `<option value="${m}">${esc(L(`AIIMG.Sketch.After.${m}`))}</option>`).join("")}</select></div></div>
    <div class="form-group"><label>${esc(L("AIIMG.Sketch.Count"))}</label><div class="form-fields"><input type="number" name="count" min="1" max="4" step="1" value="1"></div></div>
    <div class="form-group"><label>${esc(L("AIIMG.Config.Model"))}</label><div class="form-fields"><select name="model">${modelOpts}</select></div></div>
    <div class="form-group aiimg-sketch-think"${think0.length ? "" : " hidden"}><label>${esc(L("AIIMG.Config.Thinking"))}</label><div class="form-fields"><select name="thinking">${thinkHtml(think0)}</select></div></div>
    <div class="form-group"><label>${esc(L("AIIMG.GenUi.When"))}</label><div class="form-fields aiimg-sketch-run">${runOpts}</div><p class="hint aiimg-sketch-runhint"></p></div>
    <p class="hint aiimg-sketch-price">${priceLine(est)}</p>
    <p class="hint aiimg-sketch-block">${est && !est.hasKey ? F("AIIMG.SceneMap.GenNoKey", { provider: esc(est.providerLabel) }) : ""}</p>
    <p class="hint"><a data-aiimg-open-type><i class="fa-solid fa-sliders" inert></i> ${esc(F("AIIMG.SceneMap.Settings", { type: L("AIIMG.Sketch.TypeLabel") }))}</a></p>`;
  // the run's model ("provider|model"), thinking level (none offered = the type's / model's own) and mode (radio "run": "fast" | "batch")
  const pickIn = (f) => ({ ...parseModelChoice(f.model?.value), ...(f.thinking?.value ? { thinkingLevel: f.thinking.value } : {}) });
  const runIn = (f) => ({ ...pickIn(f), mode: f.run?.value === "batch" ? "batch" : "fast" });
  const viewIn = (f) => ({ mode: f.mode?.value ?? v0.mode, strength: Number(f.strength?.value) / 100, cx: Number(f.cx?.value) / 100, cy: Number(f.cy?.value) / 100 });
  const read = (b) => {
    const f = b.form.elements;
    return { description: f.description.value.trim(), style: f.style?.value ?? sceneStyleId(scene), grid: f.grid.checked, lights: f.lights.checked, objectWalls: f.objectWalls?.checked !== false, placeholders: f.placeholders.value, count: Number(f.count.value) || 1, view: viewIn(f), ...runIn(f) };
  };
  const buttons = [{ action: "paint", label: L("AIIMG.Sketch.Run"), icon: "fa-solid fa-paintbrush", default: true, callback: (ev, b) => ({ action: "paint", ...read(b) }) }];
  // 2026-12-08: the sketch agent builds / edits the sketch from a description (sketch/agent/); this window closes
  buttons.push({ action: "agent", label: L("MAIG.SketchAgent.Open"), icon: "fa-solid fa-robot", callback: () => ({ action: "agent" }) });
  if (st) buttons.push({ action: "restore", label: L("AIIMG.Sketch.Restore"), icon: "fa-solid fa-rotate-left", callback: () => ({ action: "restore" }) });
  buttons.push({ action: "cancel", label: L("AIIMG.SceneMap.Cancel"), icon: "fa-solid fa-xmark", callback: () => null });
  const choice = await DialogV2.wait({
    window: { title: F("AIIMG.Sketch.TitleScene", { name: scene.name }), icon: "fa-solid fa-pen-ruler" }, position: { width: 520 }, content, buttons, rejectClose: false,
    render: (ev, dlg) => {
      const el = dlg.element;
      const f = (el.matches?.("form") ? el : el.querySelector("form"))?.elements ?? {};
      // set here, not in the content: the dialog's HTML is cleaned and drops blob: sources
      el.querySelector(".aiimg-sketch-preview img").src = urlOf(first.blob);
      let seq = 0;
      // (fix 2026-12-08, second real test: a preview takes seconds and showed nothing meanwhile) the old picture is dimmed
      // and the caption says it is being redrawn until the newest one is in
      const img = el.querySelector(".aiimg-sketch-preview img"), busy = el.querySelector(".aiimg-sketch-busy"), size = el.querySelector(".aiimg-sketch-size");
      const setBusy = (on) => { if (busy) busy.hidden = !on; if (img) img.style.opacity = on ? "0.45" : ""; };
      const redraw = async () => {
        const n = ++seq;
        setBusy(true);
        const r = await renderSchematic(scene, { grid: f.grid.checked && PAINT_GRID, lights: f.lights.checked, perspective: viewIn(f), ...parseModelChoice(f.model?.value) }).catch(() => null);
        if (n !== seq) return;
        if (r) { img.src = urlOf(r.blob); if (size) size.innerHTML = sizeText(r); }
        setBusy(false);
      };
      // the paint view is the scene's (VIEW_FLAG, one source of truth): a change here is saved at once, as the hint says, so
      // the sketch agent and the next painting see it even when the GM closes without painting
      const saveView = async () => {
        const v = normalizeView(viewIn(f));
        if (JSON.stringify(v) === JSON.stringify(normalizeView(scene.getFlag?.(MODULE_ID, VIEW_FLAG) ?? {}))) return;
        await scene.update({ [`flags.${MODULE_ID}.${VIEW_FLAG}`]: v }).catch((e) => console.warn(`${MODULE_ID} | sketch view`, e));
      };
      // the view changes the prompt (paintDescription: the view's words): repriced too (refreshRun, below)
      const viewChanged = () => { saveView(); redraw(); refreshRun(); };
      const showPersp = () => el.querySelectorAll(".aiimg-sketch-persp").forEach((g) => { g.hidden = f.mode?.value !== "perspective"; });
      showPersp();
      f.mode?.addEventListener("change", () => { showPersp(); viewChanged(); });
      for (const k of ["strength", "cx", "cy"]) f[k]?.addEventListener("change", viewChanged);
      f.grid?.addEventListener("change", redraw);
      f.lights?.addEventListener("change", redraw);
      // price, Batch on / off, key and reference checks for the run as chosen (count, model, mode); a blocked run cannot be started
      const paintBtn = el.querySelector('button[data-action="paint"]');
      const refreshRun = () => {
        const n = Math.max(1, Math.min(4, Number(f.count?.value) || 1));
        const pick = pickIn(f);
        const fast = estOf({ ...pick, count: n }, f), batch = fast?.canBatch ? estOf({ ...pick, count: n, mode: "batch" }, f) : null;
        const radios = [...el.querySelectorAll('input[name="run"]')];
        const rb = radios.find((r) => r.value === "batch");
        let note = "";
        if (rb) {
          rb.disabled = !batch;
          if (!batch && rb.checked) { rb.checked = false; radios.find((r) => r.value === "fast").checked = true; }
          if (!batch && fast) note = F(batchOffKey(fast.noBatchReason, "list"), { model: esc(fast.modelLabel), provider: esc(fast.providerLabel) });
        }
        for (const [m, e] of [["fast", fast], ["batch", batch]]) { const s = el.querySelector(`[data-run-price="${m}"]`); if (s) s.textContent = e ? fmtUsd(e.cost) : L("AIIMG.GenUi.ModeOff"); }
        const cur = runIn(f).mode === "batch" ? batch : fast;
        el.querySelector(".aiimg-sketch-runhint").innerHTML = note;
        el.querySelector(".aiimg-sketch-price").innerHTML = priceLine(cur);
        const refs = sketchRefs();
        const block = !cur ? "" : !cur.hasKey ? F("AIIMG.SceneMap.GenNoKey", { provider: esc(cur.providerLabel) })
          : refs > cur.maxRefs ? F("AIIMG.Gen.Block.tooManyRefs", { total: refs, max: cur.maxRefs }) : "";
        el.querySelector(".aiimg-sketch-block").innerHTML = block;
        if (paintBtn) paintBtn.disabled = !cur || (!!block && cur.hasKey);
      };
      refreshRun();
      f.count?.addEventListener("change", refreshRun);
      // every input that changes the prompt reprices: the GM's words (as typed), the art style (below), the view (viewChanged)
      f.description?.addEventListener("input", refreshRun);
      // another model paints another size: the preview (and its size line) is redrawn at it, the price follows
      // ... and may have other thinking levels (or none): the list follows, the GM's pick kept when the new model has it
      const thinkRow = el.querySelector(".aiimg-sketch-think");
      const setThinking = () => {
        if (!f.thinking) return;
        const opts = thinkOpts(parseModelChoice(f.model?.value), f.thinking.value || typeThink());
        f.thinking.innerHTML = thinkHtml(opts);
        f.thinking.value = opts.find((o) => o.selected)?.id ?? "";
        if (thinkRow) thinkRow.hidden = !opts.length;
      };
      f.model?.addEventListener("change", () => { setThinking(); redraw(); refreshRun(); });
      f.thinking?.addEventListener("change", refreshRun);
      el.querySelectorAll('input[name="run"]').forEach((r) => r.addEventListener("change", refreshRun));
      // the style is the scene's like the view: saved at once, so the next painting (and the agent's) uses it
      f.style?.addEventListener("change", () => {
        if (f.style.value !== sceneStyleId(scene)) scene.update({ [`flags.${MODULE_ID}.${STYLE_FLAG}`]: f.style.value }).catch((e) => console.warn(`${MODULE_ID} | sketch style`, e));
        refreshRun();
      });
      el.querySelector("[data-aiimg-edit-styles]")?.addEventListener("click", async () => {
        if (!(await openStyleEditor().catch((e) => { console.error(`${MODULE_ID} | sketch styles`, e); return false; }))) return;
        // the list may have changed (own style added / removed): the selection stays when it still exists
        const keep = f.style.value;
        f.style.innerHTML = styleOpts();
        if ([...f.style.options].some((o) => o.value === keep)) f.style.value = keep;
        refreshRun();   // the chosen style's text may have been edited
      });
      el.querySelector("[data-aiimg-open-type]")?.addEventListener("click", () => import("../config-app.mjs").then((m) => m.ImageConfigApp.open({ typeKey: SKETCH_TYPE_KEY })));
    }
  }).catch(() => null).finally(() => setTimeout(() => urls.forEach((u) => URL.revokeObjectURL(u)), 1000));
  if (!choice) return null;
  if (choice.action === "agent") { import("./agent/agent-app.mjs").then((m) => m.openSketchAgent({ scene })); return null; }
  if (choice.action === "restore") {
    try { const r = await restoreSketch(scene); ui.notifications.info(L(r && !r.bgRestored ? "AIIMG.Sketch.RestoredShapesOnly" : "AIIMG.Sketch.Restored")); }
    catch (e) { console.error(`${MODULE_ID} | sketch restore`, e); ui.notifications.error(errText(e)); }
    return null;
  }
  if (layoutEmpty(first.layout)) { ui.notifications.warn(L("AIIMG.Sketch.Err.empty")); return null; }
  if (choice.mode !== "batch") ui.notifications.info(F("AIIMG.Sketch.Working", { name: esc(scene.name) }));
  let r;
  try { r = await paintFromSketch(scene, choice); }
  catch (e) {
    if (!e?.cancelled) { console.error(`${MODULE_ID} | sketch paint`, e); ui.notifications.error(errText(e)); }
    return null;
  }
  // Batch: sent; the result is applied (or offered for a pick) when it arrives, by applySketchBatchItem -> reportPainting
  if (r?.mode === "batch") { ui.notifications.info(F(r.count > 1 ? "AIIMG.Sketch.BatchSentPick" : "AIIMG.Sketch.BatchSent", { name: esc(scene.name), n: r.count })); return r; }
  reportPainting(scene, r, first.layout);
  return r;
}

/**
 * The GM's notices after a painting is applied (Now from this window; Batch on the page that applied the result): done, the
 * drift, transparency, stretch, sharpness; `changed` = a batch result the GM picked although the sketch changed since sending.
 */
export function reportPainting(scene, r, layout, { changed = false } = {}) {
  ui.notifications.info(F("AIIMG.Sketch.Done", { name: esc(scene.name) }));
  if (changed) ui.notifications.warn(L("AIIMG.Sketch.ChangedSince"), { permanent: true });
  // drift in grid squares and size (sketch-frame.mjs measureDrift); a picture that could not be measured is said, never silent
  const sq = layout?.grid?.size || 100, r1 = (v) => Math.round(v * 10) / 10;
  if (r.drift?.used) ui.notifications.info(F("AIIMG.Sketch.DriftMoved", { dx: r1(r.drift.dx / sq), dy: r1(r.drift.dy / sq), pct: r1(((r.drift.scale ?? 1) - 1) * 100) }));
  else if (r.driftWarn) ui.notifications.warn(L("AIIMG.Sketch.DriftUnmeasured"), { permanent: true });
  if (r.alphaWarn) ui.notifications.warn(F("AIIMG.Sketch.AlphaWarn", { pct: Math.round(r.transparent * 1000) / 10 }));
  if (r.stretched) ui.notifications.warn(L("AIIMG.Sketch.Stretched"));
  if (r.state?.pxPerSquare < SHARP_PX) ui.notifications.info(F("AIIMG.Sketch.LowRes", { px: r.state.pxPerSquare }));
}
