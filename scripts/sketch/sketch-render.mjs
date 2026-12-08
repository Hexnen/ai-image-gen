// 2026-12-08 "Mapa ze szkicu": the schematic picture the model paints over, and the prompt that explains it (pure:
// dev/test-sketch.mjs). v3 (owner, after the first real paints: orange plank doors, flat blue window strips, flat black
// line walls, objects in front view): the schematic is drawn like an architect's plan in NEUTRAL GREYS, so no marker
// colour can leak into the painting: walls are outlined bands (dark faces, light grey core, ~a fifth of a square thick),
// a door is a grey slab between two jambs in a cut of the wall band, a window two thin glass lines in such a cut, low
// walls a thin double line, objects grey shapes with a thin blue outline and a word, ground areas pale beige with a dashed
// green outline, light sources yellow dots, a magenta grid as a ruler, plain grey padding around the scene. The painter
// never sees secret doors (plain wall). The prompt's legend names exactly these marks: change one, change the other.
// schematicOps() turns a layout (sketch-layout.mjs) into a list of drawing operations in schematic px; paintOps() runs
// them on any 2D context (OffscreenCanvas in the browser; a recording stub in the tests), so the geometry is testable.
import { toImage, planFrame } from "./sketch-frame.mjs";
import { GRID_SQUARE, pxToSquares, canonicalLayout, viewClass, seeThrough } from "./sketch-layout.mjs";
import { bbox, shapePoly, stackDepths, ellipsePoints, polyInside, openingRuns, centroid, inPoly, pointSeg, segsCross, edgeDist } from "./agent/geometry.mjs";
import { layoutLabels, LINE_H } from "./sketch-labels.mjs";
import { perspCamera, topOnly, prismFaces, wallBand, wallSteps, stepInFront, wallHeight, objectHeight, standHeight, terrainModel, rampZ, DOOR_HEIGHT, WINDOW_SPAN } from "./sketch-persp.mjs";

export const SKETCH_TYPE_KEY = "moinens-ai-gen.sketch-map";

export const COLORS = Object.freeze({
  pad: "#9a9a9a",       // outside the scene (padding up to the model's proportions)
  floor: "#ffffff",
  wall: "#000000",      // a wall band's faces (and the drift reference's wall lines)
  refTop: "#6a6a6a",    // the drift reference's wall tops (perspective paints)
  wallCore: "#bdbdbd",  // a wall band's light grey core (the wall's body: the painter gives it a material)
  door: "#e2e2e2",      // a door / gate leaf: a light slab, outlined and hatched across (never mistaken for more wall) in a cut of the wall band (a seam splits the leaves)
  seam: "#1c1c1c",      // seams, jambs and the outline of a door slab
  window: "#1c1c1c",    // a window: three thin lines in a cut of the wall band (no colour that could leak)
  secret: "#a020f0",    // purple dashes over a wall (the agent's view only: the painter sees plain wall)
  low: "#4a4a4a",       // a low wall / fence: a thin double line (dark faces, light core)
  bars: "#2f2f2f",      // thin dark line with cross ticks
  grid: "#ff00ff",
  objFill: "#ececec",   // grey object shapes (a blue fill came back as blue beds, mechs and barrels)
  objStroke: "#1f4fd8",
  objText: "#0b2a8a",
  areaFill: "#f3efe4",  // ground areas / floor coverings (road, plaza, garden, water, rug): pale beige, never grass-green
  areaStroke: "#5f8f3f",
  areaText: "#24451a",
  overhead: "#0f766e",  // things overhead: dashed teal outline over a light grey hatch (no fill)
  overheadHatch: "#a8a8a8", // the hatch of a thing overhead (v5: a plate, not a lone dashed line that was painted as a fence)
  mark: "#3c3c3c",      // marks drawn on a thing (v5): a post's ring and dot, an appliance's control strip and its units
  roomText: "#6e6e6e",  // room names: grey words with no outline
  wallText: "#2e2e2e",  // a wall run's own word (palisade, curtain wall, hedge): dark italic beside the run
  light: "#ffd400",
  lightRing: "#f0a000",
  gap: "#9a9a9a"        // open passages: the agent's view only (the painter sees open floor)
});

/**
 * Automatic shades of stacked shapes (owner 2026-12-08: a plaza -> a well on it -> a bucket; a rug -> a table -> items):
 * each stacking level (geometry.mjs stackDepths) is one step deeper in its family, so a shape on another one reads apart
 * from it and its word stays legible (dark words with a white halo on every shade). Index = level, the last one repeats.
 */
export const STACK_SHADES = Object.freeze({
  object: Object.freeze(["#ececec", "#d6d6d6", "#c0c0c0", "#ababab"]),
  floor: Object.freeze(["#f3efe4", "#e6e0cf", "#d8d0ba", "#cac0a6"])
});
export const shadeOf = (layer, depth) => { const s = STACK_SHADES[layer === "floor" ? "floor" : "object"]; return s[Math.min(s.length - 1, Math.max(0, depth | 0))]; };

/** Perspective faces (the sides of walls and things that look toward the centre): mid greys, darker than the tops. */
export const FACE_COLORS = Object.freeze({ wall: "#8e8e8e", low: "#9c9c9c", object: "#c2c2c2", pane: "#d9d9d9" });
/** Wall kinds drawn as an opening in a cut of the band (kept whole in perspective). */
const OPENING_DRAWN = Object.freeze(["door", "gate", "window"]);
/** Terrain (sketch-persp.mjs terrainModel), neutral greys only (no marker colour the painter could copy): a RAISED bank
 *  is pale with short dark hachures from its top edge down (the map maker's sign of a slope); a SUNKEN area is a dark
 *  channel: a darker bank with hachures from the rim down and a dark cool-grey bottom. A ramp / bridge gets planks across
 *  it and an arrow up it. */
export const TERRAIN_COLORS = Object.freeze({ slope: "#e4e4e4", hachure: "#5e5e5e", sunkSlope: "#a9a9a9", sunkHachure: "#3a3a3a", sunkBottom: "#8f969c", rampSide: "#9a9a9a", plank: "#6a6a6a" });
/** Hachures every this share of a square along a bank; ramp planks every this share along a ramp. */
const HACHURE_STEP = 0.35, PLANK_STEP = 0.5;
/**
 * Wall runs (owner 2026-12-08 "palisada nie jest opisana"): walls of one kind (gaps never) joined end to end that carry the
 * SAME word -> [{kind, label, walls, length}] ("" = no word). A word stays on the pieces it was given to (fix 2026-12-09,
 * real edit test: "armored hull" on a ship's outer walls spread through every T-junction onto the inner partitions and was
 * printed in the galley): an unnamed piece takes a word only from a piece it CONTINUES STRAIGHT, joined at a point where no
 * other wall meets (so the GM may name one piece of a straight run by hand); never round a corner or across a junction.
 * `seeThrough`: the run is a see-through fence (sketch-layout seeThrough on the run's kind and word): the ONE decision both
 * for how its pieces are drawn (seeThroughWalls) and for the mark the description names (wallWordsText).
 */
export function wallRuns(walls = []) {
  const list = walls.filter((w) => w.kind !== "gap");
  const key = (p) => `${Math.round(p[0])},${Math.round(p[1])}`;
  const at = new Map();   // end point -> pieces meeting there (any kind)
  list.forEach((w, i) => { for (const p of [w.a, w.b]) { const k = key(p); (at.get(k) ?? at.set(k, []).get(k)).push(i); } });
  const dir = (w) => { const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) || 1; return [(w.b[0] - w.a[0]) / L, (w.b[1] - w.a[1]) / L]; };
  const straight = (i, j) => { const u = dir(list[i]), v = dir(list[j]); return Math.abs(u[0] * v[1] - u[1] * v[0]) < 0.02; };
  const label = list.map((w) => w.label || "");
  // straight continuations: breadth first from the named pieces, through two-piece joints of one kind on one line
  const queue = list.map((_, i) => i).filter((i) => label[i]);
  while (queue.length) {
    const i = queue.shift();
    for (const p of [list[i].a, list[i].b]) {
      const here = at.get(key(p));
      if (here.length !== 2) continue;
      const j = here[0] === i ? here[1] : here[0];
      if (j === i || label[j] || list[j].kind !== list[i].kind || !straight(i, j)) continue;
      label[j] = label[i];
      queue.push(j);
    }
  }
  const parent = list.map((_, i) => i), find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const byEnd = new Map();
  list.forEach((w, i) => { for (const p of [w.a, w.b]) { const k = `${w.kind}|${label[i]}|${key(p)}`; if (byEnd.has(k)) parent[find(i)] = find(byEnd.get(k)); else byEnd.set(k, i); } });
  const groups = new Map();
  list.forEach((w, i) => { const r = find(i); (groups.get(r) ?? groups.set(r, []).get(r)).push(i); });
  return [...groups.values()].map((ix) => {
    const ws = ix.map((i) => list[i]);
    const run = { kind: ws[0].kind, label: label[ix[0]], walls: ws, length: ws.reduce((s, w) => s + Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]), 0) };
    return Object.assign(run, { seeThrough: seeThrough(run) });
  });
}
/**
 * The wall pieces drawn as a see-through fence (a thin line with posts; in perspective posts only, no solid face): every
 * piece of a see-through run (wallRuns), so a piece that takes its word by continuing a named one straight on is drawn as
 * the fence the description calls it (fix 2026-12-09: it was the double line of a low wall). A Set of `walls`' own objects.
 */
export function seeThroughWalls(walls = []) {
  return new Set(wallRuns(walls).filter((r) => r.seeThrough).flatMap((r) => r.walls));
}
/** "+2" / "-1" after a raised / sunken area's word (squares; the unicode minus). */
export const elevationText = (e) => (e ? ` ${e > 0 ? "+" : "\u2212"}${Math.round(Math.abs(e) * 10) / 10}` : "");
const levelText = (z) => (Math.abs(z) < 0.05 ? "0" : elevationText(z).trim());
/** " +2.5 → 0" after a climbing ramp's word (its two ends' levels). */
export const rampText = (r) => (Math.abs(r.zb - r.za) >= 0.25 ? ` ${levelText(r.za)} \u2192 ${levelText(r.zb)}` : "");
/** Perspective view feedback (schematicOps `hidden`): a thing at least this share hidden, a room or ground area this share
 *  and at least HIDDEN_AREA_MIN squares of it. */
export const HIDDEN_THING = 0.5, HIDDEN_AREA = 0.35, HIDDEN_AREA_MIN = 4;
/** Things lower than this (squares) get no faces in perspective (a rug, a puddle). */
export const FACE_MIN = 0.1;

/** Sizes as a share of one grid square in the schematic (with a floor in px so a dense map stays legible). */
export const SIZES = Object.freeze({
  // v3: a wall is a band about a fifth of a square thick (a real wall's thickness on a battle map), its faces wallEdge
  // thick; doors and windows sit in a cut of that band (the same thickness: "flush in the wall")
  wall: [0.2, 6], wallEdge: [0.035, 1.5], refWall: [0.07, 3], low: [0.08, 3], bars: [0.03, 2], grid: [0.012, 1], objStroke: [0.03, 2],
  light: [0.11, 4], label: [0.32, 10]
});
const size = (S, [frac, min]) => Math.max(min, S * frac);

/** Default options: the grid lines and the light dots on (the agent's own view reads squares off the grid lines). */
export const RENDER_DEFAULTS = Object.freeze({ grid: true, lights: true, labels: true, objects: true, rooms: true, gaps: false, secrets: false });
/**
 * The grid of the schematic the PAINTER gets (fix 2026-12-09, alleys test of the art styles: the Ink painting kept faint lines
 * one square apart on the roofs): only short ruler ticks along the scene's edges, never lines across the plan, so no grid can
 * be copied into a floor, roof or paving. The agent's view keeps the full grid lines (grid: true).
 */
export const PAINT_GRID = "ruler";
/** A ruler tick's length, as a share of one grid square. */
export const RULER_TICK = 0.3;
/**
 * v5 marks (fix 2026-12-09, second alleys paint run): a thing overhead is a plate hatched every OVERHEAD_HATCH squares; a ground
 * area's edge is a row of dots AREA_DOT squares apart (its dashes were painted as fences along the frontage and across an alley
 * mouth); a see-through fence's posts stand FENCE_POST squares apart.
 */
export const OVERHEAD_HATCH = 0.22, AREA_DOT = 0.16, FENCE_POST = 0.5;
/** An object's word never shrinks below this share of the label size nor below OBJECT_MIN_PX schematic px (a smaller word
 *  goes beside its thing instead: a word the painter cannot read is worse than one beside its shape). */
export const OBJECT_MIN_LABEL = 0.7;
export const OBJECT_MIN_PX = 13;

const segLen = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
/** Seams across a door bar: one in the middle of a double door (longer than 1.5 squares), one between every leaf of a gate (leaves ~2 squares). */
export function doorSeams(a, b, square, kind = "door") {
  const L = segLen(a, b) / square;
  const leaves = kind === "gate" ? Math.max(2, Math.round(L / 2)) : L > 1.5 ? 2 : 1;
  const out = [];
  for (let i = 1; i < leaves; i++) { const t = i / leaves; out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
  return out;
}

/**
 * The ground under a wall piece `pc` ({a, b}, canvas px) as (x, y) => squares: the ground under the nearest point of its
 * CENTRE LINE (fix 2026-12-08, second real test: a gatehouse wall on a ditch's rim had its two faces on different ground,
 * kinked); both sides of the band at a point along it share that point's ground. `G` = the scene's ground (x, y) => squares.
 */
export function lineGround(pc, G) {
  const L2 = (pc.b[0] - pc.a[0]) ** 2 + (pc.b[1] - pc.a[1]) ** 2 || 1;
  return (x, y) => { const t = Math.max(0, Math.min(1, ((x - pc.a[0]) * (pc.b[0] - pc.a[0]) + (y - pc.a[1]) * (pc.b[1] - pc.a[1])) / L2)); return G(pc.a[0] + (pc.b[0] - pc.a[0]) * t, pc.a[1] + (pc.b[1] - pc.a[1]) * t); };
}

/** The room's outline in canvas px (rect, ellipse ring, polygon). */
const roomPoly = (r) => (r.shape === "polygon" && r.points?.length >= 3 ? r.points : r.shape === "ellipse" ? ellipsePoints({ x: r.x, y: r.y, w: r.w, h: r.h, step: Math.max(r.w, r.h) / 24 }) : [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]]);

/**
 * The drawing operations of a schematic.
 * @param {object} layout  readLayout()
 * @param {object} frame   planFrame()
 * @param {{grid?:boolean, lights?:boolean, labels?:boolean, objects?:boolean, rooms?:boolean, wallsOnly?:boolean,
 *   minLabelPx?:number, labelScale?:number, measure?:(text:string, px:number)=>number}} [opts]
 *   rooms: room names (grey words, no outline) inside their room, at its visual centre clear of the furniture
 *   wallsOnly: walls (all kinds, black) on white, nothing else (the drift measurement's reference; in perspective also
 *   the walls' tops in COLORS.refTop)
 *   gaps / secrets: open passages (dotted grey) and secret doors (purple dashes): the agent's view; the painter sees open
 *   floor and plain wall
 *   minLabelPx / labelScale: bigger words (the agent's own view: readable at 1,024 px); measure: the real font's width
 *   perspective: the paint view {mode: "flat" | "perspective", strength, cx, cy} (default: layout.view); in perspective
 *   every wall and thing is extruded to its height (sketch-persp.mjs): footprints where the sketch has them, tops leaning
 *   out from the centre, the faces toward the centre drawn (ops "poly" with face: true)
 * @returns {{ops:object[], square:number, sizes:object, labels:Map, hidden:object[]}}  square = one grid square in schematic px;
 *   hidden (perspective): [{type: "object" | "room", id, label, share, by}] things at least half and rooms at least a third
 *   hidden in the picture (under taller things' tops and sides, or wall sides), `by` = what hides most of it

 */
export function schematicOps(layout, frame, opts = {}) {
  // one order from the content, never the scene's document order (a Restore re-creates documents in another order)
  layout = canonicalLayout(layout);
  const o = { ...RENDER_DEFAULTS, ...opts };
  const S = layout.grid.size * frame.k;
  const sz = Object.fromEntries(Object.entries(SIZES).map(([k, v]) => [k, size(S, v)]));
  const P = (x, y) => toImage(frame, x, y);
  const ops = [];
  const fence = seeThroughWalls(layout.walls);   // (whole runs: a piece continuing a named fence is that fence)
  // central perspective (sketch-persp.mjs): o.perspective {mode, strength, cx, cy}, else the scene's own view (layout.view,
  // VIEW_FLAG); never for the drift reference (that one is the footprints)
  const view = o.perspective === undefined ? layout.view : o.perspective;
  const cam = !o.wallsOnly && view?.mode === "perspective" ? perspCamera(layout, view) : null;
  ops.push({ op: "rect", x: 0, y: 0, w: frame.outW, h: frame.outH, fill: o.wallsOnly ? COLORS.floor : COLORS.pad });
  ops.push({ op: "rect", x: frame.ox, y: frame.oy, w: frame.cw, h: frame.ch, fill: COLORS.floor });
  if (o.wallsOnly) {
    // perspective: the walls' tops too, lighter (the footprints lead the drift measurement; the painted tops lean as drawn)
    const rc = view?.mode === "perspective" ? perspCamera(layout, view) : null;
    // on raised / sunken ground a wall's foot is where the ground lifts it (terrain, sketch-persp.mjs)
    const rt = rc ? terrainModel(layout) : null, g = rt?.has ? (p) => rt.ground(p[0], p[1]) : () => 0;
    const foot = (p) => { const z = g(p); return z ? P(...rc.proj(p[0], p[1], z)) : P(...p); };
    if (rc) for (const w of layout.walls) {
      const z = wallHeight(w);
      if (w.kind !== "gap" && z > 0) ops.push({ op: "line", a: P(...rc.proj(...w.a, g(w.a) + z)), b: P(...rc.proj(...w.b, g(w.b) + z)), width: sz.refWall * rc.f(z), color: COLORS.refTop, cap: "round", top: true });
    }
    // an open passage is painted as open floor: not in the drift reference either
    for (const w of layout.walls) if (w.kind !== "gap") ops.push({ op: "line", a: foot(w.a), b: foot(w.b), width: w.kind === "low" || w.kind === "bars" ? sz.refWall / 2 : sz.refWall, color: COLORS.wall, cap: "round" });
    return { ops, square: S, sizes: sz, labels: new Map(), hidden: [] };
  }
  // the content is clipped to the scene rectangle (a wall drawn past the scene edge must not paint the padding)
  ops.push({ op: "clip", x: frame.ox, y: frame.oy, w: frame.cw, h: frame.ch });
  // the grid (drawn over the ground areas and room floors): lines across the plan (the agent's view), or the painter's ruler
  // (PAINT_GRID: short ticks along the scene's edges only)
  const gridOps = () => {
    if (!(o.grid && layout.grid.type === GRID_SQUARE && S >= 4)) return;
    const x0 = frame.ox, y0 = frame.oy, x1 = frame.ox + frame.cw, y1 = frame.oy + frame.ch;
    if (o.grid === PAINT_GRID) {
      const t = S * RULER_TICK, w = Math.max(1, sz.grid * 1.5);
      for (let i = 0; i * S <= frame.cw + 0.5; i++) for (const [y, d] of [[y0, t], [y1, -t]]) ops.push({ op: "line", a: [x0 + i * S, y], b: [x0 + i * S, y + d], width: w, color: COLORS.grid, alpha: 0.8, grid: true, ruler: true });
      for (let j = 0; j * S <= frame.ch + 0.5; j++) for (const [x, d] of [[x0, t], [x1, -t]]) ops.push({ op: "line", a: [x, y0 + j * S], b: [x + d, y0 + j * S], width: w, color: COLORS.grid, alpha: 0.8, grid: true, ruler: true });
      return;
    }
    for (let i = 0; i * S <= frame.cw + 0.5; i++) ops.push({ op: "line", a: [x0 + i * S, y0], b: [x0 + i * S, y1], width: sz.grid, color: COLORS.grid, alpha: 0.55, grid: true });
    for (let j = 0; j * S <= frame.ch + 0.5; j++) ops.push({ op: "line", a: [x0, y0 + j * S], b: [x1, y0 + j * S], width: sz.grid, color: COLORS.grid, alpha: 0.55, grid: true });
  };
  // shapes: ground areas first, then furniture by stacking level (a shape standing on another is drawn after it, a shade deeper)
  const objects = o.objects ? layout.objects : [];
  const polys = objects.map((ob) => shapePoly(ob).map(([x, y]) => P(x, y)));
  const depths = stackDepths(objects.map((ob, i) => ({ poly: polys[i], layer: ob.layer })));
  const rank = (ob) => (ob.layer === "floor" ? 0 : ob.layer === "overhead" ? 2 : 1);
  // terrain (sketch-persp.mjs): raised / sunken ground areas and ramps; G = the ground under a point (squares; flat: 0)
  const tm = terrainModel({ ...layout, objects });
  const terr = new Map(tm.areas.map((t) => [t.o, t])), rampOf = new Map(tm.ramps.map((r) => [r.o, r]));
  const G = cam && tm.has ? (x, y) => tm.ground(x, y) : () => 0;
  // perspective: each thing's height (squares), the ground it stands on and its top (schematic px); flat: the footprint
  // is the top. A ground area lies on the ground point by point, a raised / sunken one's top is level at its elevation,
  // a ramp's surface runs from end to end.
  const zs = objects.map((ob) => (cam ? objectHeight(ob) : 0));
  const bases = objects.map((ob) => (cam && tm.has && rank(ob) !== 0 && !rampOf.has(ob) ? tm.baseOf(ob) : 0));
  const zOf = (ob, i) => (x, y) => (rampOf.has(ob) ? rampZ(rampOf.get(ob), x, y) : rank(ob) === 0 ? G(x, y) : bases[i] + zs[i]);
  const tops = cam ? objects.map((ob, i) => {
    const t = terr.get(ob);
    if (t) return t.top.map(([x, y]) => P(...cam.proj(x, y, t.e)));
    const z = zOf(ob, i);
    return shapePoly(ob).map(([x, y]) => P(...cam.proj(x, y, z(x, y))));
  }) : polys;
  const centreOf = (i) => [objects[i].x + objects[i].w / 2, objects[i].y + objects[i].h / 2];
  // v5 (fix 2026-12-09, second alleys paint run): what a thing seen only from above shows on its top (sketch-layout viewClass):
  // a POST (a lamp post, a pole) a ring with a dot in its middle (the architect's post / light, its round top); an APPLIANCE
  // its control strip along its back edge (the side nearest a wall) and, in a long row, the lines between the machines
  const thingMarks = (ob, i) => {
    const vc = viewClass(ob.label, ob.layer);
    if (!vc) return;
    const z = zOf(ob, i), at = (x, y) => (cam ? P(...cam.proj(x, y, z(x, y))) : P(x, y)), w = Math.max(1, sz.objStroke * 0.8);
    if (vc === "post") {
      const [x, y] = at(...centreOf(i)), r = Math.max(3, Math.min(S * 0.3, Math.min(ob.w, ob.h) * frame.k * 0.42));
      ops.push({ op: "circle", cx: x, cy: y, r, fill: shadeOf(ob.layer, depths[i]), stroke: COLORS.mark, width: w, mark: "post" });
      ops.push({ op: "circle", cx: x, cy: y, r: Math.max(1.5, r * 0.35), fill: COLORS.mark, mark: "post" });
      return;
    }
    const q = shapePoly(ob);
    if (ob.shape === "ellipse" || q.length !== 4) return;
    // the back: the side whose middle lies nearest a wall (none within a square: the north side of the box)
    const walls = layout.walls.filter((x) => x.kind !== "gap");
    const sides = [0, 1, 2, 3].map((k) => { const a = q[k], b = q[(k + 1) % 4], m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; return { k, a, b, m, d: Math.min(Infinity, ...walls.map((x) => pointSeg(m, x.a, x.b).d)) }; });
    const back = sides.filter((x) => x.d <= layout.grid.size).sort((x, y) => x.d - y.d)[0] ?? [...sides].sort((x, y) => x.m[1] - y.m[1])[0];
    const front = sides[(back.k + 2) % 4];
    const depth = Math.hypot(front.m[0] - back.m[0], front.m[1] - back.m[1]) || 1, along = Math.hypot(back.b[0] - back.a[0], back.b[1] - back.a[1]);
    const t = Math.min(0.28, (layout.grid.size * 0.18) / depth), lerp = (p, r, f) => [p[0] + (r[0] - p[0]) * f, p[1] + (r[1] - p[1]) * f];
    // the strip: a line across the top a little in from the back side (front.b is across from back.a)
    ops.push({ op: "line", a: at(...lerp(back.a, front.b, t)), b: at(...lerp(back.b, front.a, t)), width: w, color: COLORS.mark, cap: "butt", mark: "appliance" });
    const n = along >= depth * 1.8 ? Math.round(along / depth) : 1;
    for (let k = 1; k < n; k++) ops.push({ op: "line", a: at(...lerp(back.a, back.b, k / n)), b: at(...lerp(front.b, front.a, k / n)), width: w, color: COLORS.mark, cap: "butt", mark: "unit" });
  };
  const facePolys = [];
  const order = objects.map((ob, i) => i).sort((a, b) => rank(objects[a]) - rank(objects[b]) || depths[a] - depths[b] || a - b);
  const shapeOp = (ob, i) => {
    const [cx, cy] = P(ob.x + ob.w / 2, ob.y + ob.h / 2);
    const floor = ob.layer === "floor", over = ob.layer === "overhead";
    const shape = { op: "shape", kind: ob.shape, cx, cy, w: ob.w * frame.k, h: ob.h * frame.k, rotation: ob.rotation || 0, id: ob.id, layer: ob.layer ?? "object", depth: depths[i],
      fill: over ? null : terr.get(ob)?.e < 0 ? TERRAIN_COLORS.sunkBottom : shadeOf(ob.layer, depths[i]), stroke: floor ? COLORS.areaStroke : over ? COLORS.overhead : COLORS.objStroke,
      width: over ? sz.objStroke * 1.4 : floor ? sz.objStroke * 0.9 : sz.objStroke,
      // v5: an area's edge is dotted (a change of surface, never a fence); a thing overhead is a hatched plate
      ...(floor ? { dash: [0.001, S * AREA_DOT], cap: "round" } : over ? { dash: [S * 0.18, S * 0.12], hatch: { step: S * OVERHEAD_HATCH, color: COLORS.overheadHatch, width: Math.max(1, sz.objStroke * 0.5) } } : {}) };
    if (ob.shape === "polygon") shape.points = ob.points.map(([x, y]) => P(x, y));
    // perspective: the projected top, as a polygon
    if (cam) Object.assign(shape, { kind: "polygon", points: tops[i], rotation: 0, z: bases[i] + zs[i], ...(bases[i] ? { base: bases[i] } : {}) });
    return shape;
  };
  // ground areas (owner 2026-12-08: a lawn around a house must not tint its rooms): the areas outside every walled room
  // first, then each walled room's floor, then the areas inside rooms (rugs); the grid ruler over them
  const walledRooms = (layout.rooms ?? []).filter((r) => !r.open).map((r) => roomPoly(r));
  const inRoom = (i) => { const f = shapePoly(objects[i]); return walledRooms.some((p) => polyInside(f, p, 2)); };   // wholly inside (a lawn round a house is not)
  // perspective with raised ground: what stands on a mound is drawn with it (sketch-persp.mjs; perspBody's units)
  const raised = cam ? tm.areas.filter((t) => t.e > 0) : [];
  const holderOf = (pt, self) => { let h = null; for (const t of raised) if (t.o !== self && inPoly(pt, t.foot)) h = t; return h; };
  // a ground area is on a mound when it lies wholly on it (a moat round a motte is not); a thing when its centre does
  const holderOfArea = (poly, self) => { let h = null; for (const t of raised) if (t.o !== self && polyInside(poly, t.foot, 2)) h = t; return h; };
  const heldIdx = new Map(objects.map((ob, i) => [i, !raised.length ? null : rank(ob) === 0 && !rampOf.has(ob) ? holderOfArea(shapePoly(ob), ob) : holderOf(centroid(shapePoly(ob)), ob)]));
  const heldRooms = walledRooms.map((p) => (raised.length ? holderOf(centroid(p), null) : null));
  const roomFloorOp = (p) => ({ op: "poly", points: p.map(([x, y]) => (cam ? P(...cam.proj(x, y, G(x, y))) : P(x, y))), fill: COLORS.floor, roomFloor: true });
  const groundOps = () => {
    // perspective: raised areas, ramps and what lies on raised ground are units (perspBody), not ground
    const later = (i) => cam && (rampOf.has(objects[i]) || raised.some((t) => t.o === objects[i]) || heldIdx.get(i));
    const fl = order.filter((i) => rank(objects[i]) === 0 && !later(i)), inside = new Set(fl.filter(inRoom));
    const outside = fl.filter((i) => !inside.has(i));
    for (const i of outside) areaOps(i);
    if (outside.length || (cam && raised.length)) walledRooms.forEach((p, k) => { if (!heldRooms[k]) ops.push(roomFloorOp(p)); });
    for (const i of fl) if (inside.has(i)) areaOps(i);
    gridOps();
  };
  // a ground area: plain, or raised / sunken with its bank (hachures foot -> top) and its level
  const bankOps = (t) => {
    const lvl = (p, z) => (cam ? P(...cam.proj(p[0], p[1], z)) : P(...p));
    const n = t.foot.length, quads = [];
    for (let k = 0; k < n; k++) {
      const a = t.foot[k], b = t.foot[(k + 1) % n], c = t.top[(k + 1) % n], d = t.top[k];
      const m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      quads.push({ a, b, c, d, dist: cam ? Math.hypot(m[0] - cam.C[0], m[1] - cam.C[1]) : 0 });
    }
    if (cam) quads.sort((p, q) => q.dist - p.dist);
    const ga = (p) => (cam ? tm.under(t, p[0], p[1]) : 0);
    const hw = Math.max(1, sz.objStroke * 0.5);
    for (const q of quads) {
      const sunk = t.e < 0;
      ops.push({ op: "poly", points: [lvl(q.a, ga(q.a)), lvl(q.b, ga(q.b)), lvl(q.c, t.e), lvl(q.d, t.e)], fill: sunk ? TERRAIN_COLORS.sunkSlope : TERRAIN_COLORS.slope, bank: true, sunken: sunk || undefined, id: t.o.id });
      const L = Math.hypot(q.b[0] - q.a[0], q.b[1] - q.a[1]), m = Math.max(1, Math.round(L / (layout.grid.size * HACHURE_STEP)));
      for (let j = 0; j < m; j++) {
        const s = (j + 0.5) / m, f = [q.a[0] + (q.b[0] - q.a[0]) * s, q.a[1] + (q.b[1] - q.a[1]) * s], u = [q.d[0] + (q.c[0] - q.d[0]) * s, q.d[1] + (q.c[1] - q.d[1]) * s];
        // a hachure runs from the bank's upper edge most of the way down (the map maker's sign): a mound's top edge, a
        // ditch's rim
        const [hi, zh, lo, zl] = t.e > 0 ? [u, t.e, f, ga(f)] : [f, ga(f), u, t.e];
        const e2 = [hi[0] + (lo[0] - hi[0]) * 0.7, hi[1] + (lo[1] - hi[1]) * 0.7];
        ops.push({ op: "line", a: lvl(hi, zh), b: lvl(e2, zh + (zl - zh) * 0.7), width: hw, color: t.e > 0 ? TERRAIN_COLORS.hachure : TERRAIN_COLORS.sunkHachure, cap: "round", hachure: true });
      }
    }
  };
  const areaOps = (i) => {
    const ob = objects[i], t = terr.get(ob);
    if (!t) { ops.push(shapeOp(ob, i)); return; }
    if (!cam) {
      // flat: the foot as drawn, the bank's hachures, the top's edge dashed
      ops.push(shapeOp(ob, i));
      bankOps(t);
      ops.push({ op: "poly", points: t.top.map(([x, y]) => P(x, y)), fill: null, stroke: COLORS.areaStroke, width: Math.max(1, sz.objStroke * 0.6), dash: [S * 0.12, S * 0.1], terrainTop: true, id: ob.id });
      return;
    }
    if (t.e > 0) { bankOps(t); ops.push(shapeOp(ob, i)); return; }
    // sunken (perspective): seen through its rim: the bottom, then the banks that face the camera
    ops.push({ op: "clip", points: t.foot.map(([x, y]) => P(...cam.proj(x, y, tm.under(t, x, y)))), sunken: true });
    ops.push(shapeOp(ob, i));
    bankOps(t);
    ops.push({ op: "unclip" });
  };
  // a ramp / bridge: planks across it (and, flat, an arrow up it when it climbs)
  const rampMarks = (r) => {
    const o2 = r.o, along = o2.w >= o2.h, half = (along ? o2.h : o2.w) / 2, n = [-r.u[1], r.u[0]];
    const lvl = (p) => (cam ? P(...cam.proj(p[0], p[1], rampZ(r, p[0], p[1]))) : P(...p));
    const m = Math.max(1, Math.round(r.len / (layout.grid.size * PLANK_STEP)));
    for (let j = 1; j < m; j++) {
      const c = [r.a[0] + r.u[0] * r.len * j / m, r.a[1] + r.u[1] * r.len * j / m];
      ops.push({ op: "line", a: lvl([c[0] + n[0] * half, c[1] + n[1] * half]), b: lvl([c[0] - n[0] * half, c[1] - n[1] * half]), width: Math.max(1, sz.objStroke * 0.5), color: TERRAIN_COLORS.plank, cap: "butt", plank: true });
    }
    if (Math.abs(r.zb - r.za) >= 0.25) {
      const [lo, hi] = r.zb > r.za ? [r.a, r.b] : [r.b, r.a], k = 0.2;
      const A = lvl([lo[0] + (hi[0] - lo[0]) * k, lo[1] + (hi[1] - lo[1]) * k]), B = lvl([hi[0] - (hi[0] - lo[0]) * k, hi[1] - (hi[1] - lo[1]) * k]);
      const L = Math.hypot(B[0] - A[0], B[1] - A[1]) || 1, u = [(B[0] - A[0]) / L, (B[1] - A[1]) / L], h = S * 0.2;
      const w = Math.max(1.5, sz.objStroke);
      ops.push({ op: "line", a: A, b: B, width: w, color: COLORS.areaStroke, cap: "round", rampArrow: true });
      for (const sgn of [1, -1]) ops.push({ op: "line", a: B, b: [B[0] - u[0] * h + u[1] * h * 0.6 * sgn, B[1] - u[1] * h - u[0] * h * 0.6 * sgn], width: w, color: COLORS.areaStroke, cap: "round", rampArrow: true });
    }
  };
  const flatBody = () => {
    groundOps();
    for (const i of order) if (rank(objects[i]) === 1) { ops.push(shapeOp(objects[i], i)); thingMarks(objects[i], i); }
    // ramps / bridges: planks across, an arrow up a climbing one
    for (const r of tm.ramps) rampMarks(r);
    wallMarks(ops, layout.walls, P, sz, S, o, (w) => fence.has(w));
  };
  // central perspective (sketch-persp.mjs; owner 2026-12-08 "elementy clipują przez ściany"): every wall piece and thing is
  // one UNIT (its faces toward the centre, then its top), units drawn from the farthest from the point under the camera to
  // the nearest (painter's order: a thing in front of a wall covers the wall's inner face, a wall in front of a thing
  // covers it, nothing shows through a wall). Walls are cut into pieces of at most a square for that order (a long wall
  // is near the centre at one end and far at the other); doors, gates and windows stay whole.
  const perspBody = () => {
    groundOps();
    // a point `z` squares above the ground under it (walls follow the terrain piece by piece)
    const Pz = (z) => (x, y) => P(...cam.proj(x, y, G(x, y) + z));
    const quadOp = (q, fill, stroke, width, extra = {}) => ({ op: "poly", points: q.map(([x, y]) => P(x, y)), fill, stroke, width, ...extra });
    const near = (poly) => { if (poly.length > 2 && inPoly(cam.C, poly)) return 0; let d = Infinity; for (let k = 0; k < poly.length; k++) d = Math.min(d, pointSeg(cam.C, poly[k], poly[(k + 1) % poly.length]).d); return d; };
    // a quad on a face between heights z0 and z1, inset `e` along the face (canvas px)
    const onFace = (a, b, z0, z1, e, g = G) => {
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L];
      const A = [a[0] + u[0] * e, a[1] + u[1] * e], B = [b[0] - u[0] * e, b[1] - u[1] * e];
      return [cam.proj(...A, g(...A) + z0), cam.proj(...B, g(...B) + z0), cam.proj(...B, g(...B) + z1), cam.proj(...A, g(...A) + z1)];
    };

    const band = (w) => (w.kind === "low" ? sz.low : w.kind === "bars" ? sz.bars : sz.wall) / frame.k;
    const sizesAt = (z) => { const f = cam.f(z); return [Object.fromEntries(Object.entries(sz).map(([k, v]) => [k, v * f])), S * f]; };
    // wall ends shared with an opening are not lengthened (the band would run into the door's cut)
    const key = (p) => `${Math.round(p[0])},${Math.round(p[1])}`;
    const openEnds = new Set(layout.walls.filter((w) => OPENING_DRAWN.includes(w.kind)).flatMap((w) => [key(w.a), key(w.b)]));
    const units = [];
    // walls of different heights (sketch-persp.mjs wallSteps): a lower wall ending at a taller one stops at its side, the
    // taller one shows the step. Bars are posts (no band); the band's own lengthening: a free end, never at an opening
    const posts = (w) => w.kind === "bars" || fence.has(w);   // posts and a rail, no solid band (bars, a see-through fence)
    const banded = layout.walls.filter((w) => w.kind !== "gap" && !posts(w) && wallHeight(w) > 0);
    const freeExt = (w, p, t) => (!OPENING_DRAWN.includes(w.kind) && !openEnds.has(key(p)) ? t / 2 : 0);
    const joins = wallSteps(banded.map((w) => ({ a: w.a, b: w.b, z: wallHeight(w), t: band(w), ext: [freeExt(w, w.a, band(w)), freeExt(w, w.b, band(w))] })));
    const extOf = new Map(banded.map((w, i) => [w, joins.ext[i]]));
    const stepsOf = (w) => joins.steps.filter((st) => banded[st.low] === w);
    // the lower one's band near a step (the taller one's upright edges there start at its top: below it they are hidden)
    const lowsAt = (w) => joins.steps.filter((st) => banded[st.tall] === w).map((st) => ({ z: wallHeight(banded[st.low]), band: wallBand(banded[st.low], band(banded[st.low]), joins.ext[st.low]) }));
    const pieceUnits = new Map();
    for (const w of layout.walls) {
      if (w.kind === "gap") continue;
      const z = wallHeight(w), t = band(w);
      if (!(z > 0)) continue;
      const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]);
      const n = OPENING_DRAWN.includes(w.kind) ? 1 : Math.max(1, Math.ceil(L / layout.grid.size));
      const wx = extOf.get(w) ?? [freeExt(w, w.a, t), freeExt(w, w.b, t)], steps = stepsOf(w), lows = lowsAt(w);
      const list = [];
      for (let k = 0; k < n; k++) {
        const at = (s) => [w.a[0] + (w.b[0] - w.a[0]) * s, w.a[1] + (w.b[1] - w.a[1]) * s];
        const pc = { ...w, a: at(k / n), b: at((k + 1) / n), butt: true };
        const endA = k === 0, endB = k === n - 1;
        const ext = [endA ? wx[0] : 0, endB ? wx[1] : 0];
        const foot = wallBand(pc, t, ext);
        const join = { a: endA ? steps.find((st) => st.end === 0) : null, b: endB ? steps.find((st) => st.end === 1) : null, lows };
        const u = { d: near(foot), at: [(pc.a[0] + pc.b[0]) / 2, (pc.a[1] + pc.b[1]) / 2], draw: () => wallUnit(w, pc, z, t, foot, endA, endB, ext, join) };
        units.push(u);
        list.push(u);
      }
      pieceUnits.set(w, list);
    }
    const wallUnit = (w, pc, z, t, foot, endA, endB, ext, join) => {
      // an upright edge's foot: a lower wall's end against the taller one's flush side is one face with it (no edge); the
      // taller one's edge over a lower wall starts at its top
      const tol = Math.max(1, t * 0.25);
      const flush = (p) => [join.a, join.b].some((st) => st && st.tallBand.some((c) => Math.hypot(c[0] - p[0], c[1] - p[1]) <= tol));
      const edgeFrom = (p) => Math.max(0, ...join.lows.filter((l) => inPoly(p, l.band) || edgeDist(p, l.band) <= tol).map((l) => l.z));
      if (posts(w)) {
        // bars and see-through fences: posts from the floor to their top line every FENCE_POST square (no solid face)
        const L = Math.hypot(pc.b[0] - pc.a[0], pc.b[1] - pc.a[1]) || 1, step = layout.grid.size * FENCE_POST;
        for (let d = endA ? 0 : step; d <= L + 0.5; d += step) {
          const p = [pc.a[0] + (pc.b[0] - pc.a[0]) * Math.min(1, d / L), pc.a[1] + (pc.b[1] - pc.a[1]) * Math.min(1, d / L)];
          ops.push({ op: "line", a: Pz(0)(...p), b: Pz(z)(...p), width: sz.bars, color: COLORS.bars, cap: "butt", post: true });
        }
      } else {
        const gw = tm.has ? lineGround(pc, G) : G;
        for (const fc of prismFaces(foot, z, cam, gw)) {
          // the ends of a piece inside a wall are no faces
          if ((fc.i === 1 && !endB) || (fc.i === 3 && !endA)) continue;
          // nor is a lower wall's end against a taller one (it lies on the taller one's side)
          if ((fc.i === 1 && join.b) || (fc.i === 3 && join.a)) continue;
          facePolys.push(Object.assign(fc.quad.map(([x, y]) => P(x, y)), { wall: w }));   // (whose face: a wall word may lie on its own run's)
          // a piece's face is filled with no outline (no seam between the pieces of one wall); its edges are lines: floor
          // and top always, the upright edges only at the wall's real ends
          const ew = Math.max(1, sz.wallEdge * 0.8), q = fc.quad.map(([x, y]) => P(x, y));
          ops.push({ op: "poly", points: q, fill: w.kind === "low" ? FACE_COLORS.low : FACE_COLORS.wall, face: true, kind: w.kind });
          const edge = (p1, p2) => ops.push({ op: "line", a: p1, b: p2, width: ew, color: COLORS.wall, cap: "round", faceEdge: true });
          edge(q[0], q[1]); edge(q[2], q[3]);
          const long = fc.i === 0 || fc.i === 2;
          const atA = fc.i === 0 ? endA : fc.i === 2 ? endB : true, atB = fc.i === 0 ? endB : fc.i === 2 ? endA : true;
          const upright = (g, lo, hi) => {
            if (flush(g)) return;
            const zb = edgeFrom(g);
            if (zb < z) edge(zb > 0 ? P(...cam.proj(g[0], g[1], gw(...g) + zb)) : lo, hi);
          };
          if (!long || atA) upright(fc.a, q[0], q[3]);
          if (!long || atB) upright(fc.b, q[1], q[2]);
          // the long sides of a door / gate / window show the opening in the wall's face
          if (fc.i !== 0 && fc.i !== 2) continue;
          if (w.kind === "door" || w.kind === "gate") {
            const leaf = onFace(fc.a, fc.b, 0, Math.min(z, DOOR_HEIGHT), t * 0.15, gw);
            ops.push(quadOp(leaf, COLORS.door, COLORS.seam, Math.max(1, sz.wallEdge * 0.8), { face: true, leaf: true, kind: w.kind }));
            const pa = P(...leaf[0]), pb = P(...leaf[1]), len = Math.hypot(pb[0] - pa[0], pb[1] - pa[1]) || 1;
            for (const m of doorSeams(pa, pb, S, w.kind)) {
              const s = Math.hypot(m[0] - pa[0], m[1] - pa[1]) / len;
              const lo = [leaf[0][0] + (leaf[1][0] - leaf[0][0]) * s, leaf[0][1] + (leaf[1][1] - leaf[0][1]) * s];
              const hi = [leaf[3][0] + (leaf[2][0] - leaf[3][0]) * s, leaf[3][1] + (leaf[2][1] - leaf[3][1]) * s];
              ops.push({ op: "line", a: P(...lo), b: P(...hi), width: Math.max(1, sz.wallEdge), color: COLORS.seam, cap: "butt", seam: true });
            }
          } else if (w.kind === "window" && z > WINDOW_SPAN[0]) {
            const pane = onFace(fc.a, fc.b, WINDOW_SPAN[0], Math.min(z, WINDOW_SPAN[1]), t * 0.3, gw);
            ops.push(quadOp(pane, FACE_COLORS.pane, COLORS.window, Math.max(1, sz.wallEdge * 0.7), { face: true, pane: true }));
            const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
            ops.push({ op: "line", a: P(...mid(pane[0], pane[1])), b: P(...mid(pane[3], pane[2])), width: Math.max(1, sz.wallEdge * 0.7), color: COLORS.window, cap: "butt", mullion: true });
          }
        }
      }
      // the top: the plan's own marks for this piece at its height (a wall's end lengthened like its footprint)
      const [szz, Sz] = sizesAt(z + G((pc.a[0] + pc.b[0]) / 2, (pc.a[1] + pc.b[1]) / 2));
      const L = Math.hypot(pc.b[0] - pc.a[0], pc.b[1] - pc.a[1]) || 1, u = [(pc.b[0] - pc.a[0]) / L, (pc.b[1] - pc.a[1]) / L];
      const top = posts(w) ? pc : { ...pc, a: [pc.a[0] - u[0] * ext[0], pc.a[1] - u[1] * ext[0]], b: [pc.b[0] + u[0] * ext[1], pc.b[1] + u[1] * ext[1]] };
      wallMarks(ops, [top], Pz(z), szz, Sz, o, () => fence.has(w));
      // a lower wall's top ends against the taller one's side: the step's edge across it
      // (across the band at the ground under its centre line, like its faces: on a ditch's rim both corners share it)
      const nn = [-u[1] * t / 2, u[0] * t / 2];
      for (const [st, p] of [[join.a, top.a], [join.b, top.b]]) {
        if (!st) continue;
        const zt = G(...p) + z, across = (sg) => P(...cam.proj(p[0] + nn[0] * sg, p[1] + nn[1] * sg, zt));
        ops.push({ op: "line", a: across(1), b: across(-1), width: Math.max(1, szz.wallEdge * 0.8), color: COLORS.wall, cap: "round", stepEdge: true });
      }
    };
    const rampUnit = (r, i) => {
      // its sides that face the camera, piece by piece down to the ground under it (a bridge over a ditch), then its top
      const step = layout.grid.size * 0.5;
      for (const fc of prismFaces(r.foot, 1, cam)) {
        const L = Math.hypot(fc.b[0] - fc.a[0], fc.b[1] - fc.a[1]), m = Math.max(1, Math.ceil(L / step));
        for (let j = 0; j < m; j++) {
          const p0 = [fc.a[0] + (fc.b[0] - fc.a[0]) * j / m, fc.a[1] + (fc.b[1] - fc.a[1]) * j / m], p1 = [fc.a[0] + (fc.b[0] - fc.a[0]) * (j + 1) / m, fc.a[1] + (fc.b[1] - fc.a[1]) * (j + 1) / m];
          const t0 = rampZ(r, ...p0), t1 = rampZ(r, ...p1), b0 = tm.base(...p0), b1 = tm.base(...p1);
          if (t0 - b0 < 0.05 && t1 - b1 < 0.05) continue;
          ops.push({ op: "poly", points: [P(...cam.proj(...p0, b0)), P(...cam.proj(...p1, b1)), P(...cam.proj(...p1, t1)), P(...cam.proj(...p0, t0))], fill: TERRAIN_COLORS.rampSide, face: true, rampSide: true, id: r.o.id });
        }
      }
      ops.push(shapeOp(objects[i], i));
      rampMarks(r);
    };
    objects.forEach((ob, i) => {
      const r = rank(ob), foot = shapePoly(ob);
      const t = terr.get(ob), held = heldIdx.get(i);
      // a raised area: its banks and top, one unit (what stands on it comes after it, below)
      if (t && t.e > 0) { units.push({ d: near(foot), area: t, draw: () => areaOps(i) }); return; }
      // a ramp / bridge: its sides down to the ground under it, its surface, its planks
      if (rampOf.has(ob)) { units.push({ d: near(foot), at: centroid(foot), draw: () => rampUnit(rampOf.get(ob), i) }); return; }
      if (r === 0) { if (held) units.push({ d: 0, onArea: held, draw: () => areaOps(i) }); return; }
      units.push({ d: near(foot) - (r === 2 ? 1e-3 : 0), at: centroid(foot), draw: () => {
        if (r === 1 && zs[i] >= FACE_MIN && !topOnly(ob)) {
          // its footprint on the ground first (dashed): where it stands, the lean starts from there
          ops.push({ op: "poly", points: foot.map(([x, y]) => (bases[i] ? P(...cam.proj(x, y, bases[i])) : P(x, y))), fill: null, stroke: COLORS.objStroke, width: Math.max(1, sz.objStroke * 0.6), dash: [S * 0.12, S * 0.08], footprint: true, id: ob.id });
          for (const fc of prismFaces(foot, zs[i], cam, bases[i]).sort((a, b) => b.dist - a.dist)) {
            facePolys.push(Object.assign(fc.quad.map(([x, y]) => P(x, y)), { obj: i }));
            ops.push(quadOp(fc.quad, FACE_COLORS.object, COLORS.objStroke, Math.max(1, sz.objStroke * 0.6), { face: true, id: ob.id }));
          }
        }
        ops.push(shapeOp(ob, i));
        if (r === 1) thingMarks(ob, i);
      } });
    });
    walledRooms.forEach((p, k) => { if (heldRooms[k]) units.push({ d: 0, onArea: heldRooms[k], draw: () => ops.push(roomFloorOp(p)) }); });
    // what stands on raised ground is drawn after it (a tower after its mound): outer mounds first, a thing's key at most
    // just under its mound's; ground areas and room floors on a mound right after the mound, before what stands on them
    const keyOf = new Map();
    for (const t of raised) {
      const u = units.find((x) => x.area === t), h = holderOfArea(t.foot, t.o);
      if (u && h && keyOf.has(h)) u.d = Math.min(u.d, keyOf.get(h) - 3e-3);
      if (u) keyOf.set(t, u.d);
    }
    // (fix 2026-12-08, second real test: everything on a motte got the same key and the stable sort drew the keep's bed over
    // its south wall) a thing on a mound keeps its own far-to-near order among the things there: squeezed into the slot
    // just under its mound's key, larger distance = drawn first
    const onMound = (d) => 2e-3 + 0.9e-3 / (1 + Math.max(0, d));
    for (const u of units) {
      if (u.onArea) { u.d = (keyOf.get(u.onArea) ?? 0) - 1e-3; continue; }
      if (u.area || !u.at) continue;
      const h = holderOf(u.at, null);
      if (h && keyOf.has(h) && u.d > keyOf.get(h) - 2e-3) u.d = keyOf.get(h) - onMound(u.d);
    }
    // a step: the lower wall's end piece is drawn right after the taller one's piece there when it stands in front of the
    // side it abuts, right before it otherwise (distance alone ties at a corner)
    for (const st of joins.steps) {
      const lo = pieceUnits.get(banded[st.low]), hi = pieceUnits.get(banded[st.tall]);
      const mine = lo[st.end ? lo.length - 1 : 0], theirs = hi[Math.min(hi.length - 1, Math.floor(st.at * hi.length))];
      mine.d = stepInFront(st, cam.C) ? Math.min(mine.d, theirs.d - 1e-6) : Math.max(mine.d, theirs.d + 1e-6);
    }
    units.sort((a, b) => b.d - a.d);
    for (const u of units) u.draw();
    // where walls of one height meet, their cores join (each piece was outlined on its own)
    const ends = new Map();
    for (const w of layout.walls) if (["wall", "secret", "low"].includes(w.kind) && !posts(w)) for (const p of [w.a, w.b]) { const k = `${key(p)}|${wallHeight(w)}|${w.kind === "low"}`; ends.set(k, [...(ends.get(k) ?? []), { p, w }]); }
    for (const list of ends.values()) {
      if (list.length < 2) continue;
      const { p, w } = list[0], z = wallHeight(w), [szz] = sizesAt(z + G(...p));
      const core = w.kind === "low" ? Math.max(1, szz.low - 2 * Math.max(1, szz.wallEdge * 0.8)) : Math.max(1, szz.wall - 2 * szz.wallEdge);
      const [x, y] = Pz(z)(...p);
      ops.push({ op: "circle", cx: x, cy: y, r: core * 0.6, fill: COLORS.wallCore, joint: true });
    }
  };
  if (cam) perspBody(); else flatBody();
  // perspective: what the leaning walls and tall things hide (view feedback for the agent, never a check warning)
  const hidden = cam ? hiddenShares() : [];
  function hiddenShares() {
    const topZ = (j) => bases[j] + zs[j];
    const coverers = [
      ...facePolys.map((f) => ({ poly: f, box: bbox(f), z: f.wall ? wallHeight(f.wall) : topZ(f.obj), wall: f.wall ?? null, obj: f.wall ? null : f.obj })),
      ...objects.map((ob, j) => (rank(ob) === 1 && !rampOf.has(ob) && zs[j] > FACE_MIN ? { poly: tops[j], box: bbox(tops[j]), z: topZ(j), wall: null, obj: j, top: true } : null)).filter(Boolean)
    ];
    const inBox = (p, b) => p[0] >= b.x0 && p[0] <= b.x1 && p[1] >= b.y0 && p[1] <= b.y1;
    // a share of points of a footprint (squares grid inside it) whose spot in the picture lies under a coverer
    const share = (poly, spot, covers) => {
      const b = bbox(poly), n = 7, by = new Map();
      let all = 0, hit = 0;
      for (let a = 0; a < n; a++) for (let c = 0; c < n; c++) {
        const p = [b.x0 + (b.x1 - b.x0) * (a + 0.5) / n, b.y0 + (b.y1 - b.y0) * (c + 0.5) / n];
        if (!inPoly(p, poly)) continue;
        all++;
        const q = spot(p), k = coverers.find((x) => covers(x, p) && inBox(q, x.box) && inPoly(q, x.poly));
        if (k) { hit++; const name = k.wall ? "walls" : objects[k.obj].label; by.set(name, (by.get(name) ?? 0) + 1); }
      }
      const sq2 = layout.grid.size ** 2;
      let A = 0;
      for (let k = 0, l = poly.length - 1; k < poly.length; l = k++) A += (poly[l][0] + poly[k][0]) * (poly[l][1] - poly[k][1]);
      return { share: all ? hit / all : 0, squares: all ? (hit / all) * Math.abs(A) / 2 / sq2 : 0, by: [...by].sort((x, y) => y[1] - x[1])[0]?.[0] ?? "" };
    };
    const out = [];
    const LIMIT = Number(globalThis.__SKETCH_HIDDEN_LIMIT__) || 1;
    objects.forEach((ob, i) => {
      if (rank(ob) === 2 || rampOf.has(ob) || terr.has(ob)) return;
      // a thing is hidden by what stands taller than its own top there (a tower's leaning top over a car); a ground area
      // (an alley, a road) by the sides of walls and tall things
      const r = rank(ob) === 1
        ? share(shapePoly(ob), (p) => P(...cam.proj(p[0], p[1], topZ(i))), (x) => x.obj !== i && x.z > topZ(i) + 0.05)
        : share(shapePoly(ob), (p) => P(...cam.proj(p[0], p[1], G(p[0], p[1]))), (x) => !x.top && x.z > 1);
      if (rank(ob) === 1 ? r.share >= HIDDEN_THING * LIMIT : r.share >= HIDDEN_AREA * LIMIT && r.squares >= HIDDEN_AREA_MIN * LIMIT) out.push({ type: rank(ob) === 1 ? "object" : "area", id: ob.id, label: ob.label, share: Math.round(r.share * 100) / 100, by: r.by });
    });
    (layout.rooms ?? []).forEach((rm) => {
      if (rm.open || !rm.label) return;
      // a room's floor is hidden by wall sides and by the sides of tall things (not by the furniture's tops)
      const r = share(roomPoly(rm), (p) => P(...cam.proj(p[0], p[1], G(p[0], p[1]))), (x) => !x.top && x.z > 1);
      if (r.share >= HIDDEN_AREA * LIMIT && r.squares >= HIDDEN_AREA_MIN * LIMIT) out.push({ type: "room", id: rm.id, label: rm.label, share: Math.round(r.share * 100) / 100, by: r.by });
    });
    return out;
  }
  // things overhead over the walls (a gantry crane spans the hall)
  if (!cam) for (const i of order) if (rank(objects[i]) === 2) ops.push(shapeOp(objects[i], i));
  const dots = [];
  if (o.lights) {
    for (const l of layout.lights) {
      // perspective: on the top it stands on (a lamp on a table)
      const [x, y] = cam ? P(...cam.proj(l.x, l.y, standHeight(layout, l.x, l.y, tm))) : P(l.x, l.y);
      ops.push({ op: "circle", cx: x, cy: y, r: sz.light, fill: COLORS.light, stroke: COLORS.lightRing, width: Math.max(1, sz.light * 0.25) });
      dots.push({ cx: x, cy: y, r: sz.light + 1 });
    }
  }
  // the words (sketch-labels.mjs): objects (small shapes first), things overhead, ground areas, then room names
  let labels = new Map();
  if (o.labels) {
    const scale = Number(o.labelScale) > 0 ? Number(o.labelScale) : 1;
    const minPx = Math.max(Number(o.minLabelPx) || 0, 9);
    const lbl = sz.label * scale;
    const items = [];
    const walls = layout.walls.filter((w) => w.kind !== "gap").map((w) => { const Q = cam ? (x, y) => P(...cam.proj(x, y, G(x, y) + wallHeight(w))) : P; return { a: Q(...w.a), b: Q(...w.b) }; });
    const area = (p) => { let s = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += (p[j][0] + p[i][0]) * (p[j][1] - p[i][1]); return Math.abs(s) / 2; };
    const onTop = (i) => objects.map((ob, j) => j).filter((j) => j !== i && objects[j].layer !== "overhead" && depths[j] > depths[i] && polyInside(polys[j], polys[i], 2)).map((j) => tops[j]);
    const objItems = objects.map((ob, i) => ({ i, ob, a: area(polys[i]) }));
    // a raised / sunken area's word stays on its own ground: off what stands in it (a motte's keep, the mound inside a
    // moat with its bank, a bridge over it) and off every wall face
    const footAt = (j) => { const t = terr.get(objects[j]); return t && cam ? t.foot.map(([x, y]) => P(...cam.proj(x, y, tm.under(t, x, y)))) : polys[j]; };
    // a raised / sunken area round another one (a moat round its motte): its word goes on the ring, not over the middle
    const ringPoly = (i) => {
      const t = terr.get(objects[i]);
      // only round an area that holds the middle (a motte inside its moat): a ring outline has no middle of its own (its
      // word went into the courtyard), and a strip of a ditch with a bridge on it is no ring (its word went 10 squares off)
      const c = centroid(t.top);
      const inner = tm.areas.filter((x) => x !== t && inPoly(centroid(x.foot), t.foot) && inPoly(c, x.foot));
      if (!inner.length || !inPoly(c, t.foot)) return tops[i];
      const reach = (u, poly) => { let lo = 0, hi = 1e5; for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (inPoly([c[0] + u[0] * m, c[1] + u[1] * m], poly)) lo = m; else hi = m; } return lo; };
      const toImg = (p) => (cam ? P(...cam.proj(p[0], p[1], t.e)) : P(...p));
      for (const ang of [90, 270, 0, 180, 45, 135, 225, 315]) {
        const u = [Math.cos(ang * Math.PI / 180), Math.sin(ang * Math.PI / 180)], v = [-u[1], u[0]];
        const rOut = reach(u, t.top), rIn = Math.max(...inner.map((x) => reach(u, x.foot)));
        const wR = rOut - rIn;
        if (!(wR > layout.grid.size * 0.6)) continue;
        const m = (rIn + rOut) / 2, half = Math.max(wR * 2, layout.grid.size * 2), o2 = [c[0] + u[0] * m, c[1] + u[1] * m];
        return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([s, q]) => toImg([o2[0] + v[0] * half * s + u[0] * wR * 0.45 * q, o2[1] + v[1] * half * s + u[1] * wR * 0.45 * q]));
      }
      return tops[i];
    };
    const terrainAvoid = (i) => {
      const foot = shapePoly(objects[i]);
      const inner = objects.map((_, j) => j).filter((j) => j !== i && inPoly(centroid(shapePoly(objects[j])), foot));
      return [...onTop(i), ...inner.flatMap((j) => (terr.has(objects[j]) ? [tops[j], footAt(j)] : [tops[j]])), ...facePolys,
        ...walledRooms.filter((p) => inPoly(centroid(p), foot)).map((p) => p.map(([x, y]) => (cam ? P(...cam.proj(x, y, G(x, y))) : P(x, y))))];
    };
    for (const r of [...objItems.filter((x) => (x.ob.layer ?? "object") === "object").sort((x, y) => x.a - y.a || x.i - y.i),
      ...objItems.filter((x) => x.ob.layer === "overhead"), ...objItems.filter((x) => x.ob.layer === "floor").sort((x, y) => x.a - y.a || x.i - y.i)]) {
      const { ob, i } = r;
      const h = ob.h * frame.k;
      // beside its thing, a word must not cover the other things (furniture, things overhead; ground areas lie under words)
      const others = (ob.layer ?? "object") === "floor" ? [] : objects.map((x, j) => j).filter((j) => j !== i && objects[j].layer !== "floor").map((j) => tops[j]);
      // perspective: no word on a wall's or another thing's side face either (fix 2026-12-08, second real test: "sidewalk" was
      // written over a projected wall face; only the flat wall lines were avoided)
      const faces = facePolys.filter((f) => f.obj !== i);
      items.push({ id: `o:${ob.id}:${i}`, text: ob.label + (terr.has(ob) ? elevationText(terr.get(ob).e) : rampOf.has(ob) ? rampText(rampOf.get(ob)) : ""), poly: terr.has(ob) ? ringPoly(i) : tops[i], px: Math.min(lbl * 1.6, Math.max(lbl, h * 0.3)), minPx: Math.max(minPx, sz.label * OBJECT_MIN_LABEL, OBJECT_MIN_PX), avoid: terr.has(ob) ? terrainAvoid(i) : [...onTop(i), ...faces], others, inside: false,
        color: ob.layer === "floor" ? COLORS.areaText : ob.layer === "overhead" ? COLORS.overhead : COLORS.objText, srcId: ob.id, order: i });
    }
    // a wall run's own word (palisade, curtain wall): dark italic beside the run's middle piece (twice along a long run)
    const wallWordAvoid = (run) => [...facePolys.filter((f) => !run.walls.includes(f.wall)), ...walledRooms.map((p) => p.map(([x, y]) => (cam ? P(...cam.proj(x, y, G(x, y))) : P(x, y)))), ...tops.filter((_, j) => objects[j].layer === "object")];
    // which piece carries the word: one whose OUTER side (away from the run's middle; in perspective preferably toward
    // the camera's centre, where its faces do not lie) has two free squares inside the scene, crossing no other wall,
    // nearest the wanted spot along the run
    const allWalls = layout.walls.filter((w) => w.kind !== "gap");
    const R = layout.rect, inRect = (p) => p[0] >= R.x && p[0] <= R.x + R.w && p[1] >= R.y && p[1] <= R.y + R.h;
    wallRuns(layout.walls).filter((r) => r.label).forEach((run, k) => {
      const n = run.length > layout.grid.size * 24 ? 2 : 1, mid = centroid(run.walls.flatMap((w) => [w.a, w.b])), sq = layout.grid.size;
      const pieces = [];
      let s0 = 0;
      for (const w of run.walls) {
        const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) || 1, u = [(w.b[0] - w.a[0]) / L, (w.b[1] - w.a[1]) / L], m2 = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2];
        let nv = [-u[1], u[0]];
        const away = (nv[0] * (m2[0] - mid[0]) + nv[1] * (m2[1] - mid[1]));
        const toC = cam ? nv[0] * (cam.C[0] - m2[0]) + nv[1] * (cam.C[1] - m2[1]) : nv[1];
        if (Math.abs(away) > sq * 0.25 ? away < 0 : toC < 0) nv = [-nv[0], -nv[1]];
        // the word's band hugs the wall (fix 2026-12-09, real edit test: "heavy steel vault door" sat 1.5 squares into the
        // next room, wrapped onto 3 lines in a band as wide as its 2-square gate): close to the wall and reaching past a
        // short piece's ends, so the word lies along the wall on one line; layoutLabels places it nearest the piece
        const d = 0.25 * sq, D = 3 * sq, ext = Math.max(0, (4 * sq - L) / 2);
        const A = [w.a[0] - u[0] * ext, w.a[1] - u[1] * ext], B = [w.b[0] + u[0] * ext, w.b[1] + u[1] * ext];
        const strip = (p, q) => [[p[0] + nv[0] * d, p[1] + nv[1] * d], [q[0] + nv[0] * d, q[1] + nv[1] * d], [q[0] + nv[0] * D, q[1] + nv[1] * D], [p[0] + nv[0] * D, p[1] + nv[1] * D]];
        const own = strip(w.a, w.b), band = strip(A, B);
        const free = own.every(inRect) && !allWalls.some((x) => !run.walls.includes(x) && (segsCross(x.a, x.b, own[0], own[2]) || segsCross(x.a, x.b, own[1], own[3]) || segsCross(x.a, x.b, own[2], own[3])));
        const faces = cam ? nv[0] * (cam.C[0] - m2[0]) + nv[1] * (cam.C[1] - m2[1]) < 0 : false;
        pieces.push({ w, at: s0 + L / 2, band: band.map((p) => (inRect(p) ? p : [Math.min(R.x + R.w, Math.max(R.x, p[0])), Math.min(R.y + R.h, Math.max(R.y, p[1]))])), free, faces, L });
        s0 += L;
      }
      const taken = [];
      for (let m = 0; m < n; m++) {
        const want = run.length * (m + 0.5) / n;
        // (two words on one run stay apart: at least a third of the run)
        const cost = (p) => (p.free ? 0 : 1e9) + (p.faces ? 3 * sq : 0) + Math.abs(p.at - want) + (taken.some((t) => Math.abs(t - p.at) < run.length / 3) ? 1e8 : 0);
        const best = [...pieces].sort((p, q) => cost(p) - cost(q))[0];
        taken.push(best?.at);
        if (!best) continue;
        const w = best.w;
        // the band lies on the ground beside the wall (perspective: at the ground there, the word is read beside the foot)
        const Q = (x, y) => (cam ? P(...cam.proj(x, y, G(x, y))) : P(x, y));
        // Bold italic CAPITALS in dark grey: told apart from room names (grey italic), things (bold blue), areas (green)
        items.push({ id: `w:${w.id}:${k}:${m}`, text: run.label.toUpperCase(), poly: best.band.map(([x, y]) => Q(x, y)), near: [Q(...w.a), Q(...w.b)], px: lbl * 0.95, minPx: Math.max(minPx, sz.label * 0.85), avoid: wallWordAvoid(run), others: tops.filter((_, j) => objects[j].layer !== "floor"), inside: false, color: COLORS.wallText, italic: true, wallWord: true, srcId: w.id, order: objects.length + 1000 + k * 2 + m });
      }
    });
    if (o.rooms) {
      // a room's name stays clear of the furniture and of the outlines of things overhead (a mezzanine's dashed edge)
      const furniture = [...tops.filter((_, i) => objects[i].layer !== "floor"), ...facePolys];
      (layout.rooms ?? []).forEach((rm, k) => {
        const poly = roomPoly(rm).map(([x, y]) => P(x, y));
        const px = Math.min(lbl * 1.3, Math.max(lbl * 0.8, rm.h * frame.k * 0.12));
        items.push({ id: `r:${rm.id}:${k}`, text: rm.label, poly, px, minPx: Math.max(minPx, sz.label * 0.5), avoid: furniture, color: COLORS.roomText, italic: true, srcId: rm.id, order: objects.length + k });
      });
    }
    labels = layoutLabels(items, { walls, dots, measure: o.measure, bounds: { x0: frame.ox, y0: frame.oy, x1: frame.ox + frame.cw, y1: frame.oy + frame.ch }, wallPad: sz.wall / 2 + 1 });
    for (const it of [...items].sort((a, b) => a.order - b.order)) {
      const p = labels.get(it.id);
      if (!p) continue;
      ops.push({ op: "text", text: it.text, lines: p.lines, cx: p.cx, cy: p.cy, px: p.px, minPx: Math.min(p.px, it.minPx), maxW: p.w * 1.08 + 2, lineH: p.px * LINE_H, color: it.color, ...(it.italic ? { italic: true } : {}), ...(it.wallWord ? { wallWord: true } : {}), id: it.srcId, fits: p.fits });
    }
  }
  ops.push({ op: "unclip" });
  return { ops, square: S, sizes: sz, labels, hidden };
}

/**
 * The wall marks of a schematic (fences, bars, wall bands, door / gate / window cuts; the agent's secret / gap marks) for
 * `walls`, mapped by `P` (canvas -> schematic px) at the sizes `sz` / square `S`: the flat plan draws all walls once; the
 * perspective plan draws each height's walls at their projected tops (sizes scaled with the height). `isFence(w)`: is the
 * piece a see-through fence (schematicOps' seeThroughWalls, decided per run).
 */
function wallMarks(ops, walls, P, sz, S, o, isFence) {
  const byKind = (k) => walls.filter((w) => w.kind === k);
  const edge = sz.wallEdge, core = Math.max(1, sz.wall - 2 * edge);
  // low walls / fences: a thin double line (dark faces, light core), drawn whole so the painter paints the whole run
  // (a perspective wall piece has butt ends: it joins its neighbours with no cap over their cores)
  const cap = (w) => (w.butt ? "butt" : "round");
  const low = byKind("low").filter((w) => !isFence(w));
  for (const w of low) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: sz.low, color: COLORS.low, cap: cap(w), kind: "low" });
  for (const w of low) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: Math.max(1, sz.low - 2 * Math.max(1, edge * 0.8)), color: COLORS.wallCore, cap: cap(w), kind: "low", core: true });
  // v5 (fix 2026-12-09: a named chain-link fence drawn as that double line was painted solid): a see-through fence (sketch-layout
  // seeThrough, by its run: seeThroughWalls) is one thin line with round posts along it every FENCE_POST square, the ground
  // showing on both sides
  for (const w of byKind("low").filter(isFence)) {
    const a = P(...w.a), b = P(...w.b), L = segLen(a, b) || 1, u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], step = S * FENCE_POST;
    ops.push({ op: "line", a, b, width: sz.bars, color: COLORS.low, cap: "butt", kind: "low", seeThrough: true });
    const n = Math.max(1, Math.round(L / step));
    for (let k = 0; k <= n; k++) { const d = (L * k) / n; ops.push({ op: "circle", cx: a[0] + u[0] * d, cy: a[1] + u[1] * d, r: Math.max(1.5, sz.low * 0.5), fill: COLORS.low, fencePost: true }); }
  }
  // bars: a thin dark line with short ticks across it every quarter square
  for (const w of byKind("bars")) {
    const a = P(...w.a), b = P(...w.b), L = segLen(a, b) || 1, u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], n = [-u[1], u[0]], t = S * 0.09;
    ops.push({ op: "line", a, b, width: sz.bars, color: COLORS.bars, cap: "butt", kind: "bars" });
    for (let d = S * 0.125; d < L; d += S * 0.25) { const m = [a[0] + u[0] * d, a[1] + u[1] * d]; ops.push({ op: "line", a: [m[0] - n[0] * t, m[1] - n[1] * t], b: [m[0] + n[0] * t, m[1] + n[1] * t], width: sz.bars, color: COLORS.bars, cap: "butt", tick: true }); }
  }
  // walls: outlined bands. All dark faces first, then all light cores (round caps), so joined walls merge into one band
  // with no face line across a corner. Secret doors are plain wall in the painter's picture.
  const solid = [...byKind("wall"), ...byKind("secret")];
  for (const w of solid) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: sz.wall, color: COLORS.wall, cap: cap(w), kind: "wall" });
  for (const w of solid) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: core, color: COLORS.wallCore, cap: cap(w), kind: "wall", core: true });
  // doors, gates and windows sit in a cut of the band: the cut is cleared to floor (a neighbouring wall's round cap
  // must not fill it), framed by a jamb at each end (a short line across the band, sticking out a little on both sides:
  // the opening reads apart from the wall), then the opening's own mark
  const cut = (w) => {
    const a = P(...w.a), b = P(...w.b), L = segLen(a, b) || 1, u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], n = [-u[1], u[0]], h = sz.wall * 0.75;
    ops.push({ op: "line", a, b, width: sz.wall + 2, color: COLORS.floor, cap: "butt", kind: w.kind, cut: true });
    for (const m of [a, b]) ops.push({ op: "line", a: [m[0] - n[0] * h, m[1] - n[1] * h], b: [m[0] + n[0] * h, m[1] + n[1] * h], width: edge, color: COLORS.wall, cap: "butt", jamb: true });
    return { a, b, L, u, n };
  };
  // a window: three thin lines along the cut (frame, glass, frame: the architect's window)
  for (const w of byKind("window")) {
    const { a, b, n } = cut(w), off = sz.wall * 0.3;
    for (const sd of [-1, 0, 1]) ops.push({ op: "line", a: [a[0] + n[0] * off * sd, a[1] + n[1] * off * sd], b: [b[0] + n[0] * off * sd, b[1] + n[1] * off * sd], width: Math.max(1, edge * 0.7), color: COLORS.window, cap: "butt", kind: "window" });
  }
  // a door / gate: a light slab (outlined) about two thirds of the band thick, hatched across at 45 degrees (a first
  // real paint lost a dark slab that read as more wall), seams split the leaves
  for (const w of [...byKind("door"), ...byKind("gate")]) {
    const { a, b, n, L, u } = cut(w), slab = sz.wall * 0.7, pad = edge;
    const ins = (p, q) => { const L = segLen(p, q) || 1, v = [(q[0] - p[0]) / L, (q[1] - p[1]) / L]; return [[p[0] + v[0] * pad, p[1] + v[1] * pad], [q[0] - v[0] * pad, q[1] - v[1] * pad]]; };
    const [a2, b2] = ins(a, b);
    ops.push({ op: "line", a: a2, b: b2, width: slab, color: COLORS.seam, cap: "butt", kind: w.kind, outline: true });
    ops.push({ op: "line", a: a2, b: b2, width: Math.max(1, slab - 2 * Math.max(1, edge * 0.6)), color: COLORS.door, cap: "butt", kind: w.kind });
    const h = slab * 0.5, hw = Math.max(1, edge * 0.6), hs = Math.max(4, slab * 0.9);
    for (let d = pad + h + hw; d <= L - pad - h - hw; d += hs) ops.push({ op: "line", a: [a[0] + u[0] * (d - h) - n[0] * h, a[1] + u[1] * (d - h) - n[1] * h], b: [a[0] + u[0] * (d + h) + n[0] * h, a[1] + u[1] * (d + h) + n[1] * h], width: hw, color: COLORS.seam, cap: "butt", hatch: true });
    for (const m of doorSeams(a, b, S, w.kind)) ops.push({ op: "line", a: [m[0] - n[0] * h, m[1] - n[1] * h], b: [m[0] + n[0] * h, m[1] + n[1] * h], width: Math.max(1, edge), color: COLORS.seam, cap: "butt", seam: true });
  }
  if (o.secrets) for (const w of byKind("secret")) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: sz.wall * 1.2, color: COLORS.secret, cap: "butt", dash: [sz.wall, sz.wall] });
  // open passages (gaps): only in the agent's view, a dotted grey line (the painter gets open floor there)
  if (o.gaps) for (const w of byKind("gap")) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: sz.low, color: COLORS.gap, cap: "butt", dash: [sz.low * 1.2, sz.low * 2], kind: "gap" });
}

/** Font used for labels (any sans-serif; the label only has to be legible to the model). */
export const LABEL_FONT = "Arial, Helvetica, sans-serif";

/**
 * Run drawing operations on a 2D context (CanvasRenderingContext2D / OffscreenCanvasRenderingContext2D API).
 * Text shrinks until it fits its width (not below minPx).
 */
export function paintOps(ctx, ops) {
  for (const p of ops) {
    if (p.op === "rect") { ctx.fillStyle = p.fill; ctx.fillRect(p.x, p.y, p.w, p.h); continue; }
    if (p.op === "clip") {
      ctx.save(); ctx.beginPath();
      if (p.points) { p.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); } else ctx.rect(p.x, p.y, p.w, p.h);
      ctx.clip(); continue;
    }
    if (p.op === "unclip") { ctx.restore(); continue; }
    if (p.op === "line") {
      ctx.save();
      ctx.globalAlpha = p.alpha ?? 1;
      ctx.strokeStyle = p.color; ctx.lineWidth = p.width; ctx.lineCap = p.cap ?? "butt";
      ctx.setLineDash(p.dash ?? []);
      ctx.beginPath(); ctx.moveTo(p.a[0], p.a[1]); ctx.lineTo(p.b[0], p.b[1]); ctx.stroke();
      ctx.restore();
      continue;
    }
    if (p.op === "shape") {
      ctx.save();
      // points are already in schematic px; a rotated polygon turns around its box centre
      if (p.kind === "polygon") { ctx.translate(p.cx, p.cy); ctx.rotate((p.rotation * Math.PI) / 180); ctx.translate(-p.cx, -p.cy); }
      else { ctx.translate(p.cx, p.cy); ctx.rotate((p.rotation * Math.PI) / 180); }
      const trace = () => {
        ctx.beginPath();
        if (p.kind === "polygon") { p.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); }
        else if (p.kind === "ellipse") ctx.ellipse(0, 0, p.w / 2, p.h / 2, 0, 0, Math.PI * 2);
        else ctx.rect(-p.w / 2, -p.h / 2, p.w, p.h);
      };
      trace();
      if (p.fill) { ctx.fillStyle = p.fill; ctx.fill(); }
      if (p.hatch) {
        // diagonal lines inside the shape (a thing overhead): clipped to it, then its outline over them
        let c = [0, 0], R = Math.hypot(p.w, p.h);
        if (p.kind === "polygon") { const xs = p.points.map((q) => q[0]), ys = p.points.map((q) => q[1]); c = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2]; R = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)); }
        ctx.save(); ctx.clip();
        ctx.strokeStyle = p.hatch.color; ctx.lineWidth = p.hatch.width; ctx.setLineDash?.([]);
        ctx.beginPath();
        for (let d = -2 * R; d <= 2 * R; d += Math.max(2, p.hatch.step)) { ctx.moveTo(c[0] + d - R, c[1] - R); ctx.lineTo(c[0] + d + R, c[1] + R); }
        ctx.stroke(); ctx.restore();
        trace();
      }
      ctx.setLineDash?.(p.dash ?? []);
      ctx.lineCap = p.cap ?? "butt";
      ctx.strokeStyle = p.stroke; ctx.lineWidth = p.width; ctx.lineJoin = "round"; ctx.stroke();
      ctx.restore();
      continue;
    }
    if (p.op === "poly") {
      ctx.save();
      ctx.beginPath();
      p.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      if (p.fill) { ctx.fillStyle = p.fill; ctx.fill(); }
      if (p.stroke) { ctx.setLineDash?.(p.dash ?? []); ctx.strokeStyle = p.stroke; ctx.lineWidth = p.width; ctx.lineJoin = "round"; ctx.stroke(); }
      ctx.restore();
      continue;
    }
    if (p.op === "circle") {
      ctx.beginPath(); ctx.arc(p.cx, p.cy, p.r, 0, Math.PI * 2);
      ctx.fillStyle = p.fill; ctx.fill();
      if (p.stroke) { ctx.strokeStyle = p.stroke; ctx.lineWidth = p.width; ctx.stroke(); }
      continue;
    }
    if (p.op === "text") {
      let px = p.px;
      const font = (n) => `${p.italic ? "italic " : "bold "}${p.wallWord ? "bold " : ""}${Math.round(n)}px ${LABEL_FONT}`;
      const lines = Array.isArray(p.lines) && p.lines.length ? p.lines : [p.text];
      ctx.font = font(px);
      // laid out by sketch-labels.mjs; the real font may still run a little wider than measured: shrink to the box then
      const wide = Math.max(...lines.map((l) => ctx.measureText(l).width));
      if (wide > p.maxW) { px = Math.max(p.minPx ?? 1, px * (p.maxW / wide)); ctx.font = font(px); }
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const lh = (p.lineH ?? px * LINE_H) * (px / p.px);
      const y0 = p.cy - (lh * (lines.length - 1)) / 2;
      // a white halo keeps the word readable over the grid, the walls and every shade
      ctx.lineJoin = "round"; ctx.lineWidth = Math.max(2, px * 0.22); ctx.strokeStyle = "#ffffff";
      lines.forEach((l, i) => ctx.strokeText(l, p.cx, y0 + i * lh));
      ctx.fillStyle = p.color;
      lines.forEach((l, i) => ctx.fillText(l, p.cx, y0 + i * lh));
    }
  }
  return ctx;
}

/**
 * Default template of the "Map from sketch" type (EN, GM-editable in its Image tab). Fields: {description} = the GM's
 * words + the exact openings + the list of labels (sketchDescription). The legend matches the schematic (COLORS, SIZES).
 * v3 (2026-12-08, owner's verdict on the first real paints): the marks are neutral greys and the prompt says what each
 * one BECOMES (real walls with material and thickness, real doors / windows / gates fitting the setting, every fence
 * painted), a strict view-from-above clause with the usual offenders (hearths, wells, stairs, cranes, machines, figures),
 * underground places in solid rock, and no rugs or furniture the plan does not name.
 * v4 (2026-12-09, the alleys painted in three styles): strictly top-down for tall things and appliances, named walls painted as
 * named, things overhead as raised structures, a ruler instead of a grid; and (owner's ruling) the painter brings the place to
 * life with furniture, clutter and signs of use beyond the plan, while building no wall, partition or barrier the plan lacks.
 * v5 (2026-12-09, the second alleys run: portholes on washers, a lamp post lying down in the flat paints, invented fences along
 * the frontage and across an alley mouth, misplaced fire escapes, a solid chain-link): the legend names the new marks (a post's
 * ring and dot, an appliance's back strip and units, the dotted edge of a ground area that is never a fence, the hatched plate
 * of a thing overhead, a see-through fence as a line with posts) and the barriers the painter must not build are spelled out.
 */
export const SKETCH_PROMPT = [
  "The image is a schematic floor plan, drawn like an architect's plan in plain greys, of a top-down battle map for a tabletop role-playing game.",
  "Paint it as a finished, detailed, realistic battle map, keeping the layout exactly:",
  "every wall, door, window and object stays at the same place, size and angle, and the framing stays the same (do not zoom, crop, shift, rotate or mirror anything).",
  "VIEW (unless the notes at the end ask for CENTRAL PERSPECTIVE): strict orthographic view from directly above (90 degrees, like a satellite photo or a roof plan) for EVERYTHING: you see only the top of each thing, never its front or sides, no perspective, no isometric or three-quarter view, no horizon, no visible heights or wall faces.",
  "A fireplace or forge is its hearth and fire pit seen from above against the wall; a well is a stone ring around a dark round hole (a roof over it is seen as roof surface from above); stairs are parallel treads seen from above; a crane, bridge or gantry is its beams and rails seen from above; vehicles, machines, robots, mechs and statues show only their roofs, heads and shoulders from above, lying flat in their shape, never standing upright facing the viewer; trees are crowns seen from above; nothing tall is ever laid down flat to show its length or its front, in any style: a lamp post, street light, pole, post, column or sign (drawn as a small ring with a dark dot in its middle) is only its small round top seen from straight above (the lamp head or cap, its glow around it), its pole hidden straight below it, never a pole lying on the ground or its shadow drawn as a pole; washing machines, dryers, stoves, fridges, cabinets and other appliances (drawn with a dark strip along their back edge, and lines between the units of a row) show only their flat tops and lids, the strip being their back edge with its controls and each unit its own top, never their front doors, round glass portholes, dials or drawers.",
  "Legend (the plan's marks are only geometry: never paint their grey tones, outlines or line style):",
  "an outlined grey band is a WALL: paint a real, solid wall of that thickness (or a little thicker) along the whole band, built of a material that fits the place (dressed or rough stone, timber, wattle and daub, plaster over brick, concrete, steel plating, rock), with visible texture, a lit top surface and crisp edges; never flat black or flat grey lines;",
  "where a band ends the wall ends: an open side stays open, never close it; a band with no cut in it has NO opening;",
  "a cut in a wall band holding a light hatched slab between two short cross lines is a CLOSED DOOR exactly filling that stretch: paint a real closed door seen from above, made to fit the place and its wall (planked wood with iron bands in a stone or timber building, an iron-studded gate in a fortress, a steel or sliding sci-fi bulkhead with a hazard-striped frame in a hangar or ship, a panelled modern door in a modern house), its frame set into the wall; a dark seam across a slab splits it into the leaves of a double door or a wide gate; a slab in a fence is a closed fence gate of the fence's material;",
  "a cut in a wall band holding three thin parallel lines is a CLOSED WINDOW: paint a real window seen from above set into the wall thickness: a frame (wood, stone mullions, metal) holding glass panes with a sill, the glass catching a faint reflection; in a sci-fi place a reinforced viewport;",
  "FORBIDDEN for every door, gate and window: open or ajar leaves, swing arcs, quarter circles, leaves at an angle, gaps or empty doorways in the wall, flat coloured or flat grey strips; keep the exact count and position of doors and windows, never move, merge, remove or add any;",
  "a thin dark double line is a LOW WALL, FENCE, HEDGE or RAILING: paint every one along its whole length, joined to its gates, as thin as drawn; one named by a word beside it is exactly what the word says (see the named walls at the end), an unnamed one a wooden fence, a dry-stone wall, a hedge or a metal railing as fits the place; a thin dark line with small round posts along it is a SEE-THROUGH FENCE (chain-link, wire mesh, a railing): paint its posts at the dots and an open mesh or rails between them, the ground plainly visible through it, never a solid wall, board or ledge; a thin dark line with short cross ticks is a row of iron bars or a grate (see-through);",
  "white is floor or open ground; grey shapes with a thin blue outline and a word are objects: the word names what to paint there, filling that shape at that size, seen from above;",
  "pale beige shapes with a dotted green edge are ground areas or floor coverings (a road, sidewalk, plaza, garden, water, rug): paint that surface filling the shape, under whatever stands on it; their edge is only where one surface meets another, flush with the ground (at most a kerb), never a fence, wall, railing or barrier;",
  "a shape drawn inside another one in a deeper shade stands on it (a bucket on a well, a table on a rug): paint the thing on top over the thing below; the shades only show what stands on what;",
  "a dashed teal outline over a light diagonal hatch is something OVERHEAD, raised above the ground (a fire escape, a balcony, a walkway, a gantry crane, beams, a canopy, an awning): paint exactly the structure its word names, filling exactly that outline and only there, seen from above over what lies under it (a fire escape is steel-grating landings with railings and stairs, fixed to the building wall its outline touches, one at each hatched outline and none elsewhere); never move it to another wall, never turn it into a thing standing on the ground (a dumpster, crate, grate, fence or a ladder lying flat);",
  "a grey italic word with no outline names the room it stands in (e.g. kitchen, bedroom): it chooses that room's floor and what fills it (a room is never painted as a roof);",
  "yellow dots are the light sources of the scene (lamps, torches, candles, braziers, fireplaces): paint a fitting light there with a soft warm glow around it.",
  "Bring the place to life: beyond what the plan names, fill it with the furniture, clutter, props, wear and signs of use and life that fit each room and spot and the description of the place (a room with nothing drawn in it is still a lived-in room of its kind; streets and yards have their litter, crates, puddles and stains), while every planned thing stays itself, in its place. These added details stand free: they never block a door, gate, window, stair or passage of the plan and never read as a wall, fence or barrier. Build no structure the plan does not draw: no walls, partitions, inner rooms, doorways, low walls, fences, railings, barriers or ledges beyond the plan's bands and lines: no fence or railing along a building front or a pavement, nothing across the mouth of an alley, street or passage, no stub or end of a wall sticking out where the band stops; every passage open on the plan stays open end to end.",
  "Ground: outdoors, open ground fits the place (grass, dirt, cobbles, tarmac, sand); underground (a dungeon, cave, crypt, cellar, sewer, mine, bunker) everything outside the rooms and corridors is solid rock or packed earth, never grass, sky or open ground; inside a building, every room has a floor fitting it.",
  "Lighting: enclosed rooms are shielded from daylight and lit only by their own light sources (no light source in a room: dim and even, never pitch black); open ground has soft, even daylight; no strong directional sunbeams, no glowing light where there is no dot, no coloured light pools beyond the dots.",
  "The short magenta ticks along the edges of the plan only mark the squares of the game grid (a ruler; the painting has no grid); the plain grey border outside the plan is padding: continue the surroundings into it.",
  "Remove every schematic mark from the result: no grid, no ruler ticks, no lines or seams that repeat the game grid, no words, letters or labels, no outlines, no dots, no grey blocks or bands.",
  "Consistent scale (a person fills about one square), soft shadows, rich detail.",
  "{description}"
].join(" ");

/**
 * Earlier defaults of the template (problem 15 of the Sonnet retest: a type saved with an old default kept painting with the
 * old legend: no ground areas, things overhead, bars or gates). A saved template equal to one of these (whitespace aside) is
 * replaced by the current default at start (sketch-entry.mjs); a GM's own template is never touched. Add the current default
 * here whenever SKETCH_PROMPT changes.
 */
export const LEGACY_SKETCH_PROMPTS = Object.freeze([
  // ad18832 (v4: before the second alleys run: portholes, a lamp post lying down, invented fences, a solid chain-link)
  [
  "The image is a schematic floor plan, drawn like an architect's plan in plain greys, of a top-down battle map for a tabletop role-playing game.",
  "Paint it as a finished, detailed, realistic battle map, keeping the layout exactly:",
  "every wall, door, window and object stays at the same place, size and angle, and the framing stays the same (do not zoom, crop, shift, rotate or mirror anything).",
  "VIEW (unless the notes at the end ask for CENTRAL PERSPECTIVE): strict orthographic view from directly above (90 degrees, like a satellite photo or a roof plan) for EVERYTHING: you see only the top of each thing, never its front or sides, no perspective, no isometric or three-quarter view, no horizon, no visible heights or wall faces.",
  "A fireplace or forge is its hearth and fire pit seen from above against the wall; a well is a stone ring around a dark round hole (a roof over it is seen as roof surface from above); stairs are parallel treads seen from above; a crane, bridge or gantry is its beams and rails seen from above; vehicles, machines, robots, mechs and statues show only their roofs, heads and shoulders from above, lying flat in their shape, never standing upright facing the viewer; trees are crowns seen from above; nothing tall is ever laid down flat to show its length or its front: a lamp post, street light, pole, post, column or sign is only its small top (a cap or the lamp head, its glow around it), never a pole lying on the ground; washing machines, dryers, stoves, fridges, cabinets and other appliances show only their flat tops and lids, never their front doors, round glass portholes, dials or drawers.",
  "Legend (the plan's marks are only geometry: never paint their grey tones, outlines or line style):",
  "an outlined grey band is a WALL: paint a real, solid wall of that thickness (or a little thicker) along the whole band, built of a material that fits the place (dressed or rough stone, timber, wattle and daub, plaster over brick, concrete, steel plating, rock), with visible texture, a lit top surface and crisp edges; never flat black or flat grey lines;",
  "where a band ends the wall ends: an open side stays open, never close it; a band with no cut in it has NO opening;",
  "a cut in a wall band holding a light hatched slab between two short cross lines is a CLOSED DOOR exactly filling that stretch: paint a real closed door seen from above, made to fit the place and its wall (planked wood with iron bands in a stone or timber building, an iron-studded gate in a fortress, a steel or sliding sci-fi bulkhead with a hazard-striped frame in a hangar or ship, a panelled modern door in a modern house), its frame set into the wall; a dark seam across a slab splits it into the leaves of a double door or a wide gate; a slab in a fence is a closed fence gate of the fence's material;",
  "a cut in a wall band holding three thin parallel lines is a CLOSED WINDOW: paint a real window seen from above set into the wall thickness: a frame (wood, stone mullions, metal) holding glass panes with a sill, the glass catching a faint reflection; in a sci-fi place a reinforced viewport;",
  "FORBIDDEN for every door, gate and window: open or ajar leaves, swing arcs, quarter circles, leaves at an angle, gaps or empty doorways in the wall, flat coloured or flat grey strips; keep the exact count and position of doors and windows, never move, merge, remove or add any;",
  "a thin dark double line is a LOW WALL, FENCE, HEDGE or RAILING: paint every one along its whole length, joined to its gates, as thin as drawn; one named by a word beside it is exactly what the word says (see the named walls at the end), an unnamed one a wooden fence, a dry-stone wall, a hedge or a metal railing as fits the place; a thin dark line with short cross ticks is a row of iron bars or a grate (see-through);",
  "white is floor or open ground; grey shapes with a thin blue outline and a word are objects: the word names what to paint there, filling that shape at that size, seen from above;",
  "pale beige shapes with a thin dashed green outline are ground areas or floor coverings (a road, plaza, garden, water, rug): paint that surface filling the shape, under whatever stands on it;",
  "a shape drawn inside another one in a deeper shade stands on it (a bucket on a well, a table on a rug): paint the thing on top over the thing below; the shades only show what stands on what;",
  "a dashed teal outline with no fill is something OVERHEAD, raised above the ground (a fire escape, a balcony, a walkway, a gantry crane, beams, a canopy, an awning): paint exactly the structure its word names, filling that outline, seen from above over what lies under it (a fire escape is steel-grating landings with railings and stairs, fixed to the wall it touches); never turn it into a thing standing on the ground (a dumpster, crate, grate, fence or a ladder lying flat);",
  "a grey italic word with no outline names the room it stands in (e.g. kitchen, bedroom): it chooses that room's floor and what fills it (a room is never painted as a roof);",
  "yellow dots are the light sources of the scene (lamps, torches, candles, braziers, fireplaces): paint a fitting light there with a soft warm glow around it.",
  "Bring the place to life: beyond what the plan names, fill it with the furniture, clutter, props, wear and signs of use and life that fit each room and spot and the description of the place (a room with nothing drawn in it is still a lived-in room of its kind; streets and yards have their litter, crates, puddles and stains), while every planned thing stays itself, in its place. These added details stand free: they never block a door, gate, window, stair or passage of the plan and never read as a wall, fence or barrier. Build no structure the plan does not draw: no walls, partitions, inner rooms, doorways, low walls, fences, railings or ledges beyond the plan's bands and lines.",
  "Ground: outdoors, open ground fits the place (grass, dirt, cobbles, tarmac, sand); underground (a dungeon, cave, crypt, cellar, sewer, mine, bunker) everything outside the rooms and corridors is solid rock or packed earth, never grass, sky or open ground; inside a building, every room has a floor fitting it.",
  "Lighting: enclosed rooms are shielded from daylight and lit only by their own light sources (no light source in a room: dim and even, never pitch black); open ground has soft, even daylight; no strong directional sunbeams, no glowing light where there is no dot, no coloured light pools beyond the dots.",
  "The short magenta ticks along the edges of the plan only mark the squares of the game grid (a ruler; the painting has no grid); the plain grey border outside the plan is padding: continue the surroundings into it.",
  "Remove every schematic mark from the result: no grid, no ruler ticks, no lines or seams that repeat the game grid, no words, letters or labels, no outlines, no dots, no grey blocks or bands.",
  "Consistent scale (a person fills about one square), soft shadows, rich detail.",
  "{description}"
  ].join(" "),
  // f41f782 (v3 + the perspective note: before the alleys test of the art styles: a lamp post lying down, no chain-link, no fire escapes, a grid ghost)
  [
  "The image is a schematic floor plan, drawn like an architect's plan in plain greys, of a top-down battle map for a tabletop role-playing game.",
  "Paint it as a finished, detailed, realistic battle map, keeping the layout exactly:",
  "every wall, door, window and object stays at the same place, size and angle, and the framing stays the same (do not zoom, crop, shift, rotate or mirror anything).",
  "VIEW (unless the notes at the end ask for CENTRAL PERSPECTIVE): strict orthographic view from directly above (90 degrees, like a satellite photo or a roof plan) for EVERYTHING: you see only the top of each thing, never its front or sides, no perspective, no isometric or three-quarter view, no horizon, no visible heights or wall faces.",
  "A fireplace or forge is its hearth and fire pit seen from above against the wall; a well is a stone ring around a dark round hole (a roof over it is seen as roof surface from above); stairs are parallel treads seen from above; a crane, bridge or gantry is its beams and rails seen from above; vehicles, machines, robots, mechs and statues show only their roofs, heads and shoulders from above, lying flat in their shape, never standing upright facing the viewer; trees are crowns seen from above.",
  "Legend (the plan's marks are only geometry: never paint their grey tones, outlines or line style):",
  "an outlined grey band is a WALL: paint a real, solid wall of that thickness (or a little thicker) along the whole band, built of a material that fits the place (dressed or rough stone, timber, wattle and daub, plaster over brick, concrete, steel plating, rock), with visible texture, a lit top surface and crisp edges; never flat black or flat grey lines;",
  "where a band ends the wall ends: an open side stays open, never close it; a band with no cut in it has NO opening;",
  "a cut in a wall band holding a light hatched slab between two short cross lines is a CLOSED DOOR exactly filling that stretch: paint a real closed door seen from above, made to fit the place and its wall (planked wood with iron bands in a stone or timber building, an iron-studded gate in a fortress, a steel or sliding sci-fi bulkhead with a hazard-striped frame in a hangar or ship, a panelled modern door in a modern house), its frame set into the wall; a dark seam across a slab splits it into the leaves of a double door or a wide gate; a slab in a fence is a closed fence gate of the fence's material;",
  "a cut in a wall band holding three thin parallel lines is a CLOSED WINDOW: paint a real window seen from above set into the wall thickness: a frame (wood, stone mullions, metal) holding glass panes with a sill, the glass catching a faint reflection; in a sci-fi place a reinforced viewport;",
  "FORBIDDEN for every door, gate and window: open or ajar leaves, swing arcs, quarter circles, leaves at an angle, gaps or empty doorways in the wall, flat coloured or flat grey strips; keep the exact count and position of doors and windows, never move, merge, remove or add any;",
  "a thin dark double line is a LOW WALL, FENCE, HEDGE or RAILING: paint every one along its whole length, joined to its gates (a wooden fence, a dry-stone wall, a hedge or a metal railing as fits the place); a thin dark line with short cross ticks is a row of iron bars or a grate (see-through);",
  "white is floor or open ground; grey shapes with a thin blue outline and a word are objects: the word names what to paint there, filling that shape at that size, seen from above;",
  "pale beige shapes with a thin dashed green outline are ground areas or floor coverings (a road, plaza, garden, water, rug): paint that surface filling the shape, under whatever stands on it;",
  "a shape drawn inside another one in a deeper shade stands on it (a bucket on a well, a table on a rug): paint the thing on top over the thing below; the shades only show what stands on what;",
  "a dashed teal outline with no fill is something overhead (a gantry crane, a balcony, beams, a canopy): paint it from above over what lies under it, as its word says;",
  "a grey italic word with no outline names the room it stands in (e.g. kitchen, bedroom): paint that room's floor to fit it;",
  "yellow dots are the light sources of the scene (lamps, torches, candles, braziers, fireplaces): paint a fitting light there with a soft warm glow around it.",
  "Furnish only what the plan names: no rugs or carpets and no extra furniture where the plan has none; small details on and around the named things (cups, candles, tools, straw, crates beside a stack of crates) are welcome.",
  "Ground: outdoors, open ground fits the place (grass, dirt, cobbles, tarmac, sand); underground (a dungeon, cave, crypt, cellar, sewer, mine, bunker) everything outside the rooms and corridors is solid rock or packed earth, never grass, sky or open ground; inside a building, every room has a floor fitting it.",
  "Lighting: enclosed rooms are shielded from daylight and lit only by their own light sources (no light source in a room: dim and even, never pitch black); open ground has soft, even daylight; no strong directional sunbeams, no glowing light where there is no dot, no coloured light pools beyond the dots.",
  "The thin magenta grid is only a ruler of the game grid; the plain grey border outside the plan is padding: continue the surroundings into it.",
  "Remove every schematic mark from the result: no grid, no words, letters or labels, no outlines, no dots, no grey blocks or bands.",
  "Consistent scale (a person fills about one square), soft shadows, rich detail.",
  "{description}"
  ].join(" "),
  // 42d77ec (v3: architect's grey plan, before the perspective mode)
  [
  "The image is a schematic floor plan, drawn like an architect's plan in plain greys, of a top-down battle map for a tabletop role-playing game.",
  "Paint it as a finished, detailed, realistic battle map, keeping the layout exactly:",
  "every wall, door, window and object stays at the same place, size and angle, and the framing stays the same (do not zoom, crop, shift, rotate or mirror anything).",
  "VIEW: strict orthographic view from directly above (90 degrees, like a satellite photo or a roof plan) for EVERYTHING: you see only the top of each thing, never its front or sides, no perspective, no isometric or three-quarter view, no horizon, no visible heights or wall faces.",
  "A fireplace or forge is its hearth and fire pit seen from above against the wall; a well is a stone ring around a dark round hole (a roof over it is seen as roof surface from above); stairs are parallel treads seen from above; a crane, bridge or gantry is its beams and rails seen from above; vehicles, machines, robots, mechs and statues show only their roofs, heads and shoulders from above, lying flat in their shape, never standing upright facing the viewer; trees are crowns seen from above.",
  "Legend (the plan's marks are only geometry: never paint their grey tones, outlines or line style):",
  "an outlined grey band is a WALL: paint a real, solid wall of that thickness (or a little thicker) along the whole band, built of a material that fits the place (dressed or rough stone, timber, wattle and daub, plaster over brick, concrete, steel plating, rock), with visible texture, a lit top surface and crisp edges; never flat black or flat grey lines;",
  "where a band ends the wall ends: an open side stays open, never close it; a band with no cut in it has NO opening;",
  "a cut in a wall band holding a light hatched slab between two short cross lines is a CLOSED DOOR exactly filling that stretch: paint a real closed door seen from above, made to fit the place and its wall (planked wood with iron bands in a stone or timber building, an iron-studded gate in a fortress, a steel or sliding sci-fi bulkhead with a hazard-striped frame in a hangar or ship, a panelled modern door in a modern house), its frame set into the wall; a dark seam across a slab splits it into the leaves of a double door or a wide gate; a slab in a fence is a closed fence gate of the fence's material;",
  "a cut in a wall band holding three thin parallel lines is a CLOSED WINDOW: paint a real window seen from above set into the wall thickness: a frame (wood, stone mullions, metal) holding glass panes with a sill, the glass catching a faint reflection; in a sci-fi place a reinforced viewport;",
  "FORBIDDEN for every door, gate and window: open or ajar leaves, swing arcs, quarter circles, leaves at an angle, gaps or empty doorways in the wall, flat coloured or flat grey strips; keep the exact count and position of doors and windows, never move, merge, remove or add any;",
  "a thin dark double line is a LOW WALL, FENCE, HEDGE or RAILING: paint every one along its whole length, joined to its gates (a wooden fence, a dry-stone wall, a hedge or a metal railing as fits the place); a thin dark line with short cross ticks is a row of iron bars or a grate (see-through);",
  "white is floor or open ground; grey shapes with a thin blue outline and a word are objects: the word names what to paint there, filling that shape at that size, seen from above;",
  "pale beige shapes with a thin dashed green outline are ground areas or floor coverings (a road, plaza, garden, water, rug): paint that surface filling the shape, under whatever stands on it;",
  "a shape drawn inside another one in a deeper shade stands on it (a bucket on a well, a table on a rug): paint the thing on top over the thing below; the shades only show what stands on what;",
  "a dashed teal outline with no fill is something overhead (a gantry crane, a balcony, beams, a canopy): paint it from above over what lies under it, as its word says;",
  "a grey italic word with no outline names the room it stands in (e.g. kitchen, bedroom): paint that room's floor to fit it;",
  "yellow dots are the light sources of the scene (lamps, torches, candles, braziers, fireplaces): paint a fitting light there with a soft warm glow around it.",
  "Furnish only what the plan names: no rugs or carpets and no extra furniture where the plan has none; small details on and around the named things (cups, candles, tools, straw, crates beside a stack of crates) are welcome.",
  "Ground: outdoors, open ground fits the place (grass, dirt, cobbles, tarmac, sand); underground (a dungeon, cave, crypt, cellar, sewer, mine, bunker) everything outside the rooms and corridors is solid rock or packed earth, never grass, sky or open ground; inside a building, every room has a floor fitting it.",
  "Lighting: enclosed rooms are shielded from daylight and lit only by their own light sources (no light source in a room: dim and even, never pitch black); open ground has soft, even daylight; no strong directional sunbeams, no glowing light where there is no dot, no coloured light pools beyond the dots.",
  "The thin magenta grid is only a ruler of the game grid; the plain grey border outside the plan is padding: continue the surroundings into it.",
  "Remove every schematic mark from the result: no grid, no words, letters or labels, no outlines, no dots, no grey blocks or bands.",
  "Consistent scale (a person fills about one square), soft shadows, rich detail.",
  "{description}"
  ].join(" "),
  // fc112f0 (v2: coloured marks: orange doors, light-blue windows, black wall lines)
  [
  "The image is a schematic floor plan of a top-down battle map for a tabletop role-playing game.",
  "Paint it as a finished, detailed battle map seen straight from above (orthographic, strict 90-degree top-down view, no perspective, no horizon, never the sides of walls), keeping the layout exactly:",
  "every wall, door, window and object stays at the same place, size and angle, and the framing stays the same (do not zoom, crop, shift, rotate or mirror anything).",
  "Legend (use only the geometry of these marks, never their colours): thick black lines are walls (paint solid walls exactly along them, the same thickness or slightly thicker; a wall line with no bar on it has NO opening);",
  "orange bars are doors in those walls: each is a CLOSED door filling exactly that stretch of wall, seen from directly overhead, a flat slab lying flush inside the wall line, the same thickness as the wall; a dark seam across an orange bar splits it into the leaves of a double door or a wide gate;",
  "light-blue bars are windows: a CLOSED window filling exactly that stretch, a narrow sill and glass strip inside the wall line;",
  "FORBIDDEN for every door and window: open or ajar doors, swing arcs, quarter circles, leaves at an angle, hinges, handles, gaps or empty doorways in the wall; keep the exact count and position of doors and windows, never move, merge, remove or add any;",
  "purple dashes over a wall mark a secret door: paint it as ordinary wall; thin grey lines are low walls, fences or railings; a thin dark line with short cross ticks is a row of iron bars or a grate (see-through);",
  "white is floor or open ground; blue outlined shapes with a word are objects: the word names what to paint there, filling that shape at that size;",
  "pale green shapes with a thin dashed outline are ground areas or floor coverings (a road, plaza, garden, water, rug): paint that surface filling the shape, under whatever stands on it;",
  "a shape drawn inside another one in a deeper shade stands on it (a bucket on a well, a table on a rug): paint the thing on top over the thing below; the shades only show what stands on what, never paint them as colour;",
  "a dashed teal outline with no fill is something overhead (a gantry crane, a balcony, beams, a canopy): paint it from above over what lies under it, as its word says;",
  "a grey italic word with no outline names the room it stands in (e.g. kitchen, bedroom): paint that room's floor and furnishings to fit it;",
  "yellow dots are the light sources of the scene (lamps, torches, candles, braziers, fireplaces): paint a fitting light there with a soft warm glow around it.",
  "Lighting: enclosed rooms are shielded from daylight and lit only by their own light sources (no light source in a room: dim and even, never pitch black); open ground has soft, even daylight; no strong directional sunbeams, no glowing light where there is no dot, no coloured light pools beyond the dots.",
  "The thin magenta grid is only a ruler of the game grid; the plain grey border outside the plan is padding: continue the surroundings into it.",
  "Remove every schematic mark from the result: no grid, no words, letters or labels, no legend colours, no blue, green or teal outlines, no dots, no shading blocks.",
  "Consistent scale (a person fills about one square), soft shadows, rich detail.",
  "{description}"
  ].join(" "),
  // d18e930 (first version)
  [
    "The image is a schematic floor plan of a top-down battle map for a tabletop role-playing game.",
    "Paint it as a finished, detailed battle map seen straight from above (orthographic, strict 90-degree top-down view, no perspective, no horizon), keeping the layout exactly:",
    "every wall, door, window and object stays at the same place, size and angle, and the framing stays the same (do not zoom, crop, shift, rotate or mirror anything).",
    "Legend: thick black lines are walls (paint solid walls exactly along them, the same thickness or slightly thicker); orange bars are doors in those walls;",
    "light-blue bars are windows; purple dashes over a wall mark a secret door: paint it as ordinary wall; thin grey lines are low walls, fences or railings;",
    "white is floor or open ground; blue outlined shapes with a word are objects or areas: the word (often Polish) names what to paint there, filling that shape at that size;",
    "yellow dots are light sources (lamps, torches, candles, braziers): paint a fitting light there with its warm glow;",
    "the thin magenta grid is only a ruler of the game grid; the plain grey border outside the plan is padding: continue the surroundings into it.",
    "Remove every schematic mark from the result: no grid, no words, letters or labels, no legend colours, no blue outlines, no dots.",
    "Consistent scale (a person fills about one square), even lighting with soft shadows, rich detail.",
    "{description}"
  ].join(" "),
  // 664bab5 (room names)
  [
    "The image is a schematic floor plan of a top-down battle map for a tabletop role-playing game.",
    "Paint it as a finished, detailed battle map seen straight from above (orthographic, strict 90-degree top-down view, no perspective, no horizon), keeping the layout exactly:",
    "every wall, door, window and object stays at the same place, size and angle, and the framing stays the same (do not zoom, crop, shift, rotate or mirror anything).",
    "Legend: thick black lines are walls (paint solid walls exactly along them, the same thickness or slightly thicker); orange bars are doors in those walls;",
    "light-blue bars are windows; purple dashes over a wall mark a secret door: paint it as ordinary wall; thin grey lines are low walls, fences or railings;",
    "white is floor or open ground; blue outlined shapes with a word are objects or areas: the word (often Polish) names what to paint there, filling that shape at that size;",
    "a grey italic word with no outline names the room it stands in (e.g. kitchen, bedroom): paint that room's floor and furnishings to fit it;",
    "yellow dots are light sources (lamps, torches, candles, braziers): paint a fitting light there with its warm glow;",
    "the thin magenta grid is only a ruler of the game grid; the plain grey border outside the plan is padding: continue the surroundings into it.",
    "Remove every schematic mark from the result: no grid, no words, letters or labels, no legend colours, no blue outlines, no dots.",
    "Consistent scale (a person fills about one square), even lighting with soft shadows, rich detail.",
    "{description}"
  ].join(" ")
]);
const normTpl = (t) => String(t ?? "").replace(/\s+/g, " ").trim();
const LEGACY_SET = new Set(LEGACY_SKETCH_PROMPTS.map(normTpl));
/** Is the template an earlier default (whitespace-insensitive)? */
export const isLegacySketchPrompt = (t) => LEGACY_SET.has(normTpl(t));

/** Max lines of the openings list (a huge castle still keeps the prompt short; the picture shows the rest). */
export const OPENINGS_MAX = 60;

/**
 * The exact openings of a layout as text (BatlGrid's openingsSummary): doors, gates and windows by their grid corners
 * (squares from the top-left, x east, y south); secret doors are left out (painted as wall).
 * @returns {string} "" when there is none
 */
export function openingsText(layout) {
  layout = canonicalLayout(layout);
  const f = (x, y) => pxToSquares(layout, x, y).map((v) => Math.round(v * 100) / 100).join(",");
  const S = layout.grid.size;
  // one entry per opening: the chords of a door on a curve are one door (from its first to its last end)
  const ws = openingRuns((layout.walls ?? []).filter((w) => ["door", "gate", "window"].includes(w.kind)))
    .map((r) => ({ w: r, a: f(...r.a), b: f(...r.b), len: r.pieces.reduce((s, w) => s + Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]), 0) / S }));
  if (!ws.length) return "";
  const doors = ws.filter((x) => x.w.kind !== "window").length, windows = ws.length - doors;
  const lines = [`Exact openings (grid squares, origin top-left of the map, x east, y south): ${doors} door${doors === 1 ? "" : "s"}, ${windows} window${windows === 1 ? "" : "s"}. Render exactly these, at exactly these positions, all shut. Every other stretch of wall is solid.`];
  for (const x of ws.slice(0, OPENINGS_MAX)) {
    const what = x.w.kind === "window" ? "window" : x.w.kind === "gate" ? "wide gate" : x.len > 1.5 ? "double door" : "single door";
    lines.push(`- CLOSED ${what} from grid corner (${x.a}) to (${x.b})`);
  }
  if (ws.length > OPENINGS_MAX) lines.push(`- (${ws.length - OPENINGS_MAX} more, as drawn)`);
  return lines.join("\n");
}

/**
 * The perspective note of the {description} field (central perspective paints; "" for flat). It overrides the template's
 * strict top-down VIEW rule, which says so ("unless the notes at the end ask for CENTRAL PERSPECTIVE").
 */
export function perspectiveText(view) {
  if (view?.mode !== "perspective") return "";
  const pc = (v) => Math.round((Number(v) || 0) * 100);
  return ["VIEW: CENTRAL PERSPECTIVE (this replaces the strict top-down rule above): one camera high above the point",
    `${pc(view.cx)}% across and ${pc(view.cy)}% down the map, looking straight down, like a photo of a model taken from above.`,
    "The plan is already drawn in this perspective: every wall band and every object's outline is where its TOP is seen, and the",
    "plain mid-grey four-sided faces between a thing's footprint and its top are its visible SIDES: the inner faces of walls (paint",
    "the wall's material on them, with the door leaves and window panes drawn in them) and the sides of furniture, machines and",
    "buildings, leaning outward from that point, more the farther from it and the taller the thing. Paint exactly these leaning",
    "sides and tops; every footprint, where the sides meet the floor, stays exactly in place; things near the centre show almost",
    "only their tops; floors, roads, water and rugs stay flat; trees show their crowns only."].join(" ");
}

/** The terrain note of the {description} (sketch-persp.mjs terrainModel): what the banks and ramps on the plan are, or "". */
export function terrainText(layout) {
  const tm = terrainModel(canonicalLayout(layout));
  if (!tm.areas.length && !tm.ramps.length) return "";
  const sq = (v) => `${Math.round(Math.abs(v) * 10) / 10} square${Math.abs(v) === 1 ? "" : "s"}`;
  const areas = tm.areas.map((t) => `${t.o.label} (${t.e > 0 ? "raised" : "sunken"} ${sq(t.e)})`);
  const ramps = tm.ramps.map((r) => `${r.o.label} (${Math.abs(r.zb - r.za) < 0.05 ? "level" : `climbing ${sq(r.zb - r.za)}`})`);
  return ["TERRAIN: the light grey bands with short dark hachures are earth BANKS: slopes from an area's outline (their foot) to its",
    "dashed or level top; paint them as steep grassy or earthen slopes, never as walls or paths.",
    areas.length ? `Raised and sunken ground: ${areas.join(", ")}: a mound or platform stands up, a ditch, moat or pit is dug down.` : "",
    ramps.length ? `Ramps and bridges (planks across them) between the levels: ${ramps.join(", ")}.` : "",
    "The numbers after these words (+2, −1) are heights: never paint numbers."].filter(Boolean).join(" ");
}

/** What the scene's paint view hides (schematicOps `hidden`; flat: nothing). Pure: no words laid out, no picture. */
export function perspectiveHidden(layout, view = layout?.view) {
  if (view?.mode !== "perspective") return [];
  const frame = planFrame({ rect: layout.rect, outW: 1024, outH: Math.max(64, Math.round(1024 * layout.rect.h / Math.max(1, layout.rect.w))) });
  return schematicOps(layout, frame, { perspective: view, labels: false, grid: false, lights: false }).hidden;
}

/** The wall-word note of the {description} (wallRuns): which runs are named, or "". */
export function wallWordsText(layout) {
  const runs = wallRuns(canonicalLayout(layout)?.walls ?? []).filter((r) => r.label);
  if (!runs.length) return "";
  // fix 2026-12-09 (alleys test: a named "chain-link fence" came back left out or as a stone ledge in all three styles): each
  // named run with the mark it is drawn as, and what "exactly that structure" excludes
  const named = new Map();
  for (const r of runs) { const k = r.label.toLowerCase(); if (!named.has(k)) named.set(k, { label: r.label, marks: new Set() }); named.get(k).marks.add(r.seeThrough ? WALL_MARK_WORDS.seeThrough : WALL_MARK_WORDS[r.kind] ?? WALL_MARK_WORDS.wall); }
  const order = Object.values(WALL_MARK_WORDS);
  const list = [...named.values()].map((n) => `${n.label} (${[...n.marks].sort((x, y) => order.indexOf(x) - order.indexOf(y)).join(", ")})`).join("; ");
  return `Walls named on the plan (dark italic capitals beside a run of wall or fence): ${list}. Paint each named run as exactly that structure, with its own material and build, all along that run and nowhere else: a see-through one (a chain-link fence, wire, a railing, bars) shows the ground through it, a hedge is a hedge, a palisade is a row of stakes; never a solid wall, ledge or kerb of another material, never left out. Unnamed walls are walls fitting the place. Never paint these words.`;
}
/** How each wall kind is drawn on the plan (the named-walls note says which mark a word belongs to; listed in this order). */
// v5: a see-through fence (sketch-layout seeThrough) is drawn as a thin line with posts, not the double line
export const WALL_MARK_WORDS = Object.freeze({ wall: "a wall band", secret: "a wall band", low: "a thin double line", seeThrough: "a thin line with posts", bars: "a line with cross ticks", door: "a door", gate: "a gate", window: "a window" });

/**
 * The {description} field: the GM's words, the scale, the rooms, the labels on the plan, the things overhead, the view, the
 * terrain, the wall words, the exact openings. `overhead` (fix 2026-12-09, alleys test: dashed fire escapes came back as
 * dumpsters, a grate, a fence or ladders) = the labels of the things overhead, listed apart as raised structures.
 * v5 (fix 2026-12-09, second alleys run): `areas` = the ground areas' labels, listed apart as flush surfaces (their edges were
 * painted as fences along the frontage and across an alley mouth); `posts` / `appliances` = the things seen only from their
 * tops (sketch-layout viewClass: a lamp post lay down in the flat paints, washers showed portholes), each with what its top is.
 */
export function sketchDescription({ gm = "", labels = [], grid = null, rooms = [], openings = "", view = null, terrain = "", walls = "", overhead = [], areas = [], posts = [], appliances = [] } = {}) {
  const parts = [];
  const t = String(gm ?? "").trim();
  if (t) parts.push(`The place: ${t.replace(/[.\s]+$/, "")}.`);
  if (grid?.distance) parts.push(`One grid square is ${grid.distance} ${grid.units || "ft"}.`);
  if (rooms.length) parts.push(`Rooms named on the plan (grey words): ${rooms.join(", ")}.`);
  if (labels.length) parts.push(`Words written on the plan (paint these things, never the words): ${labels.join(", ")}.`);
  if (posts.length) parts.push(`Seen only from their tops (a ring with a dot on the plan): ${posts.join(", ")}: each is only its small round top (a lamp head with its glow, or a cap), its pole hidden straight below it, never a pole lying on the ground.`);
  if (appliances.length) parts.push(`Appliances seen only from their tops (a dark strip along the back on the plan): ${appliances.join(", ")}: flat tops and lids with the controls along the back edge, never front doors, round glass portholes or dials.`);
  if (areas.length) parts.push(`Ground areas (dotted edges on the plan: surfaces flush with the ground, never fences, walls or barriers): ${areas.join(", ")}.`);
  if (overhead.length) parts.push(`Overhead (hatched plates in dashed teal outlines: raised structures seen from above, each exactly what its word says, exactly in its own outline and against the wall it touches, over the ground or floor under it): ${overhead.join(", ")}.`);
  const pv = perspectiveText(view);
  if (pv) parts.push(pv);
  if (terrain) parts.push(terrain);
  if (walls) parts.push(walls);
  const out = parts.join(" ");
  return openings ? (out ? `${out}\n${openings}` : openings) : out;
}
