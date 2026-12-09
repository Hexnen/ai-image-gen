import { MODULE_ID, PROVIDER_IDS } from "./constants.mjs";
import * as providers from "./providers/index.mjs";
import { DEFAULT_OUTPUT, MAX_EDGES, FORMATS, qualityIsAuto } from "./optimize.mjs";
import { defaultEdgeForKey } from "./output-preview.mjs";
import { virtualDefaults } from "./image-types.mjs";
import { DEFAULTS as EST, fitPurpose, clampMaxEdge, PURPOSE_IDS } from "./image-cost.mjs";
import { normalizeDepth } from "./depth-settings.mjs";
import { normalizeUpscaleSettings } from "./upscale/upscale-core.mjs";
import { normalizeCharRefSettings } from "./charref/charref-core.mjs";
import { normalizeCutoutSettings, transparentModels } from "./cutout/cutout-core.mjs";
import { normalizePipelineSettings } from "./pipeline/pipeline-core.mjs";
import { normalizeBackground } from "./background/background-core.mjs";
import { fillPromptTemplate } from "./config-ui-model.mjs";
import { isTokenKey, portraitKeyOf, deriveTokenConfig, TOKEN_OUT_QUALITY } from "./history-core.mjs";

/** OpenAI models that take a transparent background (the cutout's OpenAI method). */
const cutoutModelIds = () => transparentModels(providers.listModels("openai"));

// The default model is the provider's first catalogue entry (W6-F: gpt-image-2.6-flare). It only fills types with no
// saved model: setConfig always stores the chosen model, so existing saves keep theirs (no migration needed).
export const DEFAULT_CONFIG = Object.freeze({
  provider: "openai",
  model: providers.defaultModelId("openai"),
  width: 1024,
  height: 1024,
  promptTemplate: "{description}",
  refs: [],
  defaultMode: "fast",
  defaultCount: 1,     // versions per run offered by the generate dialog (1-8)
  quality: "medium",
  transparent: false,  // transparent background (only models with supportsTransparent)
  imageSize: "1K",     // Gemini
  thinkingLevel: "",   // Gemini; "" = domyślny modelu
  // Output: co zapisujemy na dysk (nie zmienia żądania do API). outMaxEdge 0 = bez zmniejszania.
  outMaxEdge: DEFAULT_OUTPUT.maxEdge,
  outFormat: DEFAULT_OUTPUT.format,
  outQuality: DEFAULT_OUTPUT.quality,
  // 2026-12-09: the quality is the type's default (auto: at least optimize.mjs BIG_QUALITY for a saved file >= BIG_EDGE px)
  // until the GM unticks "Auto" in the Output tab and sets one (then exactly that, big or small)
  outQualityAuto: true,
  // W6-D: referencje są zmniejszane przed wysyłką (image-cost.mjs): przeznaczenie → próg, limit dłuższego boku,
  // nadpisania per obraz [{path, purpose}] (tablica, bo ścieżki mają kropki, a ObjectField rozwija klucze z kropkami).
  refPurpose: EST.purpose,
  refMaxEdge: EST.maxEdge,
  refPurposes: []
});

/** Nadpisania przeznaczenia per referencja: tylko dla ścieżek z listy refs i znanych przeznaczeń. */
export function cleanRefPurposes(list, refs = []) {
  const out = [];
  for (const e of Array.isArray(list) ? list : []) {
    const path = String(e?.path ?? "");
    if (!refs.includes(path) || !PURPOSE_IDS.includes(e?.purpose) || out.some((x) => x.path === path)) continue;
    out.push({ path, purpose: e.purpose });
  }
  return out;
}

/** Pola referencji w dozwolonym zakresie (stare zapisy bez nich dostają domyślne). */
export function normalizeRefOpts(cfg = {}, refs = cfg.refs ?? []) {
  return {
    refPurpose: fitPurpose(cfg.refPurpose),
    refMaxEdge: clampMaxEdge(cfg.refMaxEdge ?? EST.maxEdge),
    refPurposes: cleanRefPurposes(cfg.refPurposes, refs)
  };
}

/** Wszystkie wartości jakości (UI pokazuje podzbiór wg modelu: providers.modelCaps). */
export const QUALITIES = providers.OPENAI_QUALITIES_25;

const toPreset = (id) => { const [width, height] = id.split("x").map(Number); return { id, width, height }; };
export const SIZE_PRESETS = providers.MODELS.openai[0].presets.map(toPreset);

/** Presety rozdzielczości dla modelu (starsze modele OpenAI: tylko 3 rozmiary API). */
export function sizePresetsFor(provider, model) {
  const caps = providers.modelCaps(provider, model);
  return (caps?.presets ?? ["1024x1024", "1536x1024", "1024x1536", "1536x864"]).map(toPreset);
}

/** Wartość spoza listy (np. 1280 z typu zarejestrowanego przez inny moduł) → najbliższa z MAX_EDGES (remis: większa). 0/niepoprawna → domyślna. */
function nearestEdge(edge) {
  if (!Number.isFinite(edge)) return DEFAULT_OUTPUT.maxEdge;
  if (edge <= 0) return 0;
  const e = Math.round(edge);
  if (MAX_EDGES.includes(e)) return e;
  let best = null;
  for (const c of MAX_EDGES) {
    if (c <= 0) continue;
    if (best === null || Math.abs(c - e) < Math.abs(best - e) || (Math.abs(c - e) === Math.abs(best - e) && c > best)) best = c;
  }
  return best ?? DEFAULT_OUTPUT.maxEdge;
}

/** Pola „Output” z wartościami w dozwolonym zakresie (stare zapisy bez nich dostają domyślne). */
export function normalizeOutput(cfg = {}) {
  const edge = Number(cfg.outMaxEdge);
  const q = Number(cfg.outQuality);
  return {
    outMaxEdge: nearestEdge(edge),
    outFormat: FORMATS.includes(cfg.outFormat) ? cfg.outFormat : DEFAULT_OUTPUT.format,
    outQuality: Number.isFinite(q) ? Math.min(1, Math.max(0.5, Math.round(q * 100) / 100)) : DEFAULT_OUTPUT.quality
  };
}

/**
 * Dopasuj konfigurację do możliwości jej modelu (czysta funkcja, bez zapisu): jakość OpenAI,
 * rozmiar i thinking Gemini, rozmiar 2.5 do reguł API. Stare zapisy bez nowych pól dostają domyślne.
 */
export function fitConfig(cfg) {
  const out = { ...cfg, ...normalizeOutput(cfg) };
  // Transparent background: only for models that take it; it needs an alpha-capable file (JPEG has none).
  out.transparent = !!cfg.transparent && providers.supportsTransparent(out.provider, out.model);
  if (out.transparent && out.outFormat === "jpeg") out.outFormat = "webp";
  if (out.provider === "openai") {
    out.quality = providers.fitOpenAIQuality(out.model, out.quality);
  } else if (out.provider === "gemini") {
    out.imageSize = providers.fitGeminiSize(out.model, out.imageSize);
    out.thinkingLevel = providers.fitGeminiThinking(out.model, out.thinkingLevel);
  }
  const fit = providers.fitSizeFor(out.provider, out.model, out.width, out.height);
  out.width = fit.width;
  out.height = fit.height;
  return out;
}

const all = () => game.settings.get(MODULE_ID, "imageTypes") ?? {};

/** W6-G: only decides the default depth model (V2 Large with WebGPU, V2 Small without) for types with no saved depth. */
export const depthEnv = () => ({ webgpu: !!globalThis.navigator?.gpu });

/**
 * Where a retired model goes: a GPT Image save moves to the provider's default GPT Image Flare (W6-F: 2.6 Flare; same
 * provider, so OpenRouter saves stay on OpenRouter), anything else to the provider's first model.
 */
export function replacementModel(provider, oldId, models = providers.listModels(provider)) {
  if (/gpt-?(\d+(\.\d+)?-)?image/i.test(String(oldId))) {
    const flare = models.find((m) => /gpt-image-[\d.]+-flare$/.test(m.id));
    if (flare) return flare.id;
  }
  return models[0]?.id ?? "";
}

/**
 * Referencje to ścieżki plików w Data (względne). Odrzucamy adresy http(s)/data/blob/file, litery dysków,
 * `//` i `..`: `loadRefs` pobiera je z przeglądarki GM-a i wysyła bajty do dostawcy, więc konfiguracja
 * (czytelna dla wszystkich klientów świata) nie może wskazywać dowolnego adresu. Bez duplikatów.
 */
export function cleanRefs(list) {
  const out = [];
  for (const r of Array.isArray(list) ? list : []) {
    const v = String(r ?? "").trim();
    if (!v || v.length > 512) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(v) || /^[\\/]{2}/.test(v) || v.split(/[\\/]/).includes("..")) continue;
    if (!out.includes(v)) out.push(v);
  }
  return out;
}

// Type keys contain dots ("dnd5e.Actor.npc"); Foundry expands dotted keys inside an
// ObjectField into nested objects, so store them with a dot-free key.
const sk = (key) => String(key).replaceAll(".", "|");

/**
 * W7-B: change a saved type configuration in place (GM only). `fn(saved)` returns the fields to replace, or null to
 * leave it. Types with nothing saved are skipped (they already take their registered defaults). @returns {Promise<boolean>}
 */
export async function patchSavedConfig(key, fn) {
  if (!game.user?.isGM) return false;
  const store = all();
  const saved = store[sk(key)];
  if (!saved || typeof saved !== "object") return false;
  const patch = fn(saved);
  if (!patch) return false;
  // cleanup AIG-4: merged over the type as stored at the writer (one writer page, sync/world-store.mjs)
  await typesOp("patch", { k: sk(key), patch }, () => game.settings.set(MODULE_ID, "imageTypes", { ...store, [sk(key)]: { ...saved, ...patch } }));
  return true;
}

/**
 * Cleanup AIG-4: every write of the world setting `imageTypes` is an op of the one writer (the active GM's acting page, moinen-sync
 * S6 via sync/world-store.mjs, loaded on demand: Talking Heads imports this file): a save of one type never puts back another type
 * as this page saw it (two GM pages saving at once lost one save: last whole write won). `local` = the old whole write (node,
 * no writer elected yet).
 */
async function typesOp(name, args, local) {
  const { worldOp } = await import("./sync/world-store.mjs");
  return worldOp("imageTypes", name, args, { local });
}

/** Has the user saved anything for this type? */
export const isConfigured = (key) => sk(key) in all();

/** Config for a type key, merged over defaults (so unconfigured types still work). */
export function getConfig(key) {
  const store = all();
  // UX F3: an actor's token sub-type with nothing saved reuses the portrait's settings (square, smaller file, framing hint)
  if (isTokenKey(key) && !(sk(key) in store)) return fitConfig(deriveTokenConfig(getConfig(portraitKeyOf(key)), key));
  const saved = store[sk(key)] ?? {};
  // A type with no saved configuration gets the saved-file limit that fits its kind (Actor 1024, Item 256, Macro 128);
  // an existing save keeps whatever it has (old saves without the field stay at the general default).
  // Types registered by other modules bring their own starting configuration (prompt, size, output…).
  const vd = virtualDefaults(key);
  const dflt = vd ? { ...DEFAULT_CONFIG, ...vd, refs: cleanRefs(vd.refs) } : DEFAULT_CONFIG;
  const base = sk(key) in store ? dflt : { ...dflt, outMaxEdge: vd?.outMaxEdge ?? defaultEdgeForKey(key) };
  const cfg = { ...base, ...saved, refs: cleanRefs(saved.refs ?? (vd ? dflt.refs : undefined)) };
  // the file quality: the GM's own (explicit) or the type's default (auto; a save from before the flag counts as auto when it
  // holds the type's default, the value every save then stored)
  const baseQ = defaultQuality(key);
  cfg.outQualityAuto = qualityIsAuto(saved, baseQ);
  if (cfg.outQualityAuto) cfg.outQuality = baseQ;
  Object.assign(cfg, normalizeRefOpts(cfg));
  // W6-G: depth settings (tab "Głębia") live under cfg.depth; old saves without them get the defaults.
  cfg.depth = normalizeDepth(saved.depth ?? vd?.depth, depthEnv(), vd?.depth);
  // Upscale settings (tab "Upscale") live under cfg.upscale; a registered type may bring its own defaults.
  cfg.upscale = normalizeUpscaleSettings(saved.upscale, vd?.upscale);
  // Character reference sheets (tab "Karta postaci") live under cfg.charRef: main prompt, template sheet, aspect.
  cfg.charRef = normalizeCharRefSettings(saved.charRef, vd?.charRef);
  // Cutout (tab "Wycinanie"): method ToonOut / OpenAI, the OpenAI model and quality, Talking Heads switch.
  cfg.cutout = normalizeCutoutSettings(saved.cutout, cutoutModelIds(), vd?.cutout);
  // 2026-11-30 character pipeline (tab "Potok"): what runs after "Użyj tej" on a portrait
  cfg.pipeline = normalizePipelineSettings(saved.pipeline, vd?.pipeline);
  // phase 2 (tab "Tło"): the background texture behind the cut-out figure and its framing
  cfg.background = normalizeBackground(saved.background, vd?.background);
  // Zapis z nieznanym dostawcą (usunięty/przemianowany) psułby każde renderowanie okien: wróć do domyślnego.
  if (!PROVIDER_IDS.includes(cfg.provider)) { cfg.provider = DEFAULT_CONFIG.provider; cfg.model = DEFAULT_CONFIG.model; }
  if (!QUALITIES.includes(cfg.quality)) cfg.quality = DEFAULT_CONFIG.quality; // old saves lack it
  cfg.defaultCount = clampCount(cfg.defaultCount);
  // A model that left the catalogue (old GPT Image 1/1.5/2 saves) is replaced, not deleted from the save: the
  // rest of the settings stay, size and quality are fitted to the new model, and `retiredModel` lets the
  // editor say so until the type is saved again (setConfig never stores it).
  const models = providers.listModels(cfg.provider);
  if (models.length && !models.some((m) => m.id === cfg.model)) {
    cfg.retiredModel = cfg.model;
    cfg.model = replacementModel(cfg.provider, cfg.model, models);
  }
  Object.assign(cfg, fitConfig(cfg));
  // Batch is impossible for providers or models without it (gpt-image-2.6 has no Batch API).
  if (cfg.defaultMode === "batch" && !providers.supportsBatchFor(cfg.provider, cfg.model)) cfg.defaultMode = "fast";
  return cfg;
}

function assertGM() {
  if (!game.user.isGM) throw new Error("Only a GM can change image settings.");
}

export const clampCount = (v) => Math.min(8, Math.max(1, Math.floor(Number(v)) || 1));
const clampSize = (v, fallback) => Math.max(64, Math.min(3840, Math.round(Number(v)) || fallback));

/** A type's default file quality (its "auto" base): a registered type's own, a token's TOKEN_OUT_QUALITY, else 0.85. */
export const defaultQuality = (key) => (isTokenKey(key) ? TOKEN_OUT_QUALITY : virtualDefaults(key)?.outQuality ?? DEFAULT_CONFIG.outQuality);

/** The saved quality fields: `outQualityAuto` (data's flag; without one: qualityIsAuto against the type's default) and, when
 *  auto, the type's default quality (a value left on the slider is not kept as a choice). */
function qualityChoice(key, data, saved = null) {
  const base = defaultQuality(key);
  const auto = qualityIsAuto(data, base);
  if (!auto) return { outQualityAuto: false };
  const q = { outQualityAuto: true, outQuality: normalizeOutput({ outQuality: base }).outQuality };
  // fix 2026-12-09: a save from before the flag that already reads as auto (getConfig: qualityIsAuto) keeps its shape: the
  // flag is not added by a save that did not change the quality
  if (saved && typeof saved === "object" && !("outQualityAuto" in saved) && qualityIsAuto(saved, base)) delete q.outQualityAuto;
  return q;
}

/** Nested blocks of a type's config with their normaliser (getConfig and setConfig read them the same way). */
const BLOCKS = Object.freeze({
  depth: (v, vd) => normalizeDepth(v, depthEnv(), vd),
  upscale: (v, vd) => normalizeUpscaleSettings(v, vd),
  charRef: (v, vd) => normalizeCharRefSettings(v, vd),
  cutout: (v, vd) => normalizeCutoutSettings(v, cutoutModelIds(), vd),
  pipeline: (v, vd) => normalizePipelineSettings(v, vd),
  background: (v, vd) => normalizeBackground(v, vd)
});

/** Plain-data deep equality (normalised settings: objects, arrays, primitives). */
function sameData(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.hasOwn(b, k) && sameData(a[k], b[k]));
}

/**
 * Fix 2026-12-09 (setConfig side effect): what a save stores for one nested block. A save writes what the GM changed;
 * defaults and schema migrations (normalizeDepth v4 -> v6 …) are applied on READ (getConfig), never persisted by a save of
 * another field. So: the caller's block (normalised) when it differs from what the stored one reads as; else the stored
 * block byte for byte; a block with nothing stored and nothing changed stays absent (getConfig fills the type's defaults).
 * `undefined` = leave the field out of the record. Every case reads back exactly as `target` (normalisers are idempotent).
 */
function blockToStore(name, data, saved, vd) {
  const norm = BLOCKS[name];
  const has = !!saved && typeof saved === "object" && saved[name] !== undefined;
  const target = norm(data?.[name] ?? (has ? saved[name] : undefined) ?? vd?.[name], vd?.[name]);
  if (has) return sameData(target, norm(saved[name], vd?.[name])) ? saved[name] : target;
  return sameData(target, norm(vd?.[name], vd?.[name])) ? undefined : target;
}

export async function setConfig(key, data) {
  assertGM();
  if (!PROVIDER_IDS.includes(data.provider)) throw new Error(`Unknown provider: ${data.provider}`);
  const known = providers.listModels(data.provider);
  const model = known.length && !known.some((m) => m.id === data.model) ? known[0].id : String(data.model);
  const saved = all()[sk(key)] ?? null;
  const vd = virtualDefaults(key);
  let clean = {
    provider: String(data.provider),
    model,
    width: clampSize(data.width, DEFAULT_CONFIG.width),
    height: clampSize(data.height, DEFAULT_CONFIG.height),
    promptTemplate: String(data.promptTemplate ?? DEFAULT_CONFIG.promptTemplate),
    refs: cleanRefs(data.refs),
    defaultMode: data.defaultMode === "batch" ? "batch" : "fast",
    defaultCount: clampCount(data.defaultCount),
    quality: QUALITIES.includes(data.quality) ? data.quality : DEFAULT_CONFIG.quality,
    transparent: !!data.transparent,
    imageSize: String(data.imageSize ?? DEFAULT_CONFIG.imageSize),
    thinkingLevel: String(data.thinkingLevel ?? ""),
    ...normalizeOutput(data),
    ...qualityChoice(key, data, saved),
    ...normalizeRefOpts(data, cleanRefs(data.refs))
  };
  // W6-G: a caller that sends no depth (older code paths) keeps the saved one; same for upscale, charRef (Karta postaci), cutout
  // (Wycinanie), pipeline (Potok) and background (Tło). v5 (2026-12-06): with the type's own defaults (Scene map: 770 px).
  // Fix 2026-12-09: a block the save did not change is stored as it was (blockToStore): no migration as a side effect
  for (const name of Object.keys(BLOCKS)) {
    const v = blockToStore(name, data, saved, vd);
    if (v !== undefined) clean[name] = v;
  }
  clean = fitConfig(clean);
  if (!providers.supportsBatchFor(clean.provider, clean.model)) clean.defaultMode = "fast";
  await typesOp("set", { k: sk(key), value: clean }, () => game.settings.set(MODULE_ID, "imageTypes", { ...all(), [sk(key)]: clean }));
  return clean;
}

export async function resetConfig(key) {
  assertGM();
  await typesOp("del", { k: sk(key) }, () => {
    const next = { ...all() };
    delete next[sk(key)];
    return game.settings.set(MODULE_ID, "imageTypes", next);
  });
}

/**
 * Fill the placeholders of a prompt template. UX N10: an EMPTY value also takes its separator with it, so
 * "styl X: {description}, bez Y" with no description gives "styl X, bez Y" (not "styl X: , bez Y"). Filled values
 * leave the template untouched.
 */
export function renderPrompt(template, { description = "", name = "", type = "" } = {}) {
  return fillPromptTemplate(template, { description, name, type });
}
