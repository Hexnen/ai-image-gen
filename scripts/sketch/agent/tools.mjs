// Sketch agent (2026-12-08, owner: "agent który może sam budować szkic … musi dostać narzędzia"): the tools the model uses
// to build and edit the sketch of a scene, in GRID SQUARES. PURE: every scene access goes through an ADAPTER, so node
// tests run the tools on a fake scene (dev/test-sketch-agent.mjs) and agent-api.mjs plugs in the real Foundry scene.
//
// adapter = {
//   layout(): Promise<layout>                 readLayout() of the target level (canvas px; sketch-layout.mjs)
//   create(cls, data[]): Promise<string[]>    new document ids (cls: Wall | AmbientLight | Drawing)
//   update(cls, changes[]): Promise           [{_id, ...}]
//   remove(cls, ids): Promise                 delete
//   snapshot(cls, ids): Promise<object[]>     full data (with _id) for undo
//   render({marks}): Promise<{data, mediaType, width, height}>   schematic PNG for the model (browser only; optional)
//   resize?(w, h): Promise                    scene size in squares (guarded by the adapter)
// }
// Tool results are short texts (refs, what changed, a quick check); view_sketch adds the picture as an image block.
// Schemas are static (cached prefix): no world data in them. Not `strict` (the strict grammar caps optional parameters;
// these tools have many): inputs are checked here and a bad one is an ok:false result with the reason, never a throw.
import { specToData, wallData, lightData, placeholderData, roomData, squaresToPx, OBJECT_SHAPES, LABEL_MAX } from "../sketch-layout.mjs";
import { planPieces, roomPieces, pointSeg, dist, r2, fmtPt, EPS, OPENING_KINDS, CLOSING_KINDS } from "./geometry.mjs";
import { toSquares, elementLines, checkSketch, checkText } from "./check.mjs";

export const TOOLS_VERSION = 1;
export const WALL_KINDS_IN = Object.freeze(["wall", "door", "secret", "window", "low"]);
const OPEN_IN = Object.freeze(["door", "secret", "window", "gap"]);
/** Most elements one call may add (a guard against a runaway call; the model can call again). */
export const MAX_PER_CALL = 120;
/** How far (squares) from a wall an opening's point may be. */
export const SNAP_TO_WALL = 0.6;
/** Longest edge of the picture view_sketch returns (px): about 1,400 input tokens at most. */
export const VIEW_EDGE = 1024;

const pt = { type: "array", items: { type: "number" }, description: "[x, y] in squares." };
const num = (description) => ({ type: "number", description });
const str = (description, extra = {}) => ({ type: "string", description, ...extra });
const obj = (properties, required = [], description) => ({ type: "object", additionalProperties: false, required, properties, ...(description ? { description } : {}) });

/** Tool definitions (sorted by name; static). */
export function toolDefs() {
  const opening = obj({
    side: str("Side of the room: n (top), e (right), s (bottom), w (left).", { enum: ["n", "e", "s", "w"] }),
    at: num("Squares from the side's start (its west end for n/s, its north end for e/w) to where the opening begins. Default: centred."),
    width: num("Width in squares; default 1."),
    kind: str("door (default), secret (secret door), window, gap (open passage, no door).", { enum: [...OPEN_IN] })
  }, ["side"]);
  return [
    {
      name: "add_lights",
      description: "Add light sources (a hearth, lamps, torches, candles, braziers). Put each 0.5+ squares inside a room, never on a wall line. Radii in squares.",
      input_schema: obj({
        lights: { type: "array", items: obj({ x: num("Square coordinate."), y: num("Square coordinate."), bright: num("Bright radius in squares; default 2."), dim: num("Dim radius in squares; default 4."), color: str("Optional colour #rrggbb (warm fire: #ffb347).") }, ["x", "y"]) }
      }, ["lights"])
    },
    {
      name: "add_objects",
      description: "Add labelled placeholders for furniture and features (table, bed, fireplace, bar counter, well, stairs, rug, water…). The label (1-3 words, the GM's language) tells the painter what to paint, at that size and shape. Rectangles and ellipses: x, y = top-left corner, w, h = size (squares). Polygons: points. Keep each inside one room, clear of doors, not overlapping other objects.",
      input_schema: obj({
        objects: {
          type: "array",
          items: obj({
            label: str(`What it is, 1-3 words (max ${LABEL_MAX} characters).`),
            shape: str("rect (default), ellipse or polygon.", { enum: [...OBJECT_SHAPES] }),
            x: num("Left edge (squares)."), y: num("Top edge (squares)."), w: num("Width (squares)."), h: num("Height (squares)."),
            rotation: num("Degrees clockwise around the centre; default 0."),
            points: { type: "array", items: pt, description: "Polygon corners (polygon only)." }
          }, ["label"])
        }
      }, ["objects"])
    },
    {
      name: "add_openings",
      description: "Put doors, secret doors, windows or open passages INTO existing walls: give a point on (or within 0.6 squares of) a wall; the opening is centred there along that wall and the wall is split around it. Use it for doors between rooms that share a wall and for any wall built earlier.",
      input_schema: obj({
        openings: { type: "array", items: obj({ x: num("Point on the wall (squares)."), y: num("Point on the wall (squares)."), width: num("Width in squares; default 1."), kind: str("door (default), secret, window, gap.", { enum: [...OPEN_IN] }) }, ["x", "y"]) }
      }, ["openings"])
    },
    {
      name: "add_room",
      description: "Build one rectangular room: walls on its four sides (or only `sides`), its openings, and its name written in it. Walls already on a side (a neighbour's shared wall) are reused, never doubled; an opening on a shared wall cuts it. Rooms that touch share their wall line: give the second room the same edge coordinate. Several rooms: call it several times in one step.",
      input_schema: obj({
        name: str("Room name in the GM's language (sala, kuchnia…); empty for a corridor without a name."),
        x: num("Left edge (squares)."), y: num("Top edge (squares)."), w: num("Width (squares)."), h: num("Height (squares)."),
        sides: { type: "array", items: { type: "string", enum: ["n", "e", "s", "w"] }, description: "Sides that get walls; default all four." },
        openings: { type: "array", items: opening, description: "Doors / windows / passages in this room's sides." }
      }, ["x", "y", "w", "h"])
    },
    {
      name: "add_walls",
      description: "Free walls as polylines (non-rectangular rooms, diagonal walls, an L-shaped hall, a fence, a bar counter's low wall). Walls already on the same line are reused, never doubled. kind door/secret/window here cuts what lies under it, like add_openings.",
      input_schema: obj({
        lines: {
          type: "array",
          items: obj({
            points: { type: "array", items: pt, description: "Corners in order, at least 2." },
            kind: str("wall (default), low (low wall, fence, railing), window, door, secret.", { enum: [...WALL_KINDS_IN] }),
            closed: { type: "boolean", description: "Join the last point back to the first." }
          }, ["points"])
        }
      }, ["lines"])
    },
    {
      name: "check_sketch",
      description: "Check the architecture: closed areas (rooms) with their size and doors, rooms with no way in, walls ending free (gaps), doors not set in a wall, objects across walls, in doorways or overlapping, lights on walls, anything outside the scene. Free; run it after building and fix every ERROR.",
      input_schema: obj({}, [])
    },
    {
      name: "edit_elements",
      description: "Change elements by ref: move (dx, dy, or a new x, y), resize (w, h), rotate, rename (label), change a wall's kind or ends (a, b), a light's radii. Only the fields given change.",
      input_schema: obj({
        edits: {
          type: "array",
          items: obj({
            ref: str("The element's ref."),
            dx: num("Move right by (squares)."), dy: num("Move down by (squares)."),
            x: num("New left edge / light x."), y: num("New top edge / light y."), w: num("New width."), h: num("New height."),
            rotation: num("New rotation (objects)."), label: str("New label / room name."),
            kind: str("New wall kind.", { enum: [...WALL_KINDS_IN] }), a: pt, b: pt,
            bright: num("Light bright radius."), dim: num("Light dim radius."), color: str("Light colour #rrggbb.")
          }, ["ref"])
        }
      }, ["edits"])
    },
    {
      name: "read_sketch",
      description: "The whole current sketch, one line per element with its ref (what the GM message's sketch block holds, fresh). Needed only after many changes or when unsure.",
      input_schema: obj({}, [])
    },
    {
      name: "remove_elements",
      description: "Remove elements: by refs, everything lying wholly inside an area, or (all: true, only when the GM asks to start over) the whole sketch. Removing a door leaves a gap: close it with add_walls if needed.",
      input_schema: obj({
        refs: { type: "array", items: { type: "string" } },
        area: obj({ x: num("Left."), y: num("Top."), w: num("Width."), h: num("Height.") }, ["x", "y", "w", "h"], "Squares."),
        all: { type: "boolean" }
      }, [])
    },
    {
      name: "resize_scene",
      description: "Set the scene's size in squares. Only for a scene with no map picture and an empty sketch (before building); otherwise refused.",
      input_schema: obj({ w: num("Width in squares (5-200)."), h: num("Height in squares (5-200).") }, ["w", "h"])
    },
    {
      name: "view_sketch",
      description: "Look at the sketch as the painter will see it (a picture: black walls, orange doors, blue windows, purple dashed secret doors, blue labelled objects, grey room names, yellow light dots, magenta grid, square numbers on the edges) with the check's problems circled in red. Costs about 1,000-1,500 input tokens: use it once after building and once after big fixes.",
      input_schema: obj({ marks: { type: "boolean", description: "Circle the check's problems; default true." } }, [])
    }
  ];
}

export const TOOL_NAMES = Object.freeze(toolDefs().map((t) => t.name));

// ---------- helpers ----------

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const P2 = (v) => Array.isArray(v) && v.length === 2 && isNum(v[0]) && isNum(v[1]);
const bad = (message) => ({ ok: false, error: message, modelContent: `Not done: ${message}` });
const lbl = (s) => String(s ?? "").trim().replace(/\s+/g, " ").slice(0, LABEL_MAX);
const docLevel = (layout) => layout;

/** Squares model + the frame for converting back to canvas px. */
async function model(adapter) {
  const layout = await adapter.layout();
  return { layout, m: toSquares(docLevel(layout)) };
}

function elementByRef(m, ref) {
  const id = m.ids.resolve(ref);
  if (!id) return null;
  for (const [type, list] of [["wall", m.walls], ["light", m.lights], ["object", m.objects], ["room", m.rooms]]) {
    const e = list.find((x) => x.id === id);
    if (e) return { type, e };
  }
  return null;
}

/** The check after a change, as a short tail for the result: only problems touching the given refs (+ totals). */
function quickCheck(m2, refs) {
  const res = checkSketch(m2);
  const mine = res.issues.filter((x) => x.refs.some((r) => refs.has(r)));
  const lines = mine.slice(0, 6).map((x) => `${x.level === "error" ? "ERROR" : "warn"}: ${x.msg}`);
  return [`check: ${res.errors} error(s), ${res.warnings} warning(s) in the whole sketch${mine.length ? `; about these ${mine.length}:` : ""}`, ...lines].join("\n");
}

/** Create the documents of a squares spec; returns new refs per class and the fresh model. */
async function createSpec(adapter, layout, spec, journal) {
  const data = specToData(layout, spec, { units: "squares" });
  const made = [];
  for (const cls of ["Wall", "AmbientLight", "Drawing"]) {
    if (!data[cls]?.length) continue;
    const ids = await adapter.create(cls, data[cls]);
    journal?.created(cls, ids);
    made.push(...ids);
  }
  const { m } = await model(adapter);
  return { m, refs: new Set(made.map((id) => m.ids.short(id))), made };
}

/** Apply a wall plan (planPieces in squares): delete the cut walls, create the new pieces. */
async function applyPlan(adapter, layout, plan, journal) {
  if (plan.remove.length) {
    journal?.removed("Wall", await adapter.snapshot("Wall", plan.remove));
    await adapter.remove("Wall", plan.remove);
  }
  const walls = plan.create.filter((w) => w.kind !== "gap");
  return createSpec(adapter, layout, { walls }, journal);
}

const wallLine = (m, refs, kinds = null) => m.walls.filter((w) => refs.has(w.ref) && (!kinds || kinds.includes(w.kind))).map((w) => `${w.ref} ${w.kind} ${fmtPt(w.a)}->${fmtPt(w.b)}`);

// ---------- the tools ----------

/**
 * Run one tool. ctx: { adapter, journal? } -> result object (`modelContent` = what the model reads; `summary` for the UI).
 */
export async function runSketchTool(name, input = {}, ctx = {}) {
  const { adapter, journal } = ctx;
  if (!adapter) return bad("no scene");
  const fn = TOOLS[name];
  if (!fn) return bad(`unknown tool ${name}`);
  try { return await fn(input ?? {}, adapter, journal); }
  catch (e) { return bad(String(e?.message ?? e).slice(0, 300)); }
}

const TOOLS = {
  async read_sketch(_, adapter) {
    const { m } = await model(adapter);
    const lines = elementLines(m).map(([, l]) => l);
    return { ok: true, summary: { elements: lines.length }, modelContent: [`scene ${m.w} x ${m.h} squares (1 square = ${m.distance} ${m.units}); x right, y down, 0,0 = top-left`, ...lines].join("\n") || "empty" };
  },

  async check_sketch(_, adapter) {
    const { m } = await model(adapter);
    const res = checkSketch(m);
    return { ok: true, summary: { errors: res.errors, warnings: res.warnings, rooms: res.rooms.length }, check: res, modelContent: checkText(res) };
  },

  async add_room(i, adapter, journal) {
    const { layout, m } = await model(adapter);
    const { x, y, w, h } = i;
    if (![x, y, w, h].every(isNum) || !(w >= 1 && h >= 1)) return bad("x, y, w, h must be numbers, w and h at least 1");
    const sides = Array.isArray(i.sides) && i.sides.length ? i.sides.filter((s) => ["n", "e", "s", "w"].includes(s)) : ["n", "e", "s", "w"];
    const rp = roomPieces({ x, y, w, h }, { sides, openings: Array.isArray(i.openings) ? i.openings : [] });
    if (rp.errors.length) return bad(rp.errors.join("; "));
    const plan = planPieces(m.walls, rp.pieces);
    const out = await applyPlan(adapter, layout, plan, journal);
    const name = lbl(i.name);
    let roomRef = "";
    let m2 = out.m;
    if (name) {
      const r = await createSpec(adapter, layout, { rooms: [{ label: name, x, y, w, h }] }, journal);
      m2 = r.m; roomRef = [...r.refs][0] ?? "";
      for (const ref of r.refs) out.refs.add(ref);
    }
    const lines = wallLine(m2, out.refs);
    const reused = plan.skipped ? `; ${plan.skipped} side(s) already had walls (reused)` : "";
    const cut = plan.cut.length ? `; cut ${plan.cut.length} existing wall(s) for openings` : "";
    return {
      ok: true, summary: { room: name, walls: lines.length },
      modelContent: [`room ${name ? `"${name}" ${roomRef} ` : ""}x ${x} y ${y} w ${w} h ${h}: ${lines.length} new wall piece(s)${reused}${cut}`, ...lines, quickCheck(m2, out.refs)].join("\n")
    };
  },

  async add_walls(i, adapter, journal) {
    const { layout, m } = await model(adapter);
    const lines = Array.isArray(i.lines) ? i.lines : [];
    if (!lines.length) return bad("lines is empty");
    const pieces = [];
    for (const [k, ln] of lines.entries()) {
      const pts = Array.isArray(ln?.points) ? ln.points : [];
      if (pts.length < 2 || !pts.every(P2)) return bad(`lines[${k}].points needs 2+ [x, y] pairs`);
      const kind = WALL_KINDS_IN.includes(ln.kind) ? ln.kind : "wall";
      const seq = ln.closed && pts.length > 2 ? [...pts, pts[0]] : pts;
      for (let j = 0; j + 1 < seq.length; j++) pieces.push({ a: seq[j], b: seq[j + 1], kind });
    }
    if (pieces.length > MAX_PER_CALL) return bad(`at most ${MAX_PER_CALL} pieces per call`);
    const plan = planPieces(m.walls, pieces);
    const out = await applyPlan(adapter, layout, plan, journal);
    const ls = wallLine(out.m, out.refs);
    return { ok: true, summary: { walls: ls.length }, modelContent: [`${ls.length} new piece(s)${plan.skipped ? `, ${plan.skipped} already there` : ""}${plan.cut.length ? `, cut ${plan.cut.length} existing` : ""}`, ...ls, quickCheck(out.m, out.refs)].join("\n") };
  },

  async add_openings(i, adapter, journal) {
    const { layout, m } = await model(adapter);
    const list = Array.isArray(i.openings) ? i.openings : [];
    if (!list.length) return bad("openings is empty");
    const pieces = [], notes = [];
    for (const [k, o] of list.entries()) {
      if (!isNum(o?.x) || !isNum(o?.y)) return bad(`openings[${k}]: x and y are required numbers`);
      const p = [o.x, o.y];
      const near = m.walls.filter((w) => CLOSING_KINDS.includes(w.kind) || w.kind === "low").map((w) => ({ w, ...pointSeg(p, w.a, w.b) })).sort((a, b) => a.d - b.d)[0];
      if (!near || near.d > SNAP_TO_WALL) { notes.push(`openings[${k}] at ${fmtPt(p)}: no wall within ${SNAP_TO_WALL} squares, skipped`); continue; }
      const { w } = near, L = dist(w.a, w.b), u = [(w.b[0] - w.a[0]) / L, (w.b[1] - w.a[1]) / L];
      const width = isNum(o.width) && o.width > 0 ? o.width : 1;
      const kind = OPEN_IN.includes(o.kind) ? o.kind : "door";
      const q = near.q;
      pieces.push({ a: [q[0] - (u[0] * width) / 2, q[1] - (u[1] * width) / 2], b: [q[0] + (u[0] * width) / 2, q[1] + (u[1] * width) / 2], kind });
    }
    const plan = planPieces(m.walls, pieces);
    const out = await applyPlan(adapter, layout, plan, journal);
    const ls = wallLine(out.m, out.refs, OPENING_KINDS);
    return { ok: pieces.length > 0, summary: { openings: pieces.length }, modelContent: [`${pieces.length} opening(s); cut ${plan.cut.length} wall(s)`, ...ls, ...notes, quickCheck(out.m, out.refs)].join("\n") };
  },

  async add_objects(i, adapter, journal) {
    const { layout } = await model(adapter);
    const list = Array.isArray(i.objects) ? i.objects : [];
    if (!list.length) return bad("objects is empty");
    if (list.length > MAX_PER_CALL) return bad(`at most ${MAX_PER_CALL} objects per call`);
    const objects = [];
    for (const [k, o] of list.entries()) {
      const label = lbl(o?.label);
      if (!label) return bad(`objects[${k}]: label is required`);
      const shape = OBJECT_SHAPES.includes(o.shape) ? o.shape : "rect";
      if (shape === "polygon") {
        if (!Array.isArray(o.points) || o.points.length < 3 || !o.points.every(P2)) return bad(`objects[${k}]: a polygon needs 3+ points`);
        objects.push({ label, shape, points: o.points, rotation: isNum(o.rotation) ? o.rotation : 0 });
      } else {
        if (![o.x, o.y, o.w, o.h].every(isNum) || !(o.w > 0 && o.h > 0)) return bad(`objects[${k}] "${label}": x, y, w, h are required (w, h > 0)`);
        objects.push({ label, shape, x: o.x, y: o.y, w: o.w, h: o.h, rotation: isNum(o.rotation) ? o.rotation : 0 });
      }
    }
    const out = await createSpec(adapter, layout, { objects }, journal);
    const ls = out.m.objects.filter((o) => out.refs.has(o.ref)).map((o) => `${o.ref} "${o.label}"`);
    return { ok: true, summary: { objects: ls.length }, modelContent: [`added ${ls.length}: ${ls.join(", ")}`, quickCheck(out.m, out.refs)].join("\n") };
  },

  async add_lights(i, adapter, journal) {
    const { layout } = await model(adapter);
    const list = Array.isArray(i.lights) ? i.lights : [];
    if (!list.length) return bad("lights is empty");
    if (list.length > MAX_PER_CALL) return bad(`at most ${MAX_PER_CALL} lights per call`);
    const lights = [];
    for (const [k, l] of list.entries()) {
      if (!isNum(l?.x) || !isNum(l?.y)) return bad(`lights[${k}]: x and y are required`);
      const color = /^#[0-9a-f]{6}$/i.test(String(l.color ?? "")) ? l.color : "";
      lights.push({ x: l.x, y: l.y, bright: isNum(l.bright) ? Math.max(0, l.bright) : undefined, dim: isNum(l.dim) ? Math.max(0, l.dim) : undefined, color });
    }
    const out = await createSpec(adapter, layout, { lights }, journal);
    const ls = out.m.lights.filter((l) => out.refs.has(l.ref)).map((l) => `${l.ref} ${fmtPt([l.x, l.y])}`);
    return { ok: true, summary: { lights: ls.length }, modelContent: [`added ${ls.length}: ${ls.join(", ")}`, quickCheck(out.m, out.refs)].join("\n") };
  },

  async edit_elements(i, adapter, journal) {
    const { layout, m } = await model(adapter);
    const list = Array.isArray(i.edits) ? i.edits : [];
    if (!list.length) return bad("edits is empty");
    const S = layout.grid.size;
    const px = (x, y) => squaresToPx(layout, x, y);
    const byCls = new Map(), done = [], notes = [], touched = new Set();
    const push = (cls, ch) => { (byCls.get(cls) ?? byCls.set(cls, []).get(cls)).push(ch); };
    for (const [k, ed] of list.entries()) {
      const hit = elementByRef(m, ed?.ref);
      if (!hit) { notes.push(`edits[${k}]: no element "${ed?.ref}"`); continue; }
      const { type, e } = hit;
      const dx = isNum(ed.dx) ? ed.dx : 0, dy = isNum(ed.dy) ? ed.dy : 0;
      if (type === "wall") {
        const a = P2(ed.a) ? ed.a : [e.a[0] + dx, e.a[1] + dy], b = P2(ed.b) ? ed.b : [e.b[0] + dx, e.b[1] + dy];
        const kind = WALL_KINDS_IN.includes(ed.kind) ? ed.kind : e.kind;
        push("Wall", { _id: e.id, ...wallData({ a: px(...a), b: px(...b), kind }) });
      } else if (type === "light") {
        const x = (isNum(ed.x) ? ed.x : e.x) + dx, y = (isNum(ed.y) ? ed.y : e.y) + dy;
        const d = layout.grid.distance;
        const L = lightData({ x: px(x, y)[0], y: px(x, y)[1], bright: (isNum(ed.bright) ? ed.bright : e.bright) * d, dim: (isNum(ed.dim) ? ed.dim : e.dim) * d, color: /^#[0-9a-f]{6}$/i.test(String(ed.color ?? "")) ? ed.color : e.color });
        push("AmbientLight", { _id: e.id, ...L });
      } else if (type === "room") {
        const x = (isNum(ed.x) ? ed.x : e.x) + dx, y = (isNum(ed.y) ? ed.y : e.y) + dy;
        const w = isNum(ed.w) && ed.w > 0 ? ed.w : e.w, h = isNum(ed.h) && ed.h > 0 ? ed.h : e.h;
        const [X, Y] = px(x, y);
        push("Drawing", { _id: e.id, ...roomData({ label: lbl(ed.label) || e.label, x: X, y: Y, w: w * S, h: h * S }) });
      } else {
        if (e.shape === "polygon") {
          const pts = e.points.map((p) => [p[0] + dx, p[1] + dy]);
          const d = placeholderData({ label: lbl(ed.label) || e.label, shape: "polygon", points: pts.map((p) => px(...p)), rotation: isNum(ed.rotation) ? ed.rotation : e.rotation });
          push(e.cls, e.cls === "Tile" ? null : { _id: e.id, ...d });
        } else {
          const x = (isNum(ed.x) ? ed.x : e.x) + dx, y = (isNum(ed.y) ? ed.y : e.y) + dy;
          const w = isNum(ed.w) && ed.w > 0 ? ed.w : e.w, h = isNum(ed.h) && ed.h > 0 ? ed.h : e.h;
          const rotation = isNum(ed.rotation) ? ed.rotation : e.rotation, label = lbl(ed.label) || e.label;
          const [X, Y] = px(x, y);
          if (e.cls === "Tile") push("Tile", { _id: e.id, x: Math.round(X), y: Math.round(Y), width: Math.round(w * S), height: Math.round(h * S), rotation, "flags.moinens-ai-gen.sketchObject.label": label });
          else push("Drawing", { _id: e.id, ...placeholderData({ label, shape: e.shape, x: X, y: Y, w: w * S, h: h * S, rotation }) });
        }
      }
      touched.add(e.ref);
      done.push(e.ref);
    }
    for (const [cls, changes] of byCls) {
      const list2 = changes.filter(Boolean);
      if (!list2.length) continue;
      journal?.updated(cls, await adapter.snapshot(cls, list2.map((c) => c._id)));
      await adapter.update(cls, list2);
    }
    const { m: m2 } = await model(adapter);
    return { ok: done.length > 0, summary: { edited: done.length }, modelContent: [`changed ${done.length}: ${done.join(", ") || "-"}`, ...notes, quickCheck(m2, touched)].join("\n") };
  },

  async remove_elements(i, adapter, journal) {
    const { m } = await model(adapter);
    const ids = new Set(), notes = [];
    if (i.all === true) for (const e of [...m.walls, ...m.lights, ...m.objects, ...m.rooms]) ids.add(e.id);
    for (const r of Array.isArray(i.refs) ? i.refs : []) { const id = m.ids.resolve(r); if (id) ids.add(id); else notes.push(`no element "${r}"`); }
    const A = i.area;
    if (A && [A.x, A.y, A.w, A.h].every(isNum)) {
      const inA = (p) => p[0] >= A.x - EPS && p[1] >= A.y - EPS && p[0] <= A.x + A.w + EPS && p[1] <= A.y + A.h + EPS;
      for (const w of m.walls) if (inA(w.a) && inA(w.b)) ids.add(w.id);
      for (const l of m.lights) if (inA([l.x, l.y])) ids.add(l.id);
      for (const o of [...m.objects, ...m.rooms]) if (inA([o.x, o.y]) && inA([o.x + o.w, o.y + o.h])) ids.add(o.id);
    }
    if (!ids.size) return { ok: false, summary: { removed: 0 }, modelContent: ["nothing removed", ...notes].join("\n") };
    const groups = [["Wall", m.walls], ["AmbientLight", m.lights], ["Drawing", [...m.objects.filter((o) => o.cls === "Drawing"), ...m.rooms]], ["Tile", m.objects.filter((o) => o.cls === "Tile")]];
    const gone = [];
    for (const [cls, list] of groups) {
      const sel = list.filter((e) => ids.has(e.id));
      if (!sel.length) continue;
      journal?.removed(cls, await adapter.snapshot(cls, sel.map((e) => e.id)));
      await adapter.remove(cls, sel.map((e) => e.id));
      gone.push(...sel.map((e) => e.ref));
    }
    const { m: m2 } = await model(adapter);
    const res = checkSketch(m2);
    return { ok: true, summary: { removed: gone.length }, modelContent: [`removed ${gone.length}: ${gone.join(", ")}`, ...notes, `check: ${res.errors} error(s), ${res.warnings} warning(s)`].join("\n") };
  },

  async resize_scene(i, adapter) {
    const { m } = await model(adapter);
    const w = Math.round(Number(i.w)), h = Math.round(Number(i.h));
    if (!(w >= 5 && h >= 5 && w <= 200 && h <= 200)) return bad("w and h must be 5-200 squares");
    if (typeof adapter.resize !== "function") return bad("this scene cannot be resized here");
    if (m.walls.length || m.objects.length || m.lights.length || m.rooms.length) return bad("the sketch is not empty (resizing would shift it); ask the GM to resize the scene in its settings");
    const r = await adapter.resize(w, h);
    if (r && r.ok === false) return bad(r.reason ?? "refused");
    return { ok: true, summary: { w, h }, modelContent: `scene is now ${w} x ${h} squares` };
  },

  async view_sketch(i, adapter) {
    if (typeof adapter.render !== "function") return bad("no picture available here");
    const { m } = await model(adapter);
    const res = checkSketch(m);
    const img = await adapter.render({ marks: i.marks !== false ? res.issues.filter((x) => x.at).slice(0, 20) : [], model: m });
    const text = `picture ${img.width}x${img.height} px of the ${m.w} x ${m.h}-square scene; numbers on the edges are square coordinates.${i.marks !== false && res.issues.length ? ` Red circles: the check's problems (numbered as listed).\n${checkText(res, { max: 20 })}` : ""}`;
    return {
      ok: true, summary: { width: img.width, height: img.height },
      modelContent: [{ type: "text", text }, { type: "image", source: { type: "base64", media_type: img.mediaType ?? "image/png", data: img.data } }]
    };
  }
};

export { r2 };
