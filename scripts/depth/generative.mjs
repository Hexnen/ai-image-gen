// W6-I (owner: «zbuduj też od razu w depth opcję generacji modelem»): EXPERIMENTAL depth engine "generative". The source
// image goes as a reference to one of the module's own image models (an image EDIT call through generate-flow's
// executeGeneration: budget, limits, call log and the key from getKey, exactly like Fast mode) with a depth-map prompt.
// The returned picture is then treated like a model's depth output (post.mjs). Image models do not give geometrically
// consistent depth: proportions may drift and relative depth may be wrong, so the UI marks it experimental.
//
// Every call is paid: the caller ALWAYS gets an estimate and must confirm (deps.confirm) before the request. The same
// request can also go through the provider's Batch API (half price, later): depth/gen-batch.mjs builds its lines from
// genDepthConfig / genPrompt here; this sync path is unchanged.
// Pure except for the injected deps, so dev/test-depth-gen.mjs runs it in Node with stubs (no network, no key).
import { MODELS, getModel, fitSizeFor, fitOpenAIQuality, fitGeminiSize, fitGeminiThinking, geminiTierFor, geminiDims, supportsPerception } from "../providers/models.mjs";
import { planRef, openaiInputTokens, rulesFor, outputFamily, outputTokens, estimateRequest, DEFAULTS as EST } from "../image-cost.mjs";
import {
  GEN_PROMPT_DEFAULT, GEN_STYLE_PREFIX, GEN_GEMINI_FRAME, GEN_IMAGE_SIZE_AUTO, depthDefaults,
  NB3_DEPTH_PROMPT, NB3_DEPTH_TOP, NB3_DEPTH_TOP_INDOOR, NB3_DEPTH_TOP_OUTDOOR, DEPTH_PLACE_LINE, NB3_DEPTH_ANY, NB3_NORMALS_PROMPT, NB3_NORMALS_TOP, NB3_NORMALS_ANY
} from "../depth-settings.mjs";
import { pictureToDepth } from "./nb3.mjs";
import { pictureEmpty } from "./relief.mjs";
import { RUNWARE, RUNWARE_LABEL, DEPTH_SEND_EDGE, fitRunwareModel, runwareModel, sendSize, estimateTask } from "../runware/runware-core.mjs";

// 2026-12-06: engine "runware" = Runware's depth model (task controlNetPreprocess, model depth.runware.model; first build:
// gen.provider "runware" under the engine "generative", read as engine "runware" by normalizeDepth).
// It is a depth ESTIMATOR, so it keeps the picture's geometry (unlike an image model); same flow as the other providers:
// estimate -> GM's yes -> one paid call (deps.runware) -> picture kept -> imageToDepth -> alignment check in run.mjs.
// Convention: ControlNet depth guide images are near = white (the convention of the depth preprocessors ControlNet was
// trained on and of this module's own maps; Runware's docs do not state it: unverified with a real call). The guide image
// is 8-bit: post-processing (normalise, guided upsampling, smoothing) runs on it as on an image model's map, and the saved
// map is the usual 16-bit PNG + sidecar + index entry.
export const isRunwareDepth = (depth) => depth?.engine === RUNWARE;

/** The Runware request of one map: model, size sent (≤ DEPTH_SEND_EDGE) and the documented price. */
export function runwareDepthConfig(depth, src) {
  const model = fitRunwareModel("depth", depth?.runware?.model);
  const z = sendSize(src?.width, src?.height, DEPTH_SEND_EDGE);
  const est = estimateTask("depth", { model, w: z.width, h: z.height });
  return { provider: RUNWARE, model, width: z.width, height: z.height, usd: est.usd };
}

/** The confirmation's estimate object for a Runware map (same shape as genEstimate's, without tokens). */
export function runwareDepthEstimate(depth, src) {
  const c = runwareDepthConfig(depth, src);
  return {
    usd: c.usd, tokensUSD: null, outTokens: null, refTokens: null,
    ref: { width: c.width, height: c.height }, styleRef: null, size: { width: c.width, height: c.height },
    provider: RUNWARE, model: c.model, quality: "", imageSize: "", runware: true,
    modelLabel: runwareModel("depth", c.model)?.label ?? c.model, providerLabel: RUNWARE_LABEL, source: "table", samples: 0
  };
}

/** Reference tier for the source image: the largest one, ≤ 512 px (geometry matters more than tokens; the owner's tests
 *  sent the portrait at ≤ 512 px). */
export const GEN_REF_PURPOSE = "max";
/** W6-M: the optional style-example depth map goes at the same tier as the source (as in the owner's tests). */
export const GEN_STYLE_PURPOSE = "max";
/** Pixel budget of the requested depth image (same aspect as the source, then fitted to the model's size rules). */
export const GEN_AREA = 1024 * 1024;
/** W6-M: default cap of the longest output side (square 1024×1024, 9:16 → 720×1280 as in the owner's tests). */
export const GEN_MAX_LONG = 1280;

/** Models of a provider that take a reference image (all catalogue entries do today; OpenRouter entries have no caps). */
export const genModelsFor = (provider) => (MODELS[provider] ?? []).filter((m) => (m.maxRefs ?? 14) >= 1);

/**
 * W6-M: output size of the depth image from the SOURCE's shape. About GEN_AREA pixels with the source's aspect, the
 * longest side capped at `maxLong`, then fitted to the model's rules (OpenAI: sides ×16, 655 360-8 294 400 px, < 3:1;
 * the pixel minimum wins over the cap for very narrow images; Gemini / OpenRouter: nearest supported aspect).
 * Square → 1024×1024, 9:16 → 720×1280, 2:3 → 832×1248.
 * @returns {{width:number, height:number}}
 */
export function genOutputSize(provider, model, srcW, srcH, maxLong = GEN_MAX_LONG) {
  const sw = Math.max(1, Number(srcW) || 1024), sh = Math.max(1, Number(srcH) || 1024);
  const ar = sw / sh;
  let w = Math.sqrt(GEN_AREA * ar), h = Math.sqrt(GEN_AREA / ar);
  const cap = Math.max(16, Number(maxLong) || GEN_MAX_LONG);
  if (Math.max(w, h) > cap) { const k = cap / Math.max(w, h); w *= k; h *= k; }
  // ×16 by flooring the side that would otherwise exceed the cap, rounding the other (keeps the long side ≤ cap)
  const r16 = (v) => Math.max(16, Math.round(v / 16) * 16);
  const f16 = (v) => Math.max(16, Math.floor(v / 16) * 16);
  if (w >= h) { w = Math.min(r16(w), f16(cap)); h = r16(h); } else { h = Math.min(r16(h), f16(cap)); w = r16(w); }
  const fit = fitSizeFor(provider, model, w, h);
  return { width: fit.width, height: fit.height };
}

/**
 * Share of the source's pixels a depth map's Gemini tier must reach (models.mjs geminiTierFor `fill`): a depth map is smooth
 * and the post-processing upsamples it along the picture's own edges (guided filter), so ~0.77 of the source's side is
 * enough; under that the map goes soft (the 1280x720 map of a 4096 px scene: 0.31 of the side, smeared in parallax).
 */
export const GEN_TIER_FILL = 0.6;

/**
 * The Gemini size tier and the REAL picture size of a depth map for a source of `src` size (2026-12-09, Nano Banana 3):
 * `imageSize` "auto" = the smallest tier whose picture covers GEN_TIER_FILL of the source as read (models.mjs geminiTierFor:
 * a 4096x2304 scene map -> NB3 4K 5440x3060, a 1024x1536 portrait -> 1K 832x1248), any other tier = that one as the model has it.
 * The size is the model's table row for the source's nearest aspect (what Gemini returns), not a square edge reshaped.
 * @returns {{imageSize:string, width:number|null, height:number|null, auto:boolean}}
 */
export function genGeminiSize(model, imageSize, src) {
  const sw = Math.max(1, Number(src?.width) || 1024), sh = Math.max(1, Number(src?.height) || 1024);
  const auto = imageSize === GEN_IMAGE_SIZE_AUTO;
  const tier = auto ? geminiTierFor(model, sw, sh, "", GEN_TIER_FILL) : fitGeminiSize(model, imageSize);
  const d = geminiDims(model, tier, sw, sh);
  return { imageSize: tier, width: d?.width ?? null, height: d?.height ?? null, auto };
}

/**
 * Generation config for one depth call: the chosen provider/model (falling back to the provider's first model), quality /
 * Gemini size fitted to the model, size with the source's aspect inside the model's rules, no type references,
 * no transparency, nothing optimised on save (the result never goes to disk as an image).
 * 2026-12-09 (Nano Banana 3): Gemini takes `gen.imageSize` ("auto" = from the source's size, genGeminiSize) and
 * `gen.thinkingLevel` (fitted to the model's levels); width / height are the picture Gemini returns at that tier and aspect
 * (`maxLong` is OpenAI's cap: a Gemini tier fixes the pixel count). `autoSize` says the tier was picked from the source.
 */
/**
 * 2026-12-09 (NB3 dense perception, schema v7): what a run of `depth` on the model of `cfg` asks for. Only a model with
 * `perception` (Nano Banana 3 directly) reads gen.code / gen.normals: `metric` = its metric-depth task (rainbow, PNG, decoded by
 * nb3.mjs; the GM's grey prompt and the style example are not sent), `normals` = a second call for the surface normals.
 * Every other model: {metric: false, normals: false}, i.e. exactly the request it sent before.
 */
export function perceptionOf(depth, cfg) {
  const on = !!cfg && supportsPerception(cfg.provider, cfg.model);
  const g = depth?.gen ?? {};
  return { metric: on && g.code !== "grey", normals: on && g.normals !== false };
}

/** Does a run send the style example (gen.styleRef set, not Runware, not NB3's metric task)? */
export const genStyleUsed = (depth, cfg) => !!String(depth?.gen?.styleRef ?? "").trim() && !isRunwareDepth(depth) && !perceptionOf(depth, cfg).metric;

export function genDepthConfig(depth, src) {
  const g = depth?.gen ?? {};
  // Runware: no image-model fields (a batch refuses it: Runware has no Batch API)
  if (isRunwareDepth(depth)) {
    const c = runwareDepthConfig(depth, src);
    return { provider: RUNWARE, model: c.model, width: c.width, height: c.height, quality: "", imageSize: "", thinkingLevel: "", transparent: false, refs: [], refPurposes: [], promptTemplate: "{description}", defaultMode: "fast", defaultCount: 1, outMaxEdge: 0 };
  }
  const provider = MODELS[g.provider] ? g.provider : "openai";
  const list = genModelsFor(provider);
  // an unknown model falls back to the depth default (GPT Image 2.5 Sunburst since schema v4) when the provider has it, else the provider's first
  const dflt = depthDefaults().gen;
  const fallback = provider === dflt.provider && list.some((m) => m.id === dflt.model) ? dflt.model : list[0]?.id;
  const model = list.some((m) => m.id === g.model) ? g.model : fallback;
  if (!model) throw new Error(`No image model of ${provider} takes a reference image.`);
  const fit = genOutputSize(provider, model, src?.width, src?.height, g.maxLong ?? GEN_MAX_LONG);
  const gem = provider === "gemini" ? genGeminiSize(model, g.imageSize, src) : null;
  const cfg = {
    provider, model, width: gem?.width ?? fit.width, height: gem?.height ?? fit.height,
    // W6-M: an unknown quality falls back to the depth default (low), not the model's image default (medium)
    quality: provider === "openai" ? fitOpenAIQuality(model, getModel("openai", model)?.qualities?.includes(g.quality) ? g.quality : dflt.quality) : (g.quality || "medium"),
    // OpenRouter takes no size tier (its "auto" / "" read as the old "1K", never sent)
    imageSize: gem ? gem.imageSize : (g.imageSize && g.imageSize !== GEN_IMAGE_SIZE_AUTO ? g.imageSize : "1K"),
    autoSize: !!gem?.auto,
    // a depth map is never see-through: a Gemini model with native alpha (NB3) is asked for an opaque picture (edits keep
    // alpha otherwise; a transparent pixel would read as black = farthest). OpenAI requests are unchanged.
    ...(gem ? { opaque: true } : {}),
    thinkingLevel: gem ? fitGeminiThinking(model, g.thinkingLevel) : "",
    transparent: false, refs: [], refPurposes: [], refPurpose: GEN_REF_PURPOSE, refMaxEdge: EST.maxEdge,
    promptTemplate: "{description}", defaultMode: "fast", defaultCount: 1, outMaxEdge: 0
  };
  // v7: NB3's metric depth comes as a lossless PNG (a JPEG's colour subsampling corrupts the colour code); a grey map as before
  if (perceptionOf(depth, cfg).metric) cfg.png = true;
  return cfg;
}

/** A Gemini image model (directly, or Google's through OpenRouter): its picture is a size tier, the framing is said in words. */
const geminiLike = (provider, model) => provider === "gemini" || (provider === "openrouter" && /^google\//i.test(String(model ?? "")));

/**
 * The prompt sent. W6-M: with a style example (`{style: true}`) the owner's style prefix goes first, then the depth prompt
 * (image 1 = the source, image 2 = the style example: the order of the references in the request).
 * 2026-12-09: `cfg` = the run's genDepthConfig; for a Gemini model GEN_GEMINI_FRAME follows the depth prompt (also after a
 * GM's own prompt: it is about the picture's frame, not the map's look). OpenAI prompts are unchanged.
 */
/** A run's `view` ("top", "indoor", "outdoor" or "top:indoor" …) -> {top, place}. */
export function viewParts(view) {
  const parts = String(view ?? "").split(":");
  return { top: parts.includes("top"), place: parts.find((p) => p === "indoor" || p === "outdoor") ?? "" };
}
export function genPrompt(depth, { style = false, cfg = null, view = "" } = {}) {
  // v7: NB3's metric depth task: its own fixed prompt (the colour scale is the decoder's), no style prefix, no grey prompt;
  // `view` "top" = a top-down battle map (the scene map), else any picture
  const { top, place } = viewParts(view);
  if (perceptionOf(depth, cfg).metric) {
    const topLine = place === "indoor" ? NB3_DEPTH_TOP_INDOOR : place === "outdoor" ? NB3_DEPTH_TOP_OUTDOOR : NB3_DEPTH_TOP;
    const line = top ? topLine : place ? `${NB3_DEPTH_ANY} ${DEPTH_PLACE_LINE[place]}` : NB3_DEPTH_ANY;
    return `${NB3_DEPTH_PROMPT} ${line}`;
  }
  let p = String(depth?.gen?.prompt ?? "").trim() || GEN_PROMPT_DEFAULT;
  if (place) p = `${p}\n\n${DEPTH_PLACE_LINE[place]}`;
  if (geminiLike(cfg?.provider, cfg?.model)) p = `${p}\n\n${GEN_GEMINI_FRAME}`;
  return style ? `${GEN_STYLE_PREFIX}\n\n${p}` : p;
}

/** v7: the prompt of NB3's surface-normals call (`view` as genPrompt's). */
export const genNormalsPrompt = (view = "") => `${NB3_NORMALS_PROMPT} ${viewParts(view).top ? NB3_NORMALS_TOP : NB3_NORMALS_ANY}`;

/**
 * v7: the paid calls of ONE depth map, in order: the depth picture, then (NB3 with normals) the surface normals of the same source.
 * Each: {kind: "depth" | "normals", prompt, refs (images sent)}. Every price of a map (the run's question, the scene run window,
 * the readiness board, a batch's lines) adds these up, so the price always covers both calls.
 */
export function genCalls(depth, cfg, { style = false, view = "" } = {}) {
  const st = !!style && !perceptionOf(depth, cfg).metric;
  const calls = [{ kind: "depth", prompt: genPrompt(depth, { style: st, cfg, view }), refs: st ? 2 : 1 }];
  if (perceptionOf(depth, cfg).normals) calls.push({ kind: "normals", prompt: genNormalsPrompt(view), refs: 1 });
  return calls;
}

/**
 * v7: estimateInfo of every call of a map added up ({display, limit, source, n} like one call's; `calls` = how many).
 * `estimate(cfg, refCount, mode, {promptChars})` = generate-flow.mjs estimateInfo (or the run's deps.estimate without `mode`).
 */
export function genCallsEstimate(estimate, cfg, calls, mode = "sync") {
  let display = 0, limit = 0, source = "table", n = 0, unknown = false;
  const parts = [];
  calls.forEach((c, i) => {
    const r = estimate(cfg, c.refs, mode, { promptChars: c.prompt.length });
    parts.push({ kind: c.kind, usd: Number.isFinite(r?.display) ? r.display : null });
    if (!Number.isFinite(r?.display)) unknown = true;
    display += r?.display ?? 0; limit += r?.limit ?? r?.display ?? 0;
    if (i === 0) { source = r?.source ?? "table"; n = r?.n ?? 0; }
  });
  return { display: unknown ? null : display, limit: unknown ? null : limit, source, n, calls: calls.length, parts };
}

/**
 * Token / USD breakdown of the request for the confirmation (OpenAI rules: the reference is planned like W6-D sends it).
 * `tableUSD` is the module's own estimate (estimateInfo: learned median or table) and is the number shown as the cost.
 * W6-M: `style` = size of the optional style-example image ({width, height}); its tokens are added to `refTokens`.
 */
export function genEstimate(cfg, src, tableUSD, { inPrice = EST.inPrice, outPrice = EST.outPrice } = {}, style = null) {
  const rules = rulesFor(cfg.provider, cfg.model);
  const plan = planRef({ width: src.width, height: src.height }, { rules, purpose: GEN_REF_PURPOSE, maxEdge: cfg.refMaxEdge });
  const splan = style ? planRef({ width: style.width, height: style.height }, { rules, purpose: GEN_STYLE_PURPOSE, maxEdge: cfg.refMaxEdge }) : null;
  const fam = outputFamily(cfg.provider, cfg.model);
  const out = fam ? outputTokens(fam, cfg.quality, cfg.width, cfg.height) : null;
  const tok = (p) => openaiInputTokens(p.width, p.height).tokens;
  const refList = rules === "openai" ? [tok(plan), ...(splan ? [tok(splan)] : [])] : null;
  const refTok = refList ? refList.reduce((a, b) => a + b, 0) : null;
  const req = out != null ? estimateRequest({ outTokens: out, refTokens: refList ?? [], count: 1, inPrice, outPrice }) : null;
  return {
    usd: Number.isFinite(tableUSD) ? tableUSD : (req?.perImage ?? null),
    tokensUSD: req?.perImage ?? null,
    outTokens: out, refTokens: refTok,
    ref: { width: plan.width, height: plan.height },
    styleRef: splan ? { width: splan.width, height: splan.height } : null,
    size: { width: cfg.width, height: cfg.height },
    provider: cfg.provider, model: cfg.model, quality: cfg.quality, imageSize: cfg.imageSize,
    ...(cfg.provider === "gemini" ? { thinkingLevel: cfg.thinkingLevel, autoSize: !!cfg.autoSize } : {}),
    modelLabel: getModel(cfg.provider, cfg.model)?.label ?? cfg.model
  };
}

const cancelled = () => Object.assign(new Error("Cancelled."), { name: "AbortError", cancelled: true });

/**
 * Run the generative engine.
 * @param {{depth:object, typeKey?:string, name:string, img:{w:number,h:number,blob:Blob}, style?:{w:number,h:number,blob:Blob,path?:string}|null}} o
 *   style = the loaded style-example depth map (W6-M, optional): sent as the SECOND reference with GEN_STYLE_PREFIX
 * @param {{estimate:(cfg:object, refCount:number, o?:{promptChars:number})=>{display:number,source:string,n:number}, execute:(args:object)=>Promise<{candidates:{blob:Blob,cost:number}[],cost:number}>,
 *   runware?:(args:{model:string, img:object, size:{w:number,h:number}, estimate:number, name:string, typeKey:string})=>Promise<{blob:Blob,cost:number}>,
 *   confirm:(est:object)=>Promise<boolean>, decode:(blob:Blob)=>Promise<{rgba:Uint8ClampedArray,w:number,h:number}>, prices?:object, signal?:AbortSignal,
 *   keep?:(blob:Blob)=>Promise<string|null>, keepNormals?:(blob:Blob)=>Promise<string|null>}} deps
 *   v7 (NB3 perception): `view` ("top" = a top-down battle map) picks the perception prompts' scene line; with normals the GM's
 *   ONE yes covers both calls (the estimate adds them up: `estimate.calls` 2, `estimate.normals` true); the normals call runs only
 *   after the depth picture is kept and only while the window is open; its picture is kept by `keepNormals`; a failed normals
 *   call never loses the depth (result `normals.error`).
 *   W6-R: `signal` (the window) cancels BEFORE the paid call (checked before and after the confirmation); once the request
 *   is sent it is not aborted (the picture is paid for). `keep(blob)` stores the returned picture (e.g. under
 *   `_candidates/`) BEFORE anything else touches it; every error after the paid call carries `e.recover`
 *   ({blob, candidatePath, cost, estimate, returned?}) so the caller can save it again without paying. A window closed
 *   during the call -> the picture is kept, then AbortError (with `recover`), no post-processing.
 * @returns {Promise<{D:Float32Array, cost:number, estimate:object, returned:{w:number,h:number}, ms:number, blob:Blob, candidatePath:string|null, keepError:string|null,
 *   code:"metric"|"grey", metric:object|null, normals:{blob:Blob|null, candidatePath:string|null, cost:number, error:string|null}|null}>}
 */
export async function runGenerativeDepth({ depth, typeKey = "", name = "image", img, style = null, view = "" }, deps) {
  if (!img?.blob || !(img.w > 0) || !(img.h > 0)) throw new Error("No source image.");
  if (style && (!style.blob || !(style.w > 0) || !(style.h > 0))) throw new Error("The style example image could not be read.");
  if (deps.signal?.aborted) throw cancelled();
  const rw = isRunwareDepth(depth);
  if (rw) style = null;   // Runware's depth model takes no style example
  const cfg = rw ? null : genDepthConfig(depth, { width: img.w, height: img.h });
  // v7: NB3's metric task takes no style example (its colour code is fixed)
  const perc = rw ? { metric: false, normals: false } : perceptionOf(depth, cfg);
  if (perc.metric) style = null;
  const refs = style ? [img.blob, style.blob] : [img.blob];
  const purposes = style ? [GEN_REF_PURPOSE, GEN_STYLE_PURPOSE] : [GEN_REF_PURPOSE];
  // the prompt is priced too (its text tokens; a Gemini call ~800 characters with the frame line)
  const calls = rw ? [] : genCalls(depth, cfg, { style: !!style, view });
  const prompt = rw ? "" : calls[0].prompt;
  let estimate;
  if (rw) estimate = runwareDepthEstimate(depth, { width: img.w, height: img.h });
  else {
    const info = genCallsEstimate((c, n, _mode, o) => deps.estimate(c, n, o), cfg, calls);
    estimate = genEstimate(cfg, { width: img.w, height: img.h }, info?.display, deps.prices, style ? { width: style.w, height: style.h } : null);
    if (style) estimate.stylePath = style.path ?? "";
    estimate.source = info?.source ?? "table";
    estimate.samples = info?.n ?? 0;
    if (perc.metric) estimate.metric = true;
    if (perc.normals) { estimate.normals = true; estimate.calls = calls.length; estimate.parts = info?.parts; }
  }
  // ALWAYS ask: a paid call never starts without the GM's yes for this exact estimate
  const ok = await deps.confirm(estimate);
  if (ok !== true) throw cancelled();
  if (deps.signal?.aborted) throw cancelled();   // W6-R: window closed while the confirmation was open: nothing sent
  const t0 = Date.now();
  if (rw && typeof deps.runware !== "function") throw new Error("Runware depth is not available here.");
  const res = rw ? await (async () => {
    const r = await deps.runware({ model: estimate.model, img, size: { w: estimate.size.width, h: estimate.size.height }, estimate: estimate.usd, name, typeKey });
    return { candidates: [{ blob: r.blob, cost: r.cost }], cost: r.cost };
  })() : await deps.execute({
    doc: { name: `${name} (depth)`, type: "depth", documentName: "", uuid: undefined },
    description: "depth map", key: typeKey || "depth.generative", cfg, prompt,
    meta: { system: "depth", docType: "depth", name, typeKey },
    // W6-R: no signal here: an aborted fetch after the request left would lose a picture that is already paid for
    count: 1, extraRefs: refs, extraRefPurposes: purposes, runKind: "fast", caller: "depth"
  });
  const cand = res?.candidates?.[0];
  if (!cand?.blob) throw new Error("The image model returned no picture.");
  let cost = res.cost ?? cand.cost ?? 0;
  // W6-R: the paid picture is stored before anything can fail
  let candidatePath = null, keepError = null;
  if (deps.keep) {
    try { candidatePath = (await deps.keep(cand.blob)) ?? null; }
    catch (e) { keepError = String(e?.message ?? e); }
  }
  // the call log learns which picture the call made (Pracownia's thumbnail)
  if (candidatePath && cand.logId && deps.note) { try { await deps.note(cand.logId, candidatePath); } catch { /* log only */ } }
  const recover = { blob: cand.blob, candidatePath, keepError, cost, estimate };
  const fail = (e) => Object.assign(e instanceof Error ? e : new Error(String(e)), { recover });
  if (deps.signal?.aborted) throw fail(cancelled());
  // v7: the surface normals (NB3): a second call of the same source, after the depth picture is safe; its failure keeps the depth
  let normals = null;
  if (perc.normals) {
    normals = { blob: null, candidatePath: null, cost: 0, error: null };
    try {
      const nr = await deps.execute({
        doc: { name: `${name} (normals)`, type: "depth", documentName: "", uuid: undefined },
        description: "normal map", key: typeKey || "depth.generative", cfg: { ...cfg, png: true }, prompt: calls[1].prompt,
        meta: { system: "depth", docType: "depth", name, typeKey, normals: true },
        count: 1, extraRefs: [img.blob], extraRefPurposes: [GEN_REF_PURPOSE], runKind: "fast", caller: "depth"
      });
      const nc = nr?.candidates?.[0];
      normals.cost = nr?.cost ?? nc?.cost ?? 0;
      if (!nc?.blob) throw new Error("The image model returned no normals picture.");
      normals.blob = nc.blob;
      if (deps.keepNormals) {
        try { normals.candidatePath = (await deps.keepNormals(nc.blob)) ?? null; }
        catch (e) { console.warn("moinens-ai-gen | depth: normals picture not kept", e); }
      }
    } catch (e) {
      normals.error = String(e?.message ?? e);
      normals.cost = normals.cost || Number(e?.cost) || 0;
    }
    cost += normals.cost;
    recover.cost = cost;
    recover.normals = normals.blob ? { blob: normals.blob, candidatePath: normals.candidatePath } : null;
    if (deps.signal?.aborted) throw fail(cancelled());
  }
  const ms = Date.now() - t0;
  let pic;
  try { pic = await deps.decode(cand.blob); } catch (e) { throw fail(e); }
  if (!(pic?.w > 0 && pic?.h > 0) || pic.rgba?.length < pic.w * pic.h * 4) throw fail(new Error("The returned picture could not be read."));
  recover.returned = { w: pic.w, h: pic.h };
  // 2026-12-06: an empty reply (fully transparent, or one grey) is no map: stopped here, never saved (the paid picture is kept)
  if (pictureEmpty(pic.rgba, pic.w, pic.h)) throw fail(Object.assign(new Error("The depth model returned an empty picture; nothing was saved."), { code: "emptyReply" }));
  // v7: one reader for every depth picture (a rainbow = NB3's metric depth decoded exactly, else its brightness as before)
  let r;
  try { r = pictureToDepth(pic.rgba, pic.w, pic.h, img.w, img.h); } catch (e) { throw fail(e); }
  return { D: r.D, code: r.code, metric: r.info, cost, estimate, returned: { w: pic.w, h: pic.h }, ms, blob: cand.blob, candidatePath, keepError, normals };
}

// ---------------------------------------------------------------- the surface normals on their own (2026-12-14)
// Depth and normals are two generations the GM picks separately (passes.mjs). A normals run alone is the same second call
// runGenerativeDepth makes, on a model with `perception`; run.mjs runNormals attaches its picture to an existing depth map.

/** The image models that draw surface normals: [{provider, id, label}]. */
export const normalsModels = () => (MODELS.gemini ?? []).filter((m) => m.perception === true).map((m) => ({ provider: "gemini", id: m.id, label: m.label ?? m.id }));

/**
 * The settings of a normals call made from `depth`: its own image model when that one draws normals (with its tier and
 * thinking), else the first model that does; `own` = this run's choice ({model, imageSize, thinkingLevel}) over it.
 */
export function normalsDepthOf(depth, own = null) {
  const g = depth?.gen ?? {};
  const base = supportsPerception(g.provider, g.model) ? { provider: g.provider, model: g.model, imageSize: g.imageSize, thinkingLevel: g.thinkingLevel }
    : { provider: "gemini", model: normalsModels()[0]?.id, imageSize: GEN_IMAGE_SIZE_AUTO, thinkingLevel: depthDefaults().gen.thinkingLevel };
  const pick = Object.fromEntries(["model", "imageSize", "thinkingLevel"].filter((k) => own?.[k]).map((k) => [k, own[k]]));
  return { ...depth, engine: "generative", gen: { ...g, ...base, ...pick, normals: true } };
}

/**
 * Run ONE normals call: estimate (`normalsOnly`), the GM's yes (deps.confirm), deps.execute, the picture kept
 * (deps.keepNormals) before anything else. `depth` = normalsDepthOf's result. Errors after the call carry nothing to pay twice:
 * the picture is returned as soon as it exists.
 * @returns {Promise<{blob:Blob, candidatePath:string|null, cost:number, estimate:object}>}
 */
export async function runGenerativeNormals({ depth, typeKey = "", name = "image", img, view = "" }, deps) {
  if (!img?.blob || !(img.w > 0) || !(img.h > 0)) throw new Error("No source image.");
  if (deps.signal?.aborted) throw cancelled();
  const cfg = genDepthConfig(depth, { width: img.w, height: img.h });
  if (!supportsPerception(cfg.provider, cfg.model)) throw Object.assign(new Error(`${cfg.model} does not draw surface normals.`), { code: "normalsModel" });
  const call = { kind: "normals", prompt: genNormalsPrompt(view), refs: 1 };
  const info = genCallsEstimate((c, n, _mode, o) => deps.estimate(c, n, o), cfg, [call]);
  const estimate = { ...genEstimate(cfg, { width: img.w, height: img.h }, info.display, deps.prices), source: info.source, samples: info.n, normalsOnly: true };
  if ((await deps.confirm(estimate)) !== true) throw cancelled();
  if (deps.signal?.aborted) throw cancelled();
  const res = await deps.execute({
    doc: { name: `${name} (normals)`, type: "depth", documentName: "", uuid: undefined },
    description: "normal map", key: typeKey || "depth.generative", cfg: { ...cfg, png: true }, prompt: call.prompt,
    meta: { system: "depth", docType: "depth", name, typeKey, normals: true },
    count: 1, extraRefs: [img.blob], extraRefPurposes: [GEN_REF_PURPOSE], runKind: "fast", caller: "depth"
  });
  const cand = res?.candidates?.[0];
  if (!cand?.blob) throw new Error("The image model returned no normals picture.");
  let candidatePath = null;
  if (deps.keepNormals) {
    try { candidatePath = (await deps.keepNormals(cand.blob)) ?? null; }
    catch (e) { console.warn("moinens-ai-gen | depth: normals picture not kept", e); }
  }
  return { blob: cand.blob, candidatePath, cost: res.cost ?? cand.cost ?? 0, estimate };
}
