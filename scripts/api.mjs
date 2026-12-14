// Public API for other modules: `game.modules.get("moinens-ai-gen").api` (see README, "API for other modules").
//
// Other modules register their own image types (they show up in the config window under their own group, with the
// usual provider/model/size/prompt settings) and ask for images with `generateImage`. It goes through the same core as
// the Fast mode: budget reservation and limits, the call log (with a `caller` field), optimization on save and
// `optimized: true` uploads. It never touches a document: the caller gets file paths back.
import { MODULE_ID } from "./constants.mjs";
import { getKey } from "./settings.mjs";
import { getVirtualType } from "./image-types.mjs";
import { getConfig, fitConfig, renderPrompt, isConfigured } from "./config-store.mjs";
import * as providers from "./providers/index.mjs";
import { executeGeneration, estimateInfo, templateChars, loadRefs, normalizeRef, maxRefsFor, MAX_VERSIONS, sendableRefs } from "./generate-flow.mjs";
import { submitBatch } from "./batch/index.mjs";
import { batchApplyHandler } from "./batch/external.mjs";
import { saveImageBlobEx, saveRawImageEx, slug, typeDirFor } from "./save-image.mjs";
import { settleHeld, releaseHeld } from "./batch/now-hold.mjs";
import { outputOptsFromConfig, recordedOutput, statsPatch } from "./optimize.mjs";
import { updateCall } from "./call-log.mjs";
import { redact } from "./redact.mjs";
import { PickApp } from "./pick-app.mjs";

const round16 = (v) => Math.max(64, Math.round(v / 16) * 16);

/** "16:9", "1.5", 1.5, "1536x1024" → width/height ratio (or null). */
export function parseAspect(a) {
  if (a === undefined || a === null || a === "") return null;
  if (typeof a === "number") return a > 0 && Number.isFinite(a) ? a : null;
  const m = String(a).trim().match(/^(\d+(?:\.\d+)?)\s*[:x×/]\s*(\d+(?:\.\d+)?)$/i);
  if (m) return Number(m[1]) > 0 && Number(m[2]) > 0 ? Number(m[1]) / Number(m[2]) : null;
  const n = Number(a);
  return n > 0 && Number.isFinite(n) ? n : null;
}

/**
 * Configuration of a type with the caller's size wishes applied (explicit width/height win over an aspect ratio).
 * `provider` / `model` / `quality` override the type's own for this one call (Talking Heads lets the GM pick them per
 * run); an unknown model is an error, not a silent fallback.
 * `promptTemplate`: the caller's own template for this one call (the type's when empty).
 * `imageSize` (Gemini): a size tier for this call, or "auto" = the tier whose real picture reaches the planned pixel size
 * (the type's pixel budget reshaped, what OpenAI is sent; never below the type's own tier: models.mjs geminiTierFor).
 * A Gemini config's width / height are the picture the model really returns (models.mjs geminiDims: NB3 4:3 1K = 1152x864),
 * so callers that plan on them (the sketch's schematic, its crop) get the true size. (fix 2026-12-08, first real NB3 sketch:
 * planned 1536x1152 for "1K", 1152x864 came back: a map at 32 px per square against 67 on GPT)
 */
function configFor(typeKey, { width, height, aspectRatio, transparent, provider, model, quality, imageSize, thinkingLevel, promptTemplate } = {}) {
  const cfg = { ...getConfig(typeKey) };
  // the caller's own template for this call ("Generuj scenę": the type's template with its look words left out under an art
  // style, its camera words swapped for the chosen view; scene-gen-plan.mjs scenePrompt)
  if (typeof promptTemplate === "string" && promptTemplate.trim()) cfg.promptTemplate = promptTemplate;
  if (provider !== undefined && provider !== cfg.provider) {
    if (!providers.PROVIDERS[provider]) throw new Error(`Unknown provider "${provider}".`);
    cfg.provider = provider;
    if (model === undefined) cfg.model = providers.defaultModelId(provider);
  }
  if (model !== undefined) {
    if (!providers.listModels(cfg.provider).some((m) => m.id === model)) throw new Error(`Unknown model "${model}" for ${cfg.provider}.`);
    cfg.model = model;
  }
  if (quality !== undefined) cfg.quality = quality;
  // Gemini thinking level for this call (the sketch window's choice); a level the model lacks becomes its default (fitConfig)
  if (thinkingLevel) cfg.thinkingLevel = thinkingLevel;
  let w = Number(width), h = Number(height);
  if (!(w > 0 && h > 0)) {
    const ar = parseAspect(aspectRatio);
    if (ar) {
      // keep the pixel budget of the configured size, reshape it to the requested proportions
      const area = cfg.width * cfg.height;
      h = Math.sqrt(area / ar);
      w = h * ar;
    } else { w = cfg.width; h = cfg.height; }
  }
  if (cfg.provider === "gemini" && imageSize) cfg.imageSize = imageSize === "auto" ? providers.geminiTierFor(cfg.model, w, h, cfg.imageSize) : imageSize;
  const out = fitConfig({ ...cfg, width: round16(w), height: round16(h), custom: false, ...(transparent !== undefined ? { transparent: !!transparent } : {}) });
  const real = out.provider === "gemini" ? providers.geminiDims(out.model, out.imageSize, out.width, out.height) : null;
  return real ? { ...out, width: real.width, height: real.height } : out;
}

function assertGM() {
  if (!game.user.isGM) throw new Error("Only a GM can generate images.");
}

const cancelled = () => Object.assign(new Error("cancelled"), { name: "AbortError", cancelled: true });

/**
 * Estimated cost and readiness for a generation (no network call, no side effects).
 * `description` (optional): the {description} the call will send; its length is priced as text input with the template's.
 * @returns {{cost:number, perImage:number, source:"learned"|"table", samples:number, provider:string, providerLabel:string, model:string, modelLabel:string,
 *   width:number, height:number, hasKey:boolean, configured:boolean, requiresRef:boolean, maxRefs:number, estimated:true}}
 */
export function estimateGeneration({ typeKey, count = 1, refsCount = 0, width, height, aspectRatio, provider, model, quality, imageSize, thinkingLevel, mode = "sync", description, promptTemplate } = {}) {
  assertGM();
  const cfg = configFor(typeKey, { width, height, aspectRatio, provider, model, quality, imageSize, thinkingLevel, promptTemplate });
  const batchMode = mode === "batch";
  // the prompt is billed as text input: the template's own text plus the {description} when the caller knows it (unknown: the
  // table prices the template alone and the learned price is the median of whole costs, estimateInfo)
  const promptChars = typeof description === "string" ? templateChars(cfg) + description.trim().length : undefined;
  const info = estimateInfo(cfg, (cfg.refs?.length ?? 0) + Math.max(0, Number(refsCount) || 0), batchMode ? "batch" : "sync", { promptChars });
  const perImage = info.display;
  // batch: one item per image, so `count` is not capped by the versions limit of one Now call
  const n = batchMode ? Math.max(1, Math.floor(Number(count)) || 1) : Math.max(1, Math.min(MAX_VERSIONS, Math.floor(Number(count)) || 1));
  return {
    cost: perImage * n,
    mode: batchMode ? "batch" : "sync",
    quality: cfg.quality,
    canBatch: providers.supportsBatchFor(cfg.provider, cfg.model),   // gpt-image-2.6 has no Batch API
    noBatchReason: providers.noBatchReason(cfg.provider, cfg.model),
    perImage,
    source: info.source,   // "learned" (median of real costs from the log) or "table"
    samples: info.n,
    provider: cfg.provider,
    providerLabel: providers.PROVIDERS[cfg.provider]?.label ?? cfg.provider,
    model: cfg.model,
    modelLabel: providers.listModels(cfg.provider).find((m) => m.id === cfg.model)?.label ?? cfg.model,
    width: cfg.width,
    height: cfg.height,
    imageSize: cfg.provider === "gemini" ? cfg.imageSize : undefined,   // the Gemini tier this run uses ("auto" resolved)
    thinkingLevel: cfg.provider === "gemini" ? cfg.thinkingLevel : undefined,   // the Gemini thinking level this run uses ("" = none to set)
    hasKey: !!getKey(cfg.provider),
    configured: isConfigured(typeKey),
    requiresRef: !!getVirtualType(typeKey)?.requiresRef,
    maxRefs: maxRefsFor(cfg.provider, cfg.model),
    estimated: true
  };
}

async function toBlobs(refs) {
  const out = [];
  for (const [i, r] of refs.entries()) {
    if (typeof r === "string") out.push(...(await loadRefs([r])));
    else if (r instanceof Blob) out.push(await normalizeRef(r, `#${i + 1}`));
    else throw new Error("References must be file paths or Blobs.");
  }
  return out;
}

/**
 * Generate `count` versions for a registered (or any configured) image type and save them to Data/.
 * @param {object} o
 * @param {string} o.typeKey          image type key (e.g. "sketch-reveal.painted")
 * @param {string} [o.description]    goes into the type's prompt template ({description})
 * @param {string} [o.name]           file name stem and {name} in the template
 * @param {(Blob|string)[]} [o.refs]  extra reference images for this call (Blobs or Data paths), added to the type's own
 * @param {number} [o.width] [o.height] [o.aspectRatio]  size wish (the model's rules are applied)
 * @param {boolean} [o.transparent]   transparent background (only models that support it; others ignore it)
 * @param {number} [o.count=1]        versions, 1–8
 * @param {boolean} [o.pick=false]    open the picker window and resolve with the chosen one (rejects "cancelled" if closed)
 * @param {{dir?:string, name?:string, source?:"data", exactName?:boolean}} [o.saveTo]  folder (inside Data) and file name
 *   stem; `exactName: true` = the file is called exactly `<name>.<ext>` (no time/random suffix; an existing file of that
 *   name is an error: pick a unique name), only with count 1 and without `pick`
 * @param {{maxEdge?:number, quality?:number, format?:string, passthrough?:boolean, raw?:boolean}} [o.output]  saved-file settings,
 *   over the type's own; `passthrough: true` = save the provider's bytes untouched (OpenAI: lossless PNG; no resize/re-encode);
 *   `raw: true` = the caller makes its own file from this one: with the world setting "Keep the raw model file" off it is not
 *   uploaded, `path` is a blob: URL valid on this page only (release it with save-image.mjs dropUsedRaw)
 * @param {string} [o.provider] [o.model] [o.quality]  override the type's provider / model / quality for this call
 * @param {string} [o.imageSize]  Gemini size tier for this call, or "auto" (the tier that reaches the planned pixel size)
 * @param {string} [o.thinkingLevel]  Gemini thinking level ("minimal" | "medium" | "high"; one the model lacks = its default)
 * @param {string} [o.promptTemplate]  the template for this call instead of the type's ({description}, {name}, {type})
 * @param {Blob|string} [o.editImage]  the picture to EDIT (Blob or Data path): sent first and at full size (references
 *   in `refs` are shrunk to save tokens; an edit source must keep its detail)
 * @param {string} [o.caller]         shown in the call log
 * @param {AbortSignal} [o.signal]
 * @returns {Promise<{paths:string[], path:string, cost:number, candidates:{index:number, path?:string, cost:number}[],
 *   failed:{index:number, error:string}[], prompt:string, picked:boolean}>}
 */
export async function generateImage(o = {}) {
  assertGM();
  const { typeKey, description = "", name = "", refs = [], count = 1, pick = false, saveTo, output, signal } = o;
  if (!typeKey) throw new Error("typeKey is required.");
  if (saveTo?.source && saveTo.source !== "data") throw new Error('saveTo.source can only be "data".');
  if (saveTo?.exactName && (pick || Number(count) > 1)) throw new Error("saveTo.exactName needs count 1 and no pick (one file, one name).");
  const virtual = getVirtualType(typeKey);
  const caller = o.caller ?? virtual?.owner ?? "api";
  const cfg = configFor(typeKey, o);
  const extra = await toBlobs(refs);
  const editImage = o.editImage ? (await toBlobs([o.editImage]))[0] : undefined;
  if (virtual?.requiresRef && !cfg.refs.length && !extra.length && !editImage) {
    throw new Error(`"${virtual.label}" needs a reference image.`);
  }
  const prompt = renderPrompt(cfg.promptTemplate, {
    description: String(description).trim(), name, type: virtual?.label ?? typeKey.split(".").slice(1).join(".")
  }).trim();
  const owner = slug(virtual?.owner || caller, "module");
  const meta = { system: owner, docType: typeKey, name: name || "image", typeKey, description: String(description).trim() };
  const doc = { name: name || typeKey, type: typeKey, documentName: "", uuid: undefined };
  // everything that could throw is done BEFORE the paid call
  const dir = saveTo?.dir ?? typeDirFor(typeKey, owner);
  const outOpts = { ...outputOptsFromConfig(cfg), ...callerOutput(output) };
  // every paid picture is on disk as soon as it arrives (batch/now-hold.mjs); `o.resume` = what "Use" does in Pracownia when
  // the page went away first (without it: the file is saved to `saveTo` for the GM to apply by hand)
  const resume = o.resume ?? { saveTo: { dir, name: saveTo?.name ?? slug(name || "image") } };
  const run = (n) => executeGeneration({ doc, description: String(description), key: typeKey, cfg, prompt, meta, count: n, extraRefs: extra, signal, runKind: "fast", caller, editImage, resume });

  const res = await run(count);
  let cost = res.cost;
  const persistent = (path) => !!path && !/^(blob|data):/i.test(path);
  // A caller that gave `resume` applies the result itself: it gets `settle()` (done) and `release()` (it failed: the picture
  // stays listed in Pracownia). Otherwise a saved file ends the hold here.
  const finish = async (result, cands) => {
    if (o.resume) return { ...result, settle: () => settleHeld(cands, { used: result.paths }), release: () => releaseHeld(cands) };
    await settleHeld(cands.filter((c) => persistent(c.path)), { used: result.paths });
    await releaseHeld(cands.filter((c) => !persistent(c.path)));
    return result;
  };
  // `output.raw` (2026-12-09): the file is the provider's raw picture the caller turns into its own result (the sketch painting):
  // saveRawImageEx (world setting "Keep the raw model file" off = held in memory, a blob: URL, nothing uploaded). In the picker
  // only the chosen version (its first commit) is that raw; other versions the GM asks to keep are saved as files.
  let rawTaken = false;
  const commit = async (cand) => {
    const raw = !!output?.raw && !(pick && rawTaken);
    rawTaken = true;
    const { path, stats } = await (raw ? saveRawImageEx : saveImageBlobEx)(cand.blob, {
      dir, name: saveTo?.name ?? name ?? "image", optimize: outOpts, preOptimized: cand.opt,
      passthrough: !!output?.passthrough, exactName: !!saveTo?.exactName
    });
    cand.saved = stats;
    cand.path = path;
    if (cand.logId) await updateCall(cand.logId, { ...statsPatch(stats), ...(/^(blob|data):/i.test(path) ? {} : { resultPath: path }) });
    return path;
  };
  const summary = (paths, picked, cands, extraFailed = []) => ({
    paths, path: paths[0], cost, prompt, picked,
    candidates: cands.map((c) => ({ index: c.index, path: c.path, cost: c.cost })),
    failed: [...res.failed, ...extraFailed]
  });

  if (!pick) {
    // The images are already paid for: one failed save must not lose the others (or the paths already saved).
    const paths = [], saved = [], failedSaves = [];
    for (const c of res.candidates) {
      try {
        paths.push(await commit(c));
        saved.push(c);
      } catch (e) {
        const error = `Could not save the image: ${redact(e?.message ?? String(e))}`;
        failedSaves.push({ index: c.index, error });
        if (c.logId) await updateCall(c.logId, { status: "error", error: `After generation: ${error}` }).catch(() => {});
      }
    }
    if (!paths.length) {
      await releaseHeld(res.candidates);
      const e = new Error(failedSaves[0]?.error ?? "Could not save the generated images.");
      e.candidates = res.candidates; // paid for: the caller can still try to save them itself
      e.cost = cost;
      throw e;
    }
    await releaseHeld(res.candidates.filter((c) => !saved.includes(c)));
    return finish(summary(paths, false, saved, failedSaves), saved);
  }

  return new Promise((resolve, reject) => {
    PickApp.open({
      document: null,
      candidates: res.candidates,
      meta,
      source: "memory",
      outOpts,
      commit,
      keepChosen: true,
      title: o.title,
      regenerate: async () => {
        const more = await run(count);
        cost += more.cost;
        return { candidates: more.candidates };
      },
      // p2fix R-4: the label says what run(count) sends; fix 2026-12-09 (second alleys paint run: "Generate 1 more (~$0.12)" beside a
      // window saying $0.099 for the same picture): priced like the caller's window (estimateGeneration: the expected price, `display`),
      // for this exact prompt; the budget check of the run itself still reserves the limit
      regenerateInfo: () => ({
        count,
        cost: estimateInfo(cfg, (cfg.refs?.length ?? 0) + extra.length + (editImage ? 1 : 0), "sync", { promptChars: prompt.length }).display * count
      }),
      onPicked: ({ path, others, candidate }) => finish({ ...summary([path, ...others], true, [candidate]), path }, [candidate]).then(resolve, reject),
      onCancel: () => reject(cancelled())
    });
  });
}

/** The caller's saved-file wishes (generateImage / submitImageBatch `output`): only the known fields it gave. */
function callerOutput(output) {
  const o = {};
  for (const k of ["maxEdge", "quality", "format"]) if (output?.[k] !== undefined) o[k] = output[k];
  return o;
}

/**
 * Batch for other modules (half price, up to 24 h; OpenAI gpt-image-2.5 and Gemini; gpt-image-2.6 has no Batch API).
 * Nothing is applied to a document: each result is saved (provider bytes untouched unless `output` asks otherwise, `saveTo`
 * names exactly) and handed
 * to the caller's handler registered with `registerBatchApply(apply, fn)`. Handlers live in memory: register them at
 * every start (results that arrive while no handler is registered stay saved and are retried / retryable).
 * A handler that throws is retried, unless its error has `permanent: true`; an error with `userMessage` (the module's own
 * readable, localised reason; optional short `code`) is what the GM sees instead of "the provider returned an error".
 * @param {object} o
 * @param {string} o.typeKey                      image type (prompt template, refs, size rules)
 * @param {string} o.apply                        id of a registered handler (e.g. "my-module.thing")
 * @param {{id:string, description?:string, name?:string, refs?:(Blob|string)[], editImage?:(Blob|string), width?:number,
 *   height?:number, aspectRatio?:(number|string), quality?:string, saveTo?:{dir:string, name:string}, payload?:object}[]} o.items
 *   id: [A-Za-z0-9_-]{1,64}, unique; editImage: the picture to edit, sent first at full size (refs are shrunk);
 *   payload: small JSON for the handler (kept in the batch record, a world setting every client reads: no secrets);
 *   secret: JSON for the handler kept only in the sending GM's browser (handler arg `secret`, null in another browser).
 *   The description is never stored in the record either (bugfix H-06).
 * @param {string} [o.provider] [o.model] [o.quality]  overrides for all items
 * @param {string} [o.imageSize]  Gemini size tier for all items, or "auto" (per item: the tier that reaches its planned pixel size)
 * @param {string} [o.thinkingLevel]  Gemini thinking level ("minimal" | "medium" | "high"; one the model lacks = its default)
 * @param {string} [o.promptTemplate]  the template for all items instead of the type's ({description}, {name}, {type})
 * @param {boolean} [o.transparent]  transparent background for all items (only models that take it; an item's own
 *   `transparent` wins), as generateImage's
 * @param {{maxEdge?:number, quality?:number, format?:string, passthrough?:boolean}} [o.output]  saved-file settings for all
 *   items (an item's own `output` wins), as generateImage's; without any the provider's bytes are saved untouched (as before)
 * @param {boolean} [o.pick]  the items are versions of ONE picture: they wait in the candidates folder for the GM's pick (the
 *   batches window / notification opens the picker) and only the chosen one goes to the handler, with `picked: true`
 * @param {string} [o.caller]
 * @returns {Promise<object>} the batch record ({id, status: "pending", estimatedCost, ...})
 */
export async function submitImageBatch(o = {}) {
  assertGM();
  const { typeKey, apply, items = [], provider, model, quality, imageSize, thinkingLevel, promptTemplate, transparent, output, pick = false } = o;
  if (!typeKey) throw new Error("typeKey is required.");
  if (!apply || !batchApplyHandler(apply)) throw new Error(`No batch handler "${apply}" is registered (registerBatchApply).`);
  if (!items.length) throw new Error("No items.");
  const virtual = getVirtualType(typeKey);
  const caller = o.caller ?? virtual?.owner ?? "api";
  // the same reference (Blob identity or path) is converted once, so the batch uploads it once (uniqueRefs)
  const ids = new WeakMap(); let nextId = 0;
  const idOf = (r) => { if (typeof r === "string") return `p:${r}`; if (!ids.has(r)) ids.set(r, `b:${nextId++}`); return ids.get(r); };
  const prepared = new Map();
  const out = [];
  let cfg0 = null;
  for (const it of items) {
    // 2026-12-09: the per-run overrides generateImage takes reach every item too (transparent was dropped: an alpha run
    // came back opaque); an item's own transparent / output win over the call's
    const cfg = configFor(typeKey, { width: it.width, height: it.height, aspectRatio: it.aspectRatio, provider, model, quality: it.quality ?? quality, imageSize, thinkingLevel, promptTemplate, transparent: it.transparent ?? transparent });
    // the caller's re-encode wishes (maxEdge / quality / format); `passthrough` or none (or only flags such as `raw`) = the
    // provider's bytes untouched at arrival, as before
    const out1 = it.output ?? output;
    const own = out1 && typeof out1 === "object" && !out1.passthrough ? callerOutput(out1) : {};
    if (cfg0 && (cfg.provider !== cfg0.provider || cfg.model !== cfg0.model)) throw new Error("All items of a batch must use one provider and model.");
    cfg0 ??= cfg;
    const refs = it.refs ?? [];
    const key = [it.editImage ? `e:${idOf(it.editImage)}` : "", ...refs.map(idOf)].join("|");
    if (!prepared.has(key)) {
      const extra = await toBlobs(refs);
      const conv = (await sendableRefs(cfg, await loadRefs(cfg.refs), extra)).refs;
      prepared.set(key, it.editImage ? [(await toBlobs([it.editImage]))[0], ...conv] : conv);
    }
    const sendRefs = prepared.get(key);
    if (virtual?.requiresRef && !sendRefs.length) throw new Error(`"${virtual.label}" needs a reference image.`);
    const prompt = renderPrompt(cfg.promptTemplate, {
      description: String(it.description ?? "").trim(), name: it.name ?? "", type: virtual?.label ?? typeKey.split(".").slice(1).join(".")
    }).trim();
    if (!prompt) throw new Error("Empty prompt.");
    out.push({
      id: String(it.id), prompt, refs: sendRefs, width: cfg.width, height: cfg.height, quality: cfg.quality,
      transparent: !!cfg.transparent, imageSize: cfg.imageSize, thinkingLevel: cfg.thinkingLevel,
      target: {},
      meta: {
        typeKey, name: it.name || it.id, description: String(it.description ?? "").trim().slice(0, 2000), apply, caller,
        ...(cfg.transparent ? { transparent: true } : {}),
        // saved-file settings recorded at submit (batch/apply.mjs applyExternal): the type's with the caller's over them
        ...(Object.keys(own).length ? { output: { ...recordedOutput(cfg), ...own } } : {}),
        ...(it.saveTo ? { saveTo: { dir: String(it.saveTo.dir ?? ""), name: String(it.saveTo.name ?? "") } } : {}),
        ...(it.payload ? { payload: it.payload } : {}),
        // bugfix H-06: JSON the handler gets back as `secret` ONLY in the browser that sent the partia (never in the world
        // setting; null elsewhere): for the GM's own words a handler needs (custom texts); the description is kept the same way
        ...(it.secret && typeof it.secret === "object" ? { secret: JSON.parse(JSON.stringify(it.secret)) } : {})
      }
    });
  }
  return submitBatch({ provider: cfg0.provider, model: cfg0.model, items: out, pick: !!pick && out.length > 1 });
}
