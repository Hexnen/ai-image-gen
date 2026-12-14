// 2026-12-14 (owner: the normals need their own tab; "the user does not know what is going on and cannot pick only one
// generation"): a depth run window offers TWO generations, the depth map and the surface normals, each on its own or both.
// Here: what one choice costs and which paid calls it makes, and the texts both windows (scene-depth-run.mjs, depth-app.mjs)
// show for it. Pure enough for Node (dev/test-depth-passes.mjs): no document is touched.
//
// Both ticked and the depth model draws normals (Nano Banana 3) = "together": the one run that always made both (generative.mjs
// genCalls, one question for both calls). Any other pairing = the depth run first, then a normals-only run (run.mjs runNormals).
import { genDepthConfig, genEstimate, genCalls, genCallsEstimate, genStyleUsed, perceptionOf, isRunwareDepth, runwareDepthEstimate, normalsDepthOf } from "./generative.mjs";
import { estimateInfo } from "../generate-flow.mjs";
import { supportsBatchFor, noBatchReason } from "../providers/index.mjs";
import { fmtSafe as F, loc as L } from "../ui-kit/util.mjs";

/** The size a style example is costed at before it is read (as the Depth tab does: a square 1024). */
const STYLE_SAMPLE = Object.freeze({ width: 1024, height: 1024 });

/** The price object of one image-model run (one call, or two: NB3's depth + normals). */
function priced(cfg, src, calls, mode, { estimate, prices, style = null }) {
  const batch = mode === "batch";
  const info = genCallsEstimate(estimate, cfg, calls, batch ? "batch" : "sync");
  const est = genEstimate(cfg, src, info.display, prices, style);
  return {
    info,
    est: {
      ...est, paid: true, mode: batch ? "batch" : "now", limit: info.limit, source: info.source, samples: info.n,
      ...(batch && est.tokensUSD != null ? { tokensUSD: est.tokensUSD / 2 } : {}),
      canBatch: supportsBatchFor(cfg.provider, cfg.model), noBatchReason: noBatchReason(cfg.provider, cfg.model)
    }
  };
}

/**
 * The price of one depth run of `depth` (normalised, the run's choice applied) for a source of `src` size, Now or Batch:
 * the request the engine sends (generative.mjs genDepthConfig / genPrompt: model, quality, Gemini tier and thinking, the
 * prompt's length), priced by estimateInfo (learned median or table). Browser = free; Runware = its documented price.
 * A run with `gen.normals` on a model that draws them prices both calls.
 * @returns {object} genEstimate's object + {paid, mode, limit, canBatch, noBatchReason} (browser: {paid:false, usd:0})
 */
export function sceneDepthEstimate(depth, src, mode = "now", { estimate = estimateInfo, prices, view = "" } = {}) {
  if (depth?.engine === "browser") return { paid: false, usd: 0, mode: "now", canBatch: false };
  if (isRunwareDepth(depth)) return { ...runwareDepthEstimate(depth, src), paid: true, mode: "now", canBatch: false, noBatchReason: "provider" };
  const cfg = genDepthConfig(depth, src);
  const style = genStyleUsed(depth, cfg) ? STYLE_SAMPLE : null;
  // v7: every call of the map (NB3: the depth and the normals), each with its own prompt's length
  const { est, info } = priced(cfg, src, genCalls(depth, cfg, { style: !!style, view }), mode, { estimate, prices, style });
  const perc = perceptionOf(depth, cfg);
  return { ...est, ...(perc.metric ? { metric: true } : {}), ...(perc.normals ? { normals: true, calls: info.calls, parts: info.parts } : {}) };
}

/** The price of a normals-only run (`depth` = normalsDepthOf's settings). */
export function normalsEstimate(depth, src, mode = "now", { estimate = estimateInfo, prices, view = "" } = {}) {
  const cfg = genDepthConfig(depth, src);
  const calls = genCalls(depth, cfg, { view }).filter((c) => c.kind === "normals");
  return { ...priced(cfg, src, calls, mode, { estimate, prices }).est, normalsOnly: true };
}

/** Does a run of `depth` (an image model with `perception`) draw the normals in the same run? */
export function drawsNormals(depth, src) {
  if (depth?.engine !== "generative") return false;
  const d = { ...depth, gen: { ...depth.gen, normals: true } };
  return perceptionOf(d, genDepthConfig(d, src)).normals;
}

/** Should a window start with the normals ticked? As a run did before the tick existed: the depth model draws them and its setting is on. */
export const normalsByDefault = (depth, src) => depth?.gen?.normals !== false && drawsNormals(depth, src);

/**
 * The size a normals run reads the picture at: the map's own size when they go to an existing map (they are saved at it, a
 * bigger request buys nothing). `target` = run.mjs normalsTarget's answer; with a new depth map in the run: `src`.
 */
export function normalsSource(src, target, depthOn) {
  if (depthOn || !target?.ok) return src;
  const k = Math.min(1, Math.max(...target.size) / Math.max(src.width, src.height));
  return { width: Math.max(1, Math.round(src.width * k)), height: Math.max(1, Math.round(src.height * k)) };
}

/**
 * One window choice -> its calls and their price.
 * @param {object} o  depth = the run's normalised settings; src = {width, height} as read; mode "now" | "batch";
 *   depthOn / normalsOn = the two ticks; normalsGen = {model, imageSize, thinkingLevel} of a normals run of its own
 * @returns {{together:boolean, depth:object|null, normals:object|null, asks:object[], usd:number, calls:number, paid:boolean,
 *   canBatch:boolean, blocker:object|null}}
 *   depth / normals = each tab's price (null = not ticked); asks = the GM's yes per run that is made, in order (their sum is
 *   `usd`); canBatch = there is an image-model call and every one of them has a Batch API (blocker = the one that has not)
 */
export function planPasses({ depth, src, mode = "now", view = "", depthOn = true, normalsOn = false, normalsGen = null, normalsSrc = src, prices, estimate = estimateInfo } = {}) {
  const o = { estimate, prices, view };
  const imageDepth = depthOn && depth.engine === "generative";
  const together = depthOn && normalsOn && drawsNormals(depth, src);
  const withNormals = (on) => ({ ...depth, gen: { ...depth.gen, normals: on } });
  const dEst = depthOn ? sceneDepthEstimate(withNormals(false), src, imageDepth ? mode : "now", o) : null;
  const nEst = normalsOn ? normalsEstimate(normalsDepthOf(depth, together ? null : normalsGen), together ? src : normalsSrc, mode, o) : null;
  const asks = together ? [sceneDepthEstimate(withNormals(true), src, mode, o)] : [dEst, nEst].filter((e) => e?.paid);
  const image = [imageDepth ? dEst : null, nEst].filter(Boolean);
  const blocker = image.find((e) => !e.canBatch) ?? null;
  return {
    together, depth: dEst, normals: nEst, asks,
    usd: asks.reduce((s, e) => s + (e.usd ?? 0), 0),
    calls: (dEst?.paid ? 1 : 0) + (nEst ? 1 : 0), paid: asks.length > 0,
    canBatch: image.length > 0 && !blocker, blocker
  };
}

/** The cost line of one tab (`e` = plan.depth / plan.normals). Plain text. */
export function passCostText(e, fmtUsd) {
  if (!e) return L("AIIMG.Pass.Off");
  if (!e.paid) return L("AIIMG.SceneDepthRun.Free");
  return F("AIIMG.SceneDepthRun.Price", { model: e.modelLabel ?? "", w: e.size?.width ?? "", h: e.size?.height ?? "", usd: fmtUsd(e.usd ?? 0) })
    + (e.provider === "gemini" ? ` · ${F("AIIMG.Depth.GenTierLine", { tier: e.imageSize })}` : "");
}

/** The short price on a tab's handle ("" = not ticked). */
export const passBadge = (e, fmtUsd) => (!e ? "" : !e.paid ? L("AIIMG.Pass.FreeShort") : fmtUsd(e.usd ?? 0));

/** What Run will do, over both tabs: names, total and the number of paid calls. Plain text. */
export function passSummary(plan, fmtUsd) {
  const what = [plan.depth ? L("AIIMG.Pass.Depth.Tab") : "", plan.normals ? L("AIIMG.Pass.Normals.Tab") : ""].filter(Boolean).join(" + ");
  if (!what) return L("AIIMG.Pass.Nothing");
  if (!plan.paid) return F("AIIMG.Pass.SummaryFree", { what });
  return F("AIIMG.Pass.Summary", { what, usd: fmtUsd(plan.usd), calls: plan.calls });
}

/**
 * What the normals tab says about the map they go to. `target` = run.mjs normalsTarget's answer (null = not known yet).
 * `blocked` = normals alone cannot run.
 */
export function normalsTargetText(target, { depthOn = false } = {}) {
  if (depthOn) return { text: L("AIIMG.Pass.Normals.ToNew"), blocked: false };
  if (!target) return { text: "", blocked: true };
  if (!target.ok) return { text: L(`AIIMG.Pass.Normals.No.${target.why}`), blocked: true };
  const file = String(target.depthPath).split("/").pop();
  return { text: F(target.hasNormals ? "AIIMG.Pass.Normals.Replace" : "AIIMG.Pass.Normals.ToActive", { file }), blocked: false };
}

/** Picture size of a Data path / URL (an <img> reads only what it needs), else `fallback`. */
export async function pictureSize(src, fallback = { width: 1024, height: 1536 }) {
  try {
    const img = new Image();
    img.src = /^(https?:|data:|blob:)/.test(src) ? src : foundry.utils.getRoute(src);
    await img.decode();
    if (img.naturalWidth > 0 && img.naturalHeight > 0) return { width: img.naturalWidth, height: img.naturalHeight };
  } catch { /* the fallback */ }
  return fallback;
}
