// 2026-12-09 the per-run choice rows of the windows that offer one (the sketch paint window, "Generuj scenę"): Model (every
// provider's models, no key marked), Thinking (the model's own levels; hidden when it has none), Mode Now / Batch with the
// price of each and the reason Batch is off. Was inline in sketch-app.mjs; one copy now (pure data: model-choice.mjs).
// `cls` = the window's class prefix ("aiimg-sketch", "aiimg-scene"): the rows are `${cls}-think`, `${cls}-run`, `${cls}-runhint`.
import { esc, fmtSafe as F, loc as L } from "./ui-kit/util.mjs";
import { fmtUsd } from "./ref-convert.mjs";
import { getKey } from "./settings.mjs";
import { modelGroups, parseModelChoice, batchOffKey, thinkingOptions, RUN_MODES } from "./model-choice.mjs";

export { RUN_MODES };

/** The Model select's options: `choice` ({provider, model}) selected. */
export const modelOptionsHtml = (choice) => modelGroups(choice, { hasKey: (id) => !!getKey(id), noKey: L("AIIMG.GenUi.NoKey") })
  .map((g) => `<optgroup label="${esc(g.label)}">${g.models.map((m) => `<option value="${esc(m.value)}"${m.selected ? " selected" : ""}>${esc(m.label)}</option>`).join("")}</optgroup>`).join("");

/** The thinking levels of `pick` ({provider, model}), `current` selected when the model has it (thinkingOptions). */
export const thinkingFor = (pick, current) => thinkingOptions(pick.provider, pick.model, current, L);
export const thinkingHtml = (opts) => opts.map((o) => `<option value="${esc(o.id)}"${o.selected ? " selected" : ""}>${esc(o.label)}</option>`).join("");

/** The Mode radios (Now checked), each with its price slot. */
export const runRadiosHtml = () => RUN_MODES.map((m) => `<label class="aiimg-seg-opt" data-tooltip="${esc(L(`AIIMG.GenUi.ModeTip.${m}`))}"><input type="radio" name="run" value="${m}"${m === "fast" ? " checked" : ""}> <b>${esc(L(`AIIMG.GenUi.Mode.${m}`))}</b> <small data-run-price="${m}"></small></label>`).join(" ");

/**
 * The three rows: Model, Thinking (the levels of `choice`, starting on `thinking`), Mode. 2026-12-09: Model and Thinking side by
 * side (one line; Model alone takes it when the model has no levels).
 */
export function runChoiceRows({ cls, choice, thinking }) {
  const modelOpts = modelOptionsHtml(choice);
  const think0 = thinkingFor(choice, thinking);
  return `
    <div class="aiimg-pair"><div class="form-group"><label>${esc(L("AIIMG.Config.Model"))}</label><div class="form-fields"><select name="model">${modelOpts}</select></div></div>
    <div class="form-group ${cls}-think"${think0.length ? "" : " hidden"}><label>${esc(L("AIIMG.Config.Thinking"))}</label><div class="form-fields"><select name="thinking">${thinkingHtml(think0)}</select></div></div></div>
    <div class="form-group"><label>${esc(L("AIIMG.GenUi.When"))}</label><div class="form-fields ${cls}-run">${runRadiosHtml()}</div><p class="hint ${cls}-runhint"></p></div>`;
}

/** The run's model ("provider|model") and thinking level (none offered = the type's / model's own) as call overrides. */
export const pickIn = (f) => ({ ...parseModelChoice(f.model?.value), ...(f.thinking?.value ? { thinkingLevel: f.thinking.value } : {}) });
/** ... and the mode (radio "run": "fast" | "batch"). */
export const runIn = (f) => ({ ...pickIn(f), mode: f.run?.value === "batch" ? "batch" : "fast" });

/**
 * Wire the rows of a rendered window. `estimate(pick, mode)` -> the run's estimate (or null); `typeThink()` = the type's saved
 * level (the start when the model changes and the GM picked none). Returns:
 *  - refresh(): Batch on / off for the chosen model (a checked Batch the model lacks falls back to Now, the reason said), the
 *    price of each mode -> {fast, batch, cur} (cur = the chosen mode's estimate);
 *  - setThinking(): the Thinking list for the chosen model (the GM's pick kept when the new model has it; hidden when none).
 */
export function wireRunChoice({ el, f, cls, estimate, typeThink = () => "" }) {
  const thinkRow = el.querySelector(`.${cls}-think`);
  const setThinking = () => {
    if (!f.thinking) return;
    const opts = thinkingFor(parseModelChoice(f.model?.value), f.thinking.value || typeThink());
    f.thinking.innerHTML = thinkingHtml(opts);
    f.thinking.value = opts.find((o) => o.selected)?.id ?? "";
    if (thinkRow) thinkRow.hidden = !opts.length;
  };
  const refresh = () => {
    const pick = pickIn(f);
    const fast = estimate(pick, "fast"), batch = fast?.canBatch ? estimate(pick, "batch") : null;
    const radios = [...el.querySelectorAll('input[name="run"]')];
    const rb = radios.find((r) => r.value === "batch");
    let note = "";
    if (rb) {
      rb.disabled = !batch;
      if (!batch && rb.checked) { rb.checked = false; radios.find((r) => r.value === "fast").checked = true; }
      // these windows have no "More options": the hint points at their own Model list
      if (!batch && fast) note = F(batchOffKey(fast.noBatchReason, "list"), { model: esc(fast.modelLabel), provider: esc(fast.providerLabel) });
    }
    for (const [m, e] of [["fast", fast], ["batch", batch]]) { const s = el.querySelector(`[data-run-price="${m}"]`); if (s) s.textContent = e ? fmtUsd(e.cost) : L("AIIMG.GenUi.ModeOff"); }
    const hint = el.querySelector(`.${cls}-runhint`);
    if (hint) hint.innerHTML = note;
    return { fast, batch, cur: runIn(f).mode === "batch" ? batch : fast };
  };
  return { refresh, setThinking };
}
