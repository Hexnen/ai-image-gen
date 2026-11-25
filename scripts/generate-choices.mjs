// UX phase 2 (F14, F15, I-9): the generate dialog's few decisions as pure logic (no Foundry globals), so they can be tested
// in Node: which quality tier a type's own settings already are, what the dialog starts with (remembered per type), the
// remembered description per document, and what the one main button says.
import { TIERS } from "./tiers.mjs";

/**
 * Tier ids the dialog knows. p2fix R-6: "type" (Ustawienia typu) = the image type's own saved settings, read live, always
 * offered and the start for a type with nothing remembered; "custom" (Własne) = a model / quality picked under "Więcej
 * opcji" (offered only while such a choice exists).
 */
export const DIALOG_TIERS = Object.freeze(["type", ...TIERS, "custom"]);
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
 * {tier, mode, count, custom}. p2fix R-6: a remembered tier wins; with nothing remembered the dialog starts on the type's
 * own settings ("type"). A remembered "custom" with no custom model left (the phase-2 meaning "the type's settings") is
 * "type". p2fix R-1: a remembered tier whose config cannot run (`usable` says no, e.g. no key for its provider) is not
 * the silent start when the type's own settings can run: the start is "type" and `fellBack` names the dropped tier.
 * Batch is only kept when the starting model has it.
 * @returns {{tier:string, mode:"fast"|"batch", count:number, custom:object, fellBack:string}}
 */
export function initialChoices({ saved = {}, cfg = {}, choices = {}, typeCount = null, lastCount = 1, maxCount = 8, batchFor = () => true, usable = () => true } = {}) {
  let tier = DIALOG_TIERS.includes(saved.tier) ? saved.tier : "type";
  let custom = tier === "custom" && saved.custom && typeof saved.custom === "object" ? choiceOverrides(saved.custom) : {};
  if (tier === "custom" && !Object.keys(custom).length) tier = "type";
  let fellBack = "";
  const runCfg = (t) => (t === "custom" ? { ...cfg, ...custom } : t === "type" ? { ...cfg } : { ...cfg, ...(choices[t] ?? {}) });
  if (tier !== "type" && !usable(runCfg(tier)) && usable(runCfg("type"))) { fellBack = tier; tier = "type"; custom = {}; }
  const clamp = (v) => Math.min(maxCount, Math.max(1, Math.floor(Number(v)) || 1));
  const count = clamp(saved.count ?? typeCount ?? lastCount);
  const wanted = MODES.includes(saved.mode) ? saved.mode : cfg.defaultMode === "batch" ? "batch" : "fast";
  // the model this start would run with: a tier's, a remembered custom one, or the type's own
  const model = runCfg(tier);
  const mode = wanted === "batch" && !batchFor(model.provider, model.model) ? "fast" : wanted;
  return { tier, mode, count, custom, fellBack };
}

/** Overrides of the tier part of a run: the tier's choice, the custom fields, or nothing ("type" = the type's own settings). */
export function tierOverrides(tier, choices = {}, custom = {}) {
  if (tier === "type") return {};
  if (tier === "custom") return choiceOverrides(custom);
  return choices[tier] ? choiceOverrides(choices[tier]) : {};
}

/**
 * p2fix R-13: the text under a tier when it costs the same as (or more than) the tier it should undercut: Draft vs Good,
 * Best vs Good. Pure: returns the key to show instead of a misleading price, or "".
 * @param {{draft?:number, good?:number, best?:number}} prices
 * @returns {{draft:""|"same"|"dearer", best:""|"same"|"cheaper"}}
 */
export function tierPriceNotes(prices = {}) {
  const g = Number(prices.good);
  const near = (a) => Math.abs(a - g) <= Math.max(1e-9, g * 0.03); // within 3%: the same figure once shown
  const out = { draft: "", best: "" };
  if (!(g > 0)) return out;
  const d = Number(prices.draft), b = Number(prices.best);
  if (d > 0) out.draft = near(d) ? "same" : d > g ? "dearer" : "";
  if (b > 0) out.best = near(b) ? "same" : b < g ? "cheaper" : "";
  return out;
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
