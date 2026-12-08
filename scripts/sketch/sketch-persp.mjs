// 2026-12-08 "Mapa ze szkicu", CENTRAL PERSPECTIVE paint mode (owner: like the "Warehouse interior" scene: a camera above
// the map's centre, so the vertical surfaces lean outward from it and their inner faces show, more the farther they stand
// from the centre). The perspective is given MAINLY BY THE LINES of the schematic, not by the prompt: every wall and object
// is extruded to a height, its FOOTPRINT stays exactly where the sketch puts it (Foundry walls still fit the painted floor)
// and its top is the footprint seen through a pinhole camera above the centre: p' = C + (p - C) * Hc / (Hc - z). The faces
// between footprint and top that look toward the centre are drawn too. Heights come from the kind of thing (walls full
// height, tall furniture tall, low furniture low, ground areas flat) unless a wall / placeholder carries its own `height`
// (grid squares; the sketch agent's set_heights). Pure (dev/test-sketch-persp.mjs); sketch-render.mjs draws with it.
import { shapePoly, inPoly, edgeDist, centroid, polyArea } from "./agent/geometry.mjs";
import { defaultBlock, explicitHeight, explicitElevation, explicitSlope, explicitRamp, normalizeView, wordsRe, viewClass } from "./sketch-layout.mjs";
/** Full wall height (grid squares): the camera is set so the top of a wall this high leans by `strength`. */
export const WALL_HEIGHT = 2;
/** Default heights by wall kind (squares): doors, gates and windows sit in a full-height wall; a gap is open floor. */
export const WALL_HEIGHTS = Object.freeze({ wall: WALL_HEIGHT, secret: WALL_HEIGHT, door: WALL_HEIGHT, gate: WALL_HEIGHT, window: WALL_HEIGHT, low: 0.6, bars: 1.2, gap: 0 });
/** A door leaf's height in its wall's face (squares); a window pane's bottom and top. */
export const DOOR_HEIGHT = 1.4;
export const WINDOW_SPAN = Object.freeze([0.6, 1.5]);
/** Default heights of placeholders (squares): by layer, by word, then by blocking class. */
export const OBJECT_HEIGHTS = Object.freeze({ floor: 0, overhead: 1.8, flat: 0.05, tall: 3, solid: 1.6, low: 0.6, none: 0.4, post: 3, appliance: 0.8 });
/** Words that lie flat on the floor / stand taller than a wall (whole words, plurals accepted; checked before the class). */
export const HEIGHT_WORDS = Object.freeze({
  flat: Object.freeze(["rug", "carpet", "mat", "puddle", "trapdoor", "hatch", "stairs down", "grate", "drain", "pit", "hole", "blood", "stain"]),
  // a crown seen from above: its top is drawn high (leaning out) with no sides (a trunk is not a wall of leaves)
  canopy: Object.freeze(["tree", "palm", "oak", "pine", "willow", "canopy", "parasol", "umbrella"]),
  tall: Object.freeze(["tower", "silo", "mech", "statue", "obelisk", "monolith", "totem", "chimney", "reactor", "spire", "mast", "windmill", "colossus", "giant"])
});
const FLAT_RE = wordsRe(HEIGHT_WORDS.flat), TALL_RE = wordsRe(HEIGHT_WORDS.tall), CANOPY_RE = wordsRe(HEIGHT_WORDS.canopy);
/** Does a placeholder show only its top in perspective (a tree's crown, a parasol, a lamp post's head: sketch-layout viewClass)?
 *  Overhead things never have sides either. */
export const topOnly = (o) => (o?.layer ?? "object") === "overhead" || ((o?.layer ?? "object") === "object" && (CANOPY_RE.test(String(o?.label ?? "")) || viewClass(o?.label) === "post"));


/** Height of a wall (squares): its own, else its kind's. */
export const wallHeight = (w) => explicitHeight(w?.height) ?? WALL_HEIGHTS[w?.kind] ?? WALL_HEIGHT;

/** Height of a placeholder (squares): its own, else by layer, by word (flat / tall), else by blocking class. */
export function objectHeight(o) {
  if (isRamp(o)) return 0;   // a ramp / bridge is ground (terrain below)
  const own = explicitHeight(o?.height);
  if (own !== null) return own;
  const layer = o?.layer ?? "object";
  if (layer === "floor") return OBJECT_HEIGHTS.floor;
  if (layer === "overhead") return OBJECT_HEIGHTS.overhead;
  const label = String(o?.label ?? "");
  if (FLAT_RE.test(label)) return OBJECT_HEIGHTS.flat;
  // a post (a lamp post, a pole) stands tall and shows only its top; an appliance is about waist high (sketch-layout viewClass)
  const vc = viewClass(label, layer);
  if (vc) return OBJECT_HEIGHTS[vc];
  if (TALL_RE.test(label) || CANOPY_RE.test(label)) return OBJECT_HEIGHTS.tall;
  const block = o?.block ?? defaultBlock(label, layer);
  return OBJECT_HEIGHTS[block] ?? OBJECT_HEIGHTS.none;
}

/** The most a full wall leans anywhere in the scene (squares; owner 2026-12-08 on the first motte: a tower by the edge
 *  must not blow up into a box leaving the map). On a big scene the camera rises so a full wall at the farthest point
 *  from the centre leans at most this much (tall things then lean a few squares at most). */
export const LEAN_MAX = 1.5;

/**
 * The perspective camera of a layout (canvas px). @returns {{C:[number,number], Hc:number, sq:number, f:(zSq)=>number,
 * proj:(x,y,zSq)=>[number,number]}}  f = the scale of everything at height z (uniform: a pinhole over a horizontal plane);
 * heights in grid squares; nothing is ever projected above 90 % of the camera's height
 */
export function perspCamera(layout, view = {}) {
  const v = normalizeView({ mode: "perspective", ...view });
  const r = layout.rect, sq = layout.grid.size;
  const C = [r.x + r.w * v.cx, r.y + r.h * v.cy];
  // squares: a wall's top leans by `strength` of its distance, but never more than LEAN_MAX at the farthest point
  const far = Math.max(...[[r.x, r.y], [r.x + r.w, r.y], [r.x, r.y + r.h], [r.x + r.w, r.y + r.h]].map(([x, y]) => Math.hypot(x - C[0], y - C[1]))) / sq;
  const Hc = Math.max((WALL_HEIGHT * (1 + v.strength)) / v.strength, WALL_HEIGHT + (WALL_HEIGHT * far) / LEAN_MAX);
  const f = (z) => Hc / (Hc - Math.min(z, Hc * 0.9));   // below the ground (a ditch): f < 1, toward the centre
  // the plain pinhole (the lean cap, Map Parallax's cameraHeight)
  const pin = (x, y, z) => { const k = f(z); return [C[0] + (x - C[0]) * k, C[1] + (y - C[1]) * k]; };
  // the picture is the scene rectangle (the painted map is cropped to it): a lean is softly limited, per axis, to the room
  // left between a footprint and the scene's edge (fix 2026-12-08, second real test: the walls on the scene border had their
  // tops cut off at the picture's edge). Far from the edge nothing changes; a wall ON the border stands upright.
  const edge = EDGE_KEEP * sq, x0 = r.x, x1 = r.x + r.w, y0 = r.y, y1 = r.y + r.h;
  const fit = (p, c, lo, hi, k) => {
    const lean = (p - c) * (k - 1);
    if (!(lean !== 0)) return p;
    if (p < lo || p > hi) return p;   // a footprint past the edge (a band's end) leans no farther out
    const room = Math.max(0, lean > 0 ? hi - p - edge : p - lo - edge);
    return p + edgeLean(lean, room);
  };
  const proj = (x, y, z) => { const k = f(z); return k <= 1 ? [C[0] + (x - C[0]) * k, C[1] + (y - C[1]) * k] : [fit(x, C[0], x0, x1, k), fit(y, C[1], y0, y1, k)]; };
  return { C, Hc, sq, f, proj, pin, view: v };
}

/** Room kept between a leaning top and the scene's edge (squares). */
export const EDGE_KEEP = 0.15;
/** A lean (signed) softly limited to `room` (>= 0): about the lean while it is small against the room, never more than the room. */
export function edgeLean(lean, room) {
  if (!(room > 0)) return 0;
  const a = Math.abs(lean), q = a / room;
  return Math.sign(lean) * a / Math.pow(1 + q ** 4, 0.25);
}

/** Twice the signed area (y down: > 0 = clockwise on screen). */
const area2 = (p) => { let s = 0; for (let i = 0; i < p.length; i++) { const a = p[i], b = p[(i + 1) % p.length]; s += a[0] * b[1] - b[0] * a[1]; } return s; };

/**
 * The side faces of a prism (footprint `poly`, canvas px, extruded to z squares) that look toward the camera's centre:
 * [{a, b, quad:[a, b, b', a'], dist}] (dist = the edge's middle from the centre, for drawing far ones first). `base` =
 * the ground it stands on (squares): a number, or (x, y) => squares (a wall on a slope follows it); 0 = the footprint.
 */
export function prismFaces(poly, z, cam, base = 0) {
  const at = typeof base === "function" ? base : () => base;
  const lift = (p) => { const g = at(p[0], p[1]); return g ? cam.proj(p[0], p[1], g) : p; };
  const top = (p) => cam.proj(p[0], p[1], at(p[0], p[1]) + z);
  if (!(z > 0) || !Array.isArray(poly) || poly.length < 2) return [];
  const sgn = poly.length > 2 && area2(poly) < 0 ? -1 : 1;
  const out = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    if (poly.length === 2 && i === 1) break;
    const dx = b[0] - a[0], dy = b[1] - a[1];
    if (Math.hypot(dx, dy) < 1e-6) continue;
    const n = [dy * sgn, -dx * sgn], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    // a face is seen when its outward side looks toward the point under the camera
    if (poly.length > 2 && n[0] * (cam.C[0] - m[0]) + n[1] * (cam.C[1] - m[1]) <= 0) continue;
    out.push({ i, a, b, quad: [lift(a), lift(b), top(b), top(a)], dist: Math.hypot(m[0] - cam.C[0], m[1] - cam.C[1]) });
  }
  return out;
}

/**
 * Footprint of a wall band (canvas px): the segment widened by `t` (its thickness) and lengthened by ext[0] / ext[1] at its
 * a / b end (default t/2: a free wall end is as round as its band). Corners: [a+n, b+n, b-n, a-n]; edges 0 and 2 are the
 * long sides, edge 1 the b end, edge 3 the a end.
 */
export function wallBand(w, t, ext = [t / 2, t / 2]) {
  const [ax, ay] = w.a, [bx, by] = w.b, L = Math.hypot(bx - ax, by - ay) || 1, u = [(bx - ax) / L, (by - ay) / L], n = [-u[1] * t / 2, u[0] * t / 2];
  const A = [ax - u[0] * ext[0], ay - u[1] * ext[0]], B = [bx + u[0] * ext[1], by + u[1] * ext[1]];
  return [[A[0] + n[0], A[1] + n[1]], [B[0] + n[0], B[1] + n[1]], [B[0] - n[0], B[1] - n[1]], [A[0] - n[0], A[1] - n[1]]];
}

/**
 * Steps where walls of different heights meet (owner 2026-12-08, the motte's Great Hall: a west wall raised by hand to 3.5
 * squares and its 2-square neighbours just passed each other's tops with no visible step). A wall that ENDS at a taller
 * wall (a shared end: at a corner or end to end; or on the middle of the taller one) stops at the taller one's side instead
 * of running into it, so the taller one's face rises above the lower one's top and the lower one's top ends against it.
 * End to end, the taller one ends flush at the shared point (no lengthening into the lower one). The tops are compared above
 * the ground at the join, so a wall on raised / sunken ground (a motte, a ramp, a ditch's rim) is the same case.
 * @param {{a:number[], b:number[], z:number, t:number, ext?:number[]}[]} walls  canvas px; z = its top's height (squares),
 *   t = its band's thickness, ext = its band's own lengthening at its a / b end (default t/2: a free end)
 * @returns {{ext:number[][], steps:{low:number, end:0|1, tall:number, at:number, s:number, p:number[], u:number[],
 *   edge:number[][], tallBand:number[][]}[]}}  ext = every band's lengthening after the joins (a lower end at a taller
 *   wall: -s, shortened to its side); steps: the lower wall's end `end` meets wall `tall` at its param `at` (0..1) along
 *   the taller band's edge `edge` (the side it abuts), s = how far its end moved back along u (its direction from p)
 */
export function wallSteps(walls) {
  const ext = walls.map((w) => (w.ext ? [...w.ext] : [w.t / 2, w.t / 2]));
  const len = (w) => Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) || 1;
  const dirFrom = (w, e) => { const [p, q] = e ? [w.b, w.a] : [w.a, w.b], L = len(w); return [(q[0] - p[0]) / L, (q[1] - p[1]) / L]; };
  const tol = (w, v) => Math.max(1, 0.25 * Math.min(w.t, v.t));
  // the taller walls an end touches: a shared end, or the middle of another wall's line
  const touching = (i, e) => {
    const w = walls[i], p = e ? w.b : w.a, out = [];
    walls.forEach((v, j) => {
      if (j === i || !(v.z > w.z + 1e-3)) return;
      const tl = tol(w, v);
      for (const f of [0, 1]) { const q = f ? v.b : v.a; if (Math.hypot(q[0] - p[0], q[1] - p[1]) <= tl) { out.push({ j, f, at: f }); return; } }
      const L = len(v), t = ((p[0] - v.a[0]) * (v.b[0] - v.a[0]) + (p[1] - v.a[1]) * (v.b[1] - v.a[1])) / (L * L);
      const q = [v.a[0] + (v.b[0] - v.a[0]) * t, v.a[1] + (v.b[1] - v.a[1]) * t];
      if (t * L > tl && (1 - t) * L > tl && Math.hypot(q[0] - p[0], q[1] - p[1]) <= tl) out.push({ j, f: null, at: t });
    });
    return out.sort((x, y) => walls[y.j].z - walls[x.j].z);
  };
  const ends = walls.flatMap((w, i) => [0, 1].map((e) => ({ i, e, tall: touching(i, e)[0] ?? null }))).filter((x) => x.tall);
  // end to end: the taller one ends at the shared point (its own lengthening would run over the lower one's top)
  for (const { i, e, tall } of ends) if (tall.f !== null) {
    const u = dirFrom(walls[i], e), v = dirFrom(walls[tall.j], tall.f);
    if (u[0] * v[0] + u[1] * v[1] < -0.97) ext[tall.j][tall.f] = 0;
  }
  const steps = [];
  for (const { i, e, tall } of ends) {
    const w = walls[i], v = walls[tall.j], p = e ? w.b : w.a, u = dirFrom(w, e);
    const band = wallBand(v, v.t, ext[tall.j]);
    // where the lower one's centre line leaves the taller band: that side is the one it abuts
    let s = -Infinity, edge = null;
    for (let k = 0; k < 4; k++) {
      const c = band[k], d = band[(k + 1) % 4], ex = d[0] - c[0], ey = d[1] - c[1], den = u[0] * ey - u[1] * ex;
      if (Math.abs(den) < 1e-9) continue;
      const qx = c[0] - p[0], qy = c[1] - p[1], tr = (qx * ey - qy * ex) / den, ts = (qx * u[1] - qy * u[0]) / den;
      if (ts < -1e-6 || ts > 1 + 1e-6 || tr < -tol(w, v)) continue;
      if (tr > s) { s = tr; edge = [c, d]; }
    }
    if (!edge) continue;
    s = Math.max(0, Math.min(s, len(w) / 2));
    ext[i][e] = s > 0 ? -s : 0;
    steps.push({ low: i, end: e, tall: tall.j, at: tall.at, s, p, u, edge, tallBand: band });
  }
  return { ext, steps };
}

/** Is the lower wall of a step drawn after (in front of) the taller one? Yes when the point under the camera is on the
 *  lower one's side of the taller one's side it abuts (that side is then seen, and the lower wall stands before it). */
export function stepInFront(step, C) {
  const [c, d] = step.edge, side = (q) => (d[0] - c[0]) * (q[1] - c[1]) - (d[1] - c[1]) * (q[0] - c[0]);
  const k = step.s + 1, lowPt = [step.p[0] + step.u[0] * k, step.p[1] + step.u[1] * k];
  return Math.sign(side(C)) === Math.sign(side(lowPt));
}

// ---------- terrain (owner 2026-12-08: a motte-and-bailey castle: a tower on a mound, a ditch, a ramp up) ----------
// A ground area (layer "floor") with an elevation raises (or sinks) the ground: its outline is the foot of its bank, the bank
// runs `slope` squares inward to its top (the outline inset), and the top is level at `elevation` squares (absolute: 0 = the
// plain ground; an area inside another rises from the outer one's level at its foot). A ramp / bridge (by its words or its
// own `ramp` switch, floor or object layer) is a straight surface from the ground at one end to the ground at the other
// (a ramp up the mound, a bridge level over a ditch). Everything standing on the ground stands on that: walls follow it
// piece by piece, a thing stands at the ground under its centre, lights on what they stand on.
/** Default elevations of ground areas by word (squares; checked in this order: sunken words first, "sunken courtyard"). */
export const TERRAIN_WORDS = Object.freeze([
  ["sunken", -0.6], ["ditch", -1], ["moat", -1], ["trench", -1], ["pit", -1.5], ["crater", -1], ["quarry", -2], ["ravine", -2], ["gully", -1],
  ["motte", 2.5], ["mound", 2], ["hill", 2], ["hillock", 1], ["knoll", 1], ["plateau", 2], ["rampart", 1], ["embankment", 1], ["earthwork", 1],
  ["terrace", 1], ["platform", 0.5], ["dais", 0.3], ["stage", 0.4], ["podium", 0.4]
].map(([w, e]) => Object.freeze([w, e])));
/** Words that make a placeholder a ramp / bridge between levels (floor or object layer). */
export const RAMP_WORDS = Object.freeze(["ramp", "bridge", "drawbridge", "causeway", "gangway", "stairs", "stair", "stairway", "steps", "slipway"]);
const TERRAIN_RES = TERRAIN_WORDS.map(([w, e]) => [wordsRe([w]), e]);
const RAMP_RE = wordsRe(RAMP_WORDS);
/** A bank's default width (squares): three quarters of its rise, at least half a square, at most 2.5. */
export const slopeFor = (e) => Math.min(2.5, Math.max(0.5, Math.abs(e) * 0.75));
const layerOf = (o) => o?.layer ?? "object";
/** Is a placeholder a ramp / bridge (its own switch, else its words; floor or object layer)? */
export const isRamp = (o) => { const own = explicitRamp(o?.ramp); if (own !== null) return own; return layerOf(o) !== "overhead" && RAMP_RE.test(String(o?.label ?? "")); };
/** A ground area's elevation (squares, signed): its own, else its words, else 0 (no terrain). Floor areas only, never ramps. */
export function elevationOf(o) {
  if (layerOf(o) !== "floor" || isRamp(o)) return 0;
  const own = explicitElevation(o?.elevation);
  if (own !== null) return own;
  const label = String(o?.label ?? "");
  for (const [re, e] of TERRAIN_RES) if (re.test(label)) return e;
  return 0;
}

/**
 * The terrain of a layout (canvas px in, squares out): {areas:[{o, foot, top, e, slope}], ramps:[{o, foot, a, b, za, zb}],
 * has, base(x, y) (the ground without ramps), ground(x, y) (with ramps), baseOf(o) (the ground a thing stands on)}.
 * Areas blend from the outside in (biggest first): at its foot an area is at the level around it, on its top at its own.
 */
export function terrainModel(layout) {
  const sq = layout?.grid?.size || 100;
  const objects = layout?.objects ?? [];
  const areas = objects.filter((o) => elevationOf(o) !== 0).map((o) => {
    const e = elevationOf(o), foot = shapePoly(o);
    const slope = Math.min(explicitSlope(o.slope) ?? slopeFor(e), 0.45 * Math.min(o.w, o.h) / sq);
    return { o, foot, top: shapePoly(o, slope * sq), e, slope, size: polyArea(foot) };
  }).sort((a, b) => b.size - a.size);
  areas.forEach((t, k) => { t.index = k; });
  const base = (x, y, upto = areas.length) => {
    let g = 0;
    for (let k = 0; k < upto; k++) {
      const t = areas[k];
      if (!inPoly([x, y], t.foot)) continue;
      if (inPoly([x, y], t.top)) { g = t.e; continue; }
      const d0 = edgeDist([x, y], t.foot), d1 = edgeDist([x, y], t.top);
      g += (t.e - g) * (d0 / ((d0 + d1) || 1));
    }
    return g;
  };
  const ramps = objects.filter(isRamp).map((o) => {
    const foot = shapePoly(o), c = [o.x + o.w / 2, o.y + o.h / 2], r = (Number(o.rotation) || 0) * Math.PI / 180;
    const along = o.w >= o.h, half = (along ? o.w : o.h) / 2;
    const u = along ? [Math.cos(r), Math.sin(r)] : [-Math.sin(r), Math.cos(r)];
    const a = [c[0] - u[0] * half, c[1] - u[1] * half], b = [c[0] + u[0] * half, c[1] + u[1] * half];
    return { o, foot, a, b, u, len: 2 * half || 1, za: base(...a), zb: base(...b), size: polyArea(foot) };
  }).sort((p, q) => q.size - p.size);
  const rampAt = (x, y) => {
    let z = null;
    for (const r of ramps) if (inPoly([x, y], r.foot)) z = rampZ(r, x, y);
    return z;
  };
  const ground = (x, y) => rampAt(x, y) ?? base(x, y);
  const baseOf = (o) => { const c = centroid(shapePoly(o)); return ground(c[0], c[1]); };
  const has = areas.length > 0 || ramps.some((r) => Math.abs(r.za - r.zb) > 0.05 || Math.abs(r.za) > 0.05);
  // the ground around an area (what its bank rises from): the bigger areas only
  const under = (t, x, y) => base(x, y, t.index);
  return { areas, ramps, has, base, ground, baseOf, rampAt, under };
}

/** A ramp's surface height (squares) over a point: straight from its a end to its b end. */
export const rampZ = (r, x, y) => r.za + (r.zb - r.za) * Math.max(0, Math.min(1, ((x - r.a[0]) * r.u[0] + (y - r.a[1]) * r.u[1]) / r.len));

/** Height (squares) of the top a point stands on: the ground, or the highest furniture holding it (a lamp on a table). */
export function standHeight(layout, x, y, tm = terrainModel(layout)) {
  let z = tm.ground(x, y);
  for (const o of layout.objects ?? []) if (layerOf(o) === "object" && !isRamp(o) && inPoly([x, y], shapePoly(o))) z = Math.max(z, tm.baseOf(o) + objectHeight(o));
  return z;
}
