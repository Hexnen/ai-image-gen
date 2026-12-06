// 2026-11-30 character pipeline, phase 1: the runner (Foundry side). One run per actor portrait, started by "Użyj tej"
// (pick-app.mjs) or from the API. Runs are queued and execute strictly one after another on this GM's page (one GPU
// model in memory at a time: ToonOut, then the depth model). Rules (dev/ux-character-flow.md §3.5-3.6):
//  - free steps run by themselves; a paid step runs only within the amount the GM approved with the main button (+2 %),
//    otherwise it stops at "Do akceptacji" and waits for a click; a paid step is never retried by itself
//  - a lost GPU / broken runtime: the free step is retried once; after that it stops with "Ponów (za darmo)" and, when
//    there is one, the paid method with its price (only on a click)
//  - a missing model is never downloaded here (the depth step is off with the reason; the depth window downloads it)
//  - the rest of the chain that does not depend on a failed step goes on (the token is cut without a depth map)
// Progress: the hook "moinensAiGen.pipelineUpdate" (pipeline-app.mjs re-renders) and a Pracownia job source "pipeline".
import { MODULE_ID } from "../constants.mjs";
import { getConfig } from "../config-store.mjs";
import { resolveTypeKey } from "../image-types.mjs";
import { configKeyFor, resolveTargets } from "../history-core.mjs";
import { applyTargets } from "../history.mjs";
import { saveImageBlobEx } from "../save-image.mjs";
import { outputOptsFromConfig } from "../optimize.mjs";
import { estimateInfo } from "../generate-flow.mjs";
import { normalizeDepth, isPaidEngine } from "../depth-settings.mjs";
import { kindOfTypeKey } from "../tiers.mjs";
import { getKey } from "../settings.mjs";
import { registerJobSource, jobsChanged } from "../workshop/registry.mjs";
import {
  STEPS, planSteps, runSwitches, approvalOf, withinApproval, tokenCrop, cropMap, alphaFloat, failureKind, runState,
  freeRetryNeedsReload, pixelKeepers, TOKEN_CROP_EDGE, TOKEN_RECIPE, normalizePipelineSettings, chainPrice, UPSCALE_REASONS, upscaleReplaceVerdict, UPSCALE_CHOICES
} from "./pipeline-core.mjs";
import { STEPPE } from "../upscale/steppe-core.mjs";
import { estimateTask, sendSize, DEPTH_SEND_EDGE } from "../runware/runware-core.mjs";
import { outputSize, MIN_GAIN, normalizeUpscaleSettings, jobProgress, paidTilesOf } from "../upscale/upscale-core.mjs";
import { normalizeBackground } from "../background/background-core.mjs";
import { cutoutChain, judgeFirstCut } from "../keycut/keycut-core.mjs";
import { currentSource, currentPlan, sourceNoteKey, tokenUpToDate, borderKey, portraitProblem } from "./current-core.mjs";
import { hasNativeAlpha } from "../keycut/chroma.mjs";
import { escapeHTML as esc, fmtSafe as F, loc as L } from "../ui-kit/util.mjs";
import { serial } from "../sync/doc-write.mjs";

const money = (v) => `$${Number(v || 0).toFixed(3)}`;

/** The type's pipeline settings ("Potok"). */
export function pipelineSettings(typeKey) {
  try { return normalizePipelineSettings(getConfig(typeKey).pipeline); } catch { return normalizePipelineSettings(null); }
}

/** Does this run target get the pipeline at all? (GM, an actor portrait type) */
export function pipelineApplies(doc, typeKey = resolveTypeKey(doc)) {
  return !!game.user?.isGM && doc?.documentName === "Actor" && kindOfTypeKey(typeKey) === "portrait";
}

// ------------------------------------------------------------------ environment (prices, readiness)

const cache = { toonout: null, toonoutAt: 0, depth: new Map() };

/** ToonOut problem ("" = can run) from a cache refreshed in the background; `onChange` when a fresh answer differs. */
function toonoutNow(onChange) {
  if (Date.now() - cache.toonoutAt > 30_000) {
    cache.toonoutAt = Date.now();
    import("../cutout/toonout.mjs").then((m) => m.toonoutProblem({ noDownload: true })).then((p) => { if (p !== cache.toonout) { cache.toonout = p; onChange?.(); } }).catch(() => {});
  }
  return cache.toonout;
}

/** Is the type's browser depth model in this browser already? true / false / null (being checked). Never downloads. */
export async function depthModelReady(depth) {
  if (depth?.engine !== "browser") return true;
  const [E, { planBrowserRun }] = await Promise.all([import("../depth/engine.mjs"), import("../depth/plan.mjs")]);
  const plan = planBrowserRun(depth, await E.probeWebGPU());
  if (plan.error || !plan.primary) return false;
  const p = plan.primary;
  return !!(E.isLoaded?.(p.repo, p.dtype, p.device, p.task ?? "depth-estimation") || (await E.isCached(p.repo, p.dtype, p.file)));
}

function depthReadyNow(depth, onChange) {
  const k = JSON.stringify([depth?.engine, depth?.model, depth?.precision]);
  const hit = cache.depth.get(k);
  if (!hit || Date.now() - hit.at > 30_000) {
    const entry = { at: Date.now(), value: hit?.value ?? null };
    cache.depth.set(k, entry);
    depthModelReady(depth).then((v) => { const was = entry.value; entry.value = v; if (v !== was) onChange?.(); }).catch(() => { entry.value = false; onChange?.(); });
  }
  return cache.depth.get(k).value;
}

/** USD of one paid depth map of the type's settings (the same table estimate the depth window confirms); 0 = a free engine. */
export function depthPriceOf(d) {
  // Runware's depth model: its documented price at the size sent (a 2:3 portrait, like the other estimates here)
  if (d?.engine === "runware") {
    const z = sendSize(1024, 1536, DEPTH_SEND_EDGE);
    return estimateTask("depth", { model: d.runware?.model, w: z.width, h: z.height }).usd;
  }
  if (d?.engine !== "generative") return 0;
  const g = d.gen ?? {};
  try {
    return estimateInfo({ provider: g.provider || "openai", model: g.model, quality: g.quality, imageSize: g.imageSize, width: 1024, height: 1024 }, g.styleRef ? 2 : 1, "sync").limit;
  } catch { return null; }
}

/**
 * The plan of one run right now (sync, from caches; `onChange` re-asks when a background check answers).
 * `size` = the portrait size the price is estimated for. `overrides` = {cutoutMethod, depthEngine} of a retry,
 * {background, hasFigure} of a re-composite (another background; the actor's figure stands in for the cutout step),
 * {prep: "key"|"alpha"} of a picture painted on a key colour / with its own transparency (phase 3: cut by chroma / its
 * alpha, free; the background step always runs so the key colour never stays as the portrait).
 */
export async function planFor(typeKey, row = null, { onChange, size = null, overrides = {} } = {}) {
  const cfg = getConfig(typeKey);
  const [{ settingsFor, estimateCutout }] = await Promise.all([import("../cutout/cutout-flow.mjs")]);
  const cs = settingsFor(typeKey);
  const prep = overrides.prep === "key" || overrides.prep === "alpha" ? overrides.prep : "";
  const cur = overrides.current?.cur ?? null;   // "Uruchom potok na obecnym portrecie": the source (current-core.mjs)
  const method = overrides.cutoutMethod ?? cs.method;
  const d = normalizeDepth(cfg.depth ?? {}, { webgpu: !!navigator.gpu });
  const depthEngine = overrides.depthEngine ?? d.engine;
  const w = size?.w ?? cfg.width ?? 1024, h = size?.h ?? cfg.height ?? 1024;
  // 2026-12-01 upscale step: Steppe readiness (this browser, P21) from a cache refreshed in the background (null = not known yet: the step
  // checks again when it runs); a picture that cannot grow ×1.25 within the type's longest side is "bigEnough"
  let upscaleProblem = "";
  try {
    const { steppeReadyNow } = await import("../upscale/upscale-flow.mjs");
    const st = steppeReadyNow(() => onChange?.());
    const us = normalizeUpscaleSettings(cfg.upscale);
    upscaleProblem = st && !st.ok ? st.reason : outputSize(w, h, us.scale, us.maxEdge).gain < MIN_GAIN ? "bigEnough" : "";
  } catch (e) { console.warn(`${MODULE_ID} | pipeline: steppe readiness`, e); }
  const env = {
    isActor: true,
    thActive: !!game.modules.get("moinens-talking-heads")?.active,
    cutoutMethod: prep || method,
    cutoutProblem: !prep && method === "toonout" ? toonoutNow(onChange) ?? "" : "",
    cutoutPrice: estimateCutout({ ...cs, method }, w, h),
    depthEngine,
    depthReady: depthEngine === "browser" ? depthReadyNow(d, onChange) : true,
    depthPrice: isPaidEngine(depthEngine) ? depthPriceOf({ ...d, engine: depthEngine }) : 0,
    // phase 2: the background step needs a texture (the type's tab "Tło", or the one a re-composite was given)
    bgTexture: !!normalizeBackground(overrides.background ?? cfg.background).src,
    hasFigure: !!overrides.hasFigure || !!cur?.figure,
    keyed: !!prep || !!cur?.keyed,
    upscaleProblem
  };
  const plan = planSteps(runSwitches(cfg.pipeline, row), env);
  return cur ? currentPlan(plan, cur, { depth: !!overrides.current?.haveDepth }) : plan;
}

// ------------------------------------------------------------------ runs + queue

const runs = new Map();     // id -> run
let seq = 0;

const emit = (run) => {
  try { Hooks.callAll("moinensAiGen.pipelineUpdate", run); } catch (e) { console.warn(`${MODULE_ID} | pipelineUpdate`, e); }
  jobsChanged();
};

/** Strictly one run at a time on this page. */
const enqueue = serial();   // C6: sync/doc-write.mjs

export const listRuns = () => [...runs.values()];
export const getRun = (id) => runs.get(id) ?? null;
/** The newest run of an actor, or null. */
export const runOf = (uuid) => [...runs.values()].filter((r) => r.uuid === uuid).sort((a, b) => b.at - a.at)[0] ?? null;

/**
 * Start the pipeline for an actor whose portrait was just applied.
 * @param {{doc, typeKey?, row?:{cutout?,depth?,background?,token?,bust?}, approved?:{cutout?:number, depth?:number}, source?:string, background?:object, prep?:{kind:"key"|"alpha", key?:string}}} o
 *   approved = the USD per paid step the GM approved with the main button (a batch pick approves nothing: its paid
 *   steps wait for a click); background = another background than the type's (a re-composite); prep = how the
 *   picture was generated (phase 3: on key colour `key` / with the model's own transparency)
 */
export async function startPipeline({ doc, typeKey = resolveTypeKey(doc), row = null, approved = {}, source = "use", background = null, prep = null, current = null, plan: given = null } = {}) {
  if (!pipelineApplies(doc, typeKey)) return null;
  const recompose = source === "recomposite";
  const cur = source === "current" ? current?.cur ?? null : null;
  const pr0 = cur ? cur.prep : prep;
  const pr = !recompose && (pr0?.kind === "key" || pr0?.kind === "alpha") ? { kind: pr0.kind, key: pr0.key ?? "" } : null;
  const plan = given ?? await planFor(typeKey, row, { overrides: { ...(background ? { background } : {}), hasFigure: recompose, ...(pr ? { prep: pr.kind } : {}), ...(cur ? { current } : {}) } });
  if (!plan.some((s) => s.on || (s.want && s.reason))) return null;
  // D57: remember how a generated picture was painted, so a later "Uruchom potok na obecnym portrecie" cuts it the same way
  if (pr && !cur && doc.img) doc.setFlag(MODULE_ID, "prep", { src: doc.img, kind: pr.kind, key: pr.key ?? "" }).catch((e) => console.warn(`${MODULE_ID} | pipeline prep record`, e));
  // D223: a run of this actor held on the upscale question is about an older picture: the new run replaces it
  for (const r of runs.values()) if (r.uuid === doc.uuid && !r.finished && r.steps.some((x) => x.state === "approve" && x.ask)) cancelRun(r.id);
  const run = {
    id: `p${++seq}`, uuid: doc.uuid, name: doc.name ?? "", img: doc.img ?? "", typeKey, source, at: Date.now(), approved: { ...approved },
    abort: new AbortController(), finished: false, ctx: {}, bg: background ? normalizeBackground(background) : null, recompose, prep: pr,
    cur, srcImg: cur?.src || null, haveDepth: cur ? current?.haveDepth ?? null : null,
    steps: plan.map((s) => ({ id: s.id, state: s.on ? "wait" : "skip", reason: s.on ? "" : s.reason, want: s.want, paid: s.paid, price: s.price, note: "", ms: 0, cost: 0, attempts: 0, offer: null, detail: "", ...(s.mode ? { mode: s.mode } : {}) }))
  };
  // the step list says up front what the current portrait is and how it will be cut (D58)
  const nk = cur ? sourceNoteKey(cur) : "";
  const cs0 = step(run, "cutout");
  if (nk && cs0?.state === "wait") cs0.note = F(cur.kind === "plain" && cs0.paid ? "AIIMG.Pipe.Cur.plainPaid" : nk, { key: L(`AIIMG.Key.${cur.prep?.key || "cyan"}`) });
  runs.set(run.id, run);
  // a run older than this one for the same actor and already finished is dropped from the list
  for (const r of runs.values()) if (r !== run && r.uuid === run.uuid && r.finished) runs.delete(r.id);
  emit(run);
  enqueue(() => execute(run));
  return run;
}

/** Cancel what has not run yet (a step already running finishes its model run; a sent paid call is never aborted). */
export function cancelRun(id) {
  const run = runs.get(id);
  if (!run || run.finished) return false;
  run.abort.abort();
  for (const s of run.steps) if (s.state === "wait" || (s.state === "approve" && s.ask)) { s.state = "skip"; s.reason = "cancelled"; s.ask = null; }
  // D223: a held run has no loop left to finish it
  run.finished = !run.steps.some((x) => x.state === "run");
  emit(run);
  return true;
}

const step = (run, id) => run.steps.find((s) => s.id === id);
const set = (run, s, patch) => { Object.assign(s, patch); emit(run); };

async function execute(run, only = null) {
  if (run.ctx.light) await rehydrate(run);
  for (const id of STEPS) {
    const s = step(run, id);
    if (!s || s.state !== "wait" || (only && !only.includes(id))) continue;
    if (run.abort.signal.aborted) { set(run, s, { state: "skip", reason: "cancelled" }); continue; }
    // a step that needs the cutout waits for it
    if (id === "bust" && step(run, "cutout")?.state !== "done") { set(run, s, { state: "skip", reason: "needsCutout" }); continue; }
    if (id === "background" && !run.recompose && !run.cur?.figure && step(run, "cutout")?.state !== "done") { set(run, s, { state: "skip", reason: "needsCutout" }); continue; }
    const t0 = Date.now();
    set(run, s, { state: "run", note: "", detail: "", offer: null, ask: null });
    try {
      await RUNNERS[id](run, s);
      if (s.state === "run") set(run, s, { state: "done", ms: Date.now() - t0 });
    } catch (e) {
      handleFailure(run, s, e, t0);
    }
    // D223: a held upscale question: every later step works from the picture it decides, so they wait for the click
    // (decideUpscale runs them; cancel / a newer run of the actor skips them). The queue moves on meanwhile.
    if (s.state === "approve" && s.ask) break;
  }
  run.finished = !run.steps.some((x) => x.state === "wait" || x.state === "run");
  emit(run);
  lighten();
}

// 2026-12-02 (owner: Foundry ran out of memory while cutting out): a finished run's pixel arrays go (pipeline-core.mjs
// pixelKeepers: only unfinished runs and the newest retryable ones keep them); a retry of a run that dropped them reads
// the figure's alpha and the depth map back from the files this run saved (the figure's pixels: the background step loads them).
const HEAVY = ["A", "rgba", "D"];
function lighten() {
  const keep = pixelKeepers([...runs.values()]);
  for (const r of runs.values()) {
    if (keep.has(r.id) || r.ctx.light || !HEAVY.some((k) => r.ctx[k])) continue;
    for (const k of HEAVY) r.ctx[k] = null;
    r.ctx.light = true;
  }
}

async function rehydrate(run) {
  const c = run.ctx;
  c.light = false;
  if (c.cutoutPath && c.portrait) {
    try {
      const p = await figurePixels({ cutout: c.cutoutPath, original: c.portrait });
      Object.assign(c, { A: alphaFloat(p.rgba, p.w * p.h), w: p.w, h: p.h });
    } catch (e) { console.warn(`${MODULE_ID} | pipeline: figure alpha of ${c.cutoutPath}`, e); }
  }
  if (c.depthPath && c.depthOf) {
    const { loadDepthMap } = await import("../background/background-flow.mjs");
    const m = await loadDepthMap(c.depthPath).catch(() => null);
    if (m) Object.assign(c, { D: m.D, Dw: m.w, Dh: m.h });
  }
}

/** A saved figure's pixels on its original's frame (the cutout file drawn at the original's size). -> {rgba, w, h} */
async function figurePixels(f) {
  const { loadBitmap } = await import("../background/background-flow.mjs");
  const cut = await loadBitmap(f.cutout);
  const orig = f.original === f.cutout ? null : await loadBitmap(f.original).catch(() => null);
  try {
    const w = orig?.width ?? cut.width, h = orig?.height ?? cut.height;
    const cv = new OffscreenCanvas(w, h);
    const g = cv.getContext("2d", { willReadFrequently: true });
    g.imageSmoothingQuality = "high";
    g.drawImage(cut, 0, 0, w, h);
    return { rgba: g.getImageData(0, 0, w, h).data, w, h };
  } finally { orig?.close?.(); cut.close?.(); }
}

function handleFailure(run, s, e, t0) {
  const kind = failureKind(e);
  console.warn(`${MODULE_ID} | pipeline ${s.id}`, e);
  const ms = Date.now() - t0;
  if (kind === "cancelled") return set(run, s, { state: "skip", reason: "cancelled", ms });
  if (kind === "approve") return set(run, s, { state: "approve", ms, price: e.price ?? s.price, note: F("AIIMG.Pipe.Note.approve", { price: money(e.price ?? s.price), approved: money(run.approved[s.id] ?? 0) }) });
  if (kind === "download") return set(run, s, { state: "skip", reason: "needsDownload", ms });
  const offer = {};
  if (e.recover) offer.recover = e.recover;            // a paid picture that is already there: saved again for free
  if (kind === "gpu") {
    offer.free = !freeRetryNeedsReload(e);
    offer.needsReload = freeRetryNeedsReload(e);
    offer.paid = paidAlternative(run, s.id);
  } else if (!s.paid) offer.free = true;
  else offer.paidAgain = { price: s.price };           // never by itself (decision 23)
  // phase 3: a keyed picture whose cut failed (chroma and ToonOut) stays on the key colour until a retry works
  const keyedNote = s.id === "cutout" && run.prep ? ` ${L("AIIMG.Pipe.Note.keyStays")}` : "";
  const fellNote = s.id === "cutout" && run.ctx.keyFail ? `${F("AIIMG.Pipe.Note.keyFell", { why: L(`AIIMG.Pipe.KeyWhy.${run.ctx.keyFail}`) })} ` : "";
  set(run, s, { state: "fail", ms, note: `${fellNote}${String(e?.message ?? e).slice(0, 300)}${keyedNote}`, offer });
  // the bust needs the cutout: a failed cutout leaves it waiting for the retry
  if (s.id === "cutout") for (const id of ["background", "bust"]) { const b = step(run, id); if (b?.state === "wait") set(run, b, { state: "skip", reason: "needsCutout", afterRetry: true }); }
}

/** The paid method that could stand in for a failed free GPU step: {method, price} or null. */
function paidAlternative(run, id) {
  try {
    if (id === "cutout") {
      const kind = run.ctx.altCutoutKind ?? "openai";
      if (!getKey(kind)) return null;
      return { kind, price: run.ctx.altCutoutPrice ?? null };
    }
    if (id === "depth") {
      const d = normalizeDepth(getConfig(run.typeKey).depth ?? {}, { webgpu: !!navigator.gpu });
      const price = depthPriceOf({ ...d, engine: "generative" });
      return price ? { kind: "generative", price } : null;
    }
  } catch { /* no estimate */ }
  return null;
}

// ------------------------------------------------------------------ actions on a stopped step (from the window)

/** Run a stopped step again for free (and the steps waiting on it). */
export function retryFree(id, stepId) {
  const run = runs.get(id);
  const s = run && step(run, stepId);
  if (!s || !["fail", "skip"].includes(s.state)) return null;
  s.state = "wait"; s.reason = ""; s.offer = null; s.attempts = 0;
  const only = [stepId];
  if (stepId === "cutout") for (const id of ["background", "bust"]) { const b = step(run, id); if (b && b.want && (b.afterRetry || b.reason === "needsCutout")) { b.state = "wait"; b.reason = ""; only.push(id); } }
  run.finished = false;
  if (run.abort.signal.aborted) run.abort = new AbortController();
  emit(run);
  return enqueue(() => execute(run, only));
}

/**
 * The GM's click on a paid choice of a stopped step: "approve" (the new estimate of a step above the approved amount),
 * "alt" (the paid method instead of a failed free GPU step) or "again" (a failed paid step). Asked once more with the
 * price (the click is the yes; the confirmation names the amount). Never called by the runner itself.
 */
export async function approvePaid(id, stepId, kind) {
  const run = runs.get(id);
  const s = run && step(run, stepId);
  if (!s) return null;
  const price = kind === "alt" ? s.offer?.paid?.price : s.price;
  const ok = await foundry.applications.api.DialogV2.confirm({
    window: { title: L("AIIMG.Pipe.PaidTitle"), icon: "fa-solid fa-coins" },
    content: `<p>${foundry.utils.escapeHTML(F("AIIMG.Pipe.PaidBody", { step: L(`AIIMG.Pipe.Step.${stepId}`), price: price != null ? money(price) : "?" }))}</p>`,
    yes: { default: false }, no: { default: true }, rejectClose: false
  });
  if (ok !== true) return null;
  if (kind === "alt") run.ctx.method = { ...(run.ctx.method ?? {}), [stepId]: s.offer.paid.kind };
  run.approved[stepId] = Number(price) || 0;
  s.paid = true; s.price = Number(price) || 0;
  return retryFree(id, stepId);
}

/**
 * D221: the GM's answer to a held upscale question (from the step list; never called by the runner): "resume" (finish
 * the old job: its own engine; with paid tiles left the click is asked once more with the price, like every paid step),
 * "replace" (a new job, the old tiles are emptied: the button says so) or "skip" (no upscale; the old job stays).
 * The step runs again with the choice (it re-checks the job: a changed one asks again), then the rest of the chain.
 */
export async function decideUpscale(id, kind) {
  const run = runs.get(id);
  const s = run && step(run, "upscale");
  if (!s || s.state !== "approve" || !s.ask || !UPSCALE_CHOICES.includes(kind)) return null;
  const ask = s.ask;
  if (kind === "resume") {
    if (!ask.canResume) return null;
    if (ask.price > 0) {
      const ok = await foundry.applications.api.DialogV2.confirm({
        window: { title: L("AIIMG.Pipe.PaidTitle"), icon: "fa-solid fa-coins" },
        content: `<p>${foundry.utils.escapeHTML(F("AIIMG.Pipe.UpAsk.PaidBody", { n: ask.todo, price: money(ask.price) }))}</p>`,
        yes: { default: false }, no: { default: true }, rejectClose: false
      });
      if (ok !== true || s.ask !== ask) return null;   // no, or answered meanwhile (another click / cancel)
      run.approved.upscale = ask.price;
    }
  }
  run.ctx.upChoice = { kind, jobId: ask.jobId };
  Object.assign(s, { state: "wait", ask: null, note: "", reason: "" });
  run.finished = false;
  if (run.abort.signal.aborted) run.abort = new AbortController();
  emit(run);
  return enqueue(() => execute(run));
}

/** A failed paid depth whose picture is kept: save it again (no new call). */
export function recoverStep(id, stepId) {
  const run = runs.get(id);
  const s = run && step(run, stepId);
  if (!s?.offer?.recover) return null;
  run.ctx.recover = s.offer.recover;
  return retryFree(id, stepId);
}

/** D13: the bust goes on stage only on the GM's click (the players see it). */
export async function showBust(id) {
  const run = runs.get(id);
  const api = game.modules.get("moinens-talking-heads")?.api;
  const actor = run && await fromUuid(run.uuid);
  if (!api?.show || !actor) return false;
  await api.show(actor);
  return true;
}

// ------------------------------------------------------------------ the steps

const RUNNERS = {
  // 2026-12-01: Steppe, free and local (P21: in this GM's browser on WebGPU): the portrait becomes the upscaled picture
  // through the Upscale feature's own job (tiles, colour lock, alignment, stitching; "Przywróć oryginał" in the Upscale
  // window undoes it). Never a paid engine here, whatever the Upscale tab says; never a model download (D14). This browser
  // unable to run it = skipped, the chain goes on.
  async upscale(run, s) {
    const doc = await fromUuid(run.uuid);
    if (!doc) throw new Error(L("AIIMG.Pipe.Err.noActor"));
    const U = await import("../upscale/upscale-flow.mjs");
    const ready = await U.steppeReady({ fresh: true, noDownload: true });
    if (!ready.ok) { set(run, s, { state: "skip", reason: UPSCALE_REASONS[ready.reason] ?? "steppeDown", note: U.steppeProblemText(ready) }); return; }
    const t = U.targetFor(doc, { field: "img" });
    set(run, s, { detail: L("AIIMG.Pipe.UpscaleStage") });
    const old = doc.img;
    try {
      const prep = await U.prepareUpscale(t, { provider: STEPPE });
      // the portrait already is this job's result (a re-run): nothing to do
      if (prep.src !== prep.current) { set(run, s, { state: "skip", reason: "upscaled" }); return; }
      if (!prep.plan.ok) { set(run, s, { state: "skip", reason: "bigEnough" }); return; }
      // D220-D223 (owner, 2026-12-01): an unfinished job with PAID tiles is never replaced without the GM. No dialog here
      // (batch picks / background runs): the step stops at "Do akceptacji" with the choices in the step list, the rest
      // of the chain waits (execute stops), the queue moves on, one notification says so. The GM's choice is used once.
      let resumed = false;
      if (!prep.resumable) {
        const old = U.readState(t);
        const choice = run.ctx.upChoice ?? null;
        run.ctx.upChoice = null;
        const v = upscaleReplaceVerdict({ old, src: prep.src, resume: paidTilesOf(old).tiles ? U.resumeInfo(t, old) : null, choice, approved: run.approved.upscale });
        if (v.act === "ask") {
          const parts = [F("AIIMG.Pipe.UpAsk.Note", { n: v.tiles, spent: money(v.spent), engine: old.provider ?? "" })];
          if (v.batch) parts.push(F("AIIMG.Pipe.UpAsk.Batch", { n: v.batch }));
          if (v.whyNot && v.whyNot !== "unknown") parts.push(L(`AIIMG.Pipe.UpAsk.${v.whyNot}`));
          set(run, s, { state: "approve", ask: { jobId: v.jobId, tiles: v.tiles, canResume: v.canResume, todo: v.todo, price: v.price }, note: parts.join(" "), detail: "" });
          ui.notifications?.info(F("AIIMG.Pipe.UpAsk.Notice", { name: run.name }));
          s.tech = `held · old job ${v.jobId} (${old.provider ?? "?"}) · ${v.done} done, ${v.batch} in a batch, ${money(v.spent)} · ${v.canResume ? `resume ${v.todo} tile(s) ~${money(v.price)}` : `no resume: ${v.whyNot}`}`;
          return;
        }
        if (v.act === "skip") { set(run, s, { state: "skip", reason: "keptJob" }); return; }
        if (v.act === "start") await U.startJob(prep);
        resumed = v.act === "resume";
      }
      const job0 = U.readState(t);
      const total = job0?.status?.length ?? prep.plan.tiles.length;
      const spent0 = Number(job0?.spent) || 0;
      const r = await U.runTiles(t, {
        signal: run.abort.signal, noDownload: true,
        onStage: (x) => { if (x !== "infer") set(run, s, { detail: L(`AIIMG.Steppe.Stage.${x}`) }); },
        onProgress: (st) => set(run, s, { detail: F(resumed ? "AIIMG.Pipe.UpResumeTiles" : "AIIMG.Pipe.UpscaleTiles", { done: jobProgress(st).done, total }) })
      });
      if (resumed) s.cost = Math.max(0, (Number(r.state?.spent) || 0) - spent0);
      if (r.cancelled) throw Object.assign(new Error("Aborted"), { name: "AbortError" });
      if (["steppeDown", "needsDownload"].includes(r.stopped?.code)) { set(run, s, { state: "skip", reason: "steppeDown", note: String(r.stopped.message ?? "") }); return; }
      if (r.stopped) throw r.stopped;
      const pr = jobProgress(r.state);
      if (!pr.complete) throw new Error(F("AIIMG.Pipe.Err.upscaleTiles", { n: pr.failed, err: (r.state?.errors ?? []).find(Boolean) ?? "" }));
      set(run, s, { detail: L("AIIMG.Pipe.UpscaleStitch") });
      const out = await U.stitchJob(t);
      await U.useResult(t);
      // D57: a keyed picture's record follows the portrait (a later "obecny portret" run cuts it the same way)
      const pf = doc.getFlag(MODULE_ID, "prep");
      if (pf?.src && pf.src === old) await doc.setFlag(MODULE_ID, "prep", { ...pf, src: out.path }).catch((e) => console.warn(`${MODULE_ID} | pipeline prep record`, e));
      run.img = out.path;
      const secs = Math.round(((r.ms ?? []).reduce((a, b) => a + b, 0) + (out.ms?.total ?? 0)) / 100) / 10;
      const scale = (Math.round((resumed ? Number(job0?.scale) || prep.plan.out.scale : prep.plan.out.scale) * 100) / 100).toLocaleString(game.i18n.lang);
      s.note = F(resumed ? "AIIMG.Pipe.Note.upResumed" : "AIIMG.Pipe.Note.upscaled", { w: out.width, h: out.height, x: scale, s: secs });
      if (resumed && s.cost > 0) Object.assign(s, { paid: true, price: s.cost });
      s.tech = resumed ? `resumed ${job0?.provider ?? "?"} job ${job0?.jobId ?? ""} · ${total} tile(s) · ${old} → ${out.path}`
        : `steppe · ${prep.plan.tiles.length} tile(s) · ${prep.plan.passes} pass(es) · ${old} → ${out.path}`;
    } finally {
      U.releaseWorker();
    }
  },

  async cutout(run, s) {
    const doc = await fromUuid(run.uuid);
    if (!doc) throw new Error(L("AIIMG.Pipe.Err.noActor"));
    const C = await import("../cutout/cutout-flow.mjs");
    // D59 ("obecny portret"): a figure that exists is used as it is, never cut again (a composite is never cut: its
    // background would end up in the figure); free, no model
    if (s.mode === "reuse" && run.cur?.figure && !run.ctx.method?.cutout) {
      const f = run.cur.figure;
      set(run, s, { detail: L("AIIMG.Pipe.ReuseStage") });
      let px;
      try { px = await figurePixels(f); }
      catch (e) { throw Object.assign(new Error(F("AIIMG.Pipe.Err.noFigureFile", { path: f.cutout })), { cause: e }); }
      const { rgba, w, h } = px;
      const rec = C.cutoutOf(doc);
      Object.assign(run.ctx, { A: alphaFloat(rgba, w * h), rgba, w, h, cutoutPath: f.cutout, portrait: f.original, cutoutHistory: [rec?.path, ...(rec?.history ?? [])].filter((p) => p && p !== f.cutout), cutMethod: "reuse" });
      s.note = L("AIIMG.Pipe.Note.reuseCut");
      s.tech = `reuse · ${f.cutout} · ${w}×${h}`;
      return;
    }
    const cs = C.settingsFor(run.typeKey);
    const img = await C.loadPicture(doc.img);
    // the paid stand-in for a failed ToonOut: Runware when it has a key (a fraction of a cent), else OpenAI
    run.ctx.altCutoutKind = getKey("runware") ? "runware" : "openai";
    run.ctx.altCutoutPrice = C.estimateCutout({ ...cs, method: run.ctx.altCutoutKind }, img.naturalWidth, img.naturalHeight);
    // phase 3: a keyed / transparent picture is cut by chroma / its alpha first (free, this page's CPU); ToonOut is the
    // automatic fallback when that fails or a check fails; a paid method only after the GM's click (ctx.method)
    const chain = run.ctx.method?.cutout ? [run.ctx.method.cutout] : cutoutChain(run.prep?.kind ?? "", cs.method);
    run.ctx.keyFail = "";
    run.ctx.keyTech = "";
    if (chain[0] === "chroma" || chain[0] === "alpha") {
      set(run, s, { detail: L(chain[0] === "alpha" ? "AIIMG.Pipe.AlphaStage" : "AIIMG.Pipe.KeyStage") });
      await new Promise((r) => setTimeout(r, 30));   // let the step list paint before the CPU work
      const K = await import("../keycut/keycut-flow.mjs");
      const first = await K.firstCut(img, { kind: chain[0], key: run.prep?.key || "cyan", src: doc.img });
      const j = judgeFirstCut(first.res);
      const m = first.res.m ? Object.entries(first.res.m).map(([k, v]) => `${k} ${v}`).join(", ") : "";
      if (j.use) {
        const r = first.result;
        const saved = await C.saveCutout(doc, r, { talkingHeads: false });
        Object.assign(run.ctx, { A: alphaFloat(r.rgba, r.w * r.h), rgba: r.rgba, w: r.w, h: r.h, cutoutPath: saved.path, portrait: r.src, cutoutHistory: C.cutoutOf(doc)?.history ?? [], cutMethod: r.method });
        // D12: say when the key tint was cleaned locally (pockets / slivers) instead of falling back to ToonOut
        s.note = r.method === "alpha" ? L("AIIMG.Pipe.Note.cutAlpha")
          : F(r.repaired ? "AIIMG.Pipe.Note.cutChromaFixed" : "AIIMG.Pipe.Note.cutChroma", { key: L(`AIIMG.Key.${r.key}`), n: r.fixed });
        s.tech = `${r.model} · ${Math.round(r.ms)} ms · ${m} · ${saved.path}`;
        return;
      }
      run.ctx.keyFail = j.reason;
      if (j.avoidKey) await K.rememberAvoid(doc, j.avoidKey);
      run.ctx.keyTech = `${chain[0]}${first.res.key ? `-${first.res.key}` : ""}: ${j.reason}${m ? ` (${m})` : ""} · ${Math.round(first.ms)} ms`;
      set(run, s, { detail: F("AIIMG.Pipe.Note.keyFell", { why: L(`AIIMG.Pipe.KeyWhy.${j.reason}`) }) });
    }
    const last = chain[chain.length - 1];
    const method = last === "openai" || last === "runware" || last === "toonout" ? last : cs.method;
    if (method === "openai" || method === "runware") {
      const est = C.estimateCutout({ ...cs, method }, img.naturalWidth, img.naturalHeight);
      if (!withinApproval(est, run.approved.cutout)) throw Object.assign(new Error("approve"), { code: "approve", price: est });
    }
    const go = () => C.runCutout(doc, {
      method, settings: { ...cs, method }, signal: run.abort.signal, noDownload: true,
      onStage: (st) => set(run, s, { detail: L(`AIIMG.Cutout.Stage.${st}`) })
    });
    let r;
    try { r = await go(); }
    catch (e) {
      // GPU loss: one retry (free); toonout itself says when only a reload helps (then this second try fails at once)
      if (failureKind(e) !== "gpu" || method !== "toonout" || s.attempts++ > 0) throw e;
      set(run, s, { detail: L("AIIMG.Pipe.Retrying") });
      r = await go();
    }
    const saved = await C.saveCutout(doc, r, { talkingHeads: false });   // the bust comes last, with the depth map
    Object.assign(run.ctx, { A: alphaFloat(r.rgba, r.w * r.h), rgba: r.rgba, w: r.w, h: r.h, cutoutPath: saved.path, portrait: r.src, cutoutHistory: C.cutoutOf(doc)?.history ?? [], cutMethod: r.method });
    s.cost = r.cost ?? 0;
    const base = L(r.method === "openai" || r.method === "runware" ? "AIIMG.Pipe.Note.cutoutPaid" : "AIIMG.Pipe.Note.cutoutFree");
    // phase 3: say why ToonOut cut a picture painted on a key colour (the fallback)
    // "obecny portret": say that a plain picture was cut by ToonOut (no key colour found / known)
    const plainNote = run.cur?.kind === "plain" && r.method === "toonout" ? L("AIIMG.Pipe.Note.cutToonoutPlain") : base;
    s.note = run.ctx.keyFail ? `${F("AIIMG.Pipe.Note.keyFell", { why: L(`AIIMG.Pipe.KeyWhy.${run.ctx.keyFail}`) })} ${base}` : plainNote;
    s.tech = `${run.ctx.keyTech ? `${run.ctx.keyTech} → ` : ""}${r.model} · ${Math.round(r.ms / 100) / 10} s · ${saved.path}`;
  },

  async depth(run, s) {
    const doc = await fromUuid(run.uuid);
    if (!doc) throw new Error(L("AIIMG.Pipe.Err.noActor"));
    // "obecny portret": the depth belongs to the figure's original (a composite's own map is made by the background step)
    const src = run.srcImg || doc.img;
    // D60: a map that exists for the source picture is used (free, no model, never a paid repeat)
    if (s.mode === "reuse" && run.haveDepth?.path && !run.ctx.method?.depth) {
      set(run, s, { detail: L("AIIMG.Pipe.ReuseDepthStage") });
      const { loadDepthMap } = await import("../background/background-flow.mjs");
      const m = await loadDepthMap(run.haveDepth.path, run.haveDepth.format ?? null).catch(() => null);
      if (m) {
        Object.assign(run.ctx, { D: m.D, Dw: m.w, Dh: m.h, depthPath: run.haveDepth.path, depthOf: src });
        s.note = L("AIIMG.Pipe.Note.reuseDepth");
        s.tech = `reuse · ${run.haveDepth.path} · ${m.w}×${m.h}`;
        return;
      }
      // the indexed map is gone (deleted / another server's file): the step runs as planned for a picture without one;
      // a paid engine then stops at "Do akceptacji" (nothing was approved for it), a missing model is never downloaded
      run.ctx.staleDepth = run.haveDepth.path;
      run.haveDepth = null;
    }
    const { runDepth } = await import("../depth/run.mjs");
    const d = normalizeDepth(getConfig(run.typeKey).depth ?? {}, { webgpu: !!navigator.gpu });
    const engine = run.ctx.method?.depth ?? d.engine;
    const depth = { ...d, engine };
    const recover = run.ctx.recover ?? null;
    run.ctx.recover = null;
    let pending = null;
    const go = () => runDepth({
      path: src, depth, typeKey: run.typeKey, signal: run.abort.signal, recover, noDownload: true,
      subject: { uuid: doc.uuid, name: doc.name, caller: "pipeline" },
      maskA: run.ctx.A && run.ctx.portrait === src ? run.ctx.A : null,
      ui: {
        status: (code) => set(run, s, { detail: game.i18n.has(`AIIMG.Pipe.DepthStage.${code}`) ? L(`AIIMG.Pipe.DepthStage.${code}`) : "" }),
        // never above what the GM approved; a dearer estimate stops the step at "Do akceptacji"
        confirmPaid: async (est) => { if (withinApproval(est?.usd, run.approved.depth)) return true; pending = est; return false; },
        confirmSwap: async () => false,
        quietAlign: true,   // the step's note says it in plain words; the numbers sit in "Szczegóły"
        confirmDownload: async () => false
      }
    });
    let r;
    try { r = await go(); }
    catch (e) {
      if (run.ctx.staleDepth && failureKind(e) !== "approve" && !pending) e.message = `${F("AIIMG.Pipe.Err.noDepthFile", { path: run.ctx.staleDepth })} ${e.message ?? ""}`.trim();
      if (pending) throw Object.assign(new Error("approve"), { code: "approve", price: pending.usd });
      if (failureKind(e) !== "gpu" || engine !== "browser" || s.attempts++ > 0) throw e;
      set(run, s, { detail: L("AIIMG.Pipe.Retrying") });
      try { (await import("../depth/engine.mjs")).releaseIdle?.(); } catch { /* nothing loaded */ }
      r = await go();
    }
    Object.assign(run.ctx, { D: r.depth, Dw: r.w, Dh: r.h, depthPath: r.depthPath, depthOf: src });
    s.cost = r.cost ?? 0;
    s.note = [L(isPaidEngine(engine) ? "AIIMG.Pipe.Note.depthPaid" : "AIIMG.Pipe.Note.depthFree"),
      r.align ? L(r.notes?.includes("alignWarn") ? "AIIMG.Pipe.Note.alignWarn" : "AIIMG.Pipe.Note.aligned") : "",
      run.ctx.A && r.notes?.includes("ownMask") ? L("AIIMG.Pipe.Note.ownMask") : ""].filter(Boolean).join(" · ");
    s.tech = `${r.model ?? ""} · ${r.depthPath}`;
    import("../parallax/entry.mjs").then((m) => m.forgetDepthChecks?.()).catch(() => {});
  },

  // phase 2: the figure over the background texture -> the portrait (and, next, the token); the bust keeps the figure
  async background(run, s) {
    const doc = await fromUuid(run.uuid);
    if (!doc) throw new Error(L("AIIMG.Pipe.Err.noActor"));
    // D61: the portrait is already the composite with the type's current background: it stays (no identical copy)
    if (s.mode === "keep") {
      run.ctx.alphaFor = doc.img;
      s.note = L("AIIMG.Pipe.Note.bgKeep");
      s.tech = `keep · ${doc.img}`;
      return;
    }
    const B = await import("../background/background-flow.mjs");
    // phase 3: "clear" = a keyed picture without a texture (or with the row's switch off): the figure alone is the portrait
    const clear = s.mode === "clear" && !run.bg;
    const bg = clear ? normalizeBackground(null) : run.bg ?? B.backgroundSettings(run.typeKey);
    let figure, figRGBA = null, w = 0, h = 0, depth = null;
    if (run.ctx.cutoutPath && run.ctx.portrait) {
      // this run's own cutout (and its depth map, when the depth step made one of the same picture)
      const own = !!run.ctx.D && run.ctx.depthOf === run.ctx.portrait;
      let dpath = own ? run.ctx.depthPath ?? "" : "";
      if (!dpath) { try { dpath = (await (await import("../depth/depth-index.mjs")).depthIndex.lookup(run.ctx.portrait))?.depth ?? ""; } catch { dpath = ""; } }
      figure = { original: run.ctx.portrait, cutout: run.ctx.cutoutPath, depth: dpath };
      figRGBA = run.ctx.rgba ?? null; w = run.ctx.w ?? 0; h = run.ctx.h ?? 0;
      depth = own ? { D: run.ctx.D, w: run.ctx.Dw, h: run.ctx.Dh } : null;
    } else {
      // a re-composite: the actor's figure of its current portrait (never a stale one)
      figure = await B.figureForDoc(doc);
      if (!figure) throw Object.assign(new Error(L("AIIMG.Bg.Err.noFigure")), { code: "noFigure" });
    }
    set(run, s, { detail: L("AIIMG.Pipe.BgStage") });
    const out = await B.composeFigure({ doc, figure, background: bg, figRGBA, w, h, depth, typeKey: run.typeKey, signal: run.abort.signal, clear });
    Object.assign(run.ctx, { alphaFor: out.path, bgPath: out.path, clear });
    if (!run.ctx.A || run.ctx.w !== out.w || run.ctx.h !== out.h) Object.assign(run.ctx, { A: alphaFloat(out.fig, out.w * out.h), w: out.w, h: out.h });
    if (out.D) Object.assign(run.ctx, { D: out.D, Dw: out.Dw, Dh: out.Dh, depthOf: out.path, depthPath: out.depthPath });
    run.ctx.rgba = null;   // the figure's pixels are not needed any more (memory)
    s.note = clear ? L("AIIMG.Pipe.Note.bgClear") : L(out.D ? "AIIMG.Pipe.Note.bgDepth" : "AIIMG.Pipe.Note.bgNoDepth");
    s.tech = `${clear ? "clear" : `${bg.src} · ${bg.fit} ×${bg.scale}`} · ${out.path}${out.depthPath ? ` · ${out.depthPath}` : ""}`;
  },

  async token(run, s) {
    const doc = await fromUuid(run.uuid);
    if (!doc) throw new Error(L("AIIMG.Pipe.Err.noActor"));
    const C = await import("../cutout/cutout-flow.mjs");
    const src = doc.img;
    // D62: a re-run on the same portrait whose token is still the last crop of it makes no new token file / history entry
    if (run.cur && tokenUpToDate(doc.getFlag(MODULE_ID, "pipelineLast"), { portrait: src, token: doc.prototypeToken?.texture?.src })) {
      set(run, s, { state: "skip", reason: "upToDate" });
      return;
    }
    const img = await C.loadPicture(src);
    const w = img.naturalWidth, h = img.naturalHeight;
    // the figure's alpha also fits the composite (same frame, same figure: phase 2)
    const A = run.ctx.A && (run.ctx.portrait === src || run.ctx.alphaFor === src) && run.ctx.w === w && run.ctx.h === h ? run.ctx.A : null;
    const rect = tokenCrop({ w, h, A });
    const n = Math.min(TOKEN_CROP_EDGE, rect.s);
    const c = new OffscreenCanvas(n, n);
    const g = c.getContext("2d");
    g.imageSmoothingQuality = "high";
    g.drawImage(img, rect.x, rect.y, rect.s, rect.s, 0, 0, n, n);
    const blob = await c.convertToBlob({ type: "image/png" });
    const tokenKey = configKeyFor(run.typeKey, "token");
    const { path } = await saveImageBlobEx(blob, {
      system: game.system.id, docType: [doc.documentName, doc.type].filter(Boolean).join("-"), name: `${doc.name ?? "token"} token`,
      // phase 3: a token cut from the figure without a background keeps its transparency (never a JPEG)
      optimize: { ...outputOptsFromConfig(getConfig(tokenKey)), ...(run.ctx.clear ? { alpha: true } : {}) }
    });
    const applied = await applyTargets(resolveTargets("token", { uuid: doc.uuid, documentName: "Actor" }), path, { source: "pipeline" });
    try { await doc.setFlag(MODULE_ID, "pipelineLast", { portrait: src, token: applied.find((a) => a.slot === "token")?.path ?? path, recipe: TOKEN_RECIPE, at: Date.now() }); }
    catch (e) { console.warn(`${MODULE_ID} | pipeline: last token record`, e); }
    s.tech = `${rect.s}×${rect.s} @ ${rect.x},${rect.y} · ${path}`;
    // D6: the token's depth map = the same crop of the portrait's map (free, no model run); D63: a current-portrait run
    // also uses a map that already exists for exactly this portrait (e.g. the kept composite's own map)
    let M = run.ctx.D && run.ctx.depthOf === src ? { D: run.ctx.D, w: run.ctx.Dw, h: run.ctx.Dh, from: run.ctx.depthPath ?? "" } : null;
    if (!M && run.cur) {
      try {
        const info = await (await import("../depth/depth-index.mjs")).depthIndex.lookup(src);
        const m = info?.depth ? await (await import("../background/background-flow.mjs")).loadDepthMap(info.depth, info.format ?? null) : null;
        if (m) M = { D: m.D, w: m.w, h: m.h, from: info.depth };
      } catch (e) { console.warn(`${MODULE_ID} | pipeline: token depth of the current portrait`, e); }
    }
    if (M) {
      const k = M.w / w;
      const D = cropMap(M.D, M.w, M.h, { x: rect.x * k, y: rect.y * k, s: rect.s * k }, n);
      const { saveDerivedDepth } = await import("../depth/run.mjs");
      await saveDerivedDepth({ path, D, w: n, h: n, from: M.from, crop: rect });
      s.note = L("AIIMG.Pipe.Note.tokenDepth");
    } else s.note = L("AIIMG.Pipe.Note.tokenNoDepth");
  },

  async bust(run, s) {
    const doc = await fromUuid(run.uuid);
    if (!doc) throw new Error(L("AIIMG.Pipe.Err.noActor"));
    const C = await import("../cutout/cutout-flow.mjs");
    const path = run.ctx.cutoutPath;
    const r = await C.applyToTalkingHeads(doc, path, run.ctx.portrait, [path, ...(run.ctx.cutoutHistory ?? [])]);
    if (!r.applied) { set(run, s, { state: "skip", reason: r.reason === "expressions" ? "expressions" : r.reason || "off" }); return; }
    s.note = L(r.depth ? "AIIMG.Pipe.Note.bustDepth" : "AIIMG.Pipe.Note.bustNoDepth");
    run.ctx.bustReady = true;
  }
};

// ------------------------------------------------------------------ "Uruchom potok na obecnym portrecie" (§14)

/** The portrait's own pixels (at most 512 px on the long edge) for currentSource: {sniff: {alpha, key}, size: {w, h}}. */
async function sniffPortrait(path) {
  const C = await import("../cutout/cutout-flow.mjs");
  const img = await C.loadPicture(path);
  const W = img.naturalWidth, H = img.naturalHeight;
  const k = Math.min(1, 512 / Math.max(W, H, 1));
  const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext("2d", { willReadFrequently: true });
  g.drawImage(img, 0, 0, w, h);
  const px = g.getImageData(0, 0, w, h).data;
  return { sniff: { alpha: hasNativeAlpha(px, w, h), key: borderKey(px, w, h) }, size: { w: W, h: H } };
}

/**
 * What a run on the actor's CURRENT portrait would do (nothing runs, nothing is written): the source (current-core
 * currentSource), the plan with its prices, and the `current` object startPipeline takes.
 * @returns {Promise<{cur, plan, typeKey, current}>}
 */
export async function currentPreview(doc, { typeKey = resolveTypeKey(doc) } = {}) {
  const g = (k) => doc?.getFlag?.(MODULE_ID, k) ?? null;
  const { backgroundSettings } = await import("../background/background-flow.mjs");
  const base = { img: doc?.img, figure: g("figure"), composite: g("composite"), cutout: g("cutout"), prep: g("prep"), recordBg: g("background"), typeBg: backgroundSettings(typeKey) };
  let cur = currentSource(base);
  let size = null;
  if (cur.needsSniff) {
    try { const r = await sniffPortrait(doc.img); size = r.size; cur = currentSource({ ...base, sniff: r.sniff }); }
    catch (e) { console.warn(`${MODULE_ID} | pipeline: reading the current portrait`, e); cur = currentSource({ ...base, sniff: { alpha: false, key: "" } }); }
  }
  if (!cur.ok) return { cur, plan: [], typeKey, current: null };
  let haveDepth = null;
  try {
    const info = await (await import("../depth/depth-index.mjs")).depthIndex.lookup(cur.src);
    if (info?.depth) haveDepth = { path: info.depth, format: info.format ?? null };
  } catch { haveDepth = null; }
  if (!haveDepth && cur.figure?.depth) haveDepth = { path: cur.figure.depth, format: null };
  const current = { cur, haveDepth };
  // a reused figure needs no cut method; a picture to cut gets its prep (chroma / alpha first, ToonOut as the fallback)
  const plan = await planFor(typeKey, null, { size, overrides: { current, ...(cur.prep && !cur.figure ? { prep: cur.prep.kind } : {}) } });
  return { cur, plan, typeKey, current };
}

/**
 * Run the pipeline on the actor's current portrait (no new picture). The type's Potok switches apply ("auto" does not:
 * this is the GM's own click). Free steps run; with paid steps the GM is asked first (`ask`, the price up front):
 * approve the chain's price, run only the free steps (paid ones wait at "Do akceptacji"), or cancel. Without `ask`
 * (API) `approved` is used as given ({} = paid steps wait for a click).
 * @returns {Promise<object|null>} the run
 */
export async function runCurrent(doc, { approved = null, ask = true, open = true } = {}) {
  if (!game.user?.isGM || !doc) return null;
  const typeKey = resolveTypeKey(doc);
  if (!pipelineApplies(doc, typeKey)) { ui.notifications?.warn(L("AIIMG.Pipe.Cur.NotHere")); return null; }
  const why = portraitProblem(doc.img);
  if (why) { ui.notifications?.warn(L(`AIIMG.Pipe.Cur.Why.${why}`)); return null; }
  const openApp = async (id) => { if (open) (await import("./pipeline-app.mjs")).PipelineApp.open(id); };
  // D64: one run per actor at a time; a second click shows the running one
  const busy = runOf(doc.uuid);
  if (busy && !busy.finished) { ui.notifications?.info(L("AIIMG.Pipe.Cur.Running")); await openApp(busy.id); return busy; }
  let pv = await currentPreview(doc, { typeKey });
  if (!pv.cur.ok) { ui.notifications?.warn(L(`AIIMG.Pipe.Cur.Why.${pv.cur.reason || "noPortrait"}`)); return null; }
  let ok = approved ?? {};
  const price = chainPrice(pv.plan);
  if (price.parts.length && ask) {
    const rows = pv.plan.filter((x) => x.on).map((x) => `<li><strong>${esc(L(`AIIMG.Pipe.Step.${x.id}`))}</strong>: ${esc(x.paid ? `~${money(x.price)}` : L("AIIMG.Pipe.Free"))}</li>`).join("");
    const nk = sourceNoteKey(pv.cur);
    const choice = await foundry.applications.api.DialogV2.wait({
      window: { title: L("AIIMG.Pipe.Cur.Title"), icon: "fa-solid fa-diagram-next" },
      content: `<p>${esc(F("AIIMG.Pipe.Cur.Body", { name: doc.name ?? "" }))}</p>${nk ? `<p class="hint">${esc(F(nk, { key: L(`AIIMG.Key.${pv.cur.prep?.key || "cyan"}`) }))}</p>` : ""}<ul>${rows}</ul>`,
      buttons: [
        { action: "approve", label: F("AIIMG.Pipe.Cur.RunPaid", { price: money(price.total) }), icon: "fa-solid fa-coins" },
        { action: "free", label: L("AIIMG.Pipe.Cur.FreeOnly"), icon: "fa-solid fa-play", default: true },
        { action: "cancel", label: L("AIIMG.Pipe.Cur.Cancel"), icon: "fa-solid fa-xmark" }
      ],
      rejectClose: false
    });
    if (choice === "approve") ok = approvalOf(pv.plan);
    else if (choice === "free") ok = {};
    else return null;
    pv = await currentPreview(doc, { typeKey });   // fresh after the wait (a dearer estimate stops at "Do akceptacji")
    if (!pv.cur.ok) return null;
  }
  const run = await startPipeline({ doc, typeKey, source: "current", approved: ok, current: pv.current, plan: pv.plan });
  if (!run) { ui.notifications?.info(L("AIIMG.Pipe.Cur.Nothing")); return null; }
  await openApp(run.id);
  return run;
}

// ------------------------------------------------------------------ Pracownia rows

/** Register the job source once (GM). */
export function registerPipelineJobs() {
  registerJobSource({
    id: "pipeline",
    title: L("AIIMG.Pipe.Jobs"),
    list: () => listRuns().map((run) => ({
      id: run.id, uuid: run.uuid, name: run.name, img: run.img, kind: "pipeline",
      what: `${run.steps.filter((x) => x.want && !(x.id === "background" && x.reason === "noTexture")).map((x) => `${L(`AIIMG.Pipe.Step.${x.id}`)}: ${L(`AIIMG.Pipe.State.${x.state}`).toLowerCase()}`).join(" · ")}`,
      state: runState(run.steps),
      detail: run.steps.find((x) => x.state === "fail" || x.state === "approve")?.note ?? "",
      cost: run.steps.reduce((a, x) => a + (x.cost || 0), 0),
      at: run.at, actionLabel: L("AIIMG.Pipe.Open"), costEstimated: false
    })),
    act: (rowId) => import("./pipeline-app.mjs").then((m) => m.PipelineApp.open(rowId))
  });
}

/** For the generate dialog: the switches + approval of the run it starts. */
export { approvalOf };
