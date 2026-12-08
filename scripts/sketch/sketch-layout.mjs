// 2026-12-08 "Mapa ze szkicu" (owner, after studying Baileywiki's BatlGrid): the GM lays out a map on a scene with plain
// Foundry documents and the AI paints the artwork over that layout. The layout is NEVER sent through the AI as data: it
// is drawn into a schematic picture (sketch-render.mjs) and the walls stay exactly as the GM drew them, so walls, doors
// and lights match the painted picture by construction.
//
// THE LAYOUT MODEL (this file, pure: no Foundry globals, dev/test-sketch.mjs). The sketch is plain documents of the scene:
//  - WallDocument   -> walls; kind by its door / move / sight (wallKind): wall, door, secret, window, low;
//  - AmbientLight   -> light sources (a dot in the schematic: "put a lamp / torch here"); disabled lights are left out;
//  - DrawingDocument with a label -> an object or area placeholder ("stół", "łóżko", "kominek", "woda"…): its shape
//    (rectangle, ellipse, polygon; rotation kept) says where and roughly what shape, its text (or the flag label) says
//    what. Drawings without a label are the GM's own notes and are ignored;
//  - TileDocument flagged `flags.moinens-ai-gen.sketchObject.label` -> a placeholder too (its rectangle);
//  - DrawingDocument flagged `flags.moinens-ai-gen.sketchRoom.label` -> a ROOM name (2026-12-08, sketch agent): its rectangle
//    is the room's extent, its word names the room ("kuchnia", "sala"); the schematic writes the word in grey with no outline,
//    the painter paints the room fittingly. Never an object.
// readLayout() reads those into one small JSON model (canvas px, the scene's own coordinates); the builders below make
// create-data for the same documents, so a tool layer (the planned Claude agent that builds the sketch) creates them
// with scene.createEmbeddedDocuments and reads them back with readLayout. Only documents of the chosen level count
// (a document with no levels belongs to every level).
import { MODULE_ID } from "../constants.mjs";

export const LAYOUT_VERSION = 1;
/** Scene flag with the paint state (sketch-flow.mjs): what was painted, what it replaced, the placeholders put away. */
export const SKETCH_FLAG = "sketch";
/** Drawing / Tile flag marking a placeholder: {label} (a Drawing's own text is used when the flag has no label). */
export const OBJECT_FLAG = "sketchObject";
/** Drawing flag marking a room name: {label} (rect = the room's extent). */
export const ROOM_FLAG = "sketchRoom";
export const WALL_KINDS = Object.freeze(["wall", "door", "secret", "window", "low"]);
export const OBJECT_SHAPES = Object.freeze(["rect", "ellipse", "polygon"]);
/** CONST.EDGE_SENSE_TYPES / WALL_DOOR_TYPES / GRID_TYPES as literals (the tests run without Foundry). */
const SENSE = Object.freeze({ NONE: 0, LIMITED: 10, NORMAL: 20, PROXIMITY: 30, DISTANCE: 40 });
const DOOR = Object.freeze({ NONE: 0, DOOR: 1, SECRET: 2 });
export const GRID_SQUARE = 1;
/** Drawing shape types (ShapeData.TYPES) <-> ours. */
const SHAPE_OF = Object.freeze({ r: "rect", e: "ellipse", c: "ellipse", p: "polygon" });
const TYPE_OF = Object.freeze({ rect: "r", ellipse: "e", polygon: "p" });
/** How a room name looks on the canvas for the GM: a faint dashed frame, no fill, the word in grey. */
export const ROOM_STYLE = Object.freeze({ stroke: "#6b7280", strokeAlpha: 0.5, strokeWidth: 3, text: "#374151" });
/** How a placeholder looks on the canvas for the GM (the schematic has its own colours). */
export const PLACEHOLDER_STYLE = Object.freeze({ fill: "#93c5fd", fillAlpha: 0.35, stroke: "#1d4ed8", strokeWidth: 4, text: "#0b2a6b" });
/** Longest label kept (a word or two; the schematic must stay readable). */
export const LABEL_MAX = 40;

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const r1 = (v) => Math.round(v * 10) / 10;

/** Kind of a wall (plain data or a WallDocument), or null for one that stops nothing a picture shows (sound only). */
export function wallKind(w) {
  const door = num(w?.door, DOOR.NONE);
  if (door === DOOR.SECRET) return "secret";
  if (door === DOOR.DOOR) return "door";
  const move = num(w?.move, SENSE.NORMAL), sight = num(w?.sight, SENSE.NORMAL);
  if (move !== SENSE.NONE && (sight === SENSE.PROXIMITY || sight === SENSE.DISTANCE)) return "window";
  if (move !== SENSE.NONE && sight === SENSE.NORMAL) return "wall";
  // blocks movement but not sight (invisible wall, terrain edge), or sight but not movement (curtain): a low divider
  if (move !== SENSE.NONE || sight !== SENSE.NONE) return "low";
  return null;
}

/** Is a document of a level? (no levels = every level; no level asked = everything) */
export function onLevel(doc, levelId) {
  if (!levelId) return true;
  const L = doc?.levels;
  const size = L instanceof Set ? L.size : Array.isArray(L) ? L.length : 0;
  if (!size) return true;
  return L instanceof Set ? L.has(levelId) : L.includes(levelId);
}

/** The label of a placeholder (flag label, else a Drawing's text), trimmed and shortened; "" = not a placeholder. */
export function placeholderLabel(doc, documentName = doc?.documentName) {
  const f = doc?.flags?.[MODULE_ID]?.[OBJECT_FLAG];
  const fromFlag = typeof f === "object" && f ? String(f.label ?? "") : "";
  const own = documentName === "Tile" ? "" : String(doc?.text ?? "");
  const label = (fromFlag.trim() || own.trim()).replace(/\s+/g, " ");
  if (documentName === "Tile" && !f) return "";
  return label.slice(0, LABEL_MAX);
}

const list = (c) => (c ? (Array.isArray(c) ? c : typeof c[Symbol.iterator] === "function" ? [...c] : c.contents ?? []) : []);

/** The scene rectangle (canvas px; Foundry's sceneRect: padding excluded) and grid of a Scene or plain scene data. */
export function sceneFrame(scene) {
  const d = scene?.dimensions;
  const size = num(d?.size ?? scene?.grid?.size, 100);
  const rect = d && Number.isFinite(d.sceneX)
    ? { x: d.sceneX, y: d.sceneY, w: d.sceneWidth, h: d.sceneHeight }
    : { x: 0, y: 0, w: num(scene?.width, 0), h: num(scene?.height, 0) };
  return {
    rect,
    grid: { size, distance: num(d?.distance ?? scene?.grid?.distance, 5), units: String(scene?.grid?.units ?? "ft"), type: num(scene?.grid?.type, GRID_SQUARE) }
  };
}

/** One placeholder from a Drawing (plain data or document) or a flagged Tile; null when it has no label / no size. */
export function objectOf(doc, documentName = doc?.documentName) {
  if (documentName !== "Tile" && roomFlag(doc)) return null;
  const label = placeholderLabel(doc, documentName);
  if (!label) return null;
  const base = { id: doc._id ?? doc.id ?? "", source: documentName === "Tile" ? "Tile" : "Drawing", label, rotation: num(doc.rotation, 0), hidden: !!doc.hidden };
  if (documentName === "Tile") {
    const w = num(doc.width), h = num(doc.height);
    if (!(w > 0 && h > 0)) return null;
    return { ...base, shape: "rect", x: num(doc.x), y: num(doc.y), w, h };
  }
  const s = doc.shape ?? {};
  const shape = SHAPE_OF[s.type] ?? "rect";
  const x = num(doc.x), y = num(doc.y);
  let w = num(s.width), h = num(s.height);
  if (s.type === "c" && num(s.radius) > 0) { w = h = num(s.radius) * 2; }
  const out = { ...base, shape, x, y, w, h };
  if (shape === "polygon") {
    const p = list(s.points).map(Number);
    if (p.length < 6) return null;
    out.points = [];
    for (let i = 0; i + 1 < p.length; i += 2) out.points.push([r1(x + p[i]), r1(y + p[i + 1])]);
    if (!(w > 0 && h > 0)) {
      const xs = out.points.map((q) => q[0]), ys = out.points.map((q) => q[1]);
      out.w = Math.max(...xs) - Math.min(...xs); out.h = Math.max(...ys) - Math.min(...ys);
    }
  }
  if (!(out.w > 0 && out.h > 0)) return null;
  return out;
}

const roomFlag = (doc) => { const f = doc?.flags?.[MODULE_ID]?.[ROOM_FLAG]; return f && typeof f === "object" ? f : null; };

/** One room name from a flagged Drawing (plain data or document); null when it is not one / has no label or size. */
export function roomOf(doc) {
  const f = roomFlag(doc);
  if (!f) return null;
  const label = (String(f.label ?? "").trim() || String(doc.text ?? "").trim()).replace(/\s+/g, " ").slice(0, LABEL_MAX);
  const w = num(doc.shape?.width), h = num(doc.shape?.height);
  if (!label || !(w > 0 && h > 0)) return null;
  return { id: doc._id ?? doc.id ?? "", label, x: num(doc.x), y: num(doc.y), w, h, hidden: !!doc.hidden };
}

/**
 * The layout of a scene (a Scene document or plain data with dimensions / grid / walls / lights / drawings / tiles).
 * @param {object} scene
 * @param {{levelId?:string, extraObjects?:{documentName:"Drawing"|"Tile", data:object}[]}} [o]  extraObjects: placeholders
 *   put away by an earlier painting (sketch-flow.mjs keeps them in the scene flag), still part of the sketch
 * @returns {{v:number, rect:{x,y,w,h}, grid:{size,distance,units,type},
 *   walls:{id,kind,a:[number,number],b:[number,number]}[],
 *   lights:{id,x,y,bright,dim,color}[],                   (radii in canvas px)
 *   objects:{id,source,label,shape,x,y,w,h,rotation,points?,hidden}[],
 *   rooms:{id,label,x,y,w,h,hidden}[]}}                   (room names: flagged Drawings, ROOM_FLAG)
 */
export function readLayout(scene, { levelId = "", extraObjects = [] } = {}) {
  const { rect, grid } = sceneFrame(scene);
  const pxPer = grid.size / (grid.distance || 1);
  const walls = [];
  for (const w of list(scene?.walls)) {
    if (!onLevel(w, levelId)) continue;
    const kind = wallKind(w);
    const c = list(w.c).map(Number);
    if (!kind || c.length !== 4 || (c[0] === c[2] && c[1] === c[3])) continue;
    walls.push({ id: w._id ?? w.id ?? "", kind, a: [c[0], c[1]], b: [c[2], c[3]] });
  }
  const lights = [];
  for (const l of list(scene?.lights)) {
    if (!onLevel(l, levelId) || l.hidden) continue;
    const cfg = l.config ?? {};
    lights.push({ id: l._id ?? l.id ?? "", x: num(l.x), y: num(l.y), bright: r1(num(cfg.bright) * pxPer), dim: r1(num(cfg.dim) * pxPer), color: cfg.color ? String(cfg.color) : "" });
  }
  const objects = [], rooms = [];
  for (const d of list(scene?.drawings)) {
    if (!onLevel(d, levelId)) continue;
    const r = roomOf(d);
    if (r) { rooms.push(r); continue; }
    const o = objectOf(d, "Drawing"); if (o) objects.push(o);
  }
  for (const t of list(scene?.tiles)) { if (onLevel(t, levelId)) { const o = objectOf(t, "Tile"); if (o) objects.push(o); } }
  for (const e of extraObjects ?? []) {
    const r = e?.documentName === "Drawing" ? roomOf(e?.data ?? {}) : null;
    if (r) { rooms.push({ ...r, stored: true }); continue; }
    const o = objectOf(e?.data ?? {}, e?.documentName); if (o) objects.push({ ...o, stored: true });
  }
  return { v: LAYOUT_VERSION, rect, grid, walls, lights, objects, rooms };
}

/** Counts per kind (the dialog's summary line, the tool layer's check). */
export function layoutCounts(layout) {
  const c = { walls: 0, doors: 0, secret: 0, windows: 0, low: 0, lights: layout?.lights?.length ?? 0, objects: layout?.objects?.length ?? 0, rooms: layout?.rooms?.length ?? 0 };
  for (const w of layout?.walls ?? []) {
    if (w.kind === "door") c.doors++; else if (w.kind === "secret") c.secret++; else if (w.kind === "window") c.windows++;
    else if (w.kind === "low") c.low++; else c.walls++;
  }
  return c;
}

/** Nothing to paint from: no walls and no placeholders. */
export const layoutEmpty = (layout) => !(layout?.walls?.length || layout?.objects?.length);

/** The room names in reading order, unique. */
export function roomList(layout) {
  const rs = [...(layout?.rooms ?? [])].sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2) || (a.x - b.x));
  return [...new Set(rs.map((r) => r.label))];
}

/** The placeholder labels, unique, in reading order (top to bottom, left to right), with counts: "stół ×2". */
export function labelList(layout) {
  const objs = [...(layout?.objects ?? [])].sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2) || (a.x - b.x));
  const seen = new Map();
  for (const o of objs) seen.set(o.label, (seen.get(o.label) ?? 0) + 1);
  return [...seen].map(([label, n]) => (n > 1 ? `${label} x${n}` : label));
}

// ---------- coordinates for a tool layer (grid squares <-> canvas px) ----------

/** A point given in grid squares from the scene rectangle's top-left corner -> canvas px. */
export const squaresToPx = (layoutOrFrame, col, row) => [layoutOrFrame.rect.x + num(col) * layoutOrFrame.grid.size, layoutOrFrame.rect.y + num(row) * layoutOrFrame.grid.size];
/** Canvas px -> grid squares from the scene rectangle's top-left corner. */
export const pxToSquares = (layoutOrFrame, x, y) => [(num(x) - layoutOrFrame.rect.x) / layoutOrFrame.grid.size, (num(y) - layoutOrFrame.rect.y) / layoutOrFrame.grid.size];

// ---------- create-data builders (the same documents the GM draws by hand) ----------

/** WallDocument data of a kind between two canvas points. */
export function wallData({ a, b, kind = "wall" }) {
  const k = WALL_KINDS.includes(kind) ? kind : "wall";
  const c = [a[0], a[1], b[0], b[1]].map((v) => Math.round(num(v)));
  const base = { c, door: DOOR.NONE, move: SENSE.NORMAL, sight: SENSE.NORMAL, light: SENSE.NORMAL, sound: SENSE.NORMAL };
  if (k === "door") return { ...base, door: DOOR.DOOR };
  if (k === "secret") return { ...base, door: DOOR.SECRET };
  if (k === "window") return { ...base, sight: SENSE.PROXIMITY, light: SENSE.PROXIMITY, threshold: { sight: 10, light: 10, sound: null, attenuation: false } };
  if (k === "low") return { ...base, sight: SENSE.NONE, light: SENSE.NONE, sound: SENSE.NONE };
  return base;
}

/** AmbientLight data at a canvas point; radii in the scene's distance units (Foundry's own). */
export function lightData({ x, y, bright = 2, dim = 4, color = "" }) {
  return { x: Math.round(num(x)), y: Math.round(num(y)), config: { bright: Math.max(0, num(bright)), dim: Math.max(0, num(dim)), ...(color ? { color } : {}) } };
}

/**
 * DrawingDocument data of a placeholder: `shape` rect / ellipse (x, y, w, h: top-left and size, canvas px) or polygon
 * (`points` [[x, y], …] in canvas px), optional rotation (degrees, around the centre), the label as its text (and flag).
 */
export function placeholderData({ label, shape = "rect", x = 0, y = 0, w = 0, h = 0, rotation = 0, points = null, fontSize }) {
  const text = String(label ?? "").trim().replace(/\s+/g, " ").slice(0, LABEL_MAX);
  if (!text) throw new Error("A placeholder needs a label.");
  const kind = OBJECT_SHAPES.includes(shape) ? shape : "rect";
  let X = num(x), Y = num(y), W = num(w), H = num(h), rel = [];
  if (kind === "polygon") {
    const pts = (points ?? []).map((p) => [num(p[0]), num(p[1])]);
    if (pts.length < 3) throw new Error("A polygon placeholder needs at least 3 points.");
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    X = Math.min(...xs); Y = Math.min(...ys); W = Math.max(...xs) - X; H = Math.max(...ys) - Y;
    rel = pts.flatMap(([px, py]) => [Math.round(px - X), Math.round(py - Y)]);
    rel.push(rel[0], rel[1]);   // closed, as Foundry's own polygon tool saves it
  }
  if (!(W > 0 && H > 0)) throw new Error("A placeholder needs a size.");
  const S = PLACEHOLDER_STYLE;
  return {
    x: Math.round(X), y: Math.round(Y), rotation: num(rotation, 0),
    shape: { type: TYPE_OF[kind], width: Math.round(W), height: Math.round(H), ...(kind === "polygon" ? { points: rel } : {}) },
    fillType: 1, fillColor: S.fill, fillAlpha: S.fillAlpha, strokeColor: S.stroke, strokeWidth: S.strokeWidth, strokeAlpha: 1,
    text, textColor: S.text, fontSize: Math.max(8, Math.min(256, Math.round(num(fontSize, Math.min(W, H) * 0.25) || 24))),
    flags: { [MODULE_ID]: { [OBJECT_FLAG]: { label: text } } }
  };
}

/** DrawingDocument data of a room name: its rectangle (canvas px) framed faintly, the word inside (and the flag). */
export function roomData({ label, x = 0, y = 0, w = 0, h = 0, fontSize }) {
  const text = String(label ?? "").trim().replace(/\s+/g, " ").slice(0, LABEL_MAX);
  if (!text) throw new Error("A room needs a name.");
  const W = num(w), H = num(h);
  if (!(W > 0 && H > 0)) throw new Error("A room needs a size.");
  const S = ROOM_STYLE;
  return {
    x: Math.round(num(x)), y: Math.round(num(y)), rotation: 0,
    shape: { type: "r", width: Math.round(W), height: Math.round(H) },
    fillType: 0, strokeColor: S.stroke, strokeWidth: S.strokeWidth, strokeAlpha: S.strokeAlpha, bezierFactor: 0,
    text, textColor: S.text, textAlpha: 0.8, fontSize: Math.max(8, Math.min(128, Math.round(num(fontSize, Math.min(W, H) * 0.12) || 24))),
    flags: { [MODULE_ID]: { [ROOM_FLAG]: { label: text } } }
  };
}

/**
 * A layout spec (what a tool layer wants to add) -> create-data per document class. Positions in canvas px, or in grid
 * squares from the scene's top-left corner with `units: "squares"` (sizes and light radii then in squares too; with
 * px, light radii are in the scene's distance units, as Foundry stores them).
 * @param {{rect,grid}} frame  sceneFrame(scene)
 * @param {{walls?:{a,b,kind}[], lights?:{x,y,bright,dim,color}[], objects?:{label,shape,x,y,w,h,rotation,points}[],
 *   rooms?:{label,x,y,w,h}[]}} spec   rooms become Drawings too (after the objects)
 * @returns {{Wall:object[], AmbientLight:object[], Drawing:object[]}}
 */
export function specToData(frame, spec = {}, { units = "px" } = {}) {
  const sq = units === "squares";
  const P = (x, y) => (sq ? squaresToPx(frame, x, y) : [num(x), num(y)]);
  const L = (v) => (sq ? num(v) * frame.grid.size : num(v));
  const D = (v) => (sq ? num(v) * frame.grid.distance : num(v));
  return {
    Wall: (spec.walls ?? []).map((w) => wallData({ a: P(...w.a), b: P(...w.b), kind: w.kind })),
    // default: bright 2 squares, dim 4 squares
    AmbientLight: (spec.lights ?? []).map((l) => {
      const [x, y] = P(l.x, l.y);
      const bright = l.bright == null ? 2 * frame.grid.distance : D(l.bright), dim = l.dim == null ? 4 * frame.grid.distance : D(l.dim);
      return lightData({ x, y, bright, dim, color: l.color });
    }),
    Drawing: [
      ...(spec.objects ?? []).map((o) => {
        if (o.shape === "polygon") return placeholderData({ ...o, points: (o.points ?? []).map((p) => P(p[0], p[1])) });
        const [x, y] = P(o.x, o.y);
        return placeholderData({ ...o, x, y, w: L(o.w), h: L(o.h) });
      }),
      ...(spec.rooms ?? []).map((r) => { const [x, y] = P(r.x, r.y); return roomData({ ...r, x, y, w: L(r.w), h: L(r.h) }); })
    ]
  };
}

/** One line per document for a tool layer / log: what the sketch holds, in grid squares. */
export function layoutSummary(layout) {
  const f = (x, y) => pxToSquares(layout, x, y).map((v) => Math.round(v * 10) / 10).join(",");
  const lines = [`scene ${Math.round(layout.rect.w / layout.grid.size * 10) / 10} x ${Math.round(layout.rect.h / layout.grid.size * 10) / 10} squares (1 square = ${layout.grid.distance} ${layout.grid.units})`];
  for (const w of layout.walls) lines.push(`${w.kind} ${f(...w.a)} -> ${f(...w.b)}`);
  for (const l of layout.lights) lines.push(`light ${f(l.x, l.y)} dim ${Math.round(l.dim / layout.grid.size * 10) / 10}`);
  for (const r of layout.rooms ?? []) lines.push(`room "${r.label}" at ${f(r.x, r.y)} size ${Math.round(r.w / layout.grid.size * 10) / 10}x${Math.round(r.h / layout.grid.size * 10) / 10}`);
  for (const o of layout.objects) lines.push(`object "${o.label}" ${o.shape} at ${f(o.x, o.y)} size ${Math.round(o.w / layout.grid.size * 10) / 10}x${Math.round(o.h / layout.grid.size * 10) / 10}${o.rotation ? ` rot ${o.rotation}` : ""}`);
  return lines.join("\n");
}
