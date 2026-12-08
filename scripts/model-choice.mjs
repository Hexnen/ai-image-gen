// A run's model choice, shared by the windows that offer one (the generate dialog's "Więcej opcji", the sketch paint
// window): every provider's models grouped, the run's one selected, a provider without a key marked; the select's
// "provider|model" value read back; the reason a model has no Batch API as a lang key. Pure (the key check is passed in).
import { PROVIDERS, listModels } from "./providers/index.mjs";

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
