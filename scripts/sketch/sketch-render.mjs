// 2026-12-08 "Mapa ze szkicu": the schematic picture the model paints over, and the prompt that explains it (pure:
// dev/test-sketch.mjs). BatlGrid's recipe: white floor, thick black wall lines (~7% of a square), doors / windows as bars
// in their own colours, light sources as dots, objects as outlined shapes with a word in them, a magenta grid as a ruler,
// plain grey padding around the scene. The prompt's legend names exactly these colours: change one, change the other.
// schematicOps() turns a layout (sketch-layout.mjs) into a list of drawing operations in schematic px; paintOps() runs
// them on any 2D context (OffscreenCanvas in the browser; a recording stub in the tests), so the geometry is testable.
import { toImage } from "./sketch-frame.mjs";
import { GRID_SQUARE } from "./sketch-layout.mjs";

export const SKETCH_TYPE_KEY = "moinens-ai-gen.sketch-map";

export const COLORS = Object.freeze({
  pad: "#9a9a9a",       // outside the scene (padding up to the model's proportions)
  floor: "#ffffff",
  wall: "#000000",
  door: "#ff7a00",      // orange bar
  window: "#00b7ff",    // light-blue bar
  secret: "#a020f0",    // purple dashes over a wall
  low: "#7a7a7a",       // thin grey line
  grid: "#ff00ff",
  objFill: "#dbe8ff",
  objStroke: "#1f4fd8",
  objText: "#0b2a8a",
  roomText: "#6e6e6e",  // room names: grey words with no outline
  light: "#ffd400",
  lightRing: "#f0a000"
});

/** Sizes as a share of one grid square in the schematic (with a floor in px so a dense map stays legible). */
export const SIZES = Object.freeze({
  wall: [0.07, 3], door: [0.24, 6], window: [0.16, 5], low: [0.035, 2], grid: [0.012, 1], objStroke: [0.03, 2],
  light: [0.11, 4], label: [0.32, 10]
});
const size = (S, [frac, min]) => Math.max(min, S * frac);

/** Default options: the grid ruler and the light dots on. */
export const RENDER_DEFAULTS = Object.freeze({ grid: true, lights: true, labels: true, objects: true, rooms: true });

/**
 * The drawing operations of a schematic.
 * @param {object} layout  readLayout()
 * @param {object} frame   planFrame()
 * @param {{grid?:boolean, lights?:boolean, labels?:boolean, objects?:boolean, rooms?:boolean, wallsOnly?:boolean}} [opts]
 *   rooms: room names (grey words, no outline) near the top of their room
 *   wallsOnly: walls (all kinds, black) on white, nothing else (the drift measurement's reference)
 * @returns {{ops:object[], square:number, sizes:object}}  square = one grid square in schematic px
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
    for (const w of layout.walls) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: w.kind === "low" ? sz.low : sz.wall, color: COLORS.wall, cap: "round" });
    return { ops, square: S, sizes: sz };
  }
  // the content is clipped to the scene rectangle (a wall drawn past the scene edge must not paint the padding)
  ops.push({ op: "clip", x: frame.ox, y: frame.oy, w: frame.cw, h: frame.ch });
  if (o.grid && layout.grid.type === GRID_SQUARE && S >= 4) {
    const x0 = frame.ox, y0 = frame.oy, x1 = frame.ox + frame.cw, y1 = frame.oy + frame.ch;
    for (let i = 0; i * S <= frame.cw + 0.5; i++) ops.push({ op: "line", a: [x0 + i * S, y0], b: [x0 + i * S, y1], width: sz.grid, color: COLORS.grid, alpha: 0.55, grid: true });
    for (let j = 0; j * S <= frame.ch + 0.5; j++) ops.push({ op: "line", a: [x0, y0 + j * S], b: [x1, y0 + j * S], width: sz.grid, color: COLORS.grid, alpha: 0.55, grid: true });
  }
  // room names first (under everything else): a grey word with no outline, at the first free spot of the room's rectangle
  // (top, middle, bottom, then the corners) so an object placeholder does not hide it
  if (o.rooms && o.labels) {
    const sq = layout.grid.size;
    const boxes = (o.objects ? layout.objects : []).map((ob) => [ob.x, ob.y, ob.x + ob.w, ob.y + ob.h]);
    for (const r of layout.rooms ?? []) {
      const px = Math.min(sz.label * 1.3, Math.max(sz.label * 0.8, r.h * frame.k * 0.12));
      const halfW = Math.min(r.w * 0.45, (r.label.length * px * 0.3) / frame.k + sq * 0.1), halfH = Math.min(r.h / 2, (px * 0.7) / frame.k);
      const dy = Math.min(r.h / 2, Math.max(sq * 0.45, halfH + sq * 0.1));
      const cx = r.x + r.w / 2, left = r.x + Math.min(r.w / 2, halfW + sq * 0.1), right = r.x + r.w - Math.min(r.w / 2, halfW + sq * 0.1);
      const spots = [[cx, r.y + dy], [cx, r.y + r.h / 2], [cx, r.y + r.h - dy], [left, r.y + dy], [right, r.y + dy], [left, r.y + r.h - dy], [right, r.y + r.h - dy]];
      const free = (x, y) => !boxes.some(([x0, y0, x1, y1]) => x + halfW > x0 && x - halfW < x1 && y + halfH > y0 && y - halfH < y1);
      const [ax, ay] = spots.find(([x, y]) => free(x, y)) ?? spots[0];
      const [tx, ty] = P(ax, ay);
      ops.push({ op: "text", text: r.label, cx: tx, cy: ty, maxW: Math.max(r.w * frame.k * 0.9, S), px, minPx: Math.max(9, sz.label * 0.5), color: COLORS.roomText, italic: true, id: r.id });
    }
  }
  const objects = o.objects ? layout.objects : [];
  for (const ob of objects) {
    const [cx, cy] = P(ob.x + ob.w / 2, ob.y + ob.h / 2);
    const shape = { op: "shape", kind: ob.shape, cx, cy, w: ob.w * frame.k, h: ob.h * frame.k, rotation: ob.rotation || 0, fill: COLORS.objFill, stroke: COLORS.objStroke, width: sz.objStroke, id: ob.id };
    if (ob.shape === "polygon") shape.points = ob.points.map(([x, y]) => P(x, y));
    ops.push(shape);
  }
  const byKind = (k) => layout.walls.filter((w) => w.kind === k);
  for (const w of byKind("low")) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: sz.low, color: COLORS.low, cap: "round" });
  // secret doors are walls in the picture (with purple dashes on top, below)
  for (const w of [...byKind("wall"), ...byKind("secret")]) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: sz.wall, color: COLORS.wall, cap: "round" });
  for (const w of byKind("window")) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: sz.window, color: COLORS.window, cap: "butt" });
  for (const w of byKind("door")) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: sz.door, color: COLORS.door, cap: "butt" });
  for (const w of byKind("secret")) ops.push({ op: "line", a: P(...w.a), b: P(...w.b), width: sz.wall * 2.2, color: COLORS.secret, cap: "butt", dash: [sz.wall * 2, sz.wall * 2] });
  if (o.lights) {
    for (const l of layout.lights) {
      const [x, y] = P(l.x, l.y);
      ops.push({ op: "circle", cx: x, cy: y, r: sz.light, fill: COLORS.light, stroke: COLORS.lightRing, width: Math.max(1, sz.light * 0.25) });
    }
  }
  if (o.labels) {
    for (const ob of objects) {
      const [cx, cy] = P(ob.x + ob.w / 2, ob.y + ob.h / 2);
      // a label reads horizontally even on a rotated shape; it may not fill more than the shape's box
      ops.push({ op: "text", text: ob.label, cx, cy, maxW: Math.max(ob.w * frame.k * 0.92, S * 0.9), px: Math.min(sz.label * 1.6, Math.max(sz.label, ob.h * frame.k * 0.3)), minPx: Math.max(9, sz.label * 0.55), color: COLORS.objText, id: ob.id });
    }
  }
  ops.push({ op: "unclip" });
  return { ops, square: S, sizes: sz };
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
      ctx.fillStyle = p.fill; ctx.fill();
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
      ctx.font = font(px);
      const wide = ctx.measureText(p.text).width;
      if (wide > p.maxW) { px = Math.max(p.minPx, px * (p.maxW / wide)); ctx.font = font(px); }
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      // a white halo keeps the word readable over the grid and walls
      ctx.lineJoin = "round"; ctx.lineWidth = Math.max(2, px * 0.22); ctx.strokeStyle = "#ffffff"; ctx.strokeText(p.text, p.cx, p.cy);
      ctx.fillStyle = p.color; ctx.fillText(p.text, p.cx, p.cy);
    }
  }
  return ctx;
}

/**
 * Default template of the "Map from sketch" type (EN, GM-editable in its Image tab). Fields: {description} = the GM's
 * words + the list of labels (sketchDescription). The legend matches COLORS.
 */
export const SKETCH_PROMPT = [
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
].join(" ");

/** The {description} field: the GM's words, then the labels on the plan (helps the model read and then drop them). */
export function sketchDescription({ gm = "", labels = [], grid = null, rooms = [] } = {}) {
  const parts = [];
  const t = String(gm ?? "").trim();
  if (t) parts.push(`The place: ${t.replace(/[.\s]+$/, "")}.`);
  if (grid?.distance) parts.push(`One grid square is ${grid.distance} ${grid.units || "ft"}.`);
  if (rooms.length) parts.push(`Rooms named on the plan (grey words): ${rooms.join(", ")}.`);
  if (labels.length) parts.push(`Words written on the plan (paint these things, never the words): ${labels.join(", ")}.`);
  return parts.join(" ");
}
