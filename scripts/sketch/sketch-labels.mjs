// 2026-12-08 v2 (owner's ruling 3): where the words of the schematic go. PURE (tests: dev/test-sketch-v2.mjs).
// A label wraps onto several lines to fit its shape and shrinks only when wrapping is not enough; labels never overlap each
// other or walls; a room's name sits inside its room, at the visual centre (pole of inaccessibility) of a non-rectangular
// room too, clear of the furniture. Everything here is in schematic px.
//
// layoutLabels(items, {walls, dots, measure}) places items in the given order (callers pass objects first: their words
// must sit inside small shapes, then things overhead, then ground areas, then rooms). For each item, at its preferred size
// and then smaller sizes, every wrapping (1..MAX_LINES lines) is tried at the candidate centres (the shape's pole first,
// then inner points by clearance); the first box that lies inside the shape, crosses no wall, covers no light dot, no
// placed label and nothing in `avoid` wins. Second pass: a room's name may cover furniture (not words); an object's word
// may stick out of its shape or sit just beside it. Nothing fits: the smallest size where it covers the fewest words,
// marked `fits: false`.
import { poleOf, inPoly, edgeDist, bbox, segHitsBox, polysOverlap } from "./agent/geometry.mjs";

export const MAX_LINES = 4;
/** Line height as a share of the font size. */
export const LINE_H = 1.12;
/** Shrink step and the most steps tried between the preferred and the minimum size. */
const SHRINK = 0.88;
/** Space kept around a label (px). */
const PAD = 2;

// Arial bold advance widths per 1 px of font size (approximate; the browser path measures with the real font)
const NARROW = new Set([..."ijlI.,:;'!|ıfrt()[] "]);
const WIDE = new Set([..."mwMW@%"]);
/** Approximate width of a text in Arial bold at `px` (deterministic: tests and the browser lay out alike when no measure is given). */
export function approxWidth(text, px) {
  let w = 0;
  for (const ch of String(text)) w += NARROW.has(ch) ? 0.31 : WIDE.has(ch) ? 0.9 : ch >= "A" && ch <= "Z" ? 0.7 : 0.58;
  return w * px;
}

/**
 * The text split into n lines with the widest line as narrow as possible (words are never broken; a word longer than
 * the box stays whole). -> string[] (fewer lines when there are fewer words)
 */
export function wrapLines(text, n, measure = approxWidth, px = 10) {
  const words = String(text).trim().split(/\s+/).filter(Boolean);
  if (n <= 1 || words.length <= 1) return [words.join(" ")];
  const k = Math.min(n, words.length);
  // dynamic programming over split points: minimise the widest line
  const W = (i, j) => measure(words.slice(i, j).join(" "), px);
  const memo = new Map();
  const best = (i, lines) => {
    const key = `${i}:${lines}`;
    if (memo.has(key)) return memo.get(key);
    let r;
    if (lines === 1) r = { w: W(i, words.length), cuts: [words.length] };
    else {
      r = { w: Infinity, cuts: [] };
      for (let j = i + 1; j <= words.length - lines + 1; j++) {
        const rest = best(j, lines - 1);
        const w = Math.max(W(i, j), rest.w);
        if (w < r.w - 1e-9) r = { w, cuts: [j, ...rest.cuts] };
      }
    }
    memo.set(key, r);
    return r;
  };
  const { cuts } = best(0, k);
  const out = [];
  let s = 0;
  for (const c of cuts) { out.push(words.slice(s, c).join(" ")); s = c; }
  return out;
}

/** Centres just beside a shape for a w x h box: above, below, left, right, then the corners. */
function beside(poly, w, h) {
  const b = bbox(poly), mx = (b.x0 + b.x1) / 2, my = (b.y0 + b.y1) / 2, g = PAD * 2;
  const up = b.y0 - h / 2 - g, down = b.y1 + h / 2 + g, left = b.x0 - w / 2 - g, right = b.x1 + w / 2 + g;
  return [[mx, up], [mx, down], [right, my], [left, my], [right, up], [left, up], [right, down], [left, down]];
}

const boxAt = (cx, cy, w, h) => ({ x0: cx - w / 2 - PAD, y0: cy - h / 2 - PAD, x1: cx + w / 2 + PAD, y1: cy + h / 2 + PAD });
const boxesMeet = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const boxPoly = (b) => [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]];

/** Is the box inside the polygon (corners and edge midpoints inside, no polygon corner inside the box)? */
function boxInside(b, poly) {
  const pts = [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1], [(b.x0 + b.x1) / 2, b.y0], [(b.x0 + b.x1) / 2, b.y1], [b.x0, (b.y0 + b.y1) / 2], [b.x1, (b.y0 + b.y1) / 2]];
  if (!pts.every((p) => inPoly(p, poly))) return false;
  return !poly.some((p) => p[0] > b.x0 && p[0] < b.x1 && p[1] > b.y0 && p[1] < b.y1);
}

/** Candidate centres inside a polygon: its pole first, then a grid of inner points by clearance (most room first). */
export function candidates(poly, { max = 60 } = {}) {
  const pole = poleOf(poly);
  const out = [pole.p];
  const b = bbox(poly), n = 12;
  const pts = [];
  for (let i = 1; i < n; i++) for (let j = 1; j < n; j++) {
    const p = [b.x0 + ((b.x1 - b.x0) * i) / n, b.y0 + ((b.y1 - b.y0) * j) / n];
    if (inPoly(p, poly)) pts.push({ p, d: edgeDist(p, poly) });
  }
  pts.sort((x, y) => y.d - x.d || x.p[1] - y.p[1] || x.p[0] - y.p[0]);
  for (const q of pts) { if (out.length >= max) break; out.push(q.p); }
  return out;
}

/**
 * @param {{id:string, text:string, poly:number[][], px:number, minPx:number, avoid?:number[][][], inside?:boolean}[]} items
 *   poly = the shape the word belongs in (schematic px); avoid = shapes the word must not cover (furniture in a room);
 *   inside false = the word may stick out of its shape (never used for rooms)
 * @param {{walls?:{a:number[], b:number[]}[], dots?:{cx:number, cy:number, r:number}[], measure?:(text:string, px:number)=>number}} [o]
 * @returns {Map<string, {lines:string[], px:number, cx:number, cy:number, w:number, h:number, fits:boolean}>}
 */
export function layoutLabels(items, { walls = [], dots = [], measure = approxWidth } = {}) {
  const placed = [];
  const out = new Map();
  const blocked = [...dots.map((d) => ({ x0: d.cx - d.r, y0: d.cy - d.r, x1: d.cx + d.r, y1: d.cy + d.r }))];
  for (const it of items) {
    if (!it.text || !Array.isArray(it.poly) || it.poly.length < 3) continue;
    const cands = candidates(it.poly);
    const avoid = (it.avoid ?? []).filter((p) => Array.isArray(p) && p.length >= 3);
    const free = (b, strictAvoid) => !placed.some((q) => boxesMeet(q, b)) && !blocked.some((q) => boxesMeet(q, b))
      && !walls.some((w) => segHitsBox(w.a, w.b, b)) && (!strictAvoid || !avoid.some((p) => polysOverlap(boxPoly(b), p)));
    let hit = null;
    const sizes = [];
    for (let px = it.px; px > it.minPx * 1.001; px *= SHRINK) sizes.push(px);
    sizes.push(it.minPx);
    const outside = it.inside === false;
    const shapes = (n, px) => { const lines = wrapLines(it.text, n, measure, px); return { lines, w: Math.max(...lines.map((l) => measure(l, px))), h: lines.length * px * LINE_H }; };
    // pass 1: inside the shape, clear of everything. pass 2: a room's name may cover furniture (never a word); an object's
    // word may stick out of its shape or sit just beside it
    for (const pass of [1, 2]) {
      for (const px of sizes) {
        for (let n = 1; n <= MAX_LINES && !hit; n++) {
          const { lines, w, h } = shapes(n, px);
          if (lines.length < n && n > 1) break;
          // beside the shape only at about the smallest size (a word bigger than its thing reads as a heading)
          const at = pass === 2 && outside && px <= it.minPx * 1.2 ? cands.concat(beside(it.poly, w, h)) : cands;
          for (const [cx, cy] of at) {
            const b = boxAt(cx, cy, w, h);
            if (!(pass === 2 && outside) && !boxInside(b, it.poly)) continue;
            if (!free(b, pass === 1 || outside)) continue;
            hit = { lines, px, cx, cy, w, h, fits: pass === 1, box: b };
            break;
          }
        }
        if (hit) break;
      }
      if (hit) break;
    }
    if (!hit) {
      // nothing fits: the smallest size, the most compact wrapping, where it covers the fewest words (and say so)
      const px = it.minPx;
      let best = shapes(1, px);
      for (let n = 2; n <= MAX_LINES; n++) { const c = shapes(n, px); if (c.w < best.w) best = c; }
      const at = outside ? cands.concat(beside(it.poly, best.w, best.h)) : cands;
      const cost = ([cx, cy]) => { const b = boxAt(cx, cy, best.w, best.h); return placed.filter((q) => boxesMeet(q, b)).length * 4 + blocked.filter((q) => boxesMeet(q, b)).length + walls.filter((w) => segHitsBox(w.a, w.b, b)).length; };
      let [cx, cy] = at[0], c0 = cost(at[0]);
      for (const p of at) { const c = cost(p); if (c < c0) { c0 = c; [cx, cy] = p; } }
      hit = { lines: best.lines, px, cx, cy, w: best.w, h: best.h, fits: false, box: boxAt(cx, cy, best.w, best.h) };
    }
    placed.push(hit.box);
    const { box, ...rest } = hit;
    out.set(it.id, rest);
  }
  return out;
}
