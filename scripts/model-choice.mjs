// A run's model choice, shared by the windows that offer one (the generate dialog's "Więcej opcji", the sketch paint
// window): every provider's models grouped, the run's one selected, a provider without a key marked; the select's
// "provider|model" value read back; the reason a model has no Batch API as a lang key. Pure (the key check is passed in).
import { PROVIDERS, listModels, modelCaps } from "./providers/index.mjs";

/**
 * @param {{provider:string, model:string}} cfg  the run's config (its model is the selected option)
 * @param {{hasKey?:(provider:string)=>boolean, noKey?:string}} [o]  noKey: the localized "no key" word
 * @returns {{label:string, models:{value:string, label:string, selected:boolean}[]}[]}
 */
export function modelGroups(cfg, { hasKey = () => true, noKey = "no key" } = {}) {
  return Object.entries(PROVIDERS).map(([id, p]) => ({
    label: hasKey(id) ? p.label : `${p.label} (${noKey})`,
    models: listModels(id).map((m) => ({ value: `${id}|${m.id}`, label: m.label, selected: id === cfg?.provider && m.id === cfg?.model }))
  }));
}

/** "openai|gpt-image-2.5-flare" -> {provider, model}; anything else -> {}. */
export function parseModelChoice(value) {
  const s = String(value ?? "");
  const i = s.indexOf("|");
  return i > 0 && i < s.length - 1 ? { provider: s.slice(0, i), model: s.slice(i + 1) } : {};
}

/**
 * The lang key that says why a run cannot be a batch (providers/index.mjs noBatchReason: "model" | "provider"). `where` = where
 * the window's model choice is: "more" (the generate window: under More options) or "list" (a window whose Model list is in
 * view, e.g. the sketch window: it has no More options). (fix 2026-12-10: the sketch window pointed at a "More options" it lacks)
 */
export const batchOffKey = (reason, where = "more") =>
  (reason === "model" ? (where === "list" ? "AIIMG.GenUi.BatchOff.modelList" : "AIIMG.GenUi.BatchOff.model") : "AIIMG.GenUi.BatchOff.provider");

/** Run modes of a window's run: "fast" (Now: the picker at once) or "batch" (the provider's Batch API: half price, within 24 h). */
export const RUN_MODES = Object.freeze(["fast", "batch"]);

/** Every thinking level a model of the catalog may have (providers/models.mjs `thinking`), in order. */
export const THINKING_LEVELS = Object.freeze(["minimal", "medium", "high"]);

/**
 * The thinking-level choice of a model, shared by the windows that offer one (the type settings window, the sketch paint
 * window): the model's own levels from its catalog entry (none = no choice: a model without levels, or one that always
 * thinks), `current` selected when the model has it (else the model's default), the default marked. `all` = every level,
 * the ones the model lacks `disabled` (the settings window greys them). `label(key)` localizes.
 * @returns {{id:string, label:string, selected:boolean, disabled:boolean}[]}
 */
export function thinkingOptions(provider, model, current, label = (k) => k, { all = false } = {}) {
  const caps = modelCaps(provider, model);
  const has = caps?.thinking ?? [];
  if (!has.length) return [];
  const sel = has.includes(current) ? current : caps.defaultThinking;
  return THINKING_LEVELS.filter((v) => all || has.includes(v)).map((v) => ({
    id: v, selected: v === sel, disabled: !has.includes(v),
    label: label(`AIIMG.Thinking.${v}`) + (v === caps.defaultThinking ? ` (${label("AIIMG.Thinking.default")})` : "")
  }));
}
