// 2026-11-30 character pipeline: "Uruchom potok na obecnym portrecie" (dev/ux-character-flow.md §14, D56-D66). The
// pipeline (cut -> depth -> background -> token -> bust) on an actor's EXISTING portrait, no new picture. Pure parts
// only (no Foundry globals, node-testable in dev/test-pipeline-current.mjs): what the current portrait is (composite /
// figure original / picture with a cutout / a cut figure itself / painted on a key colour / with its own transparency /
// a plain picture), which source picture and cut method the run uses, and how the run's plan differs from a fresh one
// (an existing figure, depth map or composite is reused instead of being made again: no duplicates, no paid repeats).
// Runner: pipeline-run.mjs startCurrent(); menu entry + api: pipeline/entry.mjs.
import { figureOf, compositeOf, figureState, normalizeBackground } from "../background/background-core.mjs";
import { KEY_COLORS, KEY_IDS } from "../keycut/keycut-core.mjs";
import { TOKEN_RECIPE } from "./pipeline-core.mjs";

const str = (v) => (typeof v === "string" ? v.trim() : "");
const bare = (p) => str(p).split(/[?#]/)[0];
const VIDEO = /\.(webm|mp4|m4v|ogv|mov)$/i;

/** Is `img` a real picture (not empty, not a core svg icon / svg)? */
export const realPicture = (img) => !!str(img) && !/^icons\/svg\//.test(bare(img)) && !/\.svg$/i.test(bare(img));

/** Why the action cannot run on this portrait ("" = it can): "noPortrait" (missing / default icon) | "video". */
export function portraitProblem(img) {
  if (!realPicture(img)) return "noPortrait";
  if (VIDEO.test(bare(img))) return "video";
  return "";
}

/** A key id from a cutout record's model ("chroma-magenta+repair" -> "magenta"), or "". */
export const keyOfModel = (model) => (str(model).match(/^chroma-(cyan|magenta|green)\b/)?.[1] ?? "");

/**
 * The background used for a composite against the type's current one: the same framing of the same texture? (`light`
 * only steers generation, it is not compared.)
 */
export function sameBackground(a, b) {
  const x = normalizeBackground(a), y = normalizeBackground(b);
  return ["src", "fit", "scale", "x", "y", "dim", "depth"].every((k) => x[k] === y[k]);
}

/**
 * Does `pic` have a known prep (painted on a key colour / with its own transparency)? From the actor's prep record
 * (flags.prep, written when a generated picture starts the pipeline) or a chroma / alpha cutout record of exactly it.
 * @returns {{kind:"key"|"alpha", key:string}|null}
 */
export function knownPrep(pic, { prep = null, cutout = null } = {}) {
  const p = bare(pic);
  if (!p) return null;
  if (prep && typeof prep === "object" && bare(prep.src) === p && (prep.kind === "key" || prep.kind === "alpha")) {
    return { kind: prep.kind, key: prep.kind === "key" && KEY_IDS.includes(prep.key) ? prep.key : prep.kind === "key" ? "cyan" : "" };
  }
  if (cutout && typeof cutout === "object" && bare(cutout.src) === p) {
    if (cutout.method === "chroma") return { kind: "key", key: keyOfModel(cutout.model) || "cyan" };
    if (cutout.method === "alpha") return { kind: "alpha", key: "" };
  }
  return null;
}

/**
 * What the current portrait is and what the run starts from.
 * @param {object} o
 * @param {string} o.img                      the actor's portrait now
 * @param {object} [o.figure] [o.composite]   flags figure / composite (background phase 2)
 * @param {object} [o.cutout]                 flags cutout {path, src, method, model, history}
 * @param {object} [o.prep]                   flags prep {src, kind, key} (how a generated picture was painted)
 * @param {object} [o.recordBg]               flags background (the background the composite was made with)
 * @param {object} [o.typeBg]                 the type's background now (tab "Tło")
 * @param {{alpha:boolean, key:string}} [o.sniff]  the picture's own pixels (only asked for a picture with no records):
 *                                            transparency of its own / a flat key colour around the edges
 * @returns {{ok:boolean, reason:string, kind:string, src:string, figure:{original, cutout, depth}|null,
 *            prep:{kind, key}|null, keyed:boolean, keepComposite:boolean, needsSniff:boolean}}
 *   kind: "composite" (the portrait is this actor's composite: the figure is reused, never cut again) | "original" (the
 *   picture a figure was cut from) | "cutout" (a cutout of exactly this picture exists) | "figure" (the portrait IS a cut
 *   figure: the cutout file itself) | "key" / "alpha" (no cutout yet; painted on a key colour / transparent) | "plain"
 *   src = the picture the depth map / cut belongs to; keyed = the source has no usable background of its own (the
 *   background step must run so the key colour never stays the portrait); keepComposite = the portrait is the current
 *   composite and the type's background is the one it was made with (no new identical composite).
 */
export function currentSource({ img, figure = null, composite = null, cutout = null, prep = null, recordBg = null, typeBg = null, sniff = null } = {}) {
  const none = { ok: false, kind: "", src: "", figure: null, prep: null, keyed: false, keepComposite: false, needsSniff: false };
  const why = portraitProblem(img);
  if (why) return { ...none, reason: why };
  const p = bare(img);
  const out = (kind, src, fig, pr, extra = {}) => ({ ok: true, reason: "", kind, src, figure: fig, prep: pr, keyed: !!pr, keepComposite: false, needsSniff: false, ...extra });
  const c = cutout && typeof cutout === "object" && str(cutout.path) ? cutout : null;
  // 1. a figure of this portrait (its composite, an older composite of it, or the picture it was cut from)
  const st = figureState(figure, composite, img);
  if (st === "composite" || st === "original") {
    const f = figureOf(figure);
    const pr = knownPrep(f.original, { prep, cutout: c });
    const comp = compositeOf(composite);
    const keep = st === "composite" && !!comp && bare(comp.path) === p && sameBackground(recordBg, typeBg);
    return out(st, f.original, f, pr, { keepComposite: keep });
  }
  // 2. a cutout of exactly this picture (manual "Wytnij tło", or a pipeline run without a background)
  if (c && bare(c.src) === p) return out("cutout", str(c.src), { original: str(c.src), cutout: str(c.path), depth: "" }, knownPrep(img, { prep, cutout: c }));
  // 3. the portrait is a cut figure itself (the cutout file set as the portrait): it is its own figure
  if (c && (bare(c.path) === p || (Array.isArray(c.history) && c.history.some((h) => bare(h) === p)))) {
    return out("figure", str(img), { original: str(img), cutout: str(img), depth: "" }, { kind: "alpha", key: "" }, { keyed: false });
  }
  // 4. how it was generated, when the module remembers it
  const known = knownPrep(img, { prep, cutout: c });
  if (known) return out(known.kind, str(img), null, known);
  // 5. its own pixels (asked by the caller only now)
  if (!sniff) return { ...out("plain", str(img), null, null), needsSniff: true };
  if (sniff.alpha) return out("alpha", str(img), null, { kind: "alpha", key: "" });
  if (KEY_IDS.includes(sniff.key)) return out("key", str(img), null, { kind: "key", key: sniff.key });
  return out("plain", str(img), null, null);
}

/**
 * A flat key colour behind the figure? The top rows and the upper `side` share of the left / right columns (`ring` px
 * deep; a portrait's figure usually reaches the bottom edge and often the lower sides) are compared with the three keys;
 * one key covering >= `share` of those pixels (each channel within `tol`) is the picture's key. Opaque pixels only.
 * @returns {string} key id or ""
 */
export function borderKey(rgba, w, h, { ring = 3, side = 0.5, tol = 48, share = 0.8 } = {}) {
  if (!rgba || !(w > 2 && h > 2) || rgba.length < w * h * 4) return "";
  const r = Math.max(1, Math.min(ring, Math.floor(Math.min(w, h) / 4)));
  const yMax = Math.max(r, Math.round(h * side));
  const counts = Object.fromEntries(KEY_IDS.map((k) => [k, 0]));
  let n = 0;
  const vote = (x, y) => {
    const o = (y * w + x) * 4;
    if (rgba[o + 3] < 250) return;
    n++;
    for (const k of KEY_IDS) {
      const K = KEY_COLORS[k].rgb;
      if (Math.abs(rgba[o] - K[0]) <= tol && Math.abs(rgba[o + 1] - K[1]) <= tol && Math.abs(rgba[o + 2] - K[2]) <= tol) { counts[k]++; return; }
    }
  };
  for (let y = 0; y < r; y++) for (let x = 0; x < w; x++) vote(x, y);
  for (let y = r; y < yMax; y++) for (let i = 0; i < r; i++) { vote(i, y); vote(w - 1 - i, y); }
  if (!n) return "";
  return KEY_IDS.find((k) => counts[k] >= n * share) ?? "";
}

/**
 * The run's plan from a fresh plan (planSteps) and the current source:
 *  - cutout: a figure that exists is REUSED (mode "reuse": free, no model, never a ToonOut / paid repeat), when the step is on
 *  - depth: a map that exists for the source picture is reused (mode "reuse": free; never a paid repeat); else as planned
 *  - background: mode "keep" when the portrait is already the composite with the type's current background
 * `have` = {depth: a map exists for cur.src}. Pure: returns new step objects.
 */
export function currentPlan(steps, cur, have = {}) {
  const reuse = !!cur?.figure;
  return (steps ?? []).map((s0) => {
    const s = { ...s0 };
    const free = () => { s.on = true; s.reason = ""; s.paid = false; s.price = 0; };
    // 2026-12-01: the upscale would make a new picture that the reused figure / depth map no longer match: skipped
    if (s.id === "upscale" && s.want && (reuse || have.depth)) { s.on = false; s.reason = "reuse"; }
    if (s.id === "cutout" && reuse && s.want) { free(); s.mode = "reuse"; }
    if (s.id === "depth" && have.depth && s.want && s.reason !== "notActor") { free(); s.mode = "reuse"; }
    if (s.id === "background" && s.on && cur?.keepComposite) s.mode = "keep";
    // the bust needs a figure: a reused one counts (planSteps only knew about a fresh cut)
    if (s.id === "bust" && s.want && s.reason === "needsCutout" && reuse && (steps ?? []).some((x) => x.id === "cutout" && x.want)) { s.on = true; s.reason = ""; }
    return s;
  });
}

/** The step list's opening note of the cutout step for this source (an i18n key under AIIMG.Pipe.Cur.*). */
export function sourceNoteKey(cur) {
  if (!cur?.ok) return "";
  return {
    composite: "AIIMG.Pipe.Cur.composite", original: "AIIMG.Pipe.Cur.original", cutout: "AIIMG.Pipe.Cur.cutout",
    figure: "AIIMG.Pipe.Cur.figure", key: "AIIMG.Pipe.Cur.key", alpha: "AIIMG.Pipe.Cur.alpha", plain: "AIIMG.Pipe.Cur.plain"
  }[cur.kind] ?? "";
}

/**
 * Token step of a re-run: skipped as "upToDate" when the actor's token is still the one the last run cut from this same
 * portrait (flags.pipelineLast {portrait, token, recipe}); a second run without changes makes no new token file / history
 * entry. A token made by an older recipe (pipeline-core TOKEN_RECIPE; none recorded = 1) is re-made: the run is free.
 */
export function tokenUpToDate(last, { portrait, token } = {}) {
  if (!last || typeof last !== "object" || (Number(last.recipe) || 1) < TOKEN_RECIPE) return false;
  return !!str(last.token) && bare(last.portrait) === bare(portrait) && bare(last.token) === bare(token);
}
