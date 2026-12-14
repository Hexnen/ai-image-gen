// Logika generacji dla jednego dokumentu (Fast i Batch), bez UI.
import { startNowJob } from "./workshop/registry.mjs";
import { getKey } from "./settings.mjs";
import { resolveTypeKey } from "./image-types.mjs";
import { getConfig, isConfigured, renderPrompt, fitConfig, DEFAULT_CONFIG } from "./config-store.mjs";
import * as providers from "./providers/index.mjs";
import { reserveBudget, recordCost } from "./limits.mjs";
import { saveImageBlobEx, testsDirFor, slug } from "./save-image.mjs";
import { submitBatch } from "./batch/index.mjs";
import { estimateSyncCost, estimateBatchCost } from "./batch/cost.mjs";
import { lookupLearned, learnedPrice } from "./cost-learning.mjs";
import { logCall, updateCall, tokensFrom } from "./call-log.mjs";
import { outputOptsFor, recordedOutput, statsPatch } from "./optimize.mjs";
import { prepareRefs, purposeOverride, estimateSettings } from "./ref-convert.mjs";
import { outputFamily, outputTokens } from "./image-cost.mjs";
import { applyTargets, snapshotTargets, frameOf } from "./history.mjs";
import { resolveTargets, isTokenKey, targetOfList } from "./history-core.mjs";
import { subjectPrompt, SUBJECT_PURPOSE } from "./current-ref.mjs";
import { sendEdge } from "./charref/charref-core.mjs";
import { withKeyPrompt, withAlphaPrompt } from "./keycut/keycut-core.mjs";
import { startHold, settleHeld, releaseHeld } from "./batch/now-hold.mjs";

/** Localized text (English fallback when Foundry's i18n is not there, e.g. in Node tests). */
const tr = (key, data, fallback) => {
  try {
    const i = globalThis.game?.i18n;
    if (i?.has?.(key)) return data ? i.format(key, data) : i.localize(key);
  } catch { /* i18n not ready */ }
  return fallback;
};
/** A pre-flight error with a stable `code` (the dialog classifies it; nothing is logged). */
const preflight = (code, key, data, fallback) => Object.assign(new Error(tr(key, data, fallback)), { code });
/** The current image's name in a format error ("Reference image current image: …"). */
const subjectLabel = () => tr("AIIMG.Gen.Current.Name", null, "current image");
/** The character sheet's name in a format error. */
const sheetLabel = () => tr("AIIMG.Gen.Sheet.Name", null, "character sheet");

export const MAX_VERSIONS = 8;
export const MAX_EXTRA_REF_BYTES = 20 * 1024 * 1024;
const FAST_CONCURRENCY = 3;
/** Szacunek, gdy wyliczenie kosztu się nie uda: nie 0, bo 0 wyłącza wszystkie limity. */
const FALLBACK_ESTIMATE = 0.25;
/** Formaty referencji akceptowane przez wszystkich providerów. */
const REF_TYPES = ["image/png", "image/jpeg", "image/webp"];

/** Konwersja obrazu w innym formacie (gif/avif/bmp…) do PNG przez canvas. */
async function convertToPng(blob) {
  const bmp = await createImageBitmap(blob);
  const canvas = typeof OffscreenCanvas === "function"
    ? new OffscreenCanvas(bmp.width, bmp.height)
    : Object.assign(document.createElement("canvas"), { width: bmp.width, height: bmp.height });
  canvas.getContext("2d").drawImage(bmp, 0, 0);
  bmp.close?.();
  if (canvas.convertToBlob) return canvas.convertToBlob({ type: "image/png" });
  return new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("toBlob failed"))), "image/png"));
}

/** Format po magic bytes: "image/png|jpeg|webp", "other" (rozpoznany inny: gif/bmp/avif…) albo null (nieznany). */
async function sniffImage(blob) {
  const h = new Uint8Array(await blob.slice(0, 12).arrayBuffer());
  const ascii = (a, b) => String.fromCharCode(...h.subarray(a, b));
  if (h[0] === 0x89 && ascii(1, 4) === "PNG") return "image/png";
  if (h[0] === 0xff && h[1] === 0xd8) return "image/jpeg";
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(0, 3) === "GIF" || ascii(0, 2) === "BM" || ascii(4, 8) === "ftyp" || ascii(0, 4) === "RIFF") return "other";
  return null;
}

/**
 * Referencja musi być png/jpeg/webp WEDŁUG ZAWARTOŚCI (deklarowany typ bywa kłamliwy): inne rozpoznane
 * formaty konwertujemy do PNG przez canvas albo odrzucamy z czytelnym błędem.
 */
export async function normalizeRef(blob, label) {
  const sniffed = await sniffImage(blob);
  if (sniffed && sniffed !== "other") return blob.type === sniffed ? blob : new Blob([blob], { type: sniffed });
  if (!sniffed && REF_TYPES.includes(blob.type)) return blob; // nieznana zawartość, ale deklarowany typ jest dozwolony
  try {
    return await convertToPng(blob);
  } catch {
    const fmt = sniffed === "other" ? "not PNG/JPEG/WebP" : blob.type || "unknown";
    throw preflight("ref-format", "AIIMG.Err.RefFormat", { label, fmt }, `Reference image ${label}: unsupported format (${fmt}). Use PNG, JPEG or WebP.`);
  }
}

/** Wczytaj obrazy referencyjne (ścieżki z konfiguracji) jako Blob-y (bez duplikatów ścieżek). */
export async function loadRefs(paths = [], signal) {
  const out = [];
  for (const p of [...new Set(paths)]) {
    const url = /^(https?:|data:|blob:)/.test(p) ? p : foundry.utils.getRoute(p);
    const res = await fetch(url, signal ? { signal } : undefined);
    if (!res.ok) throw new Error(`Reference image ${p}: HTTP ${res.status}`);
    out.push(await normalizeRef(await res.blob(), p));
  }
  return out;
}

/**
 * W6-D: zmniejsz referencje przed wysyłką (ref-convert.mjs) i policz szacunek tokenów do logu.
 * Kolejność jak w żądaniu: obecny obraz dokumentu (`subjectRef`, PIERWSZY, przeznaczenie "max"), potem referencje typu
 * (cfg.refs, nadpisania per ścieżka), potem dodatkowe (extraPurposes).
 * @returns {Promise<{refs:Blob[], estTokens:{refs?:number, out?:number}|undefined}>}
 */
export async function sendableRefs(cfg, typeRefs, extraRefs, extraPurposes = [], subjectRef = null, sheetRef = null, sheetEdge = 0) {
  const paths = [...new Set(cfg.refs ?? [])];
  // the character sheet (dev/charref-notes.md) right after the current image, also a subject ("max"); its longer side
  // from the actor type's "Karta postaci" setting (sheetSendEdge), above the 512 ladder when "sharp"
  const head = [subjectRef, sheetRef].filter(Boolean);
  const purposes = [...head.map(() => SUBJECT_PURPOSE), ...paths.map((p) => purposeOverride(cfg, p)), ...extraRefs.map((_, i) => extraPurposes[i] ?? "")];
  const edges = head.map((b) => (b === sheetRef ? sheetEdge : 0));
  const r = await prepareRefs([...head, ...typeRefs, ...extraRefs], cfg, purposes, edges);
  const fam = outputFamily(cfg.provider, cfg.model);
  const out = fam ? outputTokens(fam, cfg.quality, cfg.width, cfg.height, { tables: estimateSettings().tables }) : null;
  const est = {};
  if (r.tokens != null) est.refs = r.tokens;
  if (out != null) est.out = out;
  return { refs: r.blobs, estTokens: Object.keys(est).length ? est : undefined };
}

/**
 * Rzuca, gdy wynik nie mógłby zostać zastosowany do dokumentu — wołać PRZED płatnym wywołaniem:
 * brak UUID (niezapisany), brak uprawnienia do edycji, dokument w zablokowanym kompendium (także embedded).
 */
export function assertCanApply(doc) {
  if (!doc?.uuid) throw preflight("unsaved", "AIIMG.Gen.Unsaved", null, "Save the document first: it has no UUID, so the image could not be applied.");
  if (doc.canUserModify && !doc.canUserModify(game.user, "update")) throw preflight("no-permission", "AIIMG.Err.NoPermission", null, "You do not have permission to modify this document.");
  if (doc.compendium?.locked ?? doc.parent?.compendium?.locked) throw preflight("locked", "AIIMG.Err.Locked", null, "This document is in a locked compendium.");
}

/** Longer side (px) the actor's character sheet is sent at: the "Karta postaci" setting of its portrait type. */
export function sheetSendEdge(doc) {
  try {
    const key = resolveTypeKey(doc);
    return sendEdge(key ? getConfig(key).charRef?.sendSize : undefined);
  } catch { return sendEdge(); }
}

/** Maks. liczba obrazów referencyjnych dla modelu (OpenAI edits 16, Gemini wg katalogu, reszta 14). */
export function maxRefsFor(provider, model) {
  if (provider === "openai") return providers.modelCaps("openai", model)?.maxRefs ?? 16;
  if (provider === "gemini") return providers.modelCaps("gemini", model)?.maxRefs ?? 14;
  return 14;
}

/**
 * Stan gotowości dla dialogu: klucz, konfiguracja, możliwość batcha. `typeKey` (UX F3): the token sub-type of an actor
 * run; a token sub-type with nothing saved counts as configured when its portrait type is (it reuses those settings).
 */
export function readiness(document, typeKey, overrides) {
  const key = typeKey ?? resolveTypeKey(document);
  // UX phase 2: the dialog's tier / "Więcej opcji" choice changes model and quality for one run; the key, batch and
  // reference checks follow the config the run will really use (the same one describe() builds).
  const cfg = effectiveConfig(key, overrides);
  const provider = providers.PROVIDERS[cfg.provider];
  return {
    key,
    cfg,
    configured: isConfigured(key) || (isTokenKey(key) && isConfigured(resolveTypeKey(document))),
    derivedToken: !!cfg.derivedToken,
    hasKey: !!getKey(cfg.provider),
    providerLabel: provider?.label ?? cfg.provider,
    modelLabel: providers.listModels(cfg.provider).find((m) => m.id === cfg.model)?.label ?? cfg.model,
    canBatch: providers.supportsBatchFor(cfg.provider, cfg.model), // W6-F: gpt-image-2.6 has no Batch API
    noBatchReason: providers.noBatchReason(cfg.provider, cfg.model),
    maxRefs: maxRefsFor(cfg.provider, cfg.model)
  };
}

/**
 * The config one run uses: the type's saved settings plus the dialog's one-off overrides (tier model/quality, size,
 * transparent background), fitted to the model. No overrides = the saved config as it is.
 */
export function effectiveConfig(key, overrides) {
  const base = getConfig(key);
  return overrides && Object.keys(overrides).length ? fitConfig({ ...base, ...overrides }) : base;
}

/**
 * The exact prompt text sent to the provider. The dialog preview uses this same function. `subject` (the current image
 * sent as the subject): {otherRefs} = how many images follow it; the image roles are then said first.
 * Phase 3 of the character pipeline: `cfg.keyBg` (a key colour id, set by the generate dialog's one-off overrides for a
 * run whose pipeline cuts the figure out) adds the flat key-colour background + lighting (D9) + the key guard, last;
 * `cfg.alphaBg` (with `cfg.transparent`) adds the isolated-figure / transparent-background clause instead.
 */
export function buildPrompt(document, description, cfg = getConfig(resolveTypeKey(document)), subject = null) {
  const prompt = renderPrompt(cfg.promptTemplate, {
    description: (description ?? "").trim(),
    name: document.name ?? "",
    type: document.type ?? document.documentName
  });
  const p = subject ? subjectPrompt(prompt, subject.otherRefs, { current: subject.current !== false, sheet: !!subject.sheet }) : prompt;
  if (cfg?.keyBg) return withKeyPrompt(p, cfg.keyBg, { light: cfg.background?.light ?? "" });
  // D12 fix: the model-transparency road asks for an isolated figure with nothing behind it (the world style made the
  // models paint a scene); only for a run the pipeline asked transparency for (cfg.alphaBg), not a type's own setting
  return cfg?.alphaBg && cfg.transparent ? withAlphaPrompt(p, { light: cfg.background?.light ?? "" }) : p;
}

/** buildPrompt's `subject` for a run that sends the current image: the type's and the extra references follow it. */
/** `sheet` = the character sheet goes too (dev/charref-notes.md); `extraCount` = the extra images only. */
export const subjectOf = (cfg, extraCount, on, sheet = false) => (on || sheet ? { otherRefs: (cfg.refs?.length ?? 0) + extraCount, current: !!on, sheet: !!sheet } : null);

function describe(document, description, overrides = {}, typeKey, { extraCount = 0, subjectRef = null, sheetRef = null } = {}) {
  const key = typeKey ?? resolveTypeKey(document);
  if (!key) throw new Error("Unsupported document.");
  // One-off overrides from the dialog (e.g. transparent background) go through fitConfig: unsupported values are dropped.
  const cfg = effectiveConfig(key, overrides);
  const prompt = buildPrompt(document, description, cfg, subjectOf(cfg, extraCount, !!subjectRef, !!sheetRef));
  const meta = {
    system: document.documentName === "Macro" ? "core" : game.system.id,
    docType: [document.documentName, document.type].filter(Boolean).join("-"),
    name: isTokenKey(key) ? `${document.name ?? "image"} token` : document.name ?? "image",
    typeKey: key,
    description: description.trim(),
    ...(cfg.transparent ? { transparent: true } : {}),
    ...(cfg.keyBg ? { keyBg: cfg.keyBg } : {}),
    // 2026-12-09: the run's own choices travel with its results (a batch arrives up to 24 h later, the type may change
    // meanwhile): the saved-file settings of THIS run (overrides applied) and its Tokenizer-frame choice for a token
    output: recordedOutput(cfg),
    ...(typeof cfg.tokenFrame === "boolean" ? { tokenFrame: cfg.tokenFrame } : {}),
    ...(subjectRef ? { subjectRef: true } : {}),
    ...(sheetRef ? { sheetRef: true } : {})
  };
  return { key, cfg, prompt, meta };
}

/** Length of the prompt a type sends without its {description} (the template's own text: billed as text input too). */
export const templateChars = (cfg) => String(cfg?.promptTemplate ?? "").replace("{description}", "").length;

/**
 * Cautious table estimate of one image (sync = standard rates, batch = half). Never 0 on a failed calculation.
 * `promptChars`: the prompt's length when known, else the type's template alone (templateChars).
 */
function tableEstimate(cfg, refCount, mode, promptChars = templateChars(cfg)) {
  const item = { refs: new Array(refCount), width: cfg.width, height: cfg.height, quality: cfg.quality, imageSize: cfg.imageSize, thinkingLevel: cfg.thinkingLevel, promptChars };
  try {
    return mode === "batch" ? estimateBatchCost(cfg.provider, cfg.model, [item]) : estimateSyncCost(cfg.provider, cfg.model, [item]);
  } catch {
    return mode === "batch" ? FALLBACK_ESTIMATE / 2 : FALLBACK_ESTIMATE;
  }
}

/**
 * Cost of one image, two ways. `display`: what the UI shows (the learned median of REAL costs from the log when there
 * are enough runs, else the table). `limit`: what the budget limits and reservations use (learned median with a
 * margin, never below the dearest of the last 3 runs; else the cautious table).
 * `promptChars`: the whole prompt's length when known: the table prices its text, and so does the learned price (fix
 * 2026-12-09: the learned cost without its prompt text + this prompt's text, cost-learning learnedPrice; a perspective
 * sketch prompt ~900 characters longer than the flat one got the same price). Unknown: the table takes the template alone,
 * the learned price the median of whole costs.
 * @returns {{display:number, limit:number, source:"learned"|"table", n:number}}
 */
export function estimateInfo(cfg, refCount, mode = "sync", { promptChars } = {}) {
  const table = tableEstimate(cfg, refCount, mode, promptChars ?? templateChars(cfg));
  const l = lookupLearned({
    provider: cfg.provider, model: cfg.model, quality: cfg.quality, width: cfg.width, height: cfg.height,
    imageSize: cfg.imageSize, thinkingLevel: cfg.thinkingLevel, refsCount: refCount
  }, mode);
  if (!l) return { display: table, limit: table, source: "table", n: 0 };
  return { ...learnedPrice(l, { provider: cfg.provider, model: cfg.model, mode, promptChars }), source: "learned", n: l.n };
}

/** Cost of one sync request for the LIMITS (see estimateInfo). */
export function estimateFast(cfg, refCount, o) {
  return estimateInfo(cfg, refCount, "sync", o).limit;
}

/**
 * Cost of a run for the UI: Fast ×count, or Batch ×count at batch rates. ONE price everywhere (N4/F8): this is the
 * same number the budget limits check (`estimateInfo().limit`: the learned median with a margin, or the table), so
 * what the dialog and its buttons show is exactly what the limit compares. `perImage` feeds the per-image limit.
 * `cfg` (optional): the effective config of this run (one-off overrides applied); default the type's saved config.
 * @returns {{cost:number, perImage:number, source:string, n:number}}
 */
export function estimateTotalInfo(document, { count = 1, extraRefs = 0, mode = "fast", cfg, typeKey } = {}) {
  const key = typeKey ?? resolveTypeKey(document);
  if (!key) return { cost: 0, perImage: 0, source: "table", n: 0 };
  const c = cfg ?? getConfig(key);
  const refs = (c.refs?.length ?? 0) + extraRefs;
  const i = estimateInfo(c, refs, mode === "batch" ? "batch" : "sync");
  return { cost: i.limit * count, perImage: i.limit, source: i.source, n: i.n };
}

/**
 * Walidacja liczby wersji i referencji (rzuca czytelny błąd). `subjectRef` (obecny obraz) liczy się do limitu modelu:
 * nic nie jest po cichu pomijane. @returns {number} łączna liczba referencji
 */
export function validateRun(cfg, count, extraRefs, subjectRef = null, sheetRef = null) {
  if (!Number.isInteger(count) || count < 1 || count > MAX_VERSIONS) {
    throw preflight("versions", "AIIMG.Err.Versions", { max: MAX_VERSIONS }, `Versions must be between 1 and ${MAX_VERSIONS}.`);
  }
  const total = (cfg.refs?.length ?? 0) + extraRefs.length + (subjectRef ? 1 : 0) + (sheetRef ? 1 : 0);
  const max = maxRefsFor(cfg.provider, cfg.model);
  if (total > max) throw preflight("too-many-refs", "AIIMG.Gen.TooManyRefs", { total, max }, `Too many reference images: ${total} (max ${max} for this model).`);
  for (const b of extraRefs) {
    const fmt = String(b.type || "").replace("image/", "");
    if (!/^image\//.test(b.type || "")) throw preflight("ref-format", "AIIMG.Err.RefNotImage", null, "Extra references must be images.");
    if (!REF_TYPES.includes(b.type)) throw preflight("ref-format", "AIIMG.Err.RefFormat", { label: "", fmt }, `Unsupported reference format (${fmt}). Use PNG, JPEG or WebP.`);
    if (b.size > MAX_EXTRA_REF_BYTES) throw preflight("ref-size", "AIIMG.Err.RefSize", { mb: MAX_EXTRA_REF_BYTES / 1048576 }, `A reference image is larger than ${MAX_EXTRA_REF_BYTES / 1048576} MB.`);
  }
  return total;
}

/** Wspólne pola wpisu logu dla jednego żądania. */
function logBase(document, description, key, cfg, prompt, kind, refsTotal) {
  return {
    kind, provider: cfg.provider, model: cfg.model, prompt, description: description.trim(),
    size: `${cfg.width}x${cfg.height}`,
    // tylko parametry, które dany provider faktycznie dostaje
    quality: cfg.provider === "openai" ? cfg.quality : undefined,
    imageSize: cfg.provider === "gemini" ? cfg.imageSize : undefined,
    thinkingLevel: cfg.provider === "gemini" ? cfg.thinkingLevel : undefined,
    transparent: cfg.transparent || undefined,
    refsCount: refsTotal, docUuid: document.uuid, docName: document.name, typeKey: key
  };
}

/**
 * Wykonaj `count` zadań z ograniczoną współbieżnością; zadanie nigdy nie przerywa reszty.
 * Po anulowaniu (signal.aborted) kolejne zadania NIE startują i są oznaczone `skipped` (bez N błędów "Aborted").
 */
async function pool(count, limit, signal, task) {
  const out = new Array(count);
  let next = 0;
  const worker = async () => {
    while (next < count) {
      if (signal?.aborted) {
        while (next < count) out[next++] = { ok: false, skipped: true, error: "Cancelled.", cost: 0, costKind: "actual" };
        return;
      }
      const i = next++;
      out[i] = await task(i).catch((e) => ({ ok: false, error: e?.message ?? String(e), cost: 0, costKind: "actual" }));
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, count) }, worker));
  return out;
}

/**
 * Opis nieudanego żądania. Koszt: rzeczywisty, jeśli provider go podał w błędzie (odpowiedź bez obrazu bywa
 * rozliczona); przy timeoucie/anulowaniu w locie serwer mógł dokończyć i naliczyć, więc księgujemy SZACUNEK.
 */
function failure(e, startMs, estShare) {
  let cost = Number(e?.cost) || 0;
  let costKind = "actual";
  if (!cost && (e?.name === "TimeoutError" || e?.name === "AbortError")) { cost = estShare; costKind = "estimated"; }
  // name/status travel with the failure so the final error can still be classified (UX F11: network, timeout, key…)
  return {
    ok: false, error: e?.message ?? String(e), cost, costKind, durationMs: performance.now() - startMs, cancelled: e?.name === "AbortError",
    errName: e?.name, status: e?.status
  };
}

/**
 * Fast: wygeneruj `count` wersji (bez zapisu na dysk). OpenAI: JEDNO żądanie z `n`; Gemini/OpenRouter:
 * `count` żądań, max 3 równolegle (błąd jednej wersji nie przerywa reszty). Log: osobny wpis na wersję;
 * przy OpenAI koszt żądania (usage całości) jest dzielony po równo na wersje. Koszt naliczany raz.
 * @returns {Promise<{candidates:{index:number, blob:Blob, cost:number, logId?:string}[],
 *   failed:{index:number, error:string}[], cost:number, meta:object, prompt:string, key:string}>}
 */
export async function generateCandidates(document, description, { count = 1, extraRefs = [], extraRefPurposes = [], subjectRef = null, sheetRef = null, signal, overrides, typeKey, targets, pipeline } = {}) {
  assertCanApply(document); // zanim cokolwiek zapłacimy
  const { key, cfg, prompt, meta } = describe(document, description, overrides, typeKey, { extraCount: extraRefs.length, subjectRef, sheetRef });
  // bugfix H-01: the log remembers the slot (and placed token), so "Ponów" on a failed run opens at the same target
  const logExtra = targets ? targetOfList(targets) : null;
  // what "Use" does later, if the page goes away before the GM chose (batch/now-hold.mjs)
  const [main, ...also] = targets ?? defaultTargets(document);
  const resume = { target: { ...main, ...(also.length ? { also } : {}) }, ...(pipeline ? { pipeline: { row: pipeline.row, typeKey: pipeline.typeKey } } : {}) };
  return executeGeneration({ doc: document, description, key, cfg, prompt, meta, count, extraRefs, extraRefPurposes, subjectRef, sheetRef, signal, runKind: "fast", logExtra, resume });
}

/** Wspólny rdzeń generacji (dokument albo próba z szuflady testu): limity, wywołanie providera, log, koszt. */
/**
 * `subjectRef` (Blob) = obecny obraz dokumentu jako postać do zachowania: wysyłany PIERWSZY (przed referencjami typu),
 * zmniejszany jak referencja "max"; przy OpenAI bez przezroczystości z tłem "opaque" (edycje z kilkoma obrazami potrafią
 * oddać przezroczyste tło, o które nikt nie prosił).
 * W7-A: `editImage` (Blob) = obraz do edycji, wysyłany jako PIERWSZY i bez zmniejszania (ref-convert by go zmniejszył,
 * a OpenAI wymaga maski o wymiarach tego obrazu); `mask` (Blob PNG) idzie tylko do OpenAI images/edits.
 * `resume`: every paid picture is written to disk as it arrives (batch/now-hold.mjs); each candidate carries `held`, which
 * the caller settles once its own result is safe (settleHeld) or releases (releaseHeld). `resume` = what accepting it
 * later does (now-hold.mjs startHold); false = the caller writes each picture to disk at once itself.
 */
export async function executeGeneration({ doc: document, description, key, cfg, prompt, meta, count, extraRefs, extraRefPurposes = [], subjectRef = null, sheetRef = null, signal, runKind, caller, editImage, mask, logExtra, resume }) {
  const ts = new Date().toISOString();
  let refsTotal = (cfg.refs?.length ?? 0) + extraRefs.length + (editImage ? 1 : 0) + (subjectRef ? 1 : 0) + (sheetRef ? 1 : 0);
  const base = logBase(document, description, key, cfg, prompt, runKind, refsTotal);
  if (logExtra?.target) { base.target = logExtra.target; if (logExtra.tokenUuid) base.tokenUuid = logExtra.tokenUuid; }
  if (caller) base.caller = String(caller).slice(0, 64); // module that asked (API), shown in the log
  const preFail = async (e, kind = runKind, status = "error", cost = 0, costKind = "actual") => {
    await logCall({ ...base, ts, kind, status, cost, costKind, error: e.message, durationMs: 0 });
    e.aiimgLogged = true;
    return e;
  };
  // F32/F24: pre-flight refusals (empty prompt, no key, bad versions/refs) are not provider calls: thrown with a `code`,
  // never logged (the dialog disables its buttons for them up front). Limit blocks are still logged below.
  if (!prompt.trim()) throw preflight("empty-prompt", "AIIMG.Err.EmptyPrompt", null, "Empty prompt.");
  const apiKey = getKey(cfg.provider);
  const provLabel = providers.PROVIDERS[cfg.provider]?.label ?? cfg.provider;
  if (!apiKey) throw preflight("no-key", "AIIMG.Err.NoKeyFor", { provider: provLabel }, `No API key for ${provLabel}.`);
  refsTotal = validateRun(cfg, count, extraRefs, subjectRef, sheetRef) + (editImage ? 1 : 0);
  const one = estimateFast(cfg, refsTotal, { promptChars: String(prompt ?? "").length });
  const est = one * count;
  // Rezerwacja: równoległe wywołania (inne okno, szuflada testu, regenerate) widzą ten szacunek, zanim koszt zostanie zaksięgowany.
  // Limit na żądanie znaczy to samo u każdego dostawcy: szacunek JEDNEGO obrazu (OpenAI wysyła n obrazów w jednym żądaniu).
  let release;
  try {
    release = reserveBudget(est, { count, perRequest: one });
  } catch (e) { throw await preFail(e, "limit-blocked", "blocked", est, "estimated"); }
  // UX phase 3 (I-1): the run is listed in Pracownia ("W toku") while it is in flight (memory only, this browser).
  // R-12: its "Anuluj" aborts a signal linked to the caller's own (the caller sees the same cancellation as its button).
  const ctl = new AbortController();
  const onAbort = () => ctl.abort(signal?.reason);
  if (signal?.aborted) ctl.abort(signal.reason);
  else signal?.addEventListener?.("abort", onAbort, { once: true });
  const endJob = startNowJob({ uuid: document?.uuid, name: document?.name, img: document?.img ?? document?.texture?.src,
    typeKey: key, caller: caller ?? "", count, estimate: est, cancel: () => ctl.abort() });
  try {
    const hold = startHold({ provider: cfg.provider, model: cfg.model, meta: { ...meta, typeKey: meta?.typeKey ?? key }, resume });
    try { return await runGeneration({ document, description, key, cfg, prompt, meta, count, extraRefs, extraRefPurposes, subjectRef, sheetRef, signal: ctl.signal, ts, base, est, apiKey, editImage, mask, hold }); }
    catch (e) { await hold?.release(); throw e; }   // no window will come: whatever was paid for is listed in Pracownia
  } finally {
    signal?.removeEventListener?.("abort", onAbort);
    release();
    endJob();
  }
}

async function runGeneration({ document, description, key, cfg, prompt, meta, count, extraRefs, extraRefPurposes, subjectRef, sheetRef, signal, ts, base, est, apiKey, editImage, mask, hold }) {
  const cancelledEarly = () => Object.assign(new Error("Cancelled."), { name: "AbortError", aiimgLogged: true });
  if (signal?.aborted) throw cancelledEarly(); // nic jeszcze nie poszło do API: koszt 0, bez wpisu w logu
  const normalizedExtra = [];
  for (const [i, b] of extraRefs.entries()) normalizedExtra.push(await normalizeRef(b, `#${i + 1}`));
  const subject = subjectRef ? await normalizeRef(subjectRef, subjectLabel()) : null;
  const sheet = sheetRef ? await normalizeRef(sheetRef, sheetLabel()) : null;
  let refs, estTokens;
  try {
    ({ refs, estTokens } = await sendableRefs(cfg, await loadRefs(cfg.refs, signal), normalizedExtra, extraRefPurposes, subject, sheet, sheet ? sheetSendEdge(document) : 0));
  } catch (e) {
    if (e?.name === "AbortError") throw cancelledEarly();
    throw e;
  }
  // Anulowano podczas ładowania referencji: żądanie nie wyszło, więc nie księgujemy szacunku (jak przy timeoucie w locie).
  if (signal?.aborted) throw cancelledEarly();
  if (editImage) refs = [editImage, ...refs];
  const common = {
    provider: cfg.provider, apiKey, model: cfg.model, prompt, refs, ...(mask && cfg.provider === "openai" ? { mask } : {}),
    width: cfg.width, height: cfg.height, quality: cfg.quality, transparent: !!cfg.transparent,
    imageSize: cfg.imageSize, thinkingLevel: cfg.thinkingLevel, signal,
    // 2026-12-09: `cfg.opaque` = a run that must never come back see-through (a generative depth map on Nano Banana 3)
    ...((subject || sheet || cfg.opaque) && !cfg.transparent ? { opaque: true } : {}),
    // 2026-12-09: `cfg.png` = a lossless PNG reply (NB3 dense perception: metric depth / normals; Gemini only reads it)
    ...(cfg.png ? { png: true } : {})
  };
  const share = est / count;
  const results = [];
  const t0 = performance.now();
  if (cfg.provider === "openai") {
    try {
      const r = await providers.generate({ ...common, n: count });
      const blobs = r.blobs ?? [r.blob];
      // FIRST the disk: nothing may stand between a paid answer and its file
      const held = await Promise.all(blobs.map((blob) => hold?.add({ blob, cost: r.cost / blobs.length, transparent: !!cfg.transparent })));
      blobs.forEach((blob, i) => results.push({
        ok: true, blob, held: held[i], cost: r.cost / blobs.length, costKind: r.costEstimated ? "estimated" : "actual",
        raw: r.raw, route: r.route, durationMs: performance.now() - t0
      }));
      for (let i = blobs.length; i < count; i++) results.push({ ok: false, error: "The API returned fewer images than requested.", cost: 0, costKind: "actual" });
    } catch (e) {
      // jedno żądanie na wszystkie wersje: ewentualny koszt (np. szacunek po timeoucie) księgujemy RAZ
      const f = failure(e, t0, est);
      for (let i = 0; i < count; i++) results.push(i === 0 ? f : { ...f, cost: 0 });
    }
  } else {
    const rs = await pool(count, FAST_CONCURRENCY, signal, async () => {
      const s = performance.now();
      try {
        const r = await providers.generate(common);
        // FIRST the disk (as each answer arrives, the other requests may still run for a while)
        const held = await hold?.add({ blob: r.blob, cost: r.cost, transparent: !!cfg.transparent });
        return {
          ok: true, blob: r.blob, held, cost: r.cost, costKind: r.costEstimated ? "estimated" : "actual",
          raw: r.raw, route: r.route, durationMs: performance.now() - s
        };
      } catch (e) {
        return failure(e, s, share);
      }
    });
    results.push(...rs);
  }

  const candidates = [], failed = [];
  let total = 0;
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    total += r.cost ?? 0;
    if (r.skipped) { failed.push({ index: i, error: r.error }); continue; } // anulowane przed startem: bez wpisu w logu
    const vbase = { ...base, ts, itemId: count > 1 ? `v${i + 1}/${count}` : undefined };
    if (r.ok) {
      const entry = await logCall({
        ...vbase, status: "ok", durationMs: r.durationMs, route: r.route, cost: r.cost, costKind: r.costKind,
        // tokeny OpenAI dotyczą całego żądania (n obrazów): tylko przy pojedynczej wersji
        tokens: cfg.provider === "openai" && count > 1 ? undefined : tokensFrom(r.raw, { image: true }) ?? undefined,
        // W6-D: szacunek (refs + wyjście jednego obrazu) obok prawdziwych tokenów; przy OpenAI n>1 refs są w całym żądaniu
        estTokens
      });
      if (r.held && entry?.id) r.held.hold.note(r.held.id, { logId: entry.id });
      candidates.push({ index: i, blob: r.blob, cost: r.cost, logId: entry?.id, ...(cfg.transparent ? { transparent: true } : {}), ...(r.held ? { held: r.held } : {}) });
    } else {
      // R-12: a request the GM cancelled is "cancelled" in the log (not a failure to fix); its kept estimate is not spend
      await logCall({ ...vbase, status: r.cancelled ? "cancelled" : "error", durationMs: r.durationMs ?? performance.now() - t0, cost: r.cost ?? 0, costKind: r.costKind ?? "actual", error: r.error });
      failed.push({ index: i, error: r.error });
    }
  }
  // Koszt jest realny (albo szacowany po timeoucie) nawet gdy zapis się nie uda. Błąd księgowania (rozłączenie,
  // uprawnienia) nie może odebrać opłaconych obrazów: tylko ostrzeżenie.
  try { await recordCost(total); } catch (e) { console.warn("moinens-ai-gen | could not record cost", total, e); }
  if (!candidates.length) {
    const e = new Error(failed[0]?.error ?? "Generation failed.");
    e.aiimgLogged = true;
    const f0 = results.find((r) => !r.ok && !r.skipped);
    if (f0?.status) e.status = f0.status;
    if (f0?.errName && f0.errName !== "Error") e.name = f0.errName;
    if (results.every((r) => r.skipped || r.cancelled)) e.name = "AbortError";
    throw e;
  }
  return { candidates, failed, cost: total, meta, prompt, key };
}

// ---------- szuflada testu w oknie konfiguracji ----------

const testDoc = ({ name = "", type = "" } = {}) => ({ name, type, documentName: "", uuid: undefined });

/** Prompt próby: ten sam buildPrompt co przy prawdziwej generacji, z niezapisanego szkicu konfiguracji. */
export function buildTestPrompt(cfg, { description = "", name = "", type = "" } = {}) {
  return buildPrompt(testDoc({ name, type }), description, cfg);
}

/** Szkic konfiguracji → pełna konfiguracja dopasowana do możliwości modelu. */
export function fitTestConfig(draft) {
  return fitConfig({ ...DEFAULT_CONFIG, ...draft, refs: [...(draft?.refs ?? [])] });
}

/** Cost of a test run (Fast ×count) for the UI, with where the number comes from: the same number the limits check. */
export function estimateTestInfo(cfg, count = 1) {
  const i = estimateInfo(cfg, cfg.refs?.length ?? 0, "sync");
  return { cost: i.limit * count, source: i.source, n: i.n };
}

/** Same, as a plain number. */
export function estimateTest(cfg, count = 1) {
  return estimateTestInfo(cfg, count).cost;
}

/**
 * Próbna generacja ze szkicu: nie dotyka żadnego dokumentu i nic nie zapisuje na dysk. Log: kind "test",
 * limity i koszt jak przy Fast. @returns jak generateCandidates (kandydaci w pamięci jako Blob).
 */
export async function generateTest(draft, key, { description = "", name = "", type = "", count = 1, signal } = {}) {
  const cfg = fitTestConfig(draft);
  const doc = testDoc({ name, type });
  const prompt = buildPrompt(doc, description, cfg);
  const meta = { system: key?.split(".")[0] ?? "core", docType: "test", name: name || "test", typeKey: key, description: description.trim() };
  // a test result waits in the drawer for "Save as example": held on disk until then
  const resume = { saveTo: { dir: testsDirFor(key), name: slug(name || "test") } };
  return executeGeneration({ doc, description, key, cfg, prompt, meta, count, extraRefs: [], signal, runKind: "test", resume });
}

/**
 * Zapisz kandydata (Blob) do folderu typu; opcjonalnie podepnij pod dokument. UX phase 1: the apply goes through the
 * history (old path kept, undo possible); `targets` = [{uuid, field, slot}] (default: the document's own image), what
 * was applied lands in `candidate.applied`. @returns {Promise<string>} ścieżka
 */
export async function commitCandidate(document, candidate, meta, { apply = true, targets, source = "fast" } = {}) {
  // Rozmiar/format zapisu z konfiguracji typu (sekcja Output); obraz do API jest już wysłany, to dotyczy tylko pliku.
  // Alpha travels with the image (candidate/meta), not with the saved config: a one-off override may differ from it.
  // p4fix R-20: a version a plan already kept on disk is not saved twice (Use applies that same file)
  let path = candidate.savedPath;
  if (!path) {
    const optimize = { ...outputOptsFor(meta, getConfig), ...(candidate.transparent ? { alpha: true } : {}) };
    const r = await saveImageBlobEx(candidate.blob, { ...meta, optimize, preOptimized: candidate.opt });
    path = r.path;
    candidate.saved = r.stats;
    candidate.savedPath = path;
    if (candidate.logId) await updateCall(candidate.logId, { ...statsPatch(r.stats), resultPath: path });
  }
  if (apply) candidate.applied = await applyTargets(targets ?? defaultTargets(document), path, { source, ...frameOf(meta) });
  return path;
}

/** The document's own image (portrait slot). */
export const defaultTargets = (document) => resolveTargets("portrait", { uuid: document.uuid, documentName: document.documentName });

/**
 * Fast dla jednej wersji bez podglądu: generuj, zapisz plik i podmień obraz dokumentu (z historią). The dialog no longer
 * uses this (owner decision B: Teraz always previews); kept for callers that apply directly. @returns {Promise<string>}
 */
export async function runFast(document, description, { signal, extraRefs = [], extraRefPurposes = [], subjectRef = null, sheetRef = null, onSaved, overrides, typeKey, targets } = {}) {
  const res = await generateCandidates(document, description, { count: 1, extraRefs, extraRefPurposes, subjectRef, sheetRef, signal, overrides, typeKey, targets });
  const cand = res.candidates[0];
  try {
    const path = await commitCandidate(document, cand, res.meta, { targets });
    settleHeld([cand]);
    onSaved?.(cand.saved, cand.applied);
    return path;
  } catch (e) {
    if (cand.logId) await updateCall(cand.logId, { status: "error", error: `After generation: ${e.message}` });
    // Obraz jest już opłacony: nie gubimy go, tylko oddajemy do okna wyboru (zapis można powtórzyć stamtąd).
    try {
      const { PickApp } = await import("./pick-app.mjs"); // dynamicznie: pick-app importuje ten plik
      PickApp.open({ document, candidates: [cand], meta: res.meta, source: "memory", targets });
      e.message += ` ${tr("AIIMG.Err.KeptInPicker", null, "The generated image was kept in the picker window: save it from there.")}`;
    } catch { releaseHeld([cand]); /* no window: the picture waits in Pracownia; the original error stays */ }
    throw e;
  }
}

/**
 * Batch: zakolejkuj `count` wersji jako N pozycji jednego zlecenia. Dla count > 1 rekord dostaje
 * `pick: true` — wyniki lądują w _candidates/<batchId>/ i czekają na wybór ("awaiting-pick").
 * UX phase 1: each item carries its targets with the image they show NOW (`expect`): a 1-version result applies by
 * itself only while the document still shows that image (else it waits for a pick), and the old image goes to history.
 * @returns {Promise<object>} rekord batcha
 */
export async function runBatch(document, description, opts = {}) {
  const b = await prepareBatch(document, description, opts);
  return submitBatch({ provider: b.provider, model: b.model, items: b.items, pick: b.pick });
}

/**
 * The items of one runBatch without sending them (phase 4.2, adversary TH #1): the Gotowość plan puts the same column of
 * several actors into ONE partia per provider + model (submitBatch takes items with their own prompt, refs and target).
 * @returns {Promise<{provider, model, items:object[], pick:boolean}>}
 */
export async function prepareBatch(document, description, { count = 1, extraRefs = [], extraRefPurposes = [], subjectRef = null, sheetRef = null, overrides, typeKey, targets } = {}) {
  assertCanApply(document); // zanim cokolwiek zapłacimy
  const { cfg, prompt, meta } = describe(document, description, overrides, typeKey, { extraCount: extraRefs.length, subjectRef, sheetRef });
  if (!prompt.trim()) throw preflight("empty-prompt", "AIIMG.Err.EmptyPrompt", null, "Empty prompt.");
  validateRun(cfg, count, extraRefs, subjectRef, sheetRef);
  const extra = [];
  for (const [i, b] of extraRefs.entries()) extra.push(await normalizeRef(b, `#${i + 1}`));
  const subject = subjectRef ? await normalizeRef(subjectRef, subjectLabel()) : null;
  const sheet = sheetRef ? await normalizeRef(sheetRef, sheetLabel()) : null;
  const { refs } = await sendableRefs(cfg, await loadRefs(cfg.refs), extra, extraRefPurposes, subject, sheet, sheet ? sheetSendEdge(document) : 0);
  const [main, ...also] = await snapshotTargets(targets ?? defaultTargets(document));
  const target = { ...main, ...(also.length ? { also } : {}) };
  const items = Array.from({ length: count }, (_, i) => ({
    id: foundry.utils.randomID(),
    prompt, refs, width: cfg.width, height: cfg.height, quality: cfg.quality, transparent: !!cfg.transparent,
    ...((subject || sheet) && !cfg.transparent ? { opaque: true } : {}),
    imageSize: cfg.imageSize, thinkingLevel: cfg.thinkingLevel,
    target,
    meta: { ...meta, ...(count > 1 ? { variant: i + 1, variants: count } : {}) }
  }));
  return { provider: cfg.provider, model: cfg.model, items, pick: count > 1 };
}
