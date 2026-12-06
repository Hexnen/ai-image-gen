// 2026-11-30 character pipeline, phase 1 (dev/ux-character-flow.md §3): after "Użyj tej" on an actor portrait the
// pipeline runs cutout -> depth (with the cutout's mask; a generative map is aligned inside the depth step) -> token
// (a crop of the portrait, its map = the same crop of the portrait's map) -> Talking Heads bust picture. Pure parts
// only (no Foundry globals): settings, which steps run and why not, the chain price, the token crop, failure kinds.
// Tested in dev/test-pipeline.mjs. Runner: pipeline-run.mjs; window: pipeline-app.mjs; settings: the type tab "Potok".
//
// Phase 2 (2026-11-30): step "background" (composite of the figure over the type's background texture, tab "Tło", §4)
// runs between depth and token: the portrait and the token become the composite, the bust keeps the figure alone.
// Phase 3 (2026-11-30): generation on a key colour (§5, keycut/keycut-core.mjs): `genBg` = "key" (D11 default) |
// "transparent" | "none". A keyed / transparent picture is cut by chroma / its own alpha (free, no GPU), ToonOut as the
// fallback; its background step always runs (with the texture, or "clear": the figure without a background is the
// portrait), so the key colour never stays as the portrait.

// 2026-12-01: step "upscale" (Steppe, the local upscaler, free; since P21 it runs in this browser on WebGPU) runs FIRST:
// the portrait becomes the upscaled picture and every later step (cutout, depth, background, token, bust) works from it.
// It never stops the chain: when this browser cannot run it (no WebGPU, no model here, a lost GPU device) or the
// picture is already big, it is skipped with the reason.
import { GEN_BG, DEFAULT_GEN_BG, KEY_CHOICES } from "../keycut/keycut-core.mjs";
import { paidTilesOf } from "../upscale/upscale-core.mjs";
import { TOKEN_OUT_EDGE } from "../history-core.mjs";
import { isPaidEngine } from "../depth-settings.mjs";

/** Steps in run order. */
export const STEPS = Object.freeze(["upscale", "cutout", "depth", "background", "token", "bust"]);
/** Steppe readiness reason (steppe-core steppeVerdict, steppeReady) -> the pipeline's skip reason. */
export const UPSCALE_REASONS = Object.freeze({ reload: "steppeReload", noWebGPU: "steppeNoGpu", noF16: "steppeNoGpu", noModel: "steppeModel", download: "steppeDownload" });
/** Token methods: a crop of the portrait (free) or leave the token as it is. ("generate" = the generate dialog's Token target.) */
export const TOKEN_METHODS = Object.freeze(["crop", "keep"]);
/** Price tolerance of a paid step against what the GM approved (decision 6 of ux-review: 2 %). */
export const APPROVE_SLACK = 0.02;
/** Saved token edge (px) of a crop: the same as a generated token (never upscaled: a smaller face region stays 1:1). */
export const TOKEN_CROP_EDGE = TOKEN_OUT_EDGE;
/** Recipe of the token step's output; a token made by an older recipe is re-made by a current-portrait run (tokenUpToDate).
 *  2: 1024 px crop at quality >= 0.95, framed by ai-gen without the frame's glass (2026-12-06). */
export const TOKEN_RECIPE = 2;

/** The type's pipeline settings (tab "Potok"), every field defined. `base` = a registered type's own defaults. */
export function normalizePipelineSettings(raw, base = null) {
  const r = raw && typeof raw === "object" ? raw : {};
  const b = base && typeof base === "object" ? base : {};
  const bool = (k, d) => (typeof r[k] === "boolean" ? r[k] : typeof b[k] === "boolean" ? b[k] : d);
  const pick = (k, list, d) => (list.includes(r[k]) ? r[k] : list.includes(b[k]) ? b[k] : d);
  return {
    auto: bool("auto", true),          // run after "Użyj tej" (off = the steps stay in the portrait menu only)
    upscale: bool("upscale", true),    // 2026-12-01: Steppe, local and free (P21: in this browser; skipped with the reason when it cannot run)
    cutout: bool("cutout", true),
    depth: bool("depth", true),
    token: pick("token", TOKEN_METHODS, "crop"),
    bust: bool("bust", true),
    // phase 2: composite with the type's background (runs only when the tab "Tło" has a texture)
    background: bool("background", true),
    // phase 3: what the generation paints behind the figure (GEN_BG) and the key colour ("auto" = picked per run)
    genBg: pick("genBg", GEN_BG, DEFAULT_GEN_BG),
    keyColour: pick("keyColour", KEY_CHOICES, "auto")
  };
}

/** One run's switches: the type's settings with the generate dialog's one-off row on top ({cutout, depth, background, token, bust} booleans). */
export function runSwitches(settings, row = null) {
  const s = normalizePipelineSettings(settings);
  const on = { upscale: s.upscale, cutout: s.cutout, depth: s.depth, background: s.background, token: s.token === "crop", bust: s.bust };
  if (row && typeof row === "object") for (const k of STEPS) if (typeof row[k] === "boolean") on[k] = row[k];
  return on;
}

/**
 * Which steps run and why the others do not. `env`:
 *   isActor, thActive              actor portrait / Talking Heads active
 *   cutoutMethod  "toonout"|"openai"|"runware"|"key"|"alpha"   cutoutProblem: "" or a ToonOut reason (noModel / noWebGPU / reload)
 *                 when toonout; "key" / "alpha" = the picture was painted on a key colour / came back transparent (phase 3:
 *                 chroma / its alpha, free, no GPU; ToonOut only as the fallback)
 *   cutoutPrice   USD of a paid (OpenAI / Runware) cutout (null = cannot estimate)
 *   depthEngine   "browser"|"runware"|"generative"   depthReady: true | false (model not downloaded) | null (unknown yet)
 *   depthPrice    USD of a generative map (null = cannot estimate)
 *   upscaleProblem  "" (ready or not known yet: the step checks again when it runs) | a Steppe readiness reason
 *                 ("reload" | "noWebGPU" | "noF16" | "noModel" | "download", UPSCALE_REASONS) | "bigEnough" (the picture cannot grow ×1.25)
 *   bgTexture     the type's tab "Tło" has a texture (phase 2)
 *   keyed         the picture has no usable background of its own (key colour / transparent, phase 3): the background
 *                 step always runs; without a texture (or with the row's switch off) in mode "clear" = the figure alone
 * @returns {{id:string, on:boolean, want:boolean, reason:string, paid:boolean, price:number, mode?:string}[]}  reason "" when it runs
 */
export function planSteps(switches, env = {}) {
  const sw = switches ?? {};
  const out = [];
  const add = (id, want, reason, paid = false, price = 0) => out.push({ id, want: !!want, on: !!want && !reason, reason: want ? reason : "off", paid: !!want && !reason && paid, price: !!want && !reason && paid ? Math.max(0, Number(price) || 0) : 0 });
  const actor = env.isActor !== false;
  // upscale (2026-12-01, free, local): first, so every later step works from the bigger picture
  const up = env.upscaleProblem ? UPSCALE_REASONS[env.upscaleProblem] ?? env.upscaleProblem : "";
  add("upscale", sw.upscale, !actor ? "notActor" : up);
  // cutout
  const cutPaid = env.cutoutMethod === "openai" || env.cutoutMethod === "runware";
  const cutOwn = env.cutoutMethod === "key" || env.cutoutMethod === "alpha";
  const cutWhy = !actor ? "notActor" : cutPaid ? (env.cutoutPrice == null ? "noEstimate" : "") : cutOwn ? "" : (env.cutoutProblem || "");
  add("cutout", sw.cutout, cutWhy, cutPaid, env.cutoutPrice);
  // depth (D14: the type's own engine; never a download)
  const eng = env.depthEngine ?? "browser";
  const depPaid = isPaidEngine(eng);   // "generative" (an image model) or "runware" (Runware's depth model)
  const depWhy = depPaid ? (env.depthPrice == null ? "noEstimate" : "") : env.depthReady === false ? "needsDownload" : "";
  add("depth", sw.depth, depWhy, depPaid, env.depthPrice);
  // background (phase 2, free): the cut-out figure over the type's texture; needs the cutout (or, for a re-composite,
  // the actor's figure: env.hasFigure) and a texture
  const cutStep = () => out.find((s) => s.id === "cutout");
  const cutOn0 = cutStep().on || !!env.hasFigure;
  const keyed = !!env.keyed;
  const bgMode = env.bgTexture && sw.background ? "texture" : keyed ? "clear" : "texture";
  add("background", sw.background || keyed, !actor ? "notActor" : !env.bgTexture && !keyed ? "noTexture" : !cutOn0 ? "needsCutout" : "");
  out[out.length - 1].mode = bgMode;
  // token: a crop of the portrait (works without the cutout: then a centred top crop)
  add("token", sw.token, actor ? "" : "notActor");
  // bust: the cutout picture is the bust
  const cutOn = cutStep().on;
  const bustWhy = !actor ? "notActor" : !env.thActive ? "noTalkingHeads" : !cutOn ? "needsCutout" : "";
  add("bust", sw.bust, bustWhy);
  return out;
}

/** The chain's paid steps: {total, parts:[{id, price}]} (only the steps that run). */
export function chainPrice(steps) {
  const parts = (steps ?? []).filter((s) => s.on && s.paid).map((s) => ({ id: s.id, price: s.price }));
  return { total: parts.reduce((a, p) => a + p.price, 0), parts };
}

/** What the GM approves with one click: {stepId: USD} of every paid step that runs. */
export const approvalOf = (steps) => Object.fromEntries(chainPrice(steps).parts.map((p) => [p.id, p.price]));

/** May a paid step spend `usd` against the approved amount (+2 %)? Nothing approved = no. */
export const withinApproval = (usd, approved) => Number(approved) > 0 && (Number(usd) || 0) <= Number(approved) * (1 + APPROVE_SLACK) + 1e-6;

/** D221: the GM's choices when the upscale step would replace an unfinished job with paid tiles. */
export const UPSCALE_CHOICES = Object.freeze(["resume", "replace", "skip"]);

/**
 * D220-D222: what the upscale step does with the actor's earlier upscale job when the new one is not the same job.
 *   old       the job state now in the flag (null = none)
 *   src       the picture the new job would upscale (prepareUpscale().src)
 *   resume    {todo, price, batchBusy} of finishing `old` (null = not known: never resumed blind)
 *   choice    {kind, jobId} the GM clicked (applies only to the job it was about)
 *   approved  USD the GM approved for finishing it (paid tiles left; +2 % like every paid step)
 * @returns {{act:"start"|"ask"|"resume"|"skip", jobId?, tiles?, done?, batch?, spent?, canResume?, whyNot?, todo?, price?}}
 *   start = a new job (the old one, if any, is replaced as before: no paid tiles to lose)
 */
export function upscaleReplaceVerdict({ old = null, src = "", resume = null, choice = null, approved = 0 } = {}) {
  const paid = paidTilesOf(old);
  if (!paid.tiles) return { act: "start" };
  const whyNot = old.src !== src ? "otherPicture" : !resume ? "unknown" : resume.batchBusy ? "batchBusy" : "";
  const canResume = !whyNot;
  const price = canResume ? Math.max(0, Number(resume.price) || 0) : 0;
  const info = { jobId: old.jobId, ...paid, canResume, whyNot, todo: canResume ? Math.max(0, Number(resume.todo) || 0) : 0, price };
  const kind = choice && choice.jobId === old.jobId && UPSCALE_CHOICES.includes(choice.kind) ? choice.kind : "";
  if (kind === "replace") return { ...info, act: "start" };
  if (kind === "skip") return { ...info, act: "skip" };
  if (kind === "resume" && canResume && (price <= 0 || withinApproval(price, approved))) return { ...info, act: "resume" };
  return { ...info, act: "ask" };
}

/**
 * The figure's box in an alpha map (values 0..1, w*h): {x0, y0, x1, y1, cx} or null when nothing is opaque enough.
 * `cx` = the centre of the figure's top quarter (the head), from the alpha weights there.
 */
export function figureBox(A, w, h, t = 0.5) {
  if (!A || A.length < w * h) return null;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) if (A[row + x] >= t) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return null;
  const top = y0 + Math.max(1, Math.round((y1 - y0 + 1) * 0.25));
  let sx = 0, sw = 0;
  for (let y = y0; y < top; y++) for (let x = x0; x <= x1; x++) { const a = A[y * w + x]; if (a >= t) { sx += x * a; sw += a; } }
  return { x0, y0, x1, y1, cx: sw > 0 ? sx / sw : (x0 + x1) / 2 };
}

/**
 * The token's square in the portrait (integer px, inside the picture): head and shoulders of the figure when its alpha
 * map is known, else a centred square from the top. A tall full figure gets about the upper half of its height as the
 * square's side, a bust-like figure its own width; the square starts a little above the head.
 * @returns {{x:number, y:number, s:number}}
 */
export function tokenCrop({ w, h, A = null }) {
  const side = Math.min(w, h);
  const box = A ? figureBox(A, w, h) : null;
  if (!box) return { x: Math.round((w - side) / 2), y: 0, s: side };
  const fw = box.x1 - box.x0 + 1, fh = box.y1 - box.y0 + 1;
  let s = Math.min(fw, fh * 0.5) * 1.15;
  s = Math.round(Math.max(Math.min(side, Math.max(32, side * 0.2)), Math.min(side, s)));
  let x = Math.round(box.cx - s / 2);
  let y = Math.round(box.y0 - s * 0.08);
  x = Math.max(0, Math.min(w - s, x));
  y = Math.max(0, Math.min(h - s, y));
  return { x, y, s };
}

/** Crop + bilinear resize of a float map (w*h) to n*n. */
export function cropMap(D, w, h, { x, y, s }, n) {
  const out = new Float32Array(n * n);
  const k = s / n;
  for (let j = 0; j < n; j++) {
    const sy = Math.min(h - 1, Math.max(0, y + (j + 0.5) * k - 0.5));
    const y0 = Math.floor(sy), y1 = Math.min(h - 1, y0 + 1), fy = sy - y0;
    for (let i = 0; i < n; i++) {
      const sx = Math.min(w - 1, Math.max(0, x + (i + 0.5) * k - 0.5));
      const x0 = Math.floor(sx), x1 = Math.min(w - 1, x0 + 1), fx = sx - x0;
      const a = D[y0 * w + x0], b = D[y0 * w + x1], c = D[y1 * w + x0], d = D[y1 * w + x1];
      out[j * n + i] = (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy;
    }
  }
  return out;
}

/** Straight alpha (0..1) of RGBA bytes. */
export function alphaFloat(rgba, n) {
  const A = new Float32Array(n);
  for (let i = 0; i < n; i++) A[i] = rgba[i * 4 + 3] / 255;
  return A;
}

/**
 * A failure's kind: "cancelled" | "gpu" (device lost / runtime broken / out of memory / no WebGPU: the free step is
 * retried once, then offered "Ponów (za darmo)" or the paid method on a click) | "download" (a model is missing: never
 * fetched by the pipeline) | "approve" (a paid estimate above what was approved) | "other".
 */
export function failureKind(e) {
  if (!e) return "other";
  if (e.name === "AbortError" || e.cancelled) return "cancelled";
  if (e.code === "needsDownload" || e.code === "noModel") return "download";
  if (e.code === "approve") return "approve";
  if (["gpuLost", "runtimeBroken", "noWebGPU", "reload"].includes(e.code)) return "gpu";
  if (/bad_alloc|out of memory|Device (is )?lost|device was lost|external Instance reference|Too many storage buffers|DXGI_ERROR_DEVICE|GPU process/i.test(String(e.message ?? e))) return "gpu";
  return "other";
}

/** Step states shown in the window / Pracownia. */
export const STATES = Object.freeze(["wait", "run", "done", "skip", "fail", "approve"]);

/** Pracownia row state of a whole run (its steps' states). */
export function runState(steps) {
  const st = (steps ?? []).map((s) => s.state);
  if (st.includes("run")) return "running";
  if (st.includes("approve")) return "approve";
  if (st.includes("fail")) return "error";
  if (st.includes("wait")) return "waiting";
  return "done";
}

/**
 * 2026-12-02 (owner: Foundry reset itself, out of memory, while cutting out): every finished run kept its pixel arrays
 * (run.ctx A / rgba / D: the figure's alpha, its pixels and the depth map, tens of MB each at an upscaled portrait) for
 * the rest of the session, so a batch of portraits only grew. Which runs keep them: every run not finished yet, and the
 * newest `keep` finished runs that may still be retried (a step stopped at "fail" / "approve"); the rest drop them (a
 * retry reads them back from the saved files). runs = [{id, at, finished, steps}] -> Set of ids.
 */
export const PIXEL_KEEP_RUNS = 2;
export function pixelKeepers(runs, keep = PIXEL_KEEP_RUNS) {
  const ids = new Set();
  const retryable = [];
  for (const r of runs ?? []) {
    if (!r?.finished) ids.add(r?.id);
    else if ((r.steps ?? []).some((s) => s.state === "fail" || s.state === "approve")) retryable.push(r);
  }
  retryable.sort((a, b) => (b.at ?? 0) - (a.at ?? 0));
  for (const r of retryable.slice(0, Math.max(0, keep))) ids.add(r.id);
  return ids;
}

/** Can the free step be retried after this failure? (A lost device needs a page reload first.) */
export const freeRetryNeedsReload = (e) => e?.code === "gpuLost" || e?.code === "runtimeBroken" || e?.code === "reload";
