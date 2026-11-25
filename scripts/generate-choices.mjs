// UX phase 2 (F14, F15, I-9): the generate dialog's few decisions as pure logic (no Foundry globals), so they can be tested
// in Node: which quality tier a type's own settings already are, what the dialog starts with (remembered per type), the
// remembered description per document, and what the one main button says.
import { TIERS } from "./tiers.mjs";

/** Tier ids the dialog shows; "custom" (Własne) = the type's settings or a choice made under "Więcej opcji". */
export const DIALOG_TIERS = Object.freeze([...TIERS, "custom"]);
export const MODES = Object.freeze(["fast", "batch"]);
/** How many documents keep a remembered description (oldest dropped first). */
export const MAX_REMEMBERED = 300;
/** The fields a tier (or a "Więcej opcji" model choice) sets for one run. */
export const CHOICE_FIELDS = Object.freeze(["provider", "model", "quality", "imageSize", "thinkingLevel"]);

/** A tier choice as run overrides: only the fields a tier sets (no `source`, nothing undefined). */
export function choiceOverrides(choice) {
  const out = {};
  for (const f of CHOICE_FIELDS) if (choice?.[f] !== undefined && choice[f] !== "") out[f] = choice[f];
  return out;
}

/**
 * Does a tier choice give the same request as this config? Provider and model always; the quality only where the
 * provider takes it (OpenAI), the image size only for Gemini.
 */
export function sameChoice(cfg = {}, choice = {}) {
  if (!choice.provider || cfg.provider !== choice.provider || cfg.model !== choice.model) return false;
  if (cfg.provider === "openai") return (cfg.quality ?? "") === (choice.quality ?? "");
  if (cfg.provider === "gemini" && choice.imageSize) return (cfg.imageSize ?? "") === choice.imageSize;
  return true;
}

/** The tier the type's own settings already are ("good" first: it is the usual one), or "custom". */
export function matchTier(cfg, choices = {}) {
  for (const t of ["good", "draft", "best"]) if (choices[t] && sameChoice(cfg, choices[t])) return t;
  return "custom";
}

/**
 * What the dialog starts with for one image type. `saved` = what was used last time for this type (client storage):
 * {tier, mode, count, custom}. A remembered tier wins; otherwise the tier the type's settings match ("custom" = the
 * type's own settings, nothing overridden). Batch is only kept when the starting model has it.
 * @returns {{tier:string, mode:"fast"|"batch", count:number, custom:object}}
 */
export function initialChoices({ saved = {}, cfg = {}, choices = {}, typeCount = null, lastCount = 1, maxCount = 8, batchFor = () => true } = {}) {
  const tier = DIALOG_TIERS.includes(saved.tier) ? saved.tier : matchTier(cfg, choices);
  const custom = tier === "custom" && saved.custom && typeof saved.custom === "object" ? choiceOverrides(saved.custom) : {};
  const clamp = (v) => Math.min(maxCount, Math.max(1, Math.floor(Number(v)) || 1));
  const count = clamp(saved.count ?? typeCount ?? lastCount);
  const wanted = MODES.includes(saved.mode) ? saved.mode : cfg.defaultMode === "batch" ? "batch" : "fast";
  // the model this start would run with: a tier's, a remembered custom one, or the type's own
  const model = tier === "custom" ? { ...cfg, ...custom } : { ...cfg, ...(choices[tier] ?? {}) };
  const mode = wanted === "batch" && !batchFor(model.provider, model.model) ? "fast" : wanted;
  return { tier, mode, count, custom };
}

/** Overrides of the tier part of a run: the tier's choice, or the custom fields ({} = the type's own settings). */
export function tierOverrides(tier, choices = {}, custom = {}) {
  if (tier === "custom") return choiceOverrides(custom);
  return choices[tier] ? choiceOverrides(choices[tier]) : {};
}

// ------------------------------------------------------------------------------------------------ descriptions

/** A remembered-descriptions map ({uuid: {t, at}}) with this one set (empty text = forgotten), capped to `max`. */
export function rememberDescription(map, uuid, text, { now = Date.now(), max = MAX_REMEMBERED } = {}) {
  const out = { ...(map && typeof map === "object" ? map : {}) };
  if (!uuid) return out;
  const t = String(text ?? "").trim();
  if (!t) delete out[uuid];
  else out[uuid] = { t: t.slice(0, 4000), at: now };
  const keys = Object.keys(out);
  if (keys.length > max) {
    keys.sort((a, b) => (out[a]?.at ?? 0) - (out[b]?.at ?? 0));
    for (const k of keys.slice(0, keys.length - max)) delete out[k];
  }
  return out;
}

/** Does the prompt template already put the document's name in by itself? */
export const templateUsesName = (template) => /\{name\}/.test(String(template ?? ""));

/**
 * The description the dialog opens with: the one used last time for this document; else the document's name, unless
 * the template already adds the name (then empty: the name would be there twice).
 */
export function initialDescription({ remembered, name = "", template = "" } = {}) {
  const r = typeof remembered === "string" ? remembered : remembered?.t;
  if (r && r.trim()) return r;
  return templateUsesName(template) ? "" : String(name ?? "");
}

// ------------------------------------------------------------------------------------------------ the main button

/**
 * The main button: what it does, for how much, and what happens after. Keys under AIIMG.GenUi.Run.*.
 * @returns {{icon:string, labelKey:string, outcomeKey:string}}
 */
export function runButton(mode, count = 1) {
  if (mode === "batch") {
    return { icon: "fa-clock", labelKey: "AIIMG.GenUi.Run.batch", outcomeKey: count > 1 ? "AIIMG.GenUi.Run.batchPick" : "AIIMG.GenUi.Run.batchApply" };
  }
  return { icon: "fa-bolt", labelKey: "AIIMG.GenUi.Run.fast", outcomeKey: count > 1 ? "AIIMG.GenUi.Run.fastPick" : "AIIMG.GenUi.Run.fastPreview" };
}
