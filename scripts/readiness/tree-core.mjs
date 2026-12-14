// One character's genealogy tree on the "Gotowość" board: which picture is made from which. Pure (no Foundry; node tests:
// dev/test-readiness-tree.mjs). The nodes are the registry's columns (ai-gen + Talking Heads + others) plus the kinds the
// table has no column for: description, character sheet, upscale, cutout, background, bust. tree-nodes.mjs gathers the
// facts, tree-view.mjs draws them.
//
// Genealogy as the flows use it: the description (and the type's style references) -> portrait; portrait -> character
// sheet (optional, sent with later portraits and tokens; made from the portrait / token / outside images, never from the
// description, so a node's own `from` can move it), upscale, cutout, depth, token; cutout -> background and bust;
// token -> its parallax map; portrait -> anchor (Talking Heads paints it from a whole picture, not the bust cutout);
// anchor -> expressions, VS strip, intro pose. The intro text is typed by hand: it hangs under nothing.
import { samePath, normPath } from "../history-core.mjs";
import { figureState } from "../background/background-core.mjs";
import { GAP_STATES } from "./registry.mjs";

export const EXTRA_KEYS = Object.freeze(["description", "sheet", "upscale", "cutout", "background", "bust"]);

/** Order of the steps (the "next step" walk and the order of siblings). Unknown columns come after the known ones. */
export const RANK = Object.freeze({
  description: 0, sheet: 10, portrait: 20, upscale: 30, cutout: 40, depth: 50, background: 60, token: 70, parallax: 80,
  bust: 90, anchor: 100, expressions: 110, strip: 120, pose: 130, eyes: 140, intro: 150
});
export const rankOf = (key) => RANK[key] ?? 500;

const PARENT = Object.freeze({
  sheet: "portrait", portrait: "description", intro: null, anchor: "portrait",
  upscale: "portrait", cutout: "portrait", depth: "portrait", token: "portrait", eyes: "portrait",
  background: "cutout", bust: "cutout", parallax: "token", expressions: "anchor", strip: "anchor", pose: "anchor"
});

/** What an extra node needs to exist before its window can be used (columns bring their own deps). */
export const EXTRA_REQUIRES = Object.freeze({
  description: [], sheet: [], upscale: ["portrait"], cutout: ["portrait"], background: ["cutout"], bust: ["cutout"]
});

/** The node a node hangs under. `keys` = the node keys of this tree; a parent that is not in it falls back to its own. */
export function parentOf(key, { keys, deps = [] } = {}) {
  const has = (k) => !keys || keys.has(k);
  let p = PARENT[key];
  if (p === undefined && key !== "description") p = deps.find((d) => d !== key && has(d)) ?? "portrait";
  for (let i = 0; p && !has(p) && i < 8; i++) p = PARENT[p] ?? "description";
  return p && p !== key && has(p) ? p : null;
}

/** The table's columns an extra node serves: a recipe that makes none of them does not ask for the node either. */
const SERVES = Object.freeze({
  description: ["portrait", "token"], sheet: ["portrait", "token"], upscale: ["portrait"], cutout: ["portrait"], background: ["portrait"], bust: ["anchor"]
});

/** "Not in the recipe" for an extra node (a vehicle's recipe makes no anchor: no bust either). `wanted(column)` = bool. */
export const extraOff = (key, state, wanted) => !!SERVES[key] && (state === "missing" || state === "stale") && !SERVES[key].some(wanted);

/** A picture that is there to build on: made, maybe from an older source. */
export const exists = (state) => state === "ready" || state === "stale";

/**
 * Raw nodes ({key, state, deps?, from?, optional?, off?, manual?}) -> ordered nodes with `parent`, `depth`, `waits` (the
 * required nodes that do not exist yet: the node is locked while there are any), `gap` (something the GM still has to
 * generate or make here) and `byHand` (missing, but set by hand: never a gap, as in the table). `from` = what this
 * node's run is really made from (overrides the usual parent; "" = from no picture). Order: depth first from the roots,
 * siblings by rank. `off` = not in the recipe; `optional` never counts as a gap.
 */
export function buildTree(raw) {
  const keys = new Set(raw.map((n) => n.key));
  const byKey = new Map(raw.map((n) => [n.key, n]));
  const nodes = raw.map((n) => {
    const deps = n.deps ?? EXTRA_REQUIRES[n.key] ?? [];
    const waits = deps.filter((d) => byKey.has(d) && !exists(byKey.get(d).state));
    return {
      ...n, deps,
      parent: n.from === undefined ? parentOf(n.key, { keys, deps }) : n.from !== n.key && keys.has(n.from) ? n.from : null,
      waits,
      gap: !n.optional && !n.off && !n.manual && GAP_STATES.includes(n.state),
      byHand: !!n.manual && !n.off && GAP_STATES.includes(n.state)
    };
  });
  const kids = new Map();
  for (const n of nodes) { const l = kids.get(n.parent ?? "") ?? []; l.push(n); kids.set(n.parent ?? "", l); }
  for (const l of kids.values()) l.sort((a, b) => rankOf(a.key) - rankOf(b.key));
  const out = [], seen = new Set();
  const walk = (parent, depth) => {
    for (const n of kids.get(parent) ?? []) {
      if (seen.has(n.key)) continue;
      seen.add(n.key);
      out.push(Object.assign(n, { depth }));
      walk(n.key, depth + 1);
    }
  };
  walk("", 0);
  for (const n of nodes) if (!seen.has(n.key)) out.push(Object.assign(n, { depth: 0, parent: null }));
  return out;
}

/** The nodes a GM can work on now, in step order: a gap with everything it needs, not owned by a running plan. */
export const actionable = (nodes) => [...nodes].filter((n) => n.gap && !n.waits.length && !n.planned).sort((a, b) => rankOf(a.key) - rankOf(b.key));

/** The step after `current` (a node key; "" = the first one), going round; null when nothing is left. */
export function nextStep(nodes, current = "") {
  const list = actionable(nodes);
  if (!list.length) return null;
  if (!current) return list[0];
  return list.find((n) => rankOf(n.key) > rankOf(current) && n.key !== current) ?? list[0];
}

/** {gaps, byHand, cost}: the open gaps, the by-hand ones, and the top price of the gaps that have one. */
export function gapSummary(nodes) {
  const gaps = nodes.filter((n) => n.gap);
  return { gaps: gaps.length, byHand: nodes.filter((n) => n.byHand).length, cost: Math.round(gaps.reduce((a, n) => a + (Number(n.cost) || 0), 0) * 1e6) / 1e6 };
}

// ------------------------------------------------------------------------------------------------ states of the extra nodes

export const sheetState = ({ path = "" } = {}) => ({ state: normPath(path) ? "ready" : "missing" });

const isFigureOf = (figure, composite, img) => ["composite", "original"].includes(figureState(figure, composite, img));

/** The pictures that ARE the current portrait: itself and, for a figure's composite / original, the original. */
export function portraitFamily({ img, figure = null, composite = null } = {}) {
  const out = [img];
  if (figure?.original && isFigureOf(figure, composite, img)) out.push(figure.original);
  return out.filter((p) => !!normPath(p));
}

const inFamily = (path, family) => !!normPath(path) && family.some((p) => samePath(p, path));

/** Upscale: done when the upscale result is (the source of) the current portrait. */
export function upscaleState({ enabled, img, figure, composite, result = "", cutoutSrc = "" }) {
  if (!enabled) return { state: "n-a" };
  if (!normPath(img)) return { state: "missing" };
  const family = [...portraitFamily({ img, figure, composite }), ...(normPath(cutoutSrc) && samePath(cutoutSrc, img) ? [cutoutSrc] : [])];
  return { state: inFamily(result, family) ? "ready" : "missing" };
}

/**
 * The cutout OF THE CURRENT PORTRAIT: {path, portrait (the picture it was cut from)} or null. A record of exactly this
 * picture wins (the newest run), then the figure's cutout while the figure still belongs to it (saving a new cutout
 * does not update the figure, so a figure of an earlier portrait must never answer here).
 */
export function currentCutout({ img, figure = null, composite = null, cutout = null }) {
  if (!normPath(img)) return null;
  const rec = cutout?.path ? { path: cutout.path, portrait: cutout.src } : null;
  if (rec && inFamily(cutout.src, [img])) return rec;
  if (figure?.cutout && isFigureOf(figure, composite, img)) return { path: figure.cutout, portrait: figure.original };
  if (rec && inFamily(cutout.path, [img])) return rec;
  return null;
}

export function cutoutState({ enabled, img, figure, composite, cutout = null }) {
  if (!enabled) return { state: "n-a" };
  if (currentCutout({ img, figure, composite, cutout })) return { state: "ready" };
  return cutout || figure ? { state: "stale", detail: "oldPortrait" } : { state: "missing" };
}

export function backgroundState({ texture, img, figure, composite }) {
  const st = figureState(figure, composite, img);
  if (st === "composite") return { state: "ready" };
  if (!texture) return { state: "n-a", detail: "noTexture" };
  if (composite && st === "stale") return { state: "stale", detail: "oldPortrait" };
  return { state: "missing" };
}

/**
 * The Talking Heads bust picture (flag `art`, v1 {base, cutout} or v2 sets): missing without one; stale when it was made
 * from an earlier portrait (`history` = the portrait's history; a picture the GM chose by hand is left alone).
 */
export function bustState({ art, img, figure, composite, history = [] }) {
  const set = art?.v === 2 ? art.sets?.base : null;
  const picture = set ? set.items?.[set.default]?.img ?? "" : art?.cutout ?? "";
  if (!normPath(picture)) return { state: "missing", picture: "" };
  const base = String(art?.base ?? "");
  const family = portraitFamily({ img, figure, composite });
  if (normPath(base) && !inFamily(base, family) && history.some((h) => samePath(h?.path, base))) return { state: "stale", detail: "oldPortrait", picture };
  return { state: "ready", picture };
}
