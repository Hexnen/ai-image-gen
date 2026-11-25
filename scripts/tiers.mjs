// UX phase 2 (decision 4, provisional default 2026-11-25): quality tiers of the generate dialog.
// Szkic (draft) = cheapest model / low, Dobra (good) = the type's own model / medium, Najlepsza (best) = best model / high.
// The provider never changes with the tier unless the GM overrides it (the key that works for the type keeps working).
// Pure module: no Foundry globals at import time. The world override (setting `tiers`, edited in the hub's
// "Zaawansowane" section) is read lazily, or passed in explicitly (tests, previews).
import { MODELS, getModel, fitOpenAIQuality } from "./providers/models.mjs";

export const TIERS = Object.freeze(["draft", "good", "best"]);
/** Job kinds of the module: actor portrait, actor token, item icon, macro icon, AI Tile, generative depth map,
 *  "other" = a type registered by another module (e.g. Talking Heads). */
export const KINDS = Object.freeze(["portrait", "token", "item", "macro", "tile", "depth", "other"]);
export const TIER_SETTING = "tiers";
const MODULE_ID = "moinens-ai-gen";

/** Default model per provider for the draft and best tiers ("good" uses the type's own model). */
export const PROVIDER_TIERS = Object.freeze({
  openai: Object.freeze({
    // 2.5 is ~4x cheaper than 2.6 at low (196 vs 824 output tokens per 1024²) and has the Batch API
    draft: Object.freeze({ model: "gpt-image-2.5-flare", quality: "low" }),
    best: Object.freeze({ model: "gpt-image-2.6-sunburst", quality: "high" })
  }),
  gemini: Object.freeze({
    draft: Object.freeze({ model: "gemini-3.1-flash-lite-image", quality: "low", imageSize: "1K", thinkingLevel: "minimal" }),
    best: Object.freeze({ model: "gemini-3-pro-image", quality: "high", imageSize: "2K" })
  }),
  openrouter: Object.freeze({
    draft: Object.freeze({ model: "google/gemini-3.1-flash-lite-image", quality: "low" }),
    best: Object.freeze({ model: "openai/gpt-image-2.6-sunburst", quality: "high" })
  })
});
/** Quality of each tier when the tier keeps the type's model. */
export const TIER_QUALITY = Object.freeze({ draft: "low", good: "medium", best: "high" });
/** Kinds whose "good" tier keeps the type's saved quality instead of medium: depth maps were measured and set to
 *  2.5 Sunburst / low by the owner (2026-11-24); medium would double the price for no measured gain. */
const GOOD_KEEPS_QUALITY = new Set(["depth"]);

/** Job kind of a config type key ("<system>.Actor.<type>", "<system>.Actor.<type>.token", "<system>.Item.<type>",
 *  "core.Macro", "moinens-ai-gen.tile", anything else registered by a module = "other"). */
export function kindOfTypeKey(key) {
  const k = String(key ?? "");
  if (k === "core.Macro") return "macro";
  if (k === "moinens-ai-gen.tile") return "tile";
  const parts = k.split(".");
  if (parts[1] === "Actor") return parts.length > 3 && parts[3] === "token" ? "token" : "portrait";
  if (parts[1] === "Item") return "item";
  return "other";
}

const isTier = (t) => TIERS.includes(t);
const knownModel = (provider, model) => !!getModel(provider, model);

/** The stored override cleaned to {kind: {tier: {provider, model, quality}}}: unknown kinds, tiers and models dropped. */
export function normalizeTierOverrides(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  for (const kind of KINDS) {
    const row = raw[kind];
    if (!row || typeof row !== "object") continue;
    for (const tier of TIERS) {
      const o = row[tier];
      if (!o || typeof o !== "object") continue;
      const provider = String(o.provider ?? "");
      const model = String(o.model ?? "");
      const quality = String(o.quality ?? "");
      const entry = {};
      if (model && MODELS[provider] && knownModel(provider, model)) Object.assign(entry, { provider, model });
      if (["low", "medium", "high", "xhigh", "max"].includes(quality)) entry.quality = quality;
      if (Object.keys(entry).length) (out[kind] ??= {})[tier] = entry;
    }
  }
  return out;
}

function readOverrides() {
  try { return globalThis.game?.settings?.get?.(MODULE_ID, TIER_SETTING) ?? {}; }
  catch { return {}; }
}

/** Gemini models: imageSize / thinking must be ones the model has. */
function fitGemini(modelId, choice) {
  const m = getModel("gemini", modelId) ?? getModel("gemini", String(modelId).replace(/^google\//, ""));
  if (!m) return choice;
  if (choice.imageSize && !m.sizes?.includes(choice.imageSize)) choice.imageSize = m.defaultSize;
  if (choice.thinkingLevel !== undefined && !(m.thinking ?? []).includes(choice.thinkingLevel)) choice.thinkingLevel = m.defaultThinking;
  return choice;
}

/**
 * Model and quality for a tier.
 * @param {string} kind  one of KINDS (unknown = "other")
 * @param {"draft"|"good"|"best"} tier  (unknown = "good")
 * @param {object} [opts]
 * @param {{provider?:string, model?:string, quality?:string}} [opts.base]  the type's saved config (its provider and
 *        model are the "good" tier and pick the provider of the other tiers); default OpenAI's first model
 * @param {object} [opts.overrides]  the world override (default: the `tiers` setting when Foundry is there)
 * @returns {{provider:string, model:string, quality:string, imageSize?:string, thinkingLevel?:string, source:"default"|"override"}}
 */
export function tierChoice(kind, tier, { base = {}, overrides } = {}) {
  const k = KINDS.includes(kind) ? kind : "other";
  const t = isTier(tier) ? tier : "good";
  const provider = MODELS[base.provider] ? base.provider : "openai";
  const baseModel = knownModel(provider, base.model) ? base.model : MODELS[provider][0].id;
  let choice;
  if (t === "good") {
    const quality = GOOD_KEEPS_QUALITY.has(k) && base.quality ? base.quality : TIER_QUALITY.good;
    choice = { provider, model: baseModel, quality };
  } else {
    choice = { provider, ...PROVIDER_TIERS[provider][t] };
  }
  let source = "default";
  const ov = normalizeTierOverrides(overrides ?? readOverrides())[k]?.[t];
  if (ov) {
    if (ov.model) Object.assign(choice, { provider: ov.provider, model: ov.model });
    if (ov.quality) choice.quality = ov.quality;
    if (ov.provider && ov.provider !== provider) { delete choice.imageSize; delete choice.thinkingLevel; }
    source = "override";
  }
  if (choice.provider === "openai") choice.quality = fitOpenAIQuality(choice.model, choice.quality);
  if (choice.provider === "gemini") fitGemini(choice.model, choice);
  return { ...choice, source };
}

/** Every kind × tier for a provider, for the hub's table (defaults with the override applied). */
export function tierTable({ provider = "openai", overrides } = {}) {
  const out = {};
  for (const kind of KINDS) {
    out[kind] = {};
    for (const tier of TIERS) out[kind][tier] = tierChoice(kind, tier, { base: { provider }, overrides });
  }
  return out;
}
