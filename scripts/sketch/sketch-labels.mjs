// 2026-12-08 v2 (owner's ruling 3): where the words of the schematic go. PURE (tests: dev/test-sketch-v2.mjs).
// A label wraps onto several lines to fit its shape and shrinks only when wrapping is not enough; labels never overlap each
// other or walls; a room's name sits inside its room, at the visual centre (pole of inaccessibility) of a non-rectangular
// room too, clear of the furniture. Everything here is in schematic px.
//
// layoutLabels(items, {walls, dots, measure}) places items in the given order (callers pass objects first: their words
// must sit inside small shapes, then things overhead, then ground areas, then rooms). For each item, at its preferred size
// and then smaller sizes, every wrapping (1..MAX_LINES lines) is tried at the candidate centres (the shape's pole first,
// then inner points by clearance, the most central first among equals); the first box that lies inside the shape, crosses no
// wall, covers no light dot, no placed label and nothing in `avoid` wins. Second pass: a room's name may cover furniture (not
// words); an object's word sits just beside its shape (on the same side of every wall, clear of other things: it reads as
// that thing's word) at its smallest readable size. Third pass: an object's word may stick out of its shape. Nothing fits:
// the smallest size where it covers the fewest words, marked `fits: false`. A word never leaves `bounds` (the scene).
import { poleOf, inPoly, edgeDist, bbox, segHitsBox, polysOverlap, segsCross, polyInside, pointSeg } from "./agent/geometry.mjs";

export const MAX_LINES = 4;
/** Line height as a share of the font size. */
export const LINE_H = 1.12;
/** Shrink step and the most steps tried between the preferred and the minimum size. */
const SHRINK = 0.88;
/** Space kept around a label (px). */
const PAD = 2;
/** The painted word's white halo reaches this share of its size past the glyphs (sketch-render.mjs paintOps: lineWidth
 *  0.22 px, half outside): kept clear too (fix 2026-12-08, third look at the bank: "manager desk" ran out of its desk's top). */
export const HALO = 0.11;
/** A word that fits nowhere pays this much per wall it touches (more than covering a word: a word never sits on a wall). */
const WALL_COST = 10;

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

/** Centres just beside a shape for a w x h box (m = the box's margin): above, below, left, right, then the corners. */
function beside(poly, w, h, m = PAD) {
  const b = bbox(poly), mx = (b.x0 + b.x1) / 2, my = (b.y0 + b.y1) / 2, g = m * 2;
  const up = b.y0 - h / 2 - g, down = b.y1 + h / 2 + g, left = b.x0 - w / 2 - g, right = b.x1 + w / 2 + g;
  return [[mx, up], [mx, down], [right, my], [left, my], [right, up], [left, up], [right, down], [left, down]];
}

/** The space round a word at size px: PAD, or its halo when that is wider (a big word's halo ran over its shape's edge; a
 *  small word keeps PAD, so a "potted plant" still fits its pot). */
const margin = (px) => Math.max(PAD, HALO * px);
/** The box a word of w x h at size px takes (its margin round it). */
const boxAt = (cx, cy, w, h, px = 0) => { const m = margin(px); return { x0: cx - w / 2 - m, y0: cy - h / 2 - m, x1: cx + w / 2 + m, y1: cy + h / 2 + m }; };
const grow = (b, k) => (k ? { x0: b.x0 - k, y0: b.y0 - k, x1: b.x1 + k, y1: b.y1 + k } : b);
const boxesMeet = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
const boxPoly = (b) => [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]];

/** Is the box inside the polygon (corners and edge midpoints inside, no polygon corner inside the box)? */
function boxInside(b, poly) {
  const pts = [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1], [(b.x0 + b.x1) / 2, b.y0], [(b.x0 + b.x1) / 2, b.y1], [b.x0, (b.y0 + b.y1) / 2], [b.x1, (b.y0 + b.y1) / 2]];
  if (!pts.every((p) => inPoly(p, poly))) return false;
  return !poly.some((p) => p[0] > b.x0 && p[0] < b.x1 && p[1] > b.y0 && p[1] < b.y1);
}

/**
 * Candidate centres inside a polygon: its pole first, then a grid of inner points by clearance (most room first). All of them
 * by default (fix 2026-12-08, second real test: a landing pad round a ship kept only its 60 roomiest points, all inside the
 * ship, and its word fell back into the ship's corridor though the pad's margins were wide open).
 */
export function candidates(poly, { max = Infinity } = {}) {
  const pole = poleOf(poly);
  const out = [pole.p];
  const b = bbox(poly), n = 12;
  const pts = [];
  for (let i = 1; i < n; i++) for (let j = 1; j < n; j++) {
    const p = [b.x0 + ((b.x1 - b.x0) * i) / n, b.y0 + ((b.y1 - b.y0) * j) / n];
    if (inPoly(p, poly)) pts.push({ p, d: edgeDist(p, poly) });
  }
  // most room first; among (nearly) equal clearance the point nearest the pole (a word in a wide rug or road sits in its
  // middle, not at its left end, when the pole itself is taken by a light dot or a thing on it)
  const near = (p) => Math.hypot(p[0] - pole.p[0], p[1] - pole.p[1]);
  const q = (d) => Math.round(d * 2) / 2;
  pts.sort((x, y) => q(y.d) - q(x.d) || near(x.p) - near(y.p) || x.p[1] - y.p[1] || x.p[0] - y.p[0]);
  for (const q of pts) { if (out.length >= max) break; out.push(q.p); }
  return out;
}

/** Candidate centres sorted by distance to segment [a, b] (nearest first; ties keep their order). */
function nearFirst(cands, [a, b]) {
  return cands.map((p, k) => ({ p, k, d: pointSeg(p, a, b).d })).sort((x, y) => x.d - y.d || x.k - y.k).map((x) => x.p);
}

const ok = (p) => Array.isArray(p) && p.length >= 3;
/** Does shape `outer` hold all of shape `inner` (and is not just the same shape)? */
const holds = (outer, inner) => { const a = bbox(outer), b = bbox(inner); return a.x0 <= b.x0 + 1 && a.y0 <= b.y0 + 1 && a.x1 >= b.x1 - 1 && a.y1 >= b.y1 - 1 && polyInside(inner, outer, 1) && !polyInside(outer, inner, 1); };
/**
 * What a word keeps clear of while it sits inside its shape (fix 2026-12-08, real run: "lawn" in the kitchen, "Garage" on the car,
 * "gantry crane" on the mech): its own `avoid` shapes, except one that holds its whole shape (a lawn under the house can't be
 * avoided: it only pushed every room name onto the furniture), plus every other labelled shape lying inside its shape (the
 * rooms, trees and driveway on a lawn; the mech under a gantry crane): an area's word goes onto open ground, not into a building.
 */
function shapesToAvoid(it, shapes) {
  const own = it.poly;
  const avoid = (it.avoid ?? []).filter((p) => ok(p) && !holds(p, own));
  for (const p of shapes) if (p && p !== own && !avoid.includes(p) && holds(own, p)) avoid.push(p);
  return avoid;
}

/**
 * @param {{id:string, text:string, poly:number[][], px:number, minPx:number, avoid?:number[][][], inside?:boolean}[]} items
 *   poly = the shape the word belongs in (schematic px); avoid = shapes the word must not cover (furniture in a room);
 *   inside false = the word may stick out of its shape (never used for rooms)
 *   others = shapes a word placed beside its own shape must not cover (the other things)
 *   near = [a, b] (a wall piece, schematic px): the word goes as close to it as it fits (a wall's own word)
 * @param {{walls?:{a:number[], b:number[]}[], dots?:{cx:number, cy:number, r:number}[], measure?:(text:string, px:number)=>number,
 *   bounds?:{x0:number, y0:number, x1:number, y1:number}, wallPad?:number}} [o]  wallPad: extra clearance from wall lines (px: half
 *   the drawn wall and the word's halo, so a word never touches a wall)
 * @returns {Map<string, {lines:string[], px:number, cx:number, cy:number, w:number, h:number, fits:boolean}>}
 */
export function layoutLabels(items, { walls = [], dots = [], measure = approxWidth, bounds = null, wallPad = 0 } = {}) {
  const placed = [];
  const out = new Map();
  const blocked = [...dots.map((d) => ({ x0: d.cx - d.r, y0: d.cy - d.r, x1: d.cx + d.r, y1: d.cy + d.r }))];
  const allPolys = items.map((x) => (Array.isArray(x?.poly) && x.poly.length >= 3 ? x.poly : null));
  for (const it of items) {
    if (!it.text || !Array.isArray(it.poly) || it.poly.length < 3) continue;
    // near (a wall's word): the spots nearest that wall piece first, and never "beside" the band (that was 2+ squares off)
    const near = Array.isArray(it.near) && it.near.length === 2 ? it.near : null;
    const cands = near ? nearFirst(candidates(it.poly), near) : candidates(it.poly);
    const avoid = shapesToAvoid(it, allPolys);
    const avoidBox = avoid.map((p) => bbox(p));
    const covers = (b) => { const bp = boxPoly(b); let n = 0; for (let k = 0; k < avoid.length; k++) if (boxesMeet(avoidBox[k], b) && polysOverlap(bp, avoid[k])) n++; return n; };
    const others = (it.others ?? []).filter((p) => Array.isArray(p) && p.length >= 3);
    const inBounds = (b) => !bounds || (b.x0 >= bounds.x0 && b.y0 >= bounds.y0 && b.x1 <= bounds.x1 && b.y1 <= bounds.y1);
    const free = (b, strictAvoid) => inBounds(b) && !placed.some((q) => boxesMeet(q, b)) && !blocked.some((q) => boxesMeet(q, b))
      && !walls.some((w) => segHitsBox(w.a, w.b, grow(b, wallPad))) && (!strictAvoid || !covers(b));
    // beside its shape: on the shape's side of every wall (never across a wall from it) and on no other thing. "Its side" is
    // seen from the nearest VISIBLE inner point of the shape: one clear of every wall band and of everything it avoids (fix
    // 2026-12-08, third look at the bank: in perspective the south wall's top hid most of the sidewalk strip and its pole,
    // so from the pole every spot beside the strip lay "across the wall" and the word fell back onto the wall's edge)
    const pole = cands[0];
    let seen = null;
    const visible = () => seen ?? (seen = (() => {
      const v = cands.filter((p) => walls.every((w) => pointSeg(p, w.a, w.b).d > wallPad) && !avoid.some((q, k) => p[0] >= avoidBox[k].x0 && p[0] <= avoidBox[k].x1 && p[1] >= avoidBox[k].y0 && p[1] <= avoidBox[k].y1 && inPoly(p, q)));
      return v.length ? v : [pole];
    })());
    const attached = (cx, cy, b) => {
      if (others.some((p) => polysOverlap(boxPoly(b), p))) return false;
      let from = pole, d0 = Infinity;
      for (const p of visible()) { const d = Math.hypot(p[0] - cx, p[1] - cy); if (d < d0) { d0 = d; from = p; } }
      return !walls.some((w) => segsCross(from, [cx, cy], w.a, w.b));
    };
    let hit = null;
    const sizes = [];
    for (let px = it.px; px > it.minPx * 1.001; px *= SHRINK) sizes.push(px);
    sizes.push(it.minPx);
    const outside = it.inside === false;
    const shapes = (n, px) => { const lines = wrapLines(it.text, n, measure, px); return { lines, w: Math.max(...lines.map((l) => measure(l, px))), h: lines.length * px * LINE_H }; };
    // pass 1: inside the shape, clear of everything. pass 2: a room's name may cover furniture (never a word); an object's
    // word sits just beside its shape. pass 3: an object's word may stick out of its shape
    for (const pass of outside ? (near ? [1, 3] : [1, 2, 3]) : [1, 2]) {
      for (const px of sizes) {
        // beside the shape only at about the smallest size (a word bigger than its thing reads as a heading)
        if (pass === 2 && outside && px > it.minPx * 1.2) continue;
        for (let n = 1; n <= MAX_LINES && !hit; n++) {
          const { lines, w, h } = shapes(n, px);
          if (lines.length < n && n > 1) break;
          const at = pass === 2 && outside ? beside(it.poly, w, h, margin(px)) : cands;
          for (const [cx, cy] of at) {
            const b = boxAt(cx, cy, w, h, px);
            if (!outside || pass === 1 ? !boxInside(b, it.poly) : false) continue;
            if (!free(b, pass === 1 || outside)) continue;
            if (pass === 2 && outside && !attached(cx, cy, b)) continue;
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
      const at = outside ? cands.concat(beside(it.poly, best.w, best.h, margin(px))) : cands;
      // (what it must keep clear of counts too: a word on the furniture or in a building it avoids is worse than one on a line;
      // a wall, with the clearance a placed word keeps, costs the most: a word never sits on a wall)
      const cost = ([cx, cy]) => { const b = boxAt(cx, cy, best.w, best.h, px); return placed.filter((q) => boxesMeet(q, b)).length * 4 + blocked.filter((q) => boxesMeet(q, b)).length + walls.filter((w) => segHitsBox(w.a, w.b, grow(b, wallPad))).length * WALL_COST + covers(b) * 3 + (inBounds(b) ? 0 : 8); };
      let [cx, cy] = at[0], c0 = cost(at[0]);
      for (const p of at) { const c = cost(p); if (c < c0) { c0 = c; [cx, cy] = p; } }
      hit = { lines: best.lines, px, cx, cy, w: best.w, h: best.h, fits: false, box: boxAt(cx, cy, best.w, best.h, px) };
    }
    placed.push(hit.box);
    const { box, ...rest } = hit;
    out.set(it.id, rest);
  }
  return out;
}
