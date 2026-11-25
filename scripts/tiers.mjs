// UX phase 2 (decision 4, provisional default 2026-11-25): quality tiers of the generate dialog.
// Szkic (draft) = cheapest model / low, Dobra (good) = the type's own model / medium, Najlepsza (best) = best model / high.
// p2fix R-1: a tier NEVER switches provider. The world override (setting `tiers`, edited in the hub's "Zaawansowane")
// is kept per provider: {provider: {kind: {tier: {model?, quality?, imageSize?}}}}, so an override only offers models
// of the provider the type already uses (the key that works for the type keeps working) and only that provider's quality
// words (OpenAI quality, Gemini image size, nothing for OpenRouter).
// p2fix R-5: only the kinds the generate dialog runs (portrait, token, item, macro) have tiers; AI tiles, depth maps
// and other modules' types never use them, so they are not offered.
// Pure module: no Foundry globals at import time. The world override is read lazily, or passed in explicitly.
import { MODELS, getModel, fitOpenAIQuality } from "./providers/models.mjs";

export const TIERS = Object.freeze(["draft", "good", "best"]);
/** Job kinds of the module: actor portrait, actor token, item icon, macro icon, AI Tile, generative depth map,
 *  "other" = a type registered by another module (e.g. Talking Heads). */
export const KINDS = Object.freeze(["portrait", "token", "item", "macro", "tile", "depth", "other"]);
/** The kinds that have tiers: the ones the generate dialog opens for (Actor portrait/token, Item, Macro). */
export const TIER_KINDS = Object.freeze(["portrait", "token", "item", "macro"]);
export const TIER_PROVIDERS = Object.freeze(Object.keys(MODELS));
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
const OPENAI_Q = ["low", "medium", "high", "xhigh", "max"];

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

/**
 * What the tier editor offers in a provider's quality select: OpenAI quality words, Gemini image sizes (of every Gemini
 * model; a size the chosen model lacks is fitted to it), nothing for OpenRouter (it takes no quality).
 * @returns {{field:"quality"|"imageSize"|null, options:string[]}}
 */
export function tierQualityField(provider) {
  if (provider === "openai") return { field: "quality", options: [...OPENAI_Q] };
  if (provider === "gemini") {
    const sizes = new Set();
    for (const m of MODELS.gemini) for (const s of m.sizes ?? []) sizes.add(s);
    return { field: "imageSize", options: ["0.5K", "1K", "2K", "4K"].filter((s) => sizes.has(s)) };
  }
  return { field: null, options: [] };
}

/** One override entry cleaned for a provider: a model of THAT provider and its own quality word; else null. */
function cleanEntry(provider, o) {
  if (!o || typeof o !== "object") return null;
  const entry = {};
  const model = String(o.model ?? "");
  if (model && getModel(provider, model)) entry.model = model;
  const q = tierQualityField(provider);
  if (q.field === "quality" && OPENAI_Q.includes(String(o.quality ?? ""))) entry.quality = String(o.quality);
  if (q.field === "imageSize" && q.options.includes(String(o.imageSize ?? ""))) entry.imageSize = String(o.imageSize);
  return Object.keys(entry).length ? entry : null;
}

/**
 * The stored override cleaned to {provider: {kind: {tier: {model?, quality?|imageSize?}}}}: unknown providers, kinds,
 * tiers and models dropped. The phase-2 shape {kind: {tier: {provider, model, quality}}} is read too (each entry goes
 * under its own provider; an entry without a provider only set an OpenAI quality and stays OpenAI's).
 */
export function normalizeTierOverrides(raw) {
  const out = {};
  if (!raw || typeof raw !== "object") return out;
  const put = (p, kind, tier, o) => {
    if (!TIER_PROVIDERS.includes(p) || !TIER_KINDS.includes(kind) || !isTier(tier)) return;
    const e = cleanEntry(p, o);
    if (e) ((out[p] ??= {})[kind] ??= {})[tier] = e;
  };
  for (const [top, val] of Object.entries(raw)) {
    if (!val || typeof val !== "object") continue;
    if (TIER_PROVIDERS.includes(top)) {
      for (const [kind, row] of Object.entries(val)) {
        if (row && typeof row === "object") for (const [tier, o] of Object.entries(row)) put(top, kind, tier, o);
      }
    } else if (KINDS.includes(top)) {
      for (const [tier, o] of Object.entries(val)) {
        if (o && typeof o === "object") put(MODELS[o.provider] ? o.provider : "openai", top, tier, o);
      }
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
  const m = getModel("gemini", modelId);
  if (!m) return choice;
  if (choice.imageSize && !m.sizes?.includes(choice.imageSize)) choice.imageSize = m.defaultSize;
  if (choice.thinkingLevel !== undefined && !(m.thinking ?? []).includes(choice.thinkingLevel)) choice.thinkingLevel = m.defaultThinking;
  return choice;
}

/**
 * Model and quality for a tier. The provider is always the type's own.
 * @param {string} kind  one of KINDS (unknown = "other"; kinds without tiers get the defaults only)
 * @param {"draft"|"good"|"best"} tier  (unknown = "good")
 * @param {object} [opts]
 * @param {{provider?:string, model?:string, quality?:string, imageSize?:string}} [opts.base]  the type's saved config
 * @param {object} [opts.overrides]  the world override (default: the `tiers` setting when Foundry is there)
 * @returns {{provider:string, model:string, quality:string, imageSize?:string, thinkingLevel?:string, source:"default"|"override"}}
 */
export function tierChoice(kind, tier, { base = {}, overrides } = {}) {
  const k = KINDS.includes(kind) ? kind : "other";
  const t = isTier(tier) ? tier : "good";
  const provider = MODELS[base.provider] ? base.provider : "openai";
  const baseModel = getModel(provider, base.model) ? base.model : MODELS[provider][0].id;
  let choice;
  if (t === "good") {
    choice = { provider, model: baseModel, quality: TIER_QUALITY.good };
    // Gemini has no quality word: "good" keeps the type's own image size
    if (provider === "gemini" && base.imageSize) choice.imageSize = base.imageSize;
  } else {
    choice = { provider, ...PROVIDER_TIERS[provider][t] };
  }
  let source = "default";
  const ov = normalizeTierOverrides(overrides ?? readOverrides())[provider]?.[k]?.[t];
  if (ov) {
    if (ov.model) {
      if (ov.model !== choice.model) delete choice.thinkingLevel;
      choice.model = ov.model;
    }
    if (ov.quality) choice.quality = ov.quality;
    if (ov.imageSize) choice.imageSize = ov.imageSize;
    source = "override";
  }
  if (provider === "openai") choice.quality = fitOpenAIQuality(choice.model, choice.quality);
  if (provider === "gemini") fitGemini(choice.model, choice);
  return { ...choice, source };
}

/** Every tier kind × tier for a provider, for the hub's table (defaults with the override applied). */
export function tierTable({ provider = "openai", overrides } = {}) {
  const out = {};
  for (const kind of TIER_KINDS) {
    out[kind] = {};
    for (const tier of TIERS) out[kind][tier] = tierChoice(kind, tier, { base: { provider }, overrides });
  }
  return out;
}

/**
 * p2fix R-1/R-13: which tiers are not cheaper (draft) or not dearer (best) than "good", from their prices in USD.
 * `same` marks an equal price (the UI then says "same price as Good" instead of pretending a saving).
 * @returns {{draftNotCheaper:boolean, bestNotDearer:boolean, same:{draft?:boolean, best?:boolean}}}
 */
export function tierPriceOrder(prices = {}) {
  const d = Number(prices.draft), g = Number(prices.good), b = Number(prices.best);
  const ok = (v) => Number.isFinite(v) && v > 0;
  const eq = (a, c) => Math.abs(a - c) <= Math.max(1e-9, c * 0.03); // within 3%: the same figure once shown
  const out = { draftNotCheaper: false, bestNotDearer: false, same: {} };
  if (ok(d) && ok(g) && (d > g || eq(d, g))) { out.draftNotCheaper = true; if (eq(d, g)) out.same.draft = true; }
  if (ok(b) && ok(g) && (b < g || eq(b, g))) { out.bestNotDearer = true; if (eq(b, g)) out.same.best = true; }
  return out;
}
