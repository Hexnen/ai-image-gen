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
//  - DrawingDocument flagged `flags.moinens-ai-gen.sketchRoom.label` -> a ROOM name (2026-12-08, sketch agent): its shape
//    (rectangle, ellipse or polygon) is the room's extent, its word names the room ("kitchen", "hall"); the schematic writes
//    the word in grey with no outline inside the room, the painter paints the room fittingly. Never an object. `open: true`
//    = a name only (an outdoor square, a part of a hall): no walls are expected around it.
// v2 (2026-12-08, owner after the first agent test): placeholders carry a LAYER (sketchObject.layer): "object" (default,
// furniture), "floor" (ground areas and floor coverings: road, plaza, garden, water, rug; others may stand on them) or
// "overhead" (gantry crane, balcony, beams: above the floor); and a BLOCKING class (sketchObject.block): "solid" (pillar,
// statue, wagon: walls around its outline after painting block movement and sight), "low" (table, crates, bed: walls that
// block movement only), "none" (rug, light items). Walls kinds "bars" (cell bars, grate: see-through, block movement) and
// "gate" (a wide door: gate, bulkhead, blast door) are told apart by the wall flag sketchWall.kind (their Foundry data is a
// low wall / a door). Walls flagged sketchObjectWall are an object's walls made by painting: not part of the sketch.
// readLayout() reads those into one small JSON model (canvas px, the scene's own coordinates); the builders below make
// create-data for the same documents, so a tool layer (the planned Claude agent that builds the sketch) creates them
// with scene.createEmbeddedDocuments and reads them back with readLayout. Only documents of the chosen level count
// (a document with no levels belongs to every level).
import { MODULE_ID } from "../constants.mjs";
import { shapePoly } from "./agent/geometry.mjs";

export const LAYOUT_VERSION = 1;
/** Scene flag with the paint state (sketch-flow.mjs): what was painted, what it replaced, the placeholders put away. */
export const SKETCH_FLAG = "sketch";
/** Drawing / Tile flag marking a placeholder: {label} (a Drawing's own text is used when the flag has no label). */
export const OBJECT_FLAG = "sketchObject";
/** Drawing flag marking a room name: {label} (rect = the room's extent). */
export const ROOM_FLAG = "sketchRoom";
export const WALL_KINDS = Object.freeze(["wall", "door", "secret", "window", "low", "bars", "gate", "gap"]);
export const OBJECT_SHAPES = Object.freeze(["rect", "ellipse", "polygon"]);
/** Wall flag telling kinds apart whose Foundry data is the same as another's: {kind: "bars" | "gate" | "gap"} (a gap = an
 *  open passage: a wall that blocks nothing, kept so the open side of a smithy or an archway still bounds its room). */
export const WALL_FLAG = "sketchWall";
/** Wall flag of the walls painting puts around solid / low objects: {of: placeholder id, block}. */
export const OBJECT_WALL_FLAG = "sketchObjectWall";
/** Placeholder layers: furniture, ground areas / floor coverings, things overhead. */
export const OBJECT_LAYERS = Object.freeze(["object", "floor", "overhead"]);
/** Blocking classes of a placeholder (walls around it after painting). */
export const BLOCKS = Object.freeze(["solid", "low", "none"]);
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

// ---------- paint view and heights (central perspective, sketch-persp.mjs) ----------
// The ONE source of truth is on the documents: a wall's / placeholder's own height is its flag (sketchWall.height /
// sketchObject.height, grid squares; null or absent = the default of its kind), the paint mode of the scene is the scene
// flag VIEW_FLAG {mode, strength, cx, cy}. The GM edits them by hand (sketch-config.mjs), the agent with its tools; the
// schematic, the agent's view and the next painting all read them through readLayout.
/** Scene flag with the sketch's paint view. */
export const VIEW_FLAG = "sketchView";
/** Paint modes of a sketch painting. */
export const PAINT_MODES = Object.freeze(["flat", "perspective"]);
/**
 * Defaults of the perspective camera: `strength` = how far the top of a full-height wall leans outward, as a share of its
 * distance from the centre (0.1: a wall 10 squares from the centre shows its top 1 square farther out); `cx` / `cy` = the
 * point under the camera as a share of the scene's width / height.
 */
export const PERSPECTIVE_DEFAULTS = Object.freeze({ strength: 0.1, cx: 0.5, cy: 0.5 });
export const STRENGTH_RANGE = Object.freeze([0.02, 0.3]);
/** Highest height accepted (squares). */
export const HEIGHT_MAX = 12;
const numOrNaN = (v) => (v === null || v === undefined || v === "" ? NaN : Number(v));
/** A height given by the GM / agent (squares), or null when none / invalid (= the default of its kind). */
export const explicitHeight = (v) => { const n = numOrNaN(v); return Number.isFinite(n) && n >= 0 ? Math.min(HEIGHT_MAX, Math.round(n * 100) / 100) : null; };
// Terrain (owner 2026-12-08, a motte-and-bailey castle): a ground area (layer "floor") may raise or sink the ground under
// it: its own `elevation` (squares above the plain ground 0, absolute; negative = a ditch, moat or pit), `slope` (the width
// of its bank inside its outline, squares) and `ramp` (true / false: a ramp or bridge whose surface runs from the ground at
// one end to the ground at the other). null / absent = the default of its words (sketch-persp.mjs groundAt / terrainOf).
/** Deepest / highest terrain accepted (squares) and the widest bank. */
export const ELEVATION_MAX = 8;
export const SLOPE_MAX = 6;
/** An elevation given by the GM / agent (squares, signed), or null when none / invalid. */
export const explicitElevation = (v) => { const n = numOrNaN(v); return Number.isFinite(n) ? Math.max(-ELEVATION_MAX, Math.min(ELEVATION_MAX, Math.round(n * 100) / 100)) : null; };
/** A bank width given by the GM / agent (squares, > 0), or null. */
export const explicitSlope = (v) => { const n = numOrNaN(v); return Number.isFinite(n) && n > 0 ? Math.min(SLOPE_MAX, Math.round(n * 100) / 100) : null; };
/** A ramp switch given by the GM / agent (true / false; the sheet's select saves "true" / "false"), or null (= by its words). */
export const explicitRamp = (v) => (v === true || v === "true" ? true : v === false || v === "false" ? false : null);
/** The terrain fields of a placeholder flag that are set ({elevation?, slope?, ramp?}). */
export function terrainFields(f = {}) {
  const e = explicitElevation(f?.elevation), s = explicitSlope(f?.slope), r = explicitRamp(f?.ramp);
  return { ...(e !== null ? { elevation: e } : {}), ...(s !== null ? { slope: s } : {}), ...(r !== null ? { ramp: r } : {}) };
}
/** A paint view {mode, strength, cx, cy} cleaned up (unknown mode -> flat; numbers clamped). */
export function normalizeView(v = {}) {
  const mode = PAINT_MODES.includes(v?.mode) ? v.mode : "flat";
  const s = numOrNaN(v?.strength), cx = numOrNaN(v?.cx), cy = numOrNaN(v?.cy);
  const cl = (x, lo, hi, d) => Math.round((Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d) * 1000) / 1000;
  return { mode, strength: cl(s, ...STRENGTH_RANGE, PERSPECTIVE_DEFAULTS.strength), cx: cl(cx, 0, 1, PERSPECTIVE_DEFAULTS.cx), cy: cl(cy, 0, 1, PERSPECTIVE_DEFAULTS.cy) };
}
/** The paint view of a Scene (or plain scene data). */
export const viewOf = (scene) => normalizeView(scene?.flags?.[MODULE_ID]?.[VIEW_FLAG] ?? {});

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const r1 = (v) => Math.round(v * 10) / 10;

/** Kind of a wall (plain data or a WallDocument), or null for one that stops nothing a picture shows (sound only). */
export function wallKind(w) {
  const door = num(w?.door, DOOR.NONE);
  const fk = w?.flags?.[MODULE_ID]?.[WALL_FLAG]?.kind;
  if (fk === "gate" && door === DOOR.DOOR) return "gate";
  if (fk === "gap" && door === DOOR.NONE) return "gap";
  if (fk === "bars" && door === DOOR.NONE && num(w?.move, SENSE.NORMAL) !== SENSE.NONE) return "bars";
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
  const f = doc?.flags?.[MODULE_ID]?.[OBJECT_FLAG];
  const layer = OBJECT_LAYERS.includes(f?.layer) ? f.layer : "object";
  const block = BLOCKS.includes(f?.block) ? f.block : defaultBlock(label, layer);
  const height = explicitHeight(f?.height);
  const base = { id: doc._id ?? doc.id ?? "", source: documentName === "Tile" ? "Tile" : "Drawing", label, layer, block, rotation: num(doc.rotation, 0), hidden: !!doc.hidden, ...(height !== null ? { height } : {}), ...terrainFields(f) };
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
  const s = doc.shape ?? {};
  const shape = SHAPE_OF[s.type] ?? "rect";
  const x = num(doc.x), y = num(doc.y);
  let w = num(s.width), h = num(s.height);
  if (s.type === "c" && num(s.radius) > 0) { w = h = num(s.radius) * 2; }
  if (!label) return null;
  const out = { id: doc._id ?? doc.id ?? "", label, shape, x, y, w, h, open: !!f.open, hidden: !!doc.hidden };
  if (shape === "polygon") {
    const p = list(s.points).map(Number);
    if (p.length < 6) return null;
    out.points = [];
    for (let i = 0; i + 1 < p.length; i += 2) out.points.push([r1(x + p[i]), r1(y + p[i + 1])]);
    if (out.points.length > 3 && out.points[0][0] === out.points.at(-1)[0] && out.points[0][1] === out.points.at(-1)[1]) out.points.pop();
    if (!(w > 0 && h > 0)) { const xs = out.points.map((q) => q[0]), ys = out.points.map((q) => q[1]); out.w = Math.max(...xs) - Math.min(...xs); out.h = Math.max(...ys) - Math.min(...ys); }
  }
  if (!(out.w > 0 && out.h > 0)) return null;
  return out;
}

/**
 * Default blocking class from the layer and the (English) label: floor areas and things overhead block nothing; then the
 * word lists below, in this order: a NONE word wins ("bar stool", "table lamp"), then LOW ("tool cart", "stack of crates"),
 * then SOLID; any other label is "none". The agent's add_objects description lists the same words (one source) and every
 * tool result says the class each object got.
 */
export const BLOCK_WORDS = Object.freeze({
  none: Object.freeze(["stairs", "steps", "staircase", "ladder", "ramp", "chair", "stool", "rug", "carpet", "mat", "lamp", "lantern", "candle", "torch", "bucket", "trapdoor", "hatch", "puddle"]),
  low: Object.freeze(["table", "desk", "counter", "bar", "crate", "box", "barrel", "keg", "chest", "bed", "bunk", "cot", "bench", "pew", "altar", "well", "anvil", "workbench", "console", "terminal", "trough", "stall", "sofa", "couch", "throne", "fountain", "planter", "hedge", "bush", "sack", "drum", "stove", "fireplace", "hearth", "brazier", "fire pit", "tool cart", "pallet"]),
  solid: Object.freeze(["pillar", "column", "statue", "obelisk", "monolith", "wagon", "cart", "carriage", "shelf", "shelves", "shelving", "bookcase", "bookshelf", "wardrobe", "cabinet", "locker", "rack", "boulder", "rock", "tree", "trunk", "stalagmite", "furnace", "forge", "kiln", "oven", "machine", "generator", "reactor", "engine", "mech", "tank", "silo", "totem", "stack", "pile", "tower", "chimney", "wall segment"])
});
/** A word list -> one regex (whole words; plural -s / -es / -ies accepted). Shared by every word list of the sketch. */
export const wordsRe = (words) => new RegExp(`\\b(?:${words.map((w) => w.replace(/\s+/g, "\\s?").replace(/f$/, "(?:f|ves)")).join("|")})(?:s|es)?\\b`, "i");
export const NONE_RE = wordsRe(BLOCK_WORDS.none);
export const LOW_RE = wordsRe(BLOCK_WORDS.low);
export const SOLID_RE = wordsRe(BLOCK_WORDS.solid);
export function defaultBlock(label = "", layer = "object") {
  if (layer !== "object") return "none";
  const t = String(label);
  if (NONE_RE.test(t)) return "none";
  if (LOW_RE.test(t)) return "low";
  if (SOLID_RE.test(t)) return "solid";
  return "none";
}

/**
 * Things the painter must see ONLY from straight above, by the (English) label (fix 2026-12-09, second alleys paint run: the
 * street lamp post lay on the ground in every flat paint, the washing machines and the dryer showed front doors with
 * portholes in 5 of 6): `post` = tall and thin, seen as its small round top (a lamp head, a cap; the schematic marks it with a
 * ring and a dot, the description says so beside its word); `appliance` = a machine whose iconic look is its front, seen as
 * its flat top (a control strip along its back edge on the plan). One source for the schematic's marks (sketch-render.mjs),
 * the description's words and the perspective heights (sketch-persp.mjs).
 */
export const VIEW_WORDS = Object.freeze({
  post: Object.freeze(["lamp post", "lamppost", "street lamp", "streetlamp", "street light", "streetlight", "light pole", "lamp pole", "lamp standard", "gas lamp", "utility pole", "telegraph pole", "telephone pole", "power pole", "flagpole", "flag pole", "signpost", "sign post", "fence post", "hitching post", "traffic light", "bollard", "pole"]),
  appliance: Object.freeze(["washing machine", "washer", "dryer", "tumble dryer", "dishwasher", "fridge", "refrigerator", "freezer", "stove", "cooker", "oven", "vending machine", "soda machine", "ice machine", "slot machine", "arcade machine", "arcade cabinet", "jukebox", "water heater", "boiler", "photocopier", "copier", "atm"])
});
export const POST_RE = wordsRe(VIEW_WORDS.post);
export const APPLIANCE_RE = wordsRe(VIEW_WORDS.appliance);
/** "post" | "appliance" | "" for a thing's label (only things standing on the ground: layer "object"). */
export function viewClass(label = "", layer = "object") {
  if ((layer ?? "object") !== "object") return "";
  const t = String(label ?? "");
  return POST_RE.test(t) ? "post" : APPLIANCE_RE.test(t) ? "appliance" : "";
}
/**
 * Fences one sees through, by a low wall's word (fix 2026-12-09: a named chain-link fence drawn as the solid double line of a
 * low wall was painted solid): drawn as a thin line with posts, in perspective as posts and a rail (no solid face).
 */
export const SEE_THROUGH_WORDS = Object.freeze(["chain-link", "chain link", "chainlink", "cyclone fence", "wire fence", "wire mesh", "mesh fence", "wire", "railing", "iron fence", "wrought iron", "grille", "lattice", "trellis", "bars"]);
export const SEE_THROUGH_RE = wordsRe(SEE_THROUGH_WORDS);
/** Is wall piece or run `w` a see-through fence (a low wall whose word names one)? The plan asks it of a whole RUN (sketch-render
 *  wallRuns `seeThrough`, seeThroughWalls), so a piece taking its word from the run is drawn and described alike. */
export const seeThrough = (w) => w?.kind === "low" && SEE_THROUGH_RE.test(String(w?.label ?? ""));

/**
 * The layout of a scene (a Scene document or plain data with dimensions / grid / walls / lights / drawings / tiles).
 * @param {object} scene
 * @param {{levelId?:string, extraObjects?:{documentName:"Drawing"|"Tile", data:object}[]}} [o]  extraObjects: placeholders
 *   put away by an earlier painting (sketch-flow.mjs keeps them in the scene flag), still part of the sketch
 * @returns {{v:number, rect:{x,y,w,h}, grid:{size,distance,units,type},
 *   walls:{id,kind,a:[number,number],b:[number,number]}[],
 *   lights:{id,x,y,bright,dim,color}[],                   (radii in canvas px)
 *   objects:{id,source,label,shape,x,y,w,h,rotation,points?,hidden}[],
 *   rooms:{id,label,x,y,w,h,hidden}[],                    (room names: flagged Drawings, ROOM_FLAG)
 *   view:{mode,strength,cx,cy}}}                         (the paint view, VIEW_FLAG; walls / objects carry `height` when set)
 */
export function readLayout(scene, { levelId = "", extraObjects = [] } = {}) {
  const { rect, grid } = sceneFrame(scene);
  const pxPer = grid.size / (grid.distance || 1);
  const walls = [];
  for (const w of list(scene?.walls)) {
    if (!onLevel(w, levelId)) continue;
    if (w?.flags?.[MODULE_ID]?.[OBJECT_WALL_FLAG]) continue;   // an object's walls made by painting: not the sketch
    const kind = wallKind(w);
    const c = list(w.c).map(Number);
    if (!kind || c.length !== 4 || (c[0] === c[2] && c[1] === c[3])) continue;
    const height = explicitHeight(w?.flags?.[MODULE_ID]?.[WALL_FLAG]?.height), wl = wallLabelOf(w?.flags?.[MODULE_ID]?.[WALL_FLAG]?.label);
    walls.push({ id: w._id ?? w.id ?? "", kind, a: [c[0], c[1]], b: [c[2], c[3]], ...(height !== null ? { height } : {}), ...(wl ? { label: wl } : {}) });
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
  return { v: LAYOUT_VERSION, rect, grid, walls, lights, objects, rooms, view: viewOf(scene) };
}

/** Counts per kind (the dialog's summary line, the tool layer's check). */
export function layoutCounts(layout) {
  const c = { walls: 0, doors: 0, secret: 0, windows: 0, low: 0, lights: layout?.lights?.length ?? 0, objects: layout?.objects?.length ?? 0, rooms: layout?.rooms?.length ?? 0 };
  for (const w of layout?.walls ?? []) {
    if (w.kind === "gap") continue;   // an open passage: nothing to count
    if (w.kind === "door" || w.kind === "gate") c.doors++; else if (w.kind === "secret") c.secret++; else if (w.kind === "window") c.windows++;
    else if (w.kind === "low" || w.kind === "bars") c.low++; else c.walls++;
  }
  return c;
}

/** Nothing to paint from: no walls and no placeholders. */
export const layoutEmpty = (layout) => !(layout?.walls?.length || layout?.objects?.length);

/** What a layout item IS (its content), never which document holds it: no id, no stored / hidden state, no Drawing / Tile. */
const NOT_CONTENT = new Set(["id", "stored", "hidden", "source"]);
export const contentKey = (item) => JSON.stringify(item, (k, v) => (NOT_CONTENT.has(k) ? undefined : v));
const byContent = (list) => (list ?? []).map((x) => [contentKey(x), x]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map((x) => x[1]);

/**
 * The layout with its walls, lights, objects and rooms in one order that follows their CONTENT, never the scene's document
 * order (fix 2026-12-09, alleys test: a Restore re-created the placeholders in another order and the schematic changed where two
 * ground areas overlap: the renderer breaks ties by list position). Everything that draws or describes a layout for the painter
 * reads it through this (sketch-render schematicOps, openingsText, terrainText, wallWordsText; labelList / roomList here), so
 * the same sketch always gives the same picture and the same words. Items of equal content keep their relative order.
 */
export const canonicalLayout = (layout) => (layout ? { ...layout, walls: byContent(layout.walls), lights: byContent(layout.lights), objects: byContent(layout.objects), rooms: byContent(layout.rooms) } : layout);

/** The room names in reading order, unique. */
export function roomList(layout) {
  const rs = [...(canonicalLayout(layout)?.rooms ?? [])].sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2) || (a.x - b.x));
  return [...new Set(rs.map((r) => r.label))];
}

/**
 * The placeholder labels, unique, in reading order (top to bottom, left to right), with counts: "stół ×2". `which` picks the
 * objects (default all; the painter's description lists things overhead apart from the rest).
 */
export function labelList(layout, which = () => true) {
  const objs = (canonicalLayout(layout)?.objects ?? []).filter(which).sort((a, b) => (a.y + a.h / 2) - (b.y + b.h / 2) || (a.x - b.x));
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

/** WallDocument data of a kind between two canvas points; `height` (squares) = its own perspective height (VIEW_FLAG note). */
export function wallData({ a, b, kind = "wall", height, label }) {
  const d = wallDataOf({ a, b, kind });
  const h = explicitHeight(height), wl = wallLabelOf(label);
  if (h === null && !wl) return d;
  return { ...d, flags: { [MODULE_ID]: { [WALL_FLAG]: { ...(d.flags?.[MODULE_ID]?.[WALL_FLAG] ?? {}), ...(h !== null ? { height: h } : {}), ...(wl ? { label: wl } : {}) } } } };
}
/**
 * The UPDATE of an existing wall to a kind between two canvas points (fix 2026-12-09, real edit test: a bars run changed to
 * "window" kept its stored bars flag, because an update merges flags, and still read as bars; the same for gate -> door,
 * gap -> wall). The kind flag is always written (null when the new kind has none); height / label only when given
 * (undefined = leave what the wall has).
 */
export function wallUpdateData({ a, b, kind = "wall", height, label }) {
  const { flags, ...d } = wallDataOf({ a, b, kind });
  const F = `flags.${MODULE_ID}.${WALL_FLAG}`;
  const out = { ...d, [`${F}.kind`]: flags?.[MODULE_ID]?.[WALL_FLAG]?.kind ?? null };
  if (height !== undefined) out[`${F}.height`] = explicitHeight(height);
  if (label !== undefined) out[`${F}.label`] = wallLabelOf(label) || null;
  return out;
}
/** A wall's own word (owner 2026-12-08 "palisada nie jest opisana"): what the run is made as ("palisade", "curtain wall",
 *  "hedge"), English, cleaned up; "" = none (a wall fitting the place). A word stays on its pieces and on the pieces that
 *  continue them in a straight line (sketch-render.mjs wallRuns): the GM may label one piece of a straight run by hand. */
export const wallLabelOf = (v) => String(v ?? "").trim().replace(/\s+/g, " ").slice(0, LABEL_MAX);
function wallDataOf({ a, b, kind }) {
  const k = WALL_KINDS.includes(kind) ? kind : "wall";
  const c = [a[0], a[1], b[0], b[1]].map((v) => Math.round(num(v)));
  const base = { c, door: DOOR.NONE, move: SENSE.NORMAL, sight: SENSE.NORMAL, light: SENSE.NORMAL, sound: SENSE.NORMAL };
  if (k === "door") return { ...base, door: DOOR.DOOR };
  if (k === "secret") return { ...base, door: DOOR.SECRET };
  if (k === "window") return { ...base, sight: SENSE.PROXIMITY, light: SENSE.PROXIMITY, threshold: { sight: 10, light: 10, sound: null, attenuation: false } };
  if (k === "low") return { ...base, sight: SENSE.NONE, light: SENSE.NONE, sound: SENSE.NONE };
  // bars / grate: see-through, light and sound pass, movement blocked; a gate is a door (told apart by the flag)
  if (k === "bars") return { ...base, sight: SENSE.NONE, light: SENSE.NONE, sound: SENSE.NONE, flags: { [MODULE_ID]: { [WALL_FLAG]: { kind: "bars" } } } };
  if (k === "gate") return { ...base, door: DOOR.DOOR, flags: { [MODULE_ID]: { [WALL_FLAG]: { kind: "gate" } } } };
  // an open passage: nothing blocked (Foundry ignores it), told apart by the flag
  if (k === "gap") return { ...base, move: SENSE.NONE, sight: SENSE.NONE, light: SENSE.NONE, sound: SENSE.NONE, flags: { [MODULE_ID]: { [WALL_FLAG]: { kind: "gap" } } } };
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
export function placeholderData({ label, shape = "rect", x = 0, y = 0, w = 0, h = 0, rotation = 0, points = null, fontSize, layer = "object", block, height, elevation, slope, ramp }) {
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
  const ly = OBJECT_LAYERS.includes(layer) ? layer : "object";
  const ht = explicitHeight(height);
  const flag = { label: text, ...(ly !== "object" ? { layer: ly } : {}), ...(BLOCKS.includes(block) ? { block } : {}), ...(ht !== null ? { height: ht } : {}), ...terrainFields({ elevation, slope, ramp }) };
  // the GM's canvas: floor areas pale green, things overhead outline only
  const fill = ly === "floor" ? { fillType: 1, fillColor: "#9bd17a", fillAlpha: 0.25 } : ly === "overhead" ? { fillType: 0 } : { fillType: 1, fillColor: S.fill, fillAlpha: S.fillAlpha };
  return {
    x: Math.round(X), y: Math.round(Y), rotation: num(rotation, 0),
    shape: { type: TYPE_OF[kind], width: Math.round(W), height: Math.round(H), ...(kind === "polygon" ? { points: rel } : {}) },
    ...fill, strokeColor: ly === "floor" ? "#4d7c2f" : ly === "overhead" ? "#0f766e" : S.stroke, strokeWidth: S.strokeWidth, strokeAlpha: 1,
    text, textColor: S.text, fontSize: Math.max(8, Math.min(256, Math.round(num(fontSize, Math.min(W, H) * 0.25) || 24))),
    flags: { [MODULE_ID]: { [OBJECT_FLAG]: flag } }
  };
}

/**
 * DrawingDocument data of a room name: its shape (canvas px; rect / ellipse x, y, w, h, or polygon `points`) framed
 * faintly, the word inside (and the flag). open: a name only (no walls expected around it).
 */
export function roomData({ label, shape = "rect", x = 0, y = 0, w = 0, h = 0, points = null, open = false, fontSize }) {
  const text = String(label ?? "").trim().replace(/\s+/g, " ").slice(0, LABEL_MAX);
  if (!text) throw new Error("A room needs a name.");
  const kind = OBJECT_SHAPES.includes(shape) ? shape : "rect";
  let X = num(x), Y = num(y), W = num(w), H = num(h), rel = [];
  if (kind === "polygon") {
    const pts = (points ?? []).map((p) => [num(p[0]), num(p[1])]);
    if (pts.length < 3) throw new Error("A polygon room needs at least 3 points.");
    const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
    X = Math.min(...xs); Y = Math.min(...ys); W = Math.max(...xs) - X; H = Math.max(...ys) - Y;
    rel = pts.flatMap(([px, py]) => [Math.round(px - X), Math.round(py - Y)]);
    rel.push(rel[0], rel[1]);
  }
  if (!(W > 0 && H > 0)) throw new Error("A room needs a size.");
  const S = ROOM_STYLE;
  return {
    x: Math.round(X), y: Math.round(Y), rotation: 0,
    shape: { type: TYPE_OF[kind], width: Math.round(W), height: Math.round(H), ...(kind === "polygon" ? { points: rel } : {}) },
    fillType: 0, strokeColor: S.stroke, strokeWidth: S.strokeWidth, strokeAlpha: S.strokeAlpha, bezierFactor: 0,
    text, textColor: S.text, textAlpha: 0.8, fontSize: Math.max(8, Math.min(128, Math.round(num(fontSize, Math.min(W, H) * 0.12) || 24))),
    flags: { [MODULE_ID]: { [ROOM_FLAG]: { label: text, ...(open ? { open: true } : {}) } } }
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
    Wall: (spec.walls ?? []).map((w) => wallData({ a: P(...w.a), b: P(...w.b), kind: w.kind, height: w.height, label: w.label })),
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
      ...(spec.rooms ?? []).map((r) => {
        if (r.shape === "polygon") return roomData({ ...r, points: (r.points ?? []).map((p) => P(p[0], p[1])) });
        const [x, y] = P(r.x, r.y); return roomData({ ...r, x, y, w: L(r.w), h: L(r.h) });
      })
    ]
  };
}

/** One line per document for a tool layer / log: what the sketch holds, in grid squares. */
export function layoutSummary(layout) {
  const f = (x, y) => pxToSquares(layout, x, y).map((v) => Math.round(v * 10) / 10).join(",");
  const lines = [`scene ${Math.round(layout.rect.w / layout.grid.size * 10) / 10} x ${Math.round(layout.rect.h / layout.grid.size * 10) / 10} squares (1 square = ${layout.grid.distance} ${layout.grid.units})`];
  for (const w of layout.walls) lines.push(`${w.kind} ${f(...w.a)} -> ${f(...w.b)}`);
  for (const l of layout.lights) lines.push(`light ${f(l.x, l.y)} dim ${Math.round(l.dim / layout.grid.size * 10) / 10}`);
  for (const r of layout.rooms ?? []) lines.push(`room "${r.label}" ${r.shape ?? "rect"} at ${f(r.x, r.y)} size ${Math.round(r.w / layout.grid.size * 10) / 10}x${Math.round(r.h / layout.grid.size * 10) / 10}${r.open ? " (name only)" : ""}`);
  for (const o of layout.objects) lines.push(`object "${o.label}" ${o.shape} at ${f(o.x, o.y)} size ${Math.round(o.w / layout.grid.size * 10) / 10}x${Math.round(o.h / layout.grid.size * 10) / 10}${o.rotation ? ` rot ${o.rotation}` : ""}${o.layer && o.layer !== "object" ? ` [${o.layer}]` : ""}${o.block && o.block !== "none" ? ` blocks ${o.block}` : ""}`);
  return lines.join("\n");
}

/**
 * Walls around the placeholders that block (painting puts them on the scene; sketch-flow.mjs): "solid" -> ordinary walls
 * (movement, sight, light), "low" -> low walls (movement only: a table or crates stop a walker, not a look). Floor areas,
 * things overhead and "none" get none. Ellipses become 16-sided outlines. Each wall is flagged OBJECT_WALL_FLAG {of, block}
 * (never read as part of the sketch; a repaint replaces them, a restore removes them).
 * @param {object} layout  readLayout() (canvas px)
 * @returns {object[]} WallDocument create-data
 */
export function objectWallsData(layout) {
  const out = [];
  for (const o of layout?.objects ?? []) {
    if ((o.layer ?? "object") !== "object" || !["solid", "low"].includes(o.block)) continue;
    const poly = shapePoly(o);
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i], b = poly[(i + 1) % poly.length];
      if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1) continue;
      const d = wallData({ a, b, kind: o.block === "solid" ? "wall" : "low" });
      out.push({ ...d, flags: { [MODULE_ID]: { [OBJECT_WALL_FLAG]: { of: o.id, block: o.block } } } });
    }
  }
  return out;
}
