// A run's model choice, shared by the windows that offer one (the generate dialog's "Więcej opcji", the sketch paint
// window): every provider's models grouped, the run's one selected, a provider without a key marked; the select's
// "provider|model" value read back; the reason a model has no Batch API as a lang key. Pure (the key check is passed in).
import { PROVIDERS, listModels, modelCaps, getModel, GEMINI_SIZES, GEMINI_EDGE } from "./providers/index.mjs";

/**
 * @param {{provider:string, model:string}} cfg  the run's config (its model is the selected option)
 * @param {{hasKey?:(provider:string)=>boolean, noKey?:string}} [o]  noKey: the localized "no key" word
 * @returns {{label:string, models:{value:string, label:string, selected:boolean}[]}[]}
 * A model name a provider earlier in the list already has gets " · <provider>" (live check 2026-12-09: the closed select shows
 * only the option, not its group, so two "Nano Banana 3" could not be told apart): the direct one stays plain, the
 * OpenRouter one reads "Nano Banana 3 · OpenRouter".
 */
export function modelGroups(cfg, { hasKey = () => true, noKey = "no key" } = {}) {
  const seen = new Set();
  return Object.entries(PROVIDERS).map(([id, p]) => {
    const models = listModels(id).map((m) => ({ value: `${id}|${m.id}`, label: seen.has(m.label) ? `${m.label} · ${p.label}` : m.label, selected: id === cfg?.provider && m.id === cfg?.model }));
    for (const m of listModels(id)) seen.add(m.label);
    return { label: hasKey(id) ? p.label : `${p.label} (${noKey})`, models };
  });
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

/** The size choice "pick the tier from the wanted picture" (api.mjs configFor imageSize "auto"). */
export const SIZE_AUTO = "auto";
/**
 * The Gemini size-tier choices of a run window (2026-12-09; the depth run window / Depth tab and the theatre-of-the-mind row of
 * "Generuj scenę"): "auto" first (`autoLabel`), then the model's tiers, up to the first one that reaches `maxEdge` (the type's
 * saved-file limit, px; 0 = all: a bigger tier would be paid for and shrunk on saving). null for a model without tiers.
 * @returns {{id:string, label:string, selected:boolean}[]|null}
 */
export function sizeTierChoices(provider, model, current, { autoLabel = SIZE_AUTO, maxEdge = 0 } = {}) {
  if (provider !== "gemini") return null;
  const all = getModel(provider, model)?.sizes ?? GEMINI_SIZES;
  const lim = Number(maxEdge) > 0 ? Number(maxEdge) : 0;
  const reach = lim ? all.findIndex((s) => (GEMINI_EDGE[s] ?? 0) >= lim) : -1;
  const sizes = reach >= 0 ? all.slice(0, reach + 1) : all;
  return [
    { id: SIZE_AUTO, selected: current === SIZE_AUTO, label: autoLabel },
    ...sizes.map((s) => ({ id: s, selected: s === current, label: s }))
  ];
}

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
