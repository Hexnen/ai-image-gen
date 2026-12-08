// 2026-12-08 "Mapa ze szkicu": the schematic picture the model paints over, and the prompt that explains it (pure:
// dev/test-sketch.mjs). BatlGrid's recipe: white floor, thick black wall lines (~7% of a square), doors / windows as bars
// in their own colours, light sources as dots, objects as outlined shapes with a word in them, a magenta grid as a ruler,
// plain grey padding around the scene. The prompt's legend names exactly these colours: change one, change the other.
// schematicOps() turns a layout (sketch-layout.mjs) into a list of drawing operations in schematic px; paintOps() runs
// them on any 2D context (OffscreenCanvas in the browser; a recording stub in the tests), so the geometry is testable.
import { toImage } from "./sketch-frame.mjs";
import { GRID_SQUARE, pxToSquares } from "./sketch-layout.mjs";
import { shapePoly, stackDepths, ellipsePoints, polyInside, openingRuns } from "./agent/geometry.mjs";
import { layoutLabels, LINE_H } from "./sketch-labels.mjs";

export const SKETCH_TYPE_KEY = "moinens-ai-gen.sketch-map";

export const COLORS = Object.freeze({
  pad: "#9a9a9a",       // outside the scene (padding up to the model's proportions)
  floor: "#ffffff",
  wall: "#000000",
  door: "#ff7a00",      // orange bar (a seam across a double door / between the leaves of a gate)
  seam: "#3a3a3a",
  window: "#00b7ff",    // light-blue bar
  secret: "#a020f0",    // purple dashes over a wall
  low: "#7a7a7a",       // thin grey line
  bars: "#2f2f2f",      // thin dark line with cross ticks
  grid: "#ff00ff",
  objFill: "#dbe8ff",
  objStroke: "#1f4fd8",
  objText: "#0b2a8a",
  areaFill: "#e9f3dd",  // ground areas / floor coverings (road, plaza, garden, water, rug)
  areaStroke: "#5f8f3f",
  areaText: "#24451a",
  overhead: "#0f766e",  // things overhead: dashed teal outline, no fill
  roomText: "#6e6e6e",  // room names: grey words with no outline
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
  object: Object.freeze(["#dbe8ff", "#b5cdfb", "#8fb1f2", "#7aa0ea"]),
  floor: Object.freeze(["#e9f3dd", "#d2e6bb", "#bad898", "#a6cb7f"])
});
export const shadeOf = (layer, depth) => { const s = STACK_SHADES[layer === "floor" ? "floor" : "object"]; return s[Math.min(s.length - 1, Math.max(0, depth | 0))]; };

/** Sizes as a share of one grid square in the schematic (with a floor in px so a dense map stays legible). */
export const SIZES = Object.freeze({
  // doors and windows only a little thicker than the wall (BatlGrid: "flush in the wall, the same thickness")
  wall: [0.07, 3], door: [0.12, 5], window: [0.1, 4], low: [0.035, 2], bars: [0.03, 2], grid: [0.012, 1], objStroke: [0.03, 2],
  light: [0.11, 4], label: [0.32, 10]
});
const size = (S, [frac, min]) => Math.max(min, S * frac);

/** Default options: the grid ruler and the light dots on. */
export const RENDER_DEFAULTS = Object.freeze({ grid: true, lights: true, labels: true, objects: true, rooms: true, gaps: false });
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

/** The room's outline in canvas px (rect, ellipse ring, polygon). */
const roomPoly = (r) => (r.shape === "polygon" && r.points?.length >= 3 ? r.points : r.shape === "ellipse" ? ellipsePoints({ x: r.x, y: r.y, w: r.w, h: r.h, step: Math.max(r.w, r.h) / 24 }) : [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]]);

/**
 * The drawing operations of a schematic.
 * @param {object} layout  readLayout()
 * @param {object} frame   planFrame()
 * @param {{grid?:boolean, lights?:boolean, labels?:boolean, objects?:boolean, rooms?:boolean, wallsOnly?:boolean,
 *   minLabelPx?:number, labelScale?:number, measure?:(text:string, px:number)=>number}} [opts]
 *   rooms: room names (grey words, no outline) inside their room, at its visual centre clear of the furniture
 *   wallsOnly: walls (all kinds, black) on white, nothing else (the drift measurement's reference)
 *   minLabelPx / labelScale: bigger words (the agent's own view: readable at 1,024 px); measure: the real font's width
 * @returns {{ops:object[], square:number, sizes:object, labels:Map}}  square = one grid square in schematic px
 */
export function schematicOps(layout, frame, opts = {}) {
  const o = { ...RENDER_DEFAULTS, ...opts };
  const S = layout.grid.size * frame.k;
  const sz = Object.fromEntries(Object.entries(SIZES).map(([k, v]) => [k, size(S, v)]));
  const P = (x, y) => toImage(frame, x, y);
  const ops = [];
  ops.push({ op: "rect", x: 0, y: 0, w: frame.outW, h: frame.outH, fill: o.wallsOnly ? COLORS.floor : COLORS.pad });
  ops.push({ op: "rect", x: frame.ox, y: frame.oy, w: frame.cw, h: frame.ch, fill: COLORS.floor });
  if (o.wallsOnly) {
    // an open passage is painted as open floor: not in the drift reference either
    for (const w of layout.walls) if (w.kind !== "gap") ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: w.kind === "low" || w.kind === "bars" ? sz.low : sz.wall, color: COLORS.wall, cap: "round" });
    return { ops, square: S, sizes: sz, labels: new Map() };
  }
  // the content is clipped to the scene rectangle (a wall drawn past the scene edge must not paint the padding)
  ops.push({ op: "clip", x: frame.ox, y: frame.oy, w: frame.cw, h: frame.ch });
  if (o.grid && layout.grid.type === GRID_SQUARE && S >= 4) {
    const x0 = frame.ox, y0 = frame.oy, x1 = frame.ox + frame.cw, y1 = frame.oy + frame.ch;
    for (let i = 0; i * S <= frame.cw + 0.5; i++) ops.push({ op: "line", a: [x0 + i * S, y0], b: [x0 + i * S, y1], width: sz.grid, color: COLORS.grid, alpha: 0.55, grid: true });
    for (let j = 0; j * S <= frame.ch + 0.5; j++) ops.push({ op: "line", a: [x0, y0 + j * S], b: [x1, y0 + j * S], width: sz.grid, color: COLORS.grid, alpha: 0.55, grid: true });
  }
  // shapes: ground areas first, then furniture by stacking level (a shape standing on another is drawn after it, a shade deeper)
  const objects = o.objects ? layout.objects : [];
  const polys = objects.map((ob) => shapePoly(ob).map(([x, y]) => P(x, y)));
  const depths = stackDepths(objects.map((ob, i) => ({ poly: polys[i], layer: ob.layer })));
  const rank = (ob) => (ob.layer === "floor" ? 0 : ob.layer === "overhead" ? 2 : 1);
  const order = objects.map((ob, i) => i).sort((a, b) => rank(objects[a]) - rank(objects[b]) || depths[a] - depths[b] || a - b);
  const shapeOp = (ob, i) => {
    const [cx, cy] = P(ob.x + ob.w / 2, ob.y + ob.h / 2);
    const floor = ob.layer === "floor", over = ob.layer === "overhead";
    const shape = { op: "shape", kind: ob.shape, cx, cy, w: ob.w * frame.k, h: ob.h * frame.k, rotation: ob.rotation || 0, id: ob.id, layer: ob.layer ?? "object", depth: depths[i],
      fill: over ? null : shadeOf(ob.layer, depths[i]), stroke: floor ? COLORS.areaStroke : over ? COLORS.overhead : COLORS.objStroke,
      width: over ? sz.objStroke * 1.4 : floor ? sz.objStroke * 0.8 : sz.objStroke, ...(floor || over ? { dash: [S * 0.18, S * 0.12] } : {}) };
    if (ob.shape === "polygon") shape.points = ob.points.map(([x, y]) => P(x, y));
    return shape;
  };
  for (const i of order) if (rank(objects[i]) < 2) ops.push(shapeOp(objects[i], i));
  const byKind = (k) => layout.walls.filter((w) => w.kind === k);
  for (const w of byKind("low")) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: sz.low, color: COLORS.low, cap: "round" });
  // bars: a thin dark line with short ticks across it every quarter square
  for (const w of byKind("bars")) {
    const a = P(...w.a), b = P(...w.b), L = segLen(a, b) || 1, u = [(b[0] - a[0]) / L, (b[1] - a[1]) / L], n = [-u[1], u[0]], t = S * 0.09;
    ops.push({ op: "line", a, b, width: sz.bars, color: COLORS.bars, cap: "butt", kind: "bars" });
    for (let d = S * 0.125; d < L; d += S * 0.25) { const m = [a[0] + u[0] * d, a[1] + u[1] * d]; ops.push({ op: "line", a: [m[0] - n[0] * t, m[1] - n[1] * t], b: [m[0] + n[0] * t, m[1] + n[1] * t], width: sz.bars, color: COLORS.bars, cap: "butt", tick: true }); }
  }
  // secret doors are walls in the picture (with purple dashes on top, below)
  for (const w of [...byKind("wall"), ...byKind("secret")]) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: sz.wall, color: COLORS.wall, cap: "round" });
  for (const w of byKind("window")) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: sz.window, color: COLORS.window, cap: "butt" });
  for (const w of [...byKind("door"), ...byKind("gate")]) {
    const a = P(...w.a), b = P(...w.b);
    ops.push({ op: "line", a, b, width: sz.door, color: COLORS.door, cap: "butt", kind: w.kind });
    const L = segLen(a, b) || 1, n = [-(b[1] - a[1]) / L, (b[0] - a[0]) / L], h = sz.door * 0.55;
    for (const m of doorSeams(a, b, S, w.kind)) ops.push({ op: "line", a: [m[0] - n[0] * h, m[1] - n[1] * h], b: [m[0] + n[0] * h, m[1] + n[1] * h], width: Math.max(1, sz.wall * 0.4), color: COLORS.seam, cap: "butt", seam: true });
  }
  for (const w of byKind("secret")) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: sz.wall * 2.2, color: COLORS.secret, cap: "butt", dash: [sz.wall * 2, sz.wall * 2] });
  // open passages (gaps): only in the agent's view, a dotted grey line (the painter gets open floor there)
  if (o.gaps) for (const w of byKind("gap")) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: sz.low, color: COLORS.gap, cap: "butt", dash: [sz.low * 1.2, sz.low * 2], kind: "gap" });
  // things overhead over the walls (a gantry crane spans the hall)
  for (const i of order) if (rank(objects[i]) === 2) ops.push(shapeOp(objects[i], i));
  const dots = [];
  if (o.lights) {
    for (const l of layout.lights) {
      const [x, y] = P(l.x, l.y);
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
    const walls = layout.walls.filter((w) => w.kind !== "gap").map((w) => ({ a: P(...w.a), b: P(...w.b) }));
    const area = (p) => { let s = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) s += (p[j][0] + p[i][0]) * (p[j][1] - p[i][1]); return Math.abs(s) / 2; };
    const onTop = (i) => objects.map((ob, j) => j).filter((j) => j !== i && objects[j].layer !== "overhead" && depths[j] > depths[i] && polyInside(polys[j], polys[i], 2)).map((j) => polys[j]);
    const objItems = objects.map((ob, i) => ({ i, ob, a: area(polys[i]) }));
    for (const r of [...objItems.filter((x) => (x.ob.layer ?? "object") === "object").sort((x, y) => x.a - y.a || x.i - y.i),
      ...objItems.filter((x) => x.ob.layer === "overhead"), ...objItems.filter((x) => x.ob.layer === "floor").sort((x, y) => x.a - y.a || x.i - y.i)]) {
      const { ob, i } = r;
      const h = ob.h * frame.k;
      // beside its thing, a word must not cover the other things (furniture, things overhead; ground areas lie under words)
      const others = (ob.layer ?? "object") === "floor" ? [] : objects.map((x, j) => j).filter((j) => j !== i && objects[j].layer !== "floor").map((j) => polys[j]);
      items.push({ id: `o:${ob.id}:${i}`, text: ob.label, poly: polys[i], px: Math.min(lbl * 1.6, Math.max(lbl, h * 0.3)), minPx: Math.max(minPx, sz.label * OBJECT_MIN_LABEL, OBJECT_MIN_PX), avoid: onTop(i), others, inside: false,
        color: ob.layer === "floor" ? COLORS.areaText : ob.layer === "overhead" ? COLORS.overhead : COLORS.objText, srcId: ob.id, order: i });
    }
    if (o.rooms) {
      // a room's name stays clear of the furniture and of the outlines of things overhead (a mezzanine's dashed edge)
      const furniture = polys;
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
      ops.push({ op: "text", text: it.text, lines: p.lines, cx: p.cx, cy: p.cy, px: p.px, minPx: Math.min(p.px, it.minPx), maxW: p.w * 1.08 + 2, lineH: p.px * LINE_H, color: it.color, ...(it.italic ? { italic: true } : {}), id: it.srcId, fits: p.fits });
    }
  }
  ops.push({ op: "unclip" });
  return { ops, square: S, sizes: sz, labels };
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
    if (p.op === "clip") { ctx.save(); ctx.beginPath(); ctx.rect(p.x, p.y, p.w, p.h); ctx.clip(); continue; }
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
      ctx.beginPath();
      if (p.kind === "polygon") {
        // points are already in schematic px; a rotated polygon turns around its box centre
        ctx.translate(p.cx, p.cy); ctx.rotate((p.rotation * Math.PI) / 180); ctx.translate(-p.cx, -p.cy);
        p.points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.closePath();
      } else {
        ctx.translate(p.cx, p.cy); ctx.rotate((p.rotation * Math.PI) / 180);
        if (p.kind === "ellipse") ctx.ellipse(0, 0, p.w / 2, p.h / 2, 0, 0, Math.PI * 2);
        else ctx.rect(-p.w / 2, -p.h / 2, p.w, p.h);
      }
      if (p.fill) { ctx.fillStyle = p.fill; ctx.fill(); }
      ctx.setLineDash?.(p.dash ?? []);
      ctx.strokeStyle = p.stroke; ctx.lineWidth = p.width; ctx.lineJoin = "round"; ctx.stroke();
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
      const font = (n) => `${p.italic ? "italic " : "bold "}${Math.round(n)}px ${LABEL_FONT}`;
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
 * words + the exact openings + the list of labels (sketchDescription). The legend matches COLORS. v2 (2026-12-08): the
 * door / window wording of BatlGrid's architectural indicators (closed, flush, same thickness, exact count, every other
 * stretch solid), ground areas, things overhead, bars, gates, stacking shades, and lighting that agrees with the scene's
 * light sources (lit only where the dots are; open ground by daylight).
 */
export const SKETCH_PROMPT = [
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
].join(" ");

/**
 * Earlier defaults of the template (problem 15 of the Sonnet retest: a type saved with an old default kept painting with the
 * old legend: no ground areas, things overhead, bars or gates). A saved template equal to one of these (whitespace aside) is
 * replaced by the current default at start (sketch-entry.mjs); a GM's own template is never touched. Add the current default
 * here whenever SKETCH_PROMPT changes.
 */
export const LEGACY_SKETCH_PROMPTS = Object.freeze([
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

/** The {description} field: the GM's words, the scale, the rooms, the labels on the plan, the exact openings. */
export function sketchDescription({ gm = "", labels = [], grid = null, rooms = [], openings = "" } = {}) {
  const parts = [];
  const t = String(gm ?? "").trim();
  if (t) parts.push(`The place: ${t.replace(/[.\s]+$/, "")}.`);
  if (grid?.distance) parts.push(`One grid square is ${grid.distance} ${grid.units || "ft"}.`);
  if (rooms.length) parts.push(`Rooms named on the plan (grey words): ${rooms.join(", ")}.`);
  if (labels.length) parts.push(`Words written on the plan (paint these things, never the words): ${labels.join(", ")}.`);
  const out = parts.join(" ");
  return openings ? (out ? `${out}\n${openings}` : openings) : out;
}
