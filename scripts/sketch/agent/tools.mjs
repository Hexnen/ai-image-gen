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
import { MODULE_ID } from "../../constants.mjs";
import { specToData, wallUpdateData, lightData, placeholderData, roomData, squaresToPx, OBJECT_SHAPES, OBJECT_LAYERS, BLOCKS, BLOCK_WORDS, LABEL_MAX, OBJECT_FLAG, WALL_FLAG, PAINT_MODES, STRENGTH_RANGE, HEIGHT_MAX, ELEVATION_MAX, SLOPE_MAX, explicitHeight, explicitElevation, explicitSlope, normalizeView, wallLabelOf } from "../sketch-layout.mjs";
import { wallRuns, perspectiveHidden } from "../sketch-render.mjs";
import { wallHeight, objectHeight, elevationOf, isRamp, slopeFor, terrainModel, WALL_HEIGHTS, OBJECT_HEIGHTS } from "../sketch-persp.mjs";
import { planPieces, roomPieces, rectSides, pointSeg, dist, r2, fmtPt, fmtSpan, EPS, OPENING_KINDS, CLOSING_KINDS, HOST_KINDS, CURVE_STEP, collinear, arcPoints, ellipsePoints, smoothPoints, pathPolygon, openingPieces, openingRuns } from "./geometry.mjs";
import { toSquares, elementLines, checkSketch, checkText, sceneHeader, NON_ENGLISH_RE, extraLines, terrainLines } from "./check.mjs";
import { autoFix, wallDiff } from "./autofix.mjs";

// v3 (2026-12-08, after the Sonnet retest): gaps are open-passage pieces (an open-fronted room stays closed), gates in fences,
// rounder curves, the block defaults listed, opening ends in reading order, the result tail names the top problems
// v4 (2026-12-08, central perspective paint mode, sketch-persp.mjs): set_heights (an element's own height, or back to the
// default of its kind) and set_paint_mode (flat / central perspective, lean, centre); read_sketch lists both; view_sketch
// shows the plan in the scene's paint mode; edits keep an element's own height. Also set_terrain (raised / sunken ground
// areas with banks, ramps and bridges between levels: sketch-persp.mjs terrainModel); read_sketch lists the terrain.
// label_walls (owner "palisada nie jest opisana"): a wall run's own word (palisade, curtain wall), written beside it
// v5 (2026-12-08, second real test): a wall's word given where it is built (add_walls / add_openings / add_room openings
// `label`: a chain-link fence, bulletproof glass, a vault door reach the painter) and kept when a gate cuts the run; a path
// whose last point is its first is a closed RING (no notch); polygon / path points with no shape are taken as that shape;
// check_sketch / auto_fix remind of the one look; the sketch block itself carries heights, terrain and wall words (check.mjs)
// v6 (2026-12-08, third look at the bank): check_sketch names solid things hiding a window (object.window)
// v7 (2026-12-09, real edit test): label_walls words only the listed pieces (ref / refs; straight continuations follow, never
// a junction); edit_elements changing a wall's kind clears the old bars / gate / gap flag (a "window" stayed bars)
export const TOOLS_VERSION = 7;
export const WALL_KINDS_IN = Object.freeze(["wall", "door", "secret", "window", "low", "bars", "gate"]);
/** Kinds edit_elements may set (an existing door may become an open passage). */
const EDIT_KINDS = Object.freeze([...WALL_KINDS_IN, "gap"]);
/** Problems of the whole sketch named in a tool result's tail besides those about the new elements. */
export const TAIL_OTHERS = 3;
const OPEN_IN = Object.freeze(["door", "secret", "window", "gap", "gate", "bars"]);
const AREA_SHAPES = Object.freeze(["rect", "ellipse", "polygon", "path"]);
/** Most elements one call may add (a guard against a runaway call; the model can call again). */
export const MAX_PER_CALL = 120;
/** Most wall pieces one call may add (a smooth curve or an arc is many short chords). */
export const MAX_PIECES = 400;
/** How far (squares) from a wall an opening's point may be. */
export const SNAP_TO_WALL = 0.6;
/** The check cannot see the picture (fix 2026-12-08: a real run never looked): its results end with this reminder. */
export const LOOK_NOTE = "The check cannot see how the picture reads (words, overlaps, leaning walls): view_sketch once before you answer, unless you looked after your last change.";
/** Longest edge of the picture view_sketch returns (px): about 1,400 input tokens at most. */
export const VIEW_EDGE = 1024;
/** Words in view_sketch: at least this many px (the painter's schematic keeps its own sizes). */
export const VIEW_MIN_LABEL_PX = 12;

const pt = { type: "array", items: { type: "number" }, description: "[x, y] in squares." };
const num = (description) => ({ type: "number", description });
const str = (description, extra = {}) => ({ type: "string", description, ...extra });
const bool = (description) => ({ type: "boolean", description });
const obj = (properties, required = [], description) => ({ type: "object", additionalProperties: false, required, properties, ...(description ? { description } : {}) });

/** Tool definitions (sorted by name; static). */
export function toolDefs() {
  const wallWord = str(`Optional: what this is when not a plain one of its kind (vault door, blast door, bulletproof glass, chain-link fence, palisade, hedge; English, max ${LABEL_MAX} characters): written beside it for the painter, like label_walls.`);
  const opening = obj({
    side: str("Rectangular rooms: side n (top), e (right), s (bottom), w (left); then `at`.", { enum: ["n", "e", "s", "w"] }),
    at: num("With side: squares from the side's start (its west end for n/s, its north end for e/w) to where the opening begins. Default: centred."),
    x: num("Instead of side/at (any room shape): a point on the room's outline (squares, absolute); the opening is centred there."),
    y: num("See x."),
    width: num("Width in squares; default 1 (double door 2, gate 2-8)."),
    kind: str("door (default), secret, window, gap (an open passage with no door: an open front, an archway; nothing blocks it, the room still counts as closed), gate (wide gate, bulkhead, blast door), bars (a barred stretch).", { enum: [...OPEN_IN] }),
    label: wallWord
  });
  const shapeProps = {
    x: num("Left edge (squares; rect / ellipse)."), y: num("Top edge (squares)."), w: num("Width (squares)."), h: num("Height (squares)."),
    rotation: num("Degrees clockwise around the centre; default 0."),
    points: { type: "array", items: pt, description: "Polygon corners / path points (squares, absolute). A path whose last point repeats its first is a closed ring (a moat round a bailey)." },
    smooth: bool("Polygon / path: a smooth curve through the points instead of straight edges.")
  };
  return [
    {
      name: "add_areas",
      description: "Add GROUND AREAS and floor coverings: road, path, plaza, square, garden, field, pond, river, water, sand, rug, carpet, stage; raised or sunken ground (mound, motte, hill, platform; ditch, moat, pit: their level comes from the word or set_terrain) and ramps or bridges between levels. They lie under everything (furniture may stand on them, no overlap warnings) and block nothing. Shapes: rect / ellipse (x, y, w, h), polygon (points, smooth for organic outlines), path (points + width: a road or river along a line, smooth for curves). A moat or ditch round something is ONE closed ring: a path along its middle line whose last point repeats its first, width = the ditch's width (never strips side by side, never a polygon with a slit). Label in English.",
      input_schema: obj({
        areas: { type: "array", items: obj({ label: str(`What it is, English, 1-3 words (max ${LABEL_MAX} characters).`), shape: str("rect (default), ellipse, polygon or path.", { enum: [...AREA_SHAPES] }), ...shapeProps, width: num("Path width in squares (path only); default 2.") }, ["label"]) }
      }, ["areas"])
    },
    {
      name: "add_lights",
      description: "Add light sources (a hearth, lamps, torches, candles, braziers, work lights). Put each 0.5+ squares inside a room, never on a wall line. Radii in squares.",
      input_schema: obj({
        lights: { type: "array", items: obj({ x: num("Square coordinate."), y: num("Square coordinate."), bright: num("Bright radius in squares; default 2."), dim: num("Dim radius in squares; default 4."), color: str("Optional colour #rrggbb (warm fire: #ffb347).") }, ["x", "y"]) }
      }, ["lights"])
    },
    {
      name: "add_objects",
      description: `Add labelled placeholders for furniture and features (table, bed, fireplace, bar counter, well, stairs, statue, crane…): the English label (1-3 words) tells the painter what to paint, at that size and shape. Rectangles and ellipses: x, y = top-left corner, w, h = size (squares), rotation. Polygons: points (smooth for organic outlines). layer: object (default); overhead for things above the floor (gantry crane, balcony, mezzanine edge, beams, canopy); floor = use add_areas instead. block (walls made around it when painted): solid (blocks movement and sight), low (blocks movement only), none. Default from the label: none for ${BLOCK_WORDS.none.join(", ")}; else low for ${BLOCK_WORDS.low.join(", ")}; else solid for ${BLOCK_WORDS.solid.join(", ")}; anything else none. The result shows each object's block; set block when the default is wrong. Keep each inside one room, clear of doors; a thing standing on another (a bucket on a well, a lamp on a table) lies wholly inside it.`,
      input_schema: obj({
        objects: {
          type: "array",
          items: obj({
            label: str(`What it is, English, 1-3 words (max ${LABEL_MAX} characters).`),
            shape: str("rect (default), ellipse or polygon.", { enum: [...OBJECT_SHAPES] }),
            ...shapeProps,
            layer: str("object (default), overhead, floor.", { enum: [...OBJECT_LAYERS] }),
            block: str("solid, low or none; default from the label.", { enum: [...BLOCKS] })
          }, ["label"])
        }
      }, ["objects"])
    },
    {
      name: "add_openings",
      description: "Put doors, secret doors, windows, gates, barred stretches or open passages INTO existing walls (straight or curved), low walls and fences too (a gate in a village fence): give a point on (or within 0.6 squares of) a wall; the opening is centred there along that wall and the wall is split around it. The result gives each opening's absolute ends, or says it is already there.",
      input_schema: obj({
        openings: { type: "array", items: obj({ x: num("Point on the wall (squares)."), y: num("Point on the wall (squares)."), width: num("Width in squares; default 1."), kind: str("door (default), secret, window, gap, gate (wide), bars.", { enum: [...OPEN_IN] }), label: wallWord }, ["x", "y"]) }
      }, ["openings"])
    },
    {
      name: "add_room",
      description: "Build one room: its walls, its openings and its English name written inside it. shape rect (x, y, w, h; `sides` limits the walls), ellipse (x, y, w, h: a round room or tower) or polygon (points: any outline, L-shapes, chamfered corners). walls: false = the name only, no walls (a named part of an open hall, an outdoor square, a room whose walls you drew with add_walls). Walls already on a line (a neighbour's shared wall) are reused, never doubled; an opening on a shared wall cuts it. Openings: {side, at} on a rect, or {x, y} = an absolute point on the outline for any shape; kind gap over a whole side makes an open-fronted building (smithy, shrine, stable, market stall). The result gives every opening's absolute ends.",
      input_schema: obj({
        name: str("Room name in English (hall, kitchen…); empty for a corridor without a name."),
        shape: str("rect (default), ellipse or polygon.", { enum: [...OBJECT_SHAPES] }),
        x: num("Left edge (squares)."), y: num("Top edge (squares)."), w: num("Width (squares)."), h: num("Height (squares)."),
        points: { type: "array", items: pt, description: "Polygon corners in order (polygon only)." },
        walls: bool("false = the name only, no walls; default true."),
        sides: { type: "array", items: { type: "string", enum: ["n", "e", "s", "w"] }, description: "Rect only: sides that get walls; default all four." },
        openings: { type: "array", items: opening, description: "Doors / windows / passages in this room's outline." }
      }, [])
    },
    {
      name: "add_walls",
      description: "Free walls: polylines (straight corners, or smooth: true for a curved wall through the points) and arcs (centre x, y, radius r, from / to in degrees: 0 = east, 90 = south; from = to or a 360 sweep = a whole circle). For irregular rooms, curved walls, round towers, cave outlines, fences, hedges, railings. Walls already on the same line are reused, never doubled. kind door / secret / window / gate / bars cuts what lies under it, like add_openings.",
      input_schema: obj({
        lines: {
          type: "array",
          items: obj({
            points: { type: "array", items: pt, description: "Corners in order, at least 2." },
            kind: str("wall (default), low (low wall, fence, hedge, railing), bars (cell bars, grate: see-through), window, door, secret, gate.", { enum: [...WALL_KINDS_IN] }),
            closed: bool("Join the last point back to the first (also when the last point repeats the first)."),
            smooth: bool("A smooth curve through the points (short straight pieces)."),
            label: wallWord
          }, ["points"])
        },
        arcs: {
          type: "array",
          items: obj({ x: num("Centre x (squares)."), y: num("Centre y."), r: num("Radius (squares)."), from: num("Start angle, degrees (0 = east, 90 = south)."), to: num("End angle, degrees."), kind: str("Kind, as for lines.", { enum: [...WALL_KINDS_IN] }), label: wallWord }, ["x", "y", "r"])
        }
      }, [])
    },
    {
      name: "auto_fix",
      description: "Free, deterministic repair of the walls: straightens walls that are off axis by a hair (a deliberate slant or curve stays), merges wall ends that almost meet, moves doors that sit in no wall onto the nearest wall, gives every room with no way in a door on its best wall, and gives the building an entrance from outside. Each step is undone when it makes the check worse. Use it after building, before fixing by hand; set entrance false for a sealed cellar or vault.",
      input_schema: obj({ entrance: bool("Add an entrance from outside when there is none; default true."), rooms: bool("Add a door to rooms with no way in; default true.") }, [])
    },
    {
      name: "check_sketch",
      description: "Check the architecture: closed areas (rooms) with their size and doors, rooms with no way in, walls ending free (gaps), doors not set in a wall, objects across walls, in doorways, solid ones hiding windows, or overlapping, lights on walls, labels that are not English, identical copies, anything outside the scene. Free; run it after building and fix every ERROR. It cannot see how the picture reads: view_sketch once before answering.",
      input_schema: obj({}, [])
    },
    {
      name: "edit_elements",
      description: "Change elements by ref: move (dx, dy, or a new x, y), resize (w, h), rotate, rename (label), change a wall's kind or ends (a, b), an object's layer or block, a light's radii. Only the fields given change.",
      input_schema: obj({
        edits: {
          type: "array",
          items: obj({
            ref: str("The element's ref."),
            dx: num("Move right by (squares)."), dy: num("Move down by (squares)."),
            x: num("New left edge / light x."), y: num("New top edge / light y."), w: num("New width."), h: num("New height."),
            rotation: num("New rotation (objects)."), label: str("New label / room name (English)."),
            kind: str("New wall kind (gap = an open passage).", { enum: [...EDIT_KINDS] }), a: pt, b: pt,
            layer: str("New object layer.", { enum: [...OBJECT_LAYERS] }), block: str("New blocking class.", { enum: [...BLOCKS] }),
            bright: num("Light bright radius."), dim: num("Light dim radius."), color: str("Light colour #rrggbb.")
          }, ["ref"])
        }
      }, ["edits"])
    },
    {
      name: "label_walls",
      description: "Name what walls ARE when not a plain one of their kind (palisade, curtain wall, armored hull, hedge, chain-link fence, bulletproof glass, vault door, blast door; English, 1-3 words), written beside them for the painter. The word goes ONLY on the pieces you list (give every piece it belongs to: a ship's outer hull, not its inner partitions) and on pieces that continue one of them in a straight line with no other wall meeting there; empty label = remove the word from those pieces. The GM can edit it by hand.",
      input_schema: obj({
        walls: { type: "array", items: obj({ ref: str("A wall piece."), refs: { type: "array", items: { type: "string" }, description: "More wall pieces that get the same word." }, label: str(`What these walls are, English (max ${LABEL_MAX} characters); empty = none.`) }, ["label"]) }
      }, ["walls"])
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
      description: "Set the scene's size in squares. Call it FIRST on a new, empty scene whose size does not fit the place. Only for a scene with no map picture and an empty sketch; otherwise refused.",
      input_schema: obj({ w: num("Width in squares (5-200)."), h: num("Height in squares (5-200).") }, ["w", "h"])
    },
    {
      name: "set_heights",
      description: `Heights for the CENTRAL PERSPECTIVE paint mode (set_paint_mode): every wall and object is drawn extruded to its height, its footprint where you put it and its top leaning outward from the centre. Defaults come from the kind (squares): walls, doors, windows ${WALL_HEIGHTS.wall}; low walls / fences ${WALL_HEIGHTS.low}; bars ${WALL_HEIGHTS.bars}; objects: solid ${OBJECT_HEIGHTS.solid}, low ${OBJECT_HEIGHTS.low}, none ${OBJECT_HEIGHTS.none}, rugs and flat things ${OBJECT_HEIGHTS.flat}, trees, towers, mechs, statues ${OBJECT_HEIGHTS.tall}, overhead things ${OBJECT_HEIGHTS.overhead}, ground areas 0. Set a height only where it matters (a mech 4, a tower 6, a low counter 0.5, a tall hall's walls 3); auto: true goes back to the default. The GM can change them by hand too; read_sketch lists every height that is set.`,
      input_schema: obj({
        heights: { type: "array", items: obj({ ref: str("The wall's or object's ref."), height: num(`Height in squares (0-${HEIGHT_MAX}).`), auto: bool("true = back to the default of its kind.") }, ["ref"]) }
      }, ["heights"])
    },
    {
      name: "set_paint_mode",
      description: "How the GM's painting will draw the map: flat (straight from above, the default) or perspective (central perspective: one camera above a centre point, so walls and things lean outward, more the farther from it and the taller they are, and their sides toward the centre show; like a photo of a model from above). Saved on the scene (the GM sees and may change it in the paint window); view_sketch then shows the plan this way. Use perspective when the GM asks for depth, a 3D look or a perspective map.",
      input_schema: obj({
        mode: str("flat or perspective.", { enum: [...PAINT_MODES] }),
        strength: num(`Perspective lean: how far a full wall's top leans outward, as a share of its distance from the centre (${STRENGTH_RANGE[0]}-${STRENGTH_RANGE[1]}; default 0.1).`),
        cx: num("Centre under the camera, as a share of the scene's width (0-1; default 0.5)."),
        cy: num("Centre under the camera, as a share of the scene's height (0-1; default 0.5).")
      }, ["mode"])
    },
    {
      name: "set_terrain",
      description: `Raised / sunken ground and ramps (a castle mound, hill, platform; ditch, moat, pit; ramp, bridge). A ground area (layer floor) with an elevation: its outline is the bank's foot, the bank runs \`slope\` squares inward to a level top; what stands inside stands on it (both paint modes). elevation: squares above plain ground, absolute, negative = sunken (a mound inside a moat rises from the moat's bottom). Word defaults: motte 2.5; mound, hill 2; rampart, terrace 1; platform 0.5; ditch, moat -1; pit -1.5. A ramp (words ramp / bridge / causeway / stairs, or ramp: true) runs straight from the ground at one end to the other: put its ends ON the levels it joins. auto: true = back to the word defaults. The GM can edit these by hand.`,
      input_schema: obj({
        areas: { type: "array", items: obj({
          ref: str("The ground area's (or ramp's) ref."),
          elevation: num(`Level of its top in squares (-${ELEVATION_MAX} to ${ELEVATION_MAX}; 0 = plain ground, no terrain).`),
          slope: num(`Width of its bank in squares (0.1-${SLOPE_MAX}; default about three quarters of the rise).`),
          ramp: bool("true = a ramp / bridge between levels, false = not one (whatever its words)."),
          auto: bool("true = back to the defaults of its words.")
        }, ["ref"]) }
      }, ["areas"])
    },
    {
      name: "view_sketch",
      description: "Look at the sketch as the painter will see it, in the scene's paint mode (in central perspective the walls and things stand extruded, footprints in place and tops leaning outward: check that nothing important hides behind a tall thing) (a picture like an architect's plan in greys: walls as outlined grey bands, doors and gates as light hatched slabs between two jambs in a cut of the band, windows as three thin lines in such a cut, low walls as thin double lines, dark ticked bars, purple dashed secret doors (the painter sees plain wall), grey dotted open passages (gaps), grey blue-outlined labelled objects in deeper shades where they stand on others, pale beige ground areas with a dashed green outline, dashed teal things overhead, grey room names, yellow light dots, magenta grid, square numbers on the edges) with the check's problems circled in red. Costs about 1,000-1,500 input tokens: use it once after building and once after big fixes.",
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
const notEnglish = (labels) => { const l = labels.filter((x) => NON_ENGLISH_RE.test(x)); return l.length ? [`note: not English: ${l.map((x) => `"${x}"`).join(", ")}; labels and room names must be English (edit them)`] : []; };

/** Squares model + the layout (for converting back to canvas px). Walls and objects carry their own height / word / terrain
 *  fields when set (check.mjs toSquares keeps the layout's order). */
async function model(adapter) {
  const layout = await adapter.layout();
  return { layout, m: toSquares(layout) };
}

/**
 * What the perspective view hides (fix 2026-12-09, real edit test: walls at 8 hid an office's floor and a keep at 7 its
 * interior, and the agent called it "looks right"): measured, so the agent need not judge it from the picture. Facts only,
 * no check warning; "" when nothing is hidden or the view is flat.
 */
export function hiddenText(layout) {
  let list = [];
  try { list = perspectiveHidden(layout); } catch { list = []; }
  if (!list.length) return "";
  const what = list.map((h) => `${h.type === "room" ? "room " : h.type === "area" ? "area " : ""}"${h.label}" ${Math.round(h.share * 100)}% hidden by ${h.by === "walls" ? "wall sides" : `"${h.by}"`}`);
  return `Hidden in this perspective (the painting will not show these parts): ${what.join("; ")}. Never call such a view right: if something that matters for play is hidden by heights or a view you set in this message, lower them (set_heights) or move the centre (set_paint_mode); if the GM set them, tell the GM instead of changing them.`;
}

/** The paint mode, own heights, terrain and wall runs (read_sketch; a line each; the sketch block has the same, check.mjs). */
const perspectiveLines = (m) => extraLines(m).map(([, l]) => l);

function elementByRef(m, ref) {
  const id = m.ids.resolve(ref);
  if (!id) return null;
  for (const [type, list] of [["wall", m.walls], ["light", m.lights], ["object", m.objects], ["room", m.rooms]]) {
    const e = list.find((x) => x.id === id);
    if (e) return { type, e };
  }
  return null;
}

/** A polygon's corners after an edit: a new x / y moves and w / h resize its bounding box; the closing repeat is dropped. */
function editedPolygon(points, ed, dx, dy) {
  const pts = [...points];
  while (pts.length > 3 && dist(pts[0], pts.at(-1)) <= 1e-6) pts.pop();
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const x0 = Math.min(...xs), y0 = Math.min(...ys), w0 = Math.max(...xs) - x0, h0 = Math.max(...ys) - y0;
  const x = (isNum(ed.x) ? ed.x : x0) + dx, y = (isNum(ed.y) ? ed.y : y0) + dy;
  const kx = isNum(ed.w) && ed.w > 0 && w0 > 0 ? ed.w / w0 : 1, ky = isNum(ed.h) && ed.h > 0 && h0 > 0 ? ed.h / h0 : 1;
  return pts.map((p) => [x + (p[0] - x0) * kx, y + (p[1] - y0) * ky]);
}

/**
 * The check after a change, as a short tail: totals (and what they were before), the problems touching the given refs, and
 * the first TAIL_OTHERS of the rest (errors first) with their text, so the model needs no check_sketch call to read them.
 */
function quickCheck(m2, refs, before = null) {
  const res = checkSketch(m2);
  const line = (x) => `${x.level === "error" ? "ERROR" : "warn"} ${x.code}: ${x.msg}`;
  const mine = res.issues.filter((x) => x.refs.some((r) => refs.has(r)));
  const rest = res.issues.filter((x) => !mine.includes(x));
  const was = before && (before.errors !== res.errors || before.warnings !== res.warnings) ? ` (was ${before.errors}/${before.warnings})` : "";
  const out = [`check: ${res.errors} error(s), ${res.warnings} warning(s) in the whole sketch${was}${mine.length ? `; about these ${mine.length}:` : ""}`, ...mine.slice(0, 6).map(line)];
  if (rest.length) out.push(`${mine.length ? "elsewhere" : "the problems"}${rest.length > TAIL_OTHERS ? ` (first ${TAIL_OTHERS} of ${rest.length}; check_sketch lists all)` : ""}:`, ...rest.slice(0, TAIL_OTHERS).map(line));
  return out.join("\n");
}

/** Create the documents of a squares spec; returns new refs and the fresh model. */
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
  return createSpec(adapter, layout, { walls: plan.create }, journal);
}

const wallLine = (m, refs, kinds = null) => m.walls.filter((w) => refs.has(w.ref) && (!kinds || kinds.includes(w.kind))).map((w) => `${w.ref} ${w.kind} ${fmtSpan(w.a, w.b)}`);
/** The openings a change made, absolute, ends in reading order, sorted by place: "door 4,7->5,7 (ref)"; a door on a curve
 *  (several chords) is one line with all its refs. */
function openingLines(m2, refs) {
  const key = (w) => [Math.min(w.a[1], w.b[1]), Math.min(w.a[0], w.b[0])];
  return openingRuns(m2.walls.filter((w) => refs.has(w.ref) && OPENING_KINDS.includes(w.kind)))
    .sort((p, q) => key(p)[0] - key(q)[0] || key(p)[1] - key(q)[1])
    .map((r) => `${r.kind} ${fmtSpan(r.a, r.b)} (${r.pieces.map((w) => w.ref).join("+")})`);
}

/** Is a span already an opening of this kind (an existing wall of the kind covers it)? -> the wall or null */
function alreadyThere(walls, piece) {
  const L = dist(piece.a, piece.b);
  return walls.find((w) => w.kind === piece.kind && collinear(w.a, w.b, piece.a, piece.b) && pointSeg(piece.a, w.a, w.b).d <= EPS * 2 && pointSeg(piece.b, w.a, w.b).d <= EPS * 2 && dist(w.a, w.b) >= L - EPS * 2) ?? null;
}
/** A gap over a span with no wall on it is already open. */
/** The point lies on the line of `wall` (beyond its end) and a span of `width` centred there has no wall: that open span, or null. */
function openAtPoint(walls, wall, p, width) {
  const L = dist(wall.a, wall.b);
  if (L < EPS) return null;
  const ux = (wall.b[0] - wall.a[0]) / L, uy = (wall.b[1] - wall.a[1]) / L;
  if (Math.abs((p[0] - wall.a[0]) * uy - (p[1] - wall.a[1]) * ux) > 0.05) return null;
  const piece = { a: [r2(p[0] - ux * width / 2), r2(p[1] - uy * width / 2)], b: [r2(p[0] + ux * width / 2), r2(p[1] + uy * width / 2)] };
  return alreadyOpen(walls, piece) ? piece : null;
}
/** No blocking piece on the span (a sketch made before gaps were pieces: the gap is simply no wall). */
const alreadyOpen = (walls, piece) => !walls.some((w) => HOST_KINDS.includes(w.kind) && w.kind !== "gap" && collinear(w.a, w.b, piece.a, piece.b) && pointSeg([(piece.a[0] + piece.b[0]) / 2, (piece.a[1] + piece.b[1]) / 2], w.a, w.b).d <= EPS);

/** A line spec -> its points (smooth: through a curve). */
const linePoints = (ln) => (ln.smooth && ln.points.length >= 3 ? smoothPoints(ln.points, { closed: !!ln.closed, step: 0.75 }) : ln.points);
/** A polyline whose last point repeats its first is closed (the repeat dropped: a smooth ring has no kink there). */
const closedLine = (ln) => (ln.points.length >= 4 && dist(ln.points[0], ln.points.at(-1)) <= 1e-6 ? { ...ln, points: ln.points.slice(0, -1), closed: true } : ln);
/** Pieces of a polyline / ring. */
function polyPieces(points, kind, closed, label = "") {
  const seq = closed && points.length > 2 ? [...points, points[0]] : points;
  const out = [];
  for (let j = 0; j + 1 < seq.length; j++) out.push({ a: seq[j], b: seq[j + 1], kind, ...(label ? { label } : {}) });
  return out;
}

/**
 * The shape an item means (fix 2026-12-08, real run: an add_areas polygon sent without `shape` failed its whole batch): the
 * given one; with none, points and no x / y / w / h mean a polygon (a path when a width is given to an area); else rect.
 */
function impliedShape(o, what) {
  if (o?.shape) return o.shape;
  const box = [o?.x, o?.y, o?.w, o?.h].some(isNum);
  if (!box && Array.isArray(o?.points) && o.points.length >= 2) return what === "areas" && (isNum(o.width) || o.points.length < 3) ? "path" : "polygon";
  return "rect";
}

/** Pieces with a wall word (an empty / missing word: unchanged). */
const labelled = (pieces, label) => { const l = wallLabelOf(label); return l ? pieces.map((pc) => ({ ...pc, label: l })) : pieces; };

/** One object / area item -> the squares spec for specToData, or an error text. */
function shapeSpec(o, k, { layer, block, what }) {
  const label = lbl(o?.label);
  if (!label) return `${what}[${k}]: label is required`;
  const rotation = isNum(o.rotation) ? o.rotation : 0;
  const shapeIn = impliedShape(o, what);
  if (shapeIn === "path") {
    if (!Array.isArray(o.points) || o.points.length < 2 || !o.points.every(P2)) return `${what}[${k}] "${label}": a path needs 2+ points`;
    // a path whose last point is its first is a ring (a moat round a bailey): closed, smoothed all round
    const ring = o.points.length >= 4 && dist(o.points[0], o.points.at(-1)) <= 1e-6;
    const pts = ring ? o.points.slice(0, -1) : o.points;
    const line = o.smooth && pts.length >= 3 ? smoothPoints(pts, { step: 0.75, closed: ring }) : pts;
    const poly = pathPolygon(line, isNum(o.width) && o.width > 0 ? o.width : 2, { closed: ring });
    if (poly.length < 3) return `${what}[${k}] "${label}": the path is too short`;
    return { label, shape: "polygon", points: poly, rotation: 0, layer, block };
  }
  const shape = OBJECT_SHAPES.includes(shapeIn) ? shapeIn : "rect";
  if (shape === "polygon") {
    if (!Array.isArray(o.points) || o.points.length < 3 || !o.points.every(P2)) return `${what}[${k}] "${label}": a polygon needs 3+ points`;
    // a polygon's corners repeating the first at the end: the same ring
    const corners = o.points.length >= 4 && dist(o.points[0], o.points.at(-1)) <= 1e-6 ? o.points.slice(0, -1) : o.points;
    const points = o.smooth ? smoothPoints(corners, { closed: true, step: 0.75 }) : corners;
    return { label, shape, points, rotation, layer, block };
  }
  if (![o.x, o.y, o.w, o.h].every(isNum) || !(o.w > 0 && o.h > 0)) return `${what}[${k}] "${label}": x, y, w, h are required (w, h > 0)${Array.isArray(o.points) ? `, or shape polygon${what === "areas" ? " / path" : ""} for points` : ""}`;
  return { label, shape, x: o.x, y: o.y, w: o.w, h: o.h, rotation, layer, block };
}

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

async function addShapes(list, adapter, journal, { what, layerOf, blockOf }) {
  const { layout, m } = await model(adapter);
  if (!list.length) return bad(`${what} is empty`);
  if (list.length > MAX_PER_CALL) return bad(`at most ${MAX_PER_CALL} ${what} per call`);
  const objects = [], assumed = [];
  for (const [k, o] of list.entries()) {
    const sp = shapeSpec(o, k, { layer: layerOf(o), block: blockOf(o), what });
    if (typeof sp === "string") return bad(sp);
    if (!o.shape && impliedShape(o, what) !== "rect") assumed.push(`${what}[${k}] "${sp.label}": no shape given, taken as ${impliedShape(o, what)}`);
    objects.push(sp);
  }
  const before = checkSketch(m);
  const out = await createSpec(adapter, layout, { objects }, journal);
  // every object says its blocking class (and whether the label chose it), so the defaults are never a surprise
  const asked = new Map(out.made.map((id, k) => [id, objects[k]?.block]));
  const ls = out.m.objects.filter((o) => out.refs.has(o.ref)).map((o) => `${o.ref} "${o.label}"${o.layer !== "object" ? ` [${o.layer}]` : ` blocks ${o.block}${BLOCKS.includes(asked.get(o.id)) ? "" : " (default)"}`}`);
  return { ok: true, summary: { objects: ls.length }, modelContent: [`added ${ls.length}: ${ls.join(", ")}`, ...assumed, ...notEnglish(objects.map((o) => o.label)), quickCheck(out.m, out.refs, before)].join("\n") };
}

const TOOLS = {
  async read_sketch(_, adapter) {
    const { m } = await model(adapter);
    const lines = elementLines(m).map(([, l]) => l);
    return { ok: true, summary: { elements: lines.length }, modelContent: [`scene ${sceneHeader(m)}`, ...lines, ...perspectiveLines(m)].join("\n") || "empty" };
  },

  async check_sketch(_, adapter) {
    const { m } = await model(adapter);
    const res = checkSketch(m);
    return { ok: true, summary: { errors: res.errors, warnings: res.warnings, rooms: res.rooms.length }, check: { errors: res.errors, warnings: res.warnings, rooms: res.rooms, issues: res.issues }, modelContent: `${checkText(res)}\n${LOOK_NOTE}` };
  },

  async add_room(i, adapter, journal) {
    const { layout, m } = await model(adapter);
    const shape = OBJECT_SHAPES.includes(i.shape) ? i.shape : "rect";
    const walls = i.walls !== false;
    const name = lbl(i.name);
    let outline = [], rect = null, points = null;
    if (shape === "polygon") {
      if (!Array.isArray(i.points) || i.points.length < 3 || !i.points.every(P2)) return bad("a polygon room needs 3+ points [x, y]");
      points = i.points;
      outline = walls ? polyPieces(points, "wall", true) : [];
    } else {
      const { x, y, w, h } = i;
      if (![x, y, w, h].every(isNum) || !(w >= 1 && h >= 1)) return bad("x, y, w, h must be numbers, w and h at least 1");
      rect = { x, y, w, h };
      if (walls) {
        if (shape === "ellipse") outline = polyPieces(ellipsePoints({ ...rect, step: CURVE_STEP }), "wall", true);
        else {
          const sides = Array.isArray(i.sides) && i.sides.length ? i.sides.filter((s) => ["n", "e", "s", "w"].includes(s)) : ["n", "e", "s", "w"];
          const rp = roomPieces(rect, { sides, openings: [] });
          outline = rp.pieces;
        }
      }
    }
    if (!walls && !name) return bad("a room with walls: false needs a name");
    // openings: {side, at} on a rect's side, or an absolute point {x, y} on the outline (any shape)
    const openings = Array.isArray(i.openings) ? i.openings : [];
    const opPieces = [], notes = [];
    if (openings.length && !walls) notes.push("openings skipped: a name-only room has no walls (use add_openings on the walls there)");
    else for (const [k, o] of openings.entries()) {
      const kind = OPEN_IN.includes(o?.kind) ? o.kind : "door";
      const width = isNum(o?.width) && o.width > 0 ? o.width : 1;
      if (o?.side) {
        if (!rect || shape !== "rect") { notes.push(`openings[${k}]: side/at works on rect rooms only; give x, y`); continue; }
        const rp = roomPieces(rect, { sides: [], openings: [{ side: o.side, at: o.at, width, kind }] });
        if (rp.errors.length) return bad(rp.errors.join("; ").replace("openings[0]", `openings[${k}]`));
        opPieces.push(...labelled(rp.pieces, o.label));
      } else if (isNum(o?.x) && isNum(o?.y)) {
        const hit = openingPieces([...outline, ...m.walls.filter((w) => CLOSING_KINDS.includes(w.kind))], [o.x, o.y], { width, kind, snap: SNAP_TO_WALL });
        if (!hit) { notes.push(`openings[${k}] at ${fmtPt([o.x, o.y])}: not on the room's outline (within ${SNAP_TO_WALL}), skipped`); continue; }
        opPieces.push(...labelled(hit.pieces, o.label));
      } else return bad(`openings[${k}]: give side (+ at) or x, y`);
    }
    if (outline.length + opPieces.length > MAX_PIECES) return bad(`at most ${MAX_PIECES} wall pieces per call`);
    const before = checkSketch(m);
    const plan = planPieces(m.walls, [...outline, ...opPieces]);
    const out = await applyPlan(adapter, layout, plan, journal);
    let roomRef = "", m2 = out.m;
    if (name) {
      const spec = shape === "polygon" ? { label: name, shape, points, open: !walls } : { label: name, shape, ...rect, open: !walls };
      const r = await createSpec(adapter, layout, { rooms: [spec] }, journal);
      m2 = r.m; roomRef = [...r.refs][0] ?? "";
      // the new document may lengthen older short refs (two ids sharing 5 characters): refs again from the ids, in the fresh model
      out.refs = new Set([...out.made, ...r.made].map((id) => m2.ids.short(id)));
    }
    const wallsMade = m2.walls.filter((w) => out.refs.has(w.ref)).length;
    const ops = openingLines(m2, out.refs);
    const reused = plan.skipped ? `; ${plan.skipped} piece(s) already had walls (reused)` : "";
    const cut = plan.cut.length ? `; cut ${plan.cut.length} existing wall(s) for openings` : "";
    const where = shape === "polygon" ? `polygon ${points.map(fmtPt).join(" ")}` : `${shape === "ellipse" ? "ellipse " : ""}x ${rect.x} y ${rect.y} w ${rect.w} h ${rect.h}`;
    return {
      ok: true, summary: { room: name, walls: wallsMade },
      modelContent: [`room ${name ? `"${name}" ${roomRef} ` : ""}${where}${walls ? "" : " (name only, no walls)"}: ${wallsMade} new wall piece(s)${reused}${cut}`,
        ...(ops.length ? [`openings: ${ops.join("; ")}`] : []), ...notes, ...notEnglish(name ? [name] : []), quickCheck(m2, out.refs, before)].join("\n")
    };
  },

  async add_walls(i, adapter, journal) {
    const { layout, m } = await model(adapter);
    const lines = Array.isArray(i.lines) ? i.lines : [], arcs = Array.isArray(i.arcs) ? i.arcs : [];
    if (!lines.length && !arcs.length) return bad("give lines or arcs");
    const pieces = [];
    for (const [k, ln] of lines.entries()) {
      const pts = Array.isArray(ln?.points) ? ln.points : [];
      if (pts.length < 2 || !pts.every(P2)) return bad(`lines[${k}].points needs 2+ [x, y] pairs`);
      const kind = WALL_KINDS_IN.includes(ln.kind) ? ln.kind : "wall";
      const cl = closedLine({ ...ln, points: pts });
      pieces.push(...polyPieces(linePoints(cl), kind, !!cl.closed, wallLabelOf(ln.label)));
    }
    for (const [k, a] of arcs.entries()) {
      if (![a?.x, a?.y, a?.r].every(isNum) || !(a.r > 0)) return bad(`arcs[${k}]: x, y and r > 0 are required`);
      const kind = WALL_KINDS_IN.includes(a.kind) ? a.kind : "wall";
      const ap = arcPoints({ x: a.x, y: a.y, r: a.r, from: isNum(a.from) ? a.from : 0, to: isNum(a.to) ? a.to : 360, step: CURVE_STEP });
      pieces.push(...polyPieces(ap.points, kind, ap.closed, wallLabelOf(a.label)));
    }
    if (pieces.length > MAX_PIECES) return bad(`at most ${MAX_PIECES} pieces per call`);
    const before = checkSketch(m);
    const plan = planPieces(m.walls, pieces);
    const out = await applyPlan(adapter, layout, plan, journal);
    const n = out.m.walls.filter((w) => out.refs.has(w.ref)).length;
    const ops = openingLines(out.m, out.refs);
    const ls = n <= 24 ? wallLine(out.m, out.refs) : [`(${n} pieces; read_sketch lists them)`];
    return { ok: true, summary: { walls: n }, modelContent: [`${n} new piece(s)${plan.skipped ? `, ${plan.skipped} already there` : ""}${plan.cut.length ? `, cut ${plan.cut.length} existing` : ""}`, ...ls, ...(ops.length && n > 24 ? [`openings: ${ops.join("; ")}`] : []), quickCheck(out.m, out.refs, before)].join("\n") };
  },

  async add_openings(i, adapter, journal) {
    const { layout, m } = await model(adapter);
    const list = Array.isArray(i.openings) ? i.openings : [];
    if (!list.length) return bad("openings is empty");
    const hosts = m.walls.filter((w) => HOST_KINDS.includes(w.kind));
    const pieces = [], notes = [], seen = new Set();
    for (const [k, o] of list.entries()) {
      if (!isNum(o?.x) || !isNum(o?.y)) return bad(`openings[${k}]: x and y are required numbers`);
      const width = isNum(o.width) && o.width > 0 ? o.width : 1;
      const kind = OPEN_IN.includes(o.kind) ? o.kind : "door";
      const hit = openingPieces(hosts, [o.x, o.y], { width, kind, snap: SNAP_TO_WALL });
      if (!hit) { notes.push(`openings[${k}] at ${fmtPt([o.x, o.y])}: no wall within ${SNAP_TO_WALL} squares, skipped`); continue; }
      const a = hit.pieces[0].a, b = hit.pieces.at(-1).b;
      // a gap asked for again: the point now sits in the open passage on the wall's line, so the nearest wall end is beside it
      const open = kind === "gap" && hit.d > 0.05 && openAtPoint(m.walls, hit.wall, [o.x, o.y], width);
      if (open) { notes.push(`openings[${k}]: gap ${fmtSpan(open.a, open.b)} already there, nothing changed`); continue; }
      if (hit.pieces.every((pc) => alreadyThere(m.walls, pc)) || (kind === "gap" && hit.pieces.every((pc) => alreadyOpen(m.walls, pc)))) {
        const w = alreadyThere(m.walls, hit.pieces[0]);
        notes.push(`openings[${k}]: ${kind} ${fmtSpan(a, b)} already there${w ? ` (${w.ref})` : ""}, nothing changed`);
        continue;
      }
      const key = `${kind} ${fmtPt(a)} ${fmtPt(b)}`;
      if (seen.has(key)) { notes.push(`openings[${k}]: the same as an earlier one in this call, skipped`); continue; }
      seen.add(key);
      if (hit.d > 0.05) notes.push(`openings[${k}]: moved ${r2(hit.d)} onto wall ${hit.wall.ref}`);
      if (Math.abs(hit.width - width) > 0.05) notes.push(`openings[${k}]: ${r2(hit.width)} squares wide (the curve's pieces)`);
      pieces.push(...labelled(hit.pieces, o.label));
    }
    if (!pieces.length) return { ok: notes.some((x) => /already there/.test(x)), summary: { openings: 0 }, modelContent: ["no opening made", ...notes].join("\n") };
    const before = checkSketch(m);
    const plan = planPieces(m.walls, pieces);
    const out = await applyPlan(adapter, layout, plan, journal);
    const ops = openingLines(out.m, out.refs);
    return { ok: true, summary: { openings: ops.length }, modelContent: [`${ops.length} opening(s); cut ${plan.cut.length} wall(s)`, ...ops, ...notes, quickCheck(out.m, out.refs, before)].join("\n") };
  },

  async add_objects(i, adapter, journal) {
    return addShapes(Array.isArray(i.objects) ? i.objects : [], adapter, journal, {
      what: "objects", layerOf: (o) => (OBJECT_LAYERS.includes(o?.layer) ? o.layer : "object"), blockOf: (o) => (BLOCKS.includes(o?.block) ? o.block : undefined)
    });
  },

  async add_areas(i, adapter, journal) {
    return addShapes(Array.isArray(i.areas) ? i.areas : [], adapter, journal, { what: "areas", layerOf: () => "floor", blockOf: () => "none" });
  },

  async add_lights(i, adapter, journal) {
    const { layout, m } = await model(adapter);
    const list = Array.isArray(i.lights) ? i.lights : [];
    if (!list.length) return bad("lights is empty");
    if (list.length > MAX_PER_CALL) return bad(`at most ${MAX_PER_CALL} lights per call`);
    const lights = [];
    for (const [k, l] of list.entries()) {
      if (!isNum(l?.x) || !isNum(l?.y)) return bad(`lights[${k}]: x and y are required`);
      const color = /^#[0-9a-f]{6}$/i.test(String(l.color ?? "")) ? l.color : "";
      lights.push({ x: l.x, y: l.y, bright: isNum(l.bright) ? Math.max(0, l.bright) : undefined, dim: isNum(l.dim) ? Math.max(0, l.dim) : undefined, color });
    }
    const before = checkSketch(m);
    const out = await createSpec(adapter, layout, { lights }, journal);
    const ls = out.m.lights.filter((l) => out.refs.has(l.ref)).map((l) => `${l.ref} ${fmtPt([l.x, l.y])}`);
    return { ok: true, summary: { lights: ls.length }, modelContent: [`added ${ls.length}: ${ls.join(", ")}`, quickCheck(out.m, out.refs, before)].join("\n") };
  },

  async auto_fix(i, adapter, journal) {
    const { layout, m } = await model(adapter);
    const fix = autoFix(m, { entrance: i.entrance !== false, rooms: i.rooms !== false });
    const diff = wallDiff(m.walls, fix.walls);
    const px = (p) => squaresToPx(layout, ...p);
    if (diff.remove.length) { journal?.removed("Wall", await adapter.snapshot("Wall", diff.remove)); await adapter.remove("Wall", diff.remove); }
    if (diff.update.length) {
      journal?.updated("Wall", await adapter.snapshot("Wall", diff.update.map((u) => u.id)));
      await adapter.update("Wall", diff.update.map((u) => ({ _id: u.id, ...wallUpdateData({ a: px(u.a), b: px(u.b), kind: u.kind }) })));
    }
    let refs = new Set();
    if (diff.create.length) refs = (await createSpec(adapter, layout, { walls: diff.create }, journal)).refs;
    const { m: m2 } = await model(adapter);
    const res = checkSketch(m2);
    const changed = diff.remove.length + diff.update.length + diff.create.length;
    return {
      ok: true, summary: { changed },
      modelContent: [`auto_fix: ${changed ? `${diff.update.length} wall(s) moved, ${diff.remove.length} replaced, ${diff.create.length} new piece(s)` : "nothing changed"}`,
        ...fix.steps.filter((s) => s.n || s.step === "entrance").map((s) => `${s.step}: ${s.kept ? "" : "(not kept) "}${s.msg}`),
        `check: ${res.errors} error(s), ${res.warnings} warning(s) (was ${fix.before.errors}/${fix.before.warnings})`, LOOK_NOTE].join("\n")
    };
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
        const kind = EDIT_KINDS.includes(ed.kind) ? ed.kind : e.kind;
        push("Wall", { _id: e.id, ...wallUpdateData({ a: px(...a), b: px(...b), kind, height: e.height, label: e.label }) });
      } else if (type === "light") {
        const x = (isNum(ed.x) ? ed.x : e.x) + dx, y = (isNum(ed.y) ? ed.y : e.y) + dy;
        const d = layout.grid.distance;
        const L = lightData({ x: px(x, y)[0], y: px(x, y)[1], bright: (isNum(ed.bright) ? ed.bright : e.bright) * d, dim: (isNum(ed.dim) ? ed.dim : e.dim) * d, color: /^#[0-9a-f]{6}$/i.test(String(ed.color ?? "")) ? ed.color : e.color });
        push("AmbientLight", { _id: e.id, ...L });
      } else if (type === "room") {
        const label = lbl(ed.label) || e.label;
        if (e.shape === "polygon") push("Drawing", { _id: e.id, ...roomData({ label, shape: "polygon", points: editedPolygon(e.points, ed, dx, dy).map((p) => px(...p)), open: e.open }) });
        else {
          const x = (isNum(ed.x) ? ed.x : e.x) + dx, y = (isNum(ed.y) ? ed.y : e.y) + dy;
          const w = isNum(ed.w) && ed.w > 0 ? ed.w : e.w, h = isNum(ed.h) && ed.h > 0 ? ed.h : e.h;
          const [X, Y] = px(x, y);
          push("Drawing", { _id: e.id, ...roomData({ label, shape: e.shape, x: X, y: Y, w: w * S, h: h * S, open: e.open }) });
        }
      } else {
        const label = lbl(ed.label) || e.label, layer = OBJECT_LAYERS.includes(ed.layer) ? ed.layer : e.layer, block = BLOCKS.includes(ed.block) ? ed.block : e.block;
        const rotation = isNum(ed.rotation) ? ed.rotation : e.rotation;
        if (e.shape === "polygon") {
          const pts = editedPolygon(e.points, ed, dx, dy);
          const d = placeholderData({ label, shape: "polygon", points: pts.map((p) => px(...p)), rotation, layer, block, height: e.height, elevation: e.elevation, slope: e.slope, ramp: e.ramp });
          if (e.cls !== "Tile") push("Drawing", { _id: e.id, ...d });
        } else {
          const x = (isNum(ed.x) ? ed.x : e.x) + dx, y = (isNum(ed.y) ? ed.y : e.y) + dy;
          const w = isNum(ed.w) && ed.w > 0 ? ed.w : e.w, h = isNum(ed.h) && ed.h > 0 ? ed.h : e.h;
          const [X, Y] = px(x, y);
          if (e.cls === "Tile") push("Tile", { _id: e.id, x: Math.round(X), y: Math.round(Y), width: Math.round(w * S), height: Math.round(h * S), rotation, "flags.moinens-ai-gen.sketchObject.label": label, "flags.moinens-ai-gen.sketchObject.layer": layer, "flags.moinens-ai-gen.sketchObject.block": block });
          else push("Drawing", { _id: e.id, ...placeholderData({ label, shape: e.shape, x: X, y: Y, w: w * S, h: h * S, rotation, layer, block, height: e.height, elevation: e.elevation, slope: e.slope, ramp: e.ramp }) });
        }
      }
      touched.add(e.ref);
      done.push(e.ref);
    }
    const before = checkSketch(m);
    for (const [cls, changes] of byCls) {
      if (!changes.length) continue;
      journal?.updated(cls, await adapter.snapshot(cls, changes.map((c) => c._id)));
      await adapter.update(cls, changes);
    }
    const { m: m2 } = await model(adapter);
    return { ok: done.length > 0, summary: { edited: done.length }, modelContent: [`changed ${done.length}: ${done.join(", ") || "-"}`, ...notes, ...notEnglish(list.map((ed) => lbl(ed?.label)).filter(Boolean)), quickCheck(m2, touched, before)].join("\n") };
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
    const before = checkSketch(m);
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
    return { ok: true, summary: { removed: gone.length }, modelContent: [`removed ${gone.length}: ${gone.join(", ")}`, ...notes, quickCheck(m2, new Set(), before)].join("\n") };
  },

  async resize_scene(i, adapter) {
    const { m } = await model(adapter);
    const w = Math.round(Number(i.w)), h = Math.round(Number(i.h));
    if (!(w >= 5 && h >= 5 && w <= 200 && h <= 200)) return bad("w and h must be 5-200 squares");
    if (typeof adapter.resize !== "function") return bad("this scene cannot be resized here");
    if (m.walls.length || m.objects.length || m.lights.length || m.rooms.length) return bad("the sketch is not empty (resizing would shift it); ask the GM to resize the scene in its settings");
    const r = await adapter.resize(w, h);
    if (r && r.ok === false) return bad(r.reason ?? "refused");
    // the sketch block's header still shows the old size until the next GM message: the fresh header replaces it
    const { m: m2 } = await model(adapter);
    const same = Math.abs(m2.w - w) < 0.01 && Math.abs(m2.h - h) < 0.01;
    return { ok: same, summary: { w: m2.w, h: m2.h }, modelContent: same ? `scene is now ${sceneHeader(m2)} (this replaces the header line of the sketch block above)` : `the scene did not take the new size: it is still ${sceneHeader(m2)}` };
  },

  async set_heights(i, adapter, journal) {
    const { m } = await model(adapter);
    const list = Array.isArray(i.heights) ? i.heights : [];
    if (!list.length) return bad("heights is empty");
    const byCls = new Map(), done = [], notes = [];
    const push = (cls, ch) => { (byCls.get(cls) ?? byCls.set(cls, []).get(cls)).push(ch); };
    for (const [k, it] of list.entries()) {
      const hit = elementByRef(m, it?.ref);
      if (!hit || (hit.type !== "wall" && hit.type !== "object")) { notes.push(`heights[${k}]: "${it?.ref}" is no wall or object`); continue; }
      const h = it.auto === true ? null : explicitHeight(it.height);
      if (it.auto !== true && h === null) { notes.push(`heights[${k}] ${it.ref}: give height (0-${HEIGHT_MAX}) or auto: true`); continue; }
      const { type, e } = hit;
      const flag = type === "wall" ? WALL_FLAG : OBJECT_FLAG;
      push(type === "wall" ? "Wall" : e.cls, { _id: e.id, [`flags.${MODULE_ID}.${flag}.height`]: h });
      const def = type === "wall" ? wallHeight({ kind: e.kind }) : objectHeight({ ...e, height: null });
      done.push(`${e.ref}${type === "object" ? ` "${e.label}"` : ` ${e.kind}`} ${h === null ? `auto (${def})` : `${h} (default ${def})`}`);
    }
    for (const [cls, changes] of byCls) {
      journal?.updated(cls, await adapter.snapshot(cls, changes.map((c) => c._id)));
      await adapter.update(cls, changes);
    }
    const mode = (m.view ?? normalizeView()).mode;
    return { ok: done.length > 0, summary: { heights: done.length }, modelContent: [`heights ${done.length}: ${done.join(", ") || "-"}`, ...notes, ...(mode !== "perspective" && done.length ? ["note: the paint mode is flat; heights show only in central perspective (set_paint_mode)"] : [])].join("\n") };
  },

  async label_walls(i, adapter, journal) {
    const { m } = await model(adapter);
    const list = Array.isArray(i.walls) ? i.walls : [];
    if (!list.length) return bad("walls is empty");
    // fix 2026-12-09 (real edit test): the word goes on the listed pieces only (it used to spread over every wall joined to
    // them, T-junctions included, so a ship's hull word landed on its inner partitions)
    const changes = new Map(), notes = [], done = [], given = new Map();
    for (const [k, it] of list.entries()) {
      const label = wallLabelOf(it?.label);
      const refs = [...(it?.ref ? [it.ref] : []), ...(Array.isArray(it?.refs) ? it.refs : [])];
      if (!refs.length) { notes.push(`walls[${k}]: give ref or refs`); continue; }
      const pieces = [];
      for (const r of refs) {
        const hit = elementByRef(m, r);
        if (!hit || hit.type !== "wall") { notes.push(`walls[${k}]: "${r}" is no wall`); continue; }
        if (hit.e.kind === "gap") { notes.push(`walls[${k}] ${hit.e.ref}: an open passage has no word`); continue; }
        changes.set(hit.e.id, { _id: hit.e.id, [`flags.${MODULE_ID}.${WALL_FLAG}.label`]: label || null });
        given.set(hit.e.id, label);
        pieces.push(hit.e.ref);
      }
      if (pieces.length) done.push(`${label ? `"${label}"` : "no word"} on ${pieces.join(" ")}`);
    }
    if (changes.size) {
      journal?.updated("Wall", await adapter.snapshot("Wall", [...changes.keys()]));
      await adapter.update("Wall", [...changes.values()]);
    }
    // what the plan shows now: a piece cleared here may still show a word it continues straight from
    const after = changes.size ? await model(adapter) : { layout: null, m };
    if (after.layout) {
      const refOf = new Map(after.m.walls.map((w) => [w.id, w.ref]));
      for (const run of wallRuns(after.layout.walls)) {
        const kept = run.walls.filter((w) => given.has(w.id) && given.get(w.id) !== run.label);
        if (kept.length) notes.push(`${kept.map((w) => refOf.get(w.id)).join(" ")} still show "${run.label}": they continue a piece that has it in a straight line (clear that piece too)`);
        const more = run.label ? run.walls.filter((w) => !w.label && !given.has(w.id)) : [];
        if (more.length && run.walls.some((w) => given.get(w.id) === run.label)) notes.push(`"${run.label}" also covers ${more.map((w) => refOf.get(w.id)).join(" ")} (continuing straight)`);
      }
    }
    return { ok: done.length > 0, summary: { pieces: changes.size }, modelContent: [`wall words: ${done.join("; ") || "-"}`, ...notes].join("\n") };
  },

  async set_terrain(i, adapter, journal) {
    const { m } = await model(adapter);
    const list = Array.isArray(i.areas) ? i.areas : [];
    if (!list.length) return bad("areas is empty");
    const byCls = new Map(), notes = [];
    let n = 0;
    const push = (cls, ch) => { (byCls.get(cls) ?? byCls.set(cls, []).get(cls)).push(ch); };
    for (const [k, it] of list.entries()) {
      const hit = elementByRef(m, it?.ref);
      if (!hit || hit.type !== "object") { notes.push(`areas[${k}]: "${it?.ref}" is no ground area or object`); continue; }
      const { e } = hit, F = `flags.${MODULE_ID}.${OBJECT_FLAG}`, ch = { _id: e.id };
      if (it.auto === true) Object.assign(ch, { [`${F}.elevation`]: null, [`${F}.slope`]: null, [`${F}.ramp`]: null });
      else {
        if (it.elevation !== undefined) {
          const v = explicitElevation(it.elevation);
          if (v === null) { notes.push(`areas[${k}] ${e.ref}: elevation must be a number`); continue; }
          if ((e.layer ?? "object") !== "floor") { notes.push(`areas[${k}] ${e.ref}: only a ground area (layer floor) is raised or sunken; make it one (edit_elements layer floor) or use a height`); continue; }
          ch[`${F}.elevation`] = v;
        }
        if (it.slope !== undefined) { const v = explicitSlope(it.slope); if (v === null) { notes.push(`areas[${k}] ${e.ref}: slope must be above 0`); continue; } ch[`${F}.slope`] = v; }
        if (typeof it.ramp === "boolean") ch[`${F}.ramp`] = it.ramp;
        if (Object.keys(ch).length === 1) { notes.push(`areas[${k}] ${e.ref}: give elevation, slope, ramp or auto: true`); continue; }
      }
      push(e.cls, ch);
      n++;
    }
    for (const [cls, changes] of byCls) {
      journal?.updated(cls, await adapter.snapshot(cls, changes.map((c) => c._id)));
      await adapter.update(cls, changes);
    }
    const after = n ? (await model(adapter)).m : m;
    const lines = terrainLines(after).map(([, l]) => l);
    return { ok: n > 0, summary: { areas: n }, modelContent: [`terrain ${n} changed; now:`, ...(lines.length ? lines : ["no raised or sunken ground, no ramps"]), ...notes].join("\n") };
  },

  async set_paint_mode(i, adapter) {
    if (typeof adapter.setView !== "function") return bad("the paint mode cannot be set here");
    if (!PAINT_MODES.includes(i.mode)) return bad(`mode must be ${PAINT_MODES.join(" or ")}`);
    const { m } = await model(adapter);
    const v = normalizeView({ ...m.view, ...Object.fromEntries(["mode", "strength", "cx", "cy"].filter((k) => i[k] !== undefined).map((k) => [k, i[k]])) });
    await adapter.setView(v);
    return { ok: true, summary: { mode: v.mode }, modelContent: v.mode === "perspective" ? `paint mode: central perspective, lean ${v.strength}, centre ${v.cx},${v.cy}; view_sketch shows it` : "paint mode: flat" };
  },

  async view_sketch(i, adapter) {
    if (typeof adapter.render !== "function") return bad("no picture available here");
    const { layout, m } = await model(adapter);
    const res = checkSketch(m);
    const hid = hiddenText(layout);
    const img = await adapter.render({ marks: i.marks !== false ? res.issues.filter((x) => x.at).slice(0, 20) : [], model: m });
    const pv = m.view?.mode === "perspective" ? ` Central perspective (lean ${m.view.strength}, centre ${m.view.cx},${m.view.cy}): walls and objects stand extruded to their heights, footprints in place, tops leaning outward, mid-grey sides.` : "";
    const tv = terrainLines(m).length ? " Raised / sunken ground: light grey banks with dark hachures from the top edge down, the level after the area's word (+2 / \u22121); ramps and bridges with planks across (flat: an arrow up)." : "";
    const text = `picture ${img.width}x${img.height} px of the ${m.w} x ${m.h}-square scene; numbers on the edges are square coordinates.${pv}${tv}${hid ? `
${hid}` : ""}${i.marks !== false && res.issues.length ? ` Red circles: the check's problems (numbered as listed).\n${checkText(res, { max: 20 })}` : ""}`;
    return {
      ok: true, summary: { width: img.width, height: img.height },
      modelContent: [{ type: "text", text }, { type: "image", source: { type: "base64", media_type: img.mediaType ?? "image/png", data: img.data } }]
    };
  }
};

export { r2, rectSides, dist };
