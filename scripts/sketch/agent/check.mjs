// Sketch agent (2026-12-08): the layout in grid squares, short ids, and the architecture check (rooms, gaps, doors,
// reachability, furniture). PURE (dev/test-sketch-agent.mjs).
//
// Rooms are found on a raster: cells of 1/RES square, plus a ring of cells around the scene that is "outside". Two
// neighbouring cells are separated when the segment between their centres crosses a closing wall (wall, door, secret,
// window; a low wall / fence never closes a room). Regions = rooms; the one with the ring = outside. Doors and secret doors
// join the regions on their two sides for reachability; windows do not.
import { EPS, CLOSING_KINDS, DOOR_KINDS, PASSAGE_KINDS, HOST_KINDS, CURVE_STEP, r2, fmtPt, dist, samePt, pointSeg, segsCross, shapePoly, polysOverlap, segHitsPoly, inPoly, bbox, collinear, poleOf, ellipsePoints, polyInside, stackDepths, openingRuns } from "./geometry.mjs";
import { pxToSquares, normalizeView } from "../sketch-layout.mjs";
import { terrainModel } from "../sketch-persp.mjs";
import { wallRuns } from "../sketch-render.mjs";
import { storedNamer } from "./stored.mjs";

/** Raster cells per square of the room finder. */
export const RES = 2;
/** Furniture is shrunk by this much (squares) before the overlap / wall tests, so touching is fine. */
export const INSET = 0.1;
/** A thing poking into a wall line by more than this (squares; about half the drawn wall line) visibly touches it: a warning
 *  (a bed set flush against a wall pokes in by 0). */
export const POKE = 0.03;
/** A scene whose content (every element's extent) covers less than this share of it, on a scene of at least SCENE_BIG
 *  squares², gets a hint (not a warning: it changes no count) that it may be far too large. */
export const SCENE_FILL = 0.3;
export const SCENE_BIG = 400;
/** A region smaller than this (square²) is a pocket, not a room. */
export const MIN_ROOM = 0.9;
/** Clear space kept in front of a door on both sides (squares). */
export const DOOR_CLEAR = 0.5;
/** A placeholder named as an opening (a door, gate, portcullis, hatch, bulkhead), not as something beside one (a door mat). */
export const OPENING_THING = /\b(door|doors|gate|gates|portcullis|hatch|bulkhead|doorway)\b(?!\s*(mat|stop|bell|knocker))/i;
/** Clear space kept in front of a window on both sides by things that block sight (block solid: a bookshelf, a wardrobe, a
 *  filing cabinet; squares). A low thing (a desk, a bench) may stand under a window (fix 2026-12-08, third look at the bank:
 *  a bookshelf and a filing cabinet half a square from a window hid it in every paint mode). */
export const WINDOW_CLEAR = 1;
/** A plain door wider than this (squares) is flagged; a gate never is. */
export const DOOR_WIDE = 3;
/** Polish letters in a label: the painter's words are English (owner's ruling 1, 2026-12-08). */
export const NON_ENGLISH_RE = /[ąćęłńóśźżĄĆĘŁŃÓŚŹŻ]/;

/** A room's outline in squares (rect, ellipse ring, polygon). */
export function roomPoly(r) {
  if (r.shape === "polygon" && r.points?.length >= 3) return r.points;
  if (r.shape === "ellipse") return ellipsePoints({ x: r.x, y: r.y, w: r.w, h: r.h, step: CURVE_STEP });
  return [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
}
/** The point a room's name stands for: its visual centre (inside even for an L-shaped room). */
export const roomCentre = (r) => (r.shape === "polygon" || r.shape === "ellipse" ? poleOf(roomPoly(r)).p.map(r2) : [r.x + r.w / 2, r.y + r.h / 2]);

// ---------- short ids ----------

/** Short, stable handles for document ids (first 5 characters, longer only where two collide). */
export function shortIds(ids) {
  const all = [...new Set(ids.map(String).filter(Boolean))];
  const map = new Map();
  for (const id of all) {
    let n = Math.min(5, id.length);
    while (n < id.length && all.some((o) => o !== id && o.startsWith(id.slice(0, n)))) n++;
    map.set(id, id.slice(0, n));
  }
  const resolve = (s) => {
    const q = String(s ?? "").trim();
    if (!q) return null;
    if (map.has(q)) return q;
    const hit = all.filter((id) => id.startsWith(q));
    return hit.length === 1 ? hit[0] : null;
  };
  return { short: (id) => map.get(String(id)) ?? String(id), resolve, ids: all };
}

// ---------- the layout in squares ----------

/**
 * readLayout() output (canvas px) -> the same in squares from the scene's top-left: {w, h, unit, walls, lights, objects,
 * rooms, ids} with `ref` = short id on every element and `cls` = its document class.
 */
export function toSquares(layout) {
  const S = layout.grid.size;
  const P = (x, y) => pxToSquares(layout, x, y).map(r2);
  const sq = (v) => r2(v / S);
  // an element's own height / wall word / terrain fields (the GM's or set_heights' / label_walls' / set_terrain's) come along
  const walls = layout.walls.map((w) => ({ id: w.id, cls: "Wall", kind: w.kind, a: P(...w.a), b: P(...w.b), ...(w.height != null ? { height: w.height } : {}), ...(w.label ? { label: w.label } : {}) }));
  const lights = layout.lights.map((l) => ({ id: l.id, cls: "AmbientLight", x: P(l.x, l.y)[0], y: P(l.x, l.y)[1], bright: sq(l.bright), dim: sq(l.dim), color: l.color }));
  // the placeholders an earlier painting put away are still the sketch (the next painting uses them): ids from stored.mjs
  const name = storedNamer();
  const objects = layout.objects.map((o) => {
    const [x, y] = P(o.x, o.y);
    const out = { id: o.stored ? name(o, "object") : o.id, cls: o.source === "Tile" ? "Tile" : "Drawing", label: o.label, shape: o.shape, x, y, w: sq(o.w), h: sq(o.h), rotation: o.rotation || 0, layer: o.layer ?? "object", block: o.block ?? "none" };
    if (o.points) out.points = o.points.map((p) => P(p[0], p[1]));
    for (const f of ["height", "elevation", "slope", "ramp"]) if (o[f] != null) out[f] = o[f];
    return out;
  });
  const rooms = (layout.rooms ?? []).map((r) => {
    const [x, y] = P(r.x, r.y);
    const out = { id: r.stored ? name(r, "room") : r.id, cls: "Drawing", label: r.label, shape: r.shape ?? "rect", x, y, w: sq(r.w), h: sq(r.h), open: !!r.open };
    if (r.points) out.points = r.points.map((p) => P(p[0], p[1]));
    return out;
  });
  const ids = shortIds([...walls, ...lights, ...objects, ...rooms].map((e) => e.id));
  for (const e of [...walls, ...lights, ...objects, ...rooms]) e.ref = ids.short(e.id);
  const m = { w: sq(layout.rect.w), h: sq(layout.rect.h), distance: layout.grid.distance, units: layout.grid.units, walls, lights, objects, rooms, ids, view: layout.view ?? normalizeView() };
  Object.defineProperty(m, "layout", { value: layout, enumerable: false });
  return m;
}

/**
 * What the element lines do not say (fix 2026-12-08: the GM messages' sketch block lacked them, only read_sketch had them):
 * the paint mode, the heights set by hand or by set_heights, the terrain (raised / sunken areas, ramps; by word or own) and
 * the named wall runs. -> [[key, line]] (keys stable per element, so the sheet sync sends only what changed)
 */
export function extraLines(m) {
  const v = m.view ?? normalizeView(), layout = m.layout;
  const out = [["view", v.mode === "perspective" ? `paint mode: central perspective, lean ${v.strength}, centre ${v.cx},${v.cy} (shares of the scene)` : "paint mode: flat"]];
  for (const w of m.walls) if (w.height != null) out.push([`h:${w.id}`, `${w.ref} ${w.kind} height ${w.height}`]);
  for (const o of m.objects) if (o.height != null) out.push([`h:${o.id}`, `${o.ref} "${o.label}" height ${o.height}`]);
  return [...out, ...terrainLines(m, layout), ...wallRunLines(m, layout)];
}

/** The terrain (raised / sunken areas, ramps), own values marked: [[key, line]] (read_sketch, set_terrain, the sketch block). */
export function terrainLines(m, layout = m.layout) {
  if (!layout) return [];
  const tm = terrainModel(layout), refOf = (o) => m.objects[layout.objects.indexOf(o)];
  const out = [];
  for (const t of tm.areas) {
    const e = refOf(t.o);
    if (!e) continue;
    const own = [e.elevation != null ? "elevation" : "", e.slope != null ? "slope" : ""].filter(Boolean);
    out.push([`t:${e.id}`, `${e.ref} "${e.label}" ${t.e > 0 ? "raised" : "sunken"} ${t.e > 0 ? "+" : ""}${t.e}, bank ${r2(t.slope)}${own.length ? ` (own ${own.join(", ")})` : " (by its words)"}`]);
  }
  for (const r of tm.ramps) {
    const e = refOf(r.o);
    if (e) out.push([`t:${e.id}`, `${e.ref} "${e.label}" ramp ${r2(r.za)} -> ${r2(r.zb)}${e.ramp != null ? " (own)" : " (by its words)"}`]);
  }
  return out;
}

/** The named wall runs (label_walls / the GM's wall settings): a line each with its pieces' refs. -> [[key, line]] */
export function wallRunLines(m, layout = m.layout) {
  if (!layout) return [];
  const refOf = (w) => m.walls.find((x) => x.id === w.id)?.ref;
  return wallRuns(layout.walls).filter((r) => r.label).map((r) => [`run:${r.walls[0].id}`, `walls "${r.label}" (${r.kind}, ${r.walls.length} piece(s): ${r.walls.slice(0, 6).map(refOf).join(" ")}${r.walls.length > 6 ? " …" : ""})`]);
}

/** The scene line (sketch block header, read_sketch, resize_scene): size and the real size of one square, from the grid. */
export const sceneHeader = (m) => `${m.w} x ${m.h} squares (1 square = ${m.distance} ${m.units}); x right, y down, 0,0 = top-left`;

/** One line per element (the snapshot the model holds): key = document id, line = what it is, in squares. */
export function elementLines(m) {
  const lines = [];
  for (const w of m.walls) lines.push([w.id, `${w.ref} ${w.kind} ${fmtPt(w.a)} -> ${fmtPt(w.b)}`]);
  for (const r of m.rooms) {
    const geo = r.shape === "polygon" ? `polygon points ${r.points.map(fmtPt).join(" ")}` : `${r.shape === "ellipse" ? "ellipse " : ""}x ${r.x} y ${r.y} w ${r.w} h ${r.h}`;
    lines.push([r.id, `${r.ref} room "${r.label}" ${geo}${r.open ? " (name only)" : ""}`]);
  }
  for (const o of m.objects) {
    const geo = o.shape === "polygon" ? `points ${o.points.map(fmtPt).join(" ")}${o.rotation ? ` rot ${o.rotation}` : ""}` : `x ${o.x} y ${o.y} w ${o.w} h ${o.h}${o.rotation ? ` rot ${o.rotation}` : ""}`;
    const tags = [o.layer && o.layer !== "object" ? o.layer : "", o.block && o.block !== "none" ? `blocks ${o.block}` : ""].filter(Boolean);
    lines.push([o.id, `${o.ref} object "${o.label}" ${o.shape} ${geo}${tags.length ? ` [${tags.join(", ")}]` : ""}${o.cls === "Tile" ? " (tile)" : ""}`]);
  }
  for (const l of m.lights) lines.push([l.id, `${l.ref} light ${fmtPt([l.x, l.y])} bright ${l.bright} dim ${l.dim}${l.color ? ` ${l.color}` : ""}`]);
  return lines;
}

// ---------- rooms ----------

/**
 * Regions of the floor. -> {nx, ny, label(i,j), regionAt([x,y]), regions: Map(id -> {cells, box}), outside}
 */
export function findRegions(m, { res = RES } = {}) {
  const nx = Math.max(1, Math.ceil(m.w * res)) + 2, ny = Math.max(1, Math.ceil(m.h * res)) + 2;
  const cx = (i) => (i - 1 + 0.5) / res, cy = (j) => (j - 1 + 0.5) / res;
  const right = new Uint8Array(nx * ny), down = new Uint8Array(nx * ny);   // 1 = closed
  for (const w of m.walls) {
    if (!CLOSING_KINDS.includes(w.kind)) continue;
    const i0 = Math.max(0, Math.floor(Math.min(w.a[0], w.b[0]) * res)), i1 = Math.min(nx - 1, Math.ceil(Math.max(w.a[0], w.b[0]) * res) + 2);
    const j0 = Math.max(0, Math.floor(Math.min(w.a[1], w.b[1]) * res)), j1 = Math.min(ny - 1, Math.ceil(Math.max(w.a[1], w.b[1]) * res) + 2);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const c = [cx(i), cy(j)];
      if (i + 1 < nx && segsCross(c, [cx(i + 1), cy(j)], w.a, w.b)) right[j * nx + i] = 1;
      if (j + 1 < ny && segsCross(c, [cx(i), cy(j + 1)], w.a, w.b)) down[j * nx + i] = 1;
    }
  }
  const lab = new Int32Array(nx * ny).fill(-1);
  const regions = new Map();
  let next = 0;
  for (let s = 0; s < nx * ny; s++) {
    if (lab[s] >= 0) continue;
    const id = next++, stack = [s];
    lab[s] = id;
    let cells = 0, x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity, edge = false;
    while (stack.length) {
      const k = stack.pop(), i = k % nx, j = (k - i) / nx;
      cells++;
      if (i === 0 || j === 0 || i === nx - 1 || j === ny - 1) edge = true;
      else { x0 = Math.min(x0, cx(i)); x1 = Math.max(x1, cx(i)); y0 = Math.min(y0, cy(j)); y1 = Math.max(y1, cy(j)); }
      const go = (n) => { if (lab[n] < 0) { lab[n] = id; stack.push(n); } };
      if (i + 1 < nx && !right[k]) go(k + 1);
      if (i > 0 && !right[k - 1]) go(k - 1);
      if (j + 1 < ny && !down[k]) go(k + nx);
      if (j > 0 && !down[k - nx]) go(k - nx);
    }
    const half = 0.5 / res;
    regions.set(id, { id, cells, area: r2(cells / (res * res)), edge, box: { x: r2(x0 - half), y: r2(y0 - half), w: r2(x1 - x0 + 2 * half), h: r2(y1 - y0 + 2 * half) } });
  }
  const outside = lab[0];
  const regionAt = ([x, y]) => {
    const i = Math.floor(x * res) + 1, j = Math.floor(y * res) + 1;
    if (i < 0 || j < 0 || i >= nx || j >= ny) return outside;
    return lab[j * nx + i];
  };
  return { nx, ny, res, regions, outside, regionAt };
}

// ---------- the check ----------

const issue = (level, code, msg, refs = [], pt = null) => ({ level, code, msg, refs, ...(pt ? { at: [r2(pt[0]), r2(pt[1])] } : {}) });

/**
 * The architecture check of a sketch (squares model from toSquares).
 * @returns {{ok:boolean, errors:number, warnings:number, rooms:object[], issues:object[]}}
 *   rooms: [{ref "R1", name, area, box, doors, reachable}]; issues sorted errors first, each {level, code, msg, refs, at}
 */
export function checkSketch(m) {
  const issues = [];
  const R = findRegions(m);
  const inScene = (p, tol = EPS) => p[0] >= -tol && p[1] >= -tol && p[0] <= m.w + tol && p[1] <= m.h + tol;
  const onBorder = (p) => Math.abs(p[0]) <= EPS || Math.abs(p[1]) <= EPS || Math.abs(p[0] - m.w) <= EPS || Math.abs(p[1] - m.h) <= EPS;
  const closing = m.walls.filter((w) => CLOSING_KINDS.includes(w.kind));
  const solid = m.walls.filter((w) => w.kind === "wall" || w.kind === "window" || w.kind === "bars");
  // doors, gates and open passages; one set in a low wall is a fence gate (the fence closes no area: it joins nothing)
  const doors = m.walls.filter((w) => PASSAGE_KINDS.includes(w.kind));
  const inFence = (d) => [d.a, d.b].some((p) => m.walls.some((o) => o !== d && o.kind === "low" && pointSeg(p, o.a, o.b).d <= EPS));

  // walls: outside the scene, free ends, overlapping pieces
  for (const w of m.walls) {
    if (!inScene(w.a) || !inScene(w.b)) issues.push(issue("error", "wall.outside", `${w.kind} ${w.ref} goes outside the scene (${m.w}x${m.h})`, [w.ref], inScene(w.a) ? w.b : w.a));
  }
  const touches = (p, self) => m.walls.some((o) => o !== self && CLOSING_KINDS.includes(o.kind) && pointSeg(p, o.a, o.b).d <= EPS);
  for (const w of closing) {
    if (PASSAGE_KINDS.includes(w.kind)) {
      const free = [w.a, w.b].filter((p) => !m.walls.some((o) => o !== w && HOST_KINDS.includes(o.kind) && pointSeg(p, o.a, o.b).d <= EPS));
      if (free.length) issues.push(issue("error", "door.free", `${w.kind} ${w.ref} is not set in a wall (end ${fmtPt(free[0])} touches no wall)`, [w.ref], free[0]));
      continue;
    }
    for (const p of [w.a, w.b]) if (!onBorder(p) && !touches(p, w)) issues.push(issue("warn", "wall.end", `${w.kind} ${w.ref} ends free at ${fmtPt(p)} (a gap, or a deliberate stub)`, [w.ref], p));
  }
  for (let i = 0; i < m.walls.length; i++) for (let j = i + 1; j < m.walls.length; j++) {
    const A = m.walls[i], B = m.walls[j];
    if (!collinear(A.a, A.b, B.a, B.b)) continue;
    const L = dist(A.a, A.b), t = (p) => ((p[0] - A.a[0]) * (A.b[0] - A.a[0]) + (p[1] - A.a[1]) * (A.b[1] - A.a[1])) / L;
    const s0 = Math.min(t(B.a), t(B.b)), s1 = Math.max(t(B.a), t(B.b));
    if (Math.min(L, s1) - Math.max(0, s0) > EPS) issues.push(issue("warn", "wall.overlap", `${A.kind} ${A.ref} and ${B.kind} ${B.ref} lie on top of each other`, [A.ref, B.ref], A.a));
  }

  // rooms: regions other than outside; names from room labels
  const regionRooms = [...R.regions.values()].filter((g) => g.id !== R.outside);
  const names = new Map();
  for (const r of m.rooms) {
    const c = roomCentre(r);
    const g = R.regionAt(c);
    if (g === R.outside) {
      // a name only (an outdoor square, a part of an open hall) is not expected to be closed
      if (!r.open) issues.push(issue("error", "room.open", `room "${r.label}" (${r.ref}) is not closed: its middle ${fmtPt(c)} is connected to the outside (a wall gap; or add it as a name only)`, [r.ref], c));
      continue;
    }
    if (r.open) continue;
    if (names.has(g)) issues.push(issue("warn", "room.twoNames", `rooms "${names.get(g).label}" and "${r.label}" are one closed area (a wall between them is missing)`, [names.get(g).ref, r.ref], c));
    else names.set(g, r);
  }
  // doors join regions
  const sides = (w) => {
    const mid = [(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2], L = dist(w.a, w.b) || 1;
    const n = [-(w.b[1] - w.a[1]) / L, (w.b[0] - w.a[0]) / L], k = 0.3;
    return [[mid[0] + n[0] * k, mid[1] + n[1] * k], [mid[0] - n[0] * k, mid[1] - n[1] * k]];
  };
  // a door on a curve is several chords: counted once (its run)
  const runOf = new Map();
  openingRuns(doors).forEach((r, k) => r.pieces.forEach((w) => runOf.set(w, k)));
  const adj = new Map(), doorCount = new Map();
  const link = (x, y) => { (adj.get(x) ?? adj.set(x, new Set()).get(x)).add(y); (adj.get(y) ?? adj.set(y, new Set()).get(y)).add(x); };
  for (const d of doors) {
    const [p, q] = sides(d);
    const g1 = R.regionAt(p), g2 = R.regionAt(q);
    if (g1 === g2 && inFence(d)) continue;
    if (g1 === g2) { issues.push(issue("warn", "door.nowhere", `${d.kind} ${d.ref} has the same area on both sides (no wall closes it off)`, [d.ref], p)); continue; }
    if (!inScene(p, 0) || !inScene(q, 0)) issues.push(issue("warn", "door.edge", `${d.kind} ${d.ref} opens onto the scene's edge`, [d.ref], p));
    link(g1, g2);
    for (const g of [g1, g2]) (doorCount.get(g) ?? doorCount.set(g, new Set()).get(g)).add(runOf.get(d));
    if ((d.kind === "door" || d.kind === "secret") && dist(d.a, d.b) > DOOR_WIDE + EPS) issues.push(issue("warn", "door.wide", `${d.kind} ${d.ref} is ${r2(dist(d.a, d.b))} squares wide (a gate, bulkhead or blast door: make it kind gate)`, [d.ref], d.a));
  }
  const reach = (start) => { const seen = new Set([start]), st = [start]; while (st.length) for (const n of adj.get(st.pop()) ?? []) if (!seen.has(n)) { seen.add(n); st.push(n); } return seen; };
  const realRooms = regionRooms.filter((g) => g.area >= MIN_ROOM);
  // a tiny closed pocket (where a chamfered corner meets a wall) is solid wall mass: a problem only when something was put in it
  const things = [...m.objects.filter((o) => o.layer !== "overhead").map((o) => ({ p: centroidOf(o), what: `object "${o.label}"`, ref: o.ref })), ...m.lights.map((l) => ({ p: [l.x, l.y], what: `light ${l.ref}`, ref: l.ref })), ...m.rooms.map((r) => ({ p: roomCentre(r), what: `room "${r.label}"`, ref: r.ref }))];
  for (const g of regionRooms) {
    if (g.area >= MIN_ROOM) continue;
    const inside = things.filter((t) => R.regionAt(t.p) === g.id);
    if (inside.length) issues.push(issue("warn", "room.pocket", `${inside.map((t) => t.what).join(", ")} stands in a closed pocket of ${g.area} square² near ${fmtPt([g.box.x, g.box.y])} (walls too close together?)`, inside.map((t) => t.ref), [g.box.x + g.box.w / 2, g.box.y + g.box.h / 2]));
  }
  let main = reach(R.outside);
  const fromOutside = (adj.get(R.outside)?.size ?? 0) > 0;
  if (!fromOutside && realRooms.length) {
    const biggest = [...realRooms].sort((a, b) => b.area - a.area)[0];
    main = reach(biggest.id);
    issues.push(issue("warn", "room.noEntrance", "no door leads in from outside (fine for a cellar or a sealed vault; otherwise add an entrance)"));
  }
  const rooms = realRooms.sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x).map((g, i) => {
    const nm = names.get(g.id);
    const reachable = main.has(g.id);
    const ref = `R${i + 1}`;
    if (!reachable) issues.push(issue("error", "room.unreachable", `${nm ? `room "${nm.label}"` : `area ${ref}`} (${fmtPt([g.box.x, g.box.y])}, ${g.box.w}x${g.box.h}) has no way in: add a door`, nm ? [nm.ref] : [], [g.box.x + g.box.w / 2, g.box.y + g.box.h / 2]));
    return { ref, name: nm?.label ?? "", area: g.area, box: g.box, doors: doorCount.get(g.id)?.size ?? 0, reachable, region: g.id };
  });
  const roomOf = (p) => { const g = R.regionAt(p); return g === R.outside ? "outside" : (rooms.find((r) => r.region === g)?.name || rooms.find((r) => r.region === g)?.ref || "pocket"); };

  // objects: inside the scene, not across walls, not overlapping, not in a doorway. Ground areas (road, plaza, rug) lie
  // under others and may pass a gate; things overhead span anything; a shape wholly on another one stands on it (stacked)
  const polys = m.objects.map((o) => ({ o, poly: shapePoly(o), small: shapePoly(o, INSET) }));
  const windows = m.walls.filter((w) => w.kind === "window");
  const depth = stackDepths(polys.map((x) => ({ poly: x.poly, layer: x.o.layer })));
  for (const [i, { o, poly, small }] of polys.entries()) {
    // a ground area may run off the edge (a road or river leaving the map); anything else must stay inside
    const out = poly.filter((p) => !inScene(p)).length;
    if (out && (o.layer !== "floor" || out === poly.length)) { issues.push(issue("error", "object.outside", `object "${o.label}" (${o.ref}) is ${out === poly.length ? "" : "partly "}outside the scene`, [o.ref], [o.x, o.y])); continue; }
    if (o.layer === "floor" || o.layer === "overhead") continue;
    const walled = solid.concat(m.walls.filter((w) => DOOR_KINDS.includes(w.kind)));
    const hit = walled.find((w) => segHitsPoly(w.a, w.b, small));
    if (hit) issues.push(issue("error", "object.wall", `object "${o.label}" (${o.ref}) crosses ${hit.kind} ${hit.ref}`, [o.ref, hit.ref], [o.x + o.w / 2, o.y + o.h / 2]));
    else {
      // touching is fine; poking into the wall line (a barrel against a round hut's curve) shows in the picture
      const poke = shapePoly(o, POKE), w = walled.find((x) => segHitsPoly(x.a, x.b, poke));
      if (w) { const q = pointSeg(centroidOf(o), w.a, w.b).q; issues.push(issue("warn", "object.wallTouch", `object "${o.label}" (${o.ref}) pokes into ${w.kind} ${w.ref} (move it about 0.1 square away from the wall)`, [o.ref, w.ref], q)); }
    }
    // the clear space in front of an opening: doors (an open front may have a counter across it) for everything, windows
    // for things that block sight (a warning, like a doorway: the GM may place anything by hand)
    const blocks = [...doors.filter((x) => x.kind !== "gap").map((d) => [d, DOOR_CLEAR, "object.door", ""]),
      ...(o.block === "solid" ? windows.map((d) => [d, WINDOW_CLEAR, "object.window", ` and hides it (keep ${WINDOW_CLEAR} square clear in front of a window, or use a low thing there)`]) : [])];
    for (const [d, k, code, why] of blocks) {
      if (hit === d || !polysOverlap(small, frontZone(d, k))) continue;
      // a door drawn as a thing in its own doorway (fix 2026-12-09, real edit test: a "steel vault door" placeholder in
      // front of the vault's gate, its word taken off the gate): a second door that blocks the first, in any place
      if (code === "object.door" && OPENING_THING.test(o.label)) {
        issues.push(issue("error", "object.opening", `object "${o.label}" (${o.ref}) is ${d.kind} ${d.ref} drawn again as a thing in its doorway: remove it and give the ${d.kind} its word instead (label_walls)`, [o.ref, d.ref], [(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2]));
        continue;
      }
      issues.push(issue("warn", code, `object "${o.label}" (${o.ref}) stands in front of ${d.kind} ${d.ref}${why}`, [o.ref, d.ref], [(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2]));
    }
    void i;
  }
  for (let i = 0; i < polys.length; i++) for (let j = i + 1; j < polys.length; j++) {
    const A = polys[i].o, B = polys[j].o;
    if ([A.layer, B.layer].some((l) => l === "floor" || l === "overhead")) continue;
    if (!polysOverlap(polys[i].small, polys[j].small)) continue;
    // one wholly on the other (a bucket on a well, a lamp on a table) stands on it
    if (depth[i] !== depth[j] && (polyInside(polys[i].poly, polys[j].poly, 0.05) || polyInside(polys[j].poly, polys[i].poly, 0.05))) continue;
    issues.push(issue("warn", "object.overlap", `objects "${A.label}" (${A.ref}) and "${B.label}" (${B.ref}) overlap (a rug, road or plaza under things: add it as a floor area; a thing on another one: keep it wholly inside it)`, [A.ref, B.ref], [B.x, B.y]));
  }
  // the painter reads English words (labels written by players / the GM by hand may be anything)
  for (const e of [...m.objects, ...m.rooms]) if (NON_ENGLISH_RE.test(e.label)) issues.push(issue("warn", "label.lang", `label "${e.label}" (${e.ref}) is not English: write labels and room names in English`, [e.ref]));
  // no identical copies (owner's ruling 2: a village of four identical huts is wrong): 3+ closed areas of the same size
  const sizeKey = (g) => `${g.area}|${[g.box.w, g.box.h].sort((a, b) => a - b).join("x")}`;
  const bySize = new Map();
  for (const g of realRooms) bySize.set(sizeKey(g), [...(bySize.get(sizeKey(g)) ?? []), g]);
  for (const gs of bySize.values()) if (gs.length >= 3) issues.push(issue("warn", "shape.copies", `${gs.length} closed areas are identical copies (${gs[0].box.w}x${gs[0].box.h}, at ${gs.map((g) => fmtPt([g.box.x, g.box.y])).join("; ")}): vary their size, outline and rotation unless it is a row of cells or stalls`, [], [gs[0].box.x + gs[0].box.w / 2, gs[0].box.y + gs[0].box.h / 2]));
  for (const l of m.lights) {
    const p = [l.x, l.y];
    if (!inScene(p)) { issues.push(issue("error", "light.outside", `light ${l.ref} is outside the scene`, [l.ref], p)); continue; }
    const w = solid.find((x) => pointSeg(p, x.a, x.b).d < 0.15);
    if (w) issues.push(issue("warn", "light.wall", `light ${l.ref} sits on ${w.kind} ${w.ref}; move it 0.3+ squares into the room`, [l.ref, w.ref], p));
  }
  // a scene far too large for what is on it (a small dungeon on a huge scene): a HINT, never a warning (a wide open field may be meant)
  const hints = [];
  const ext = [...m.walls.flatMap((w) => [w.a, w.b]), ...polys.flatMap(({ poly }) => poly), ...m.lights.map((l) => [l.x, l.y]), ...m.rooms.flatMap((r) => roomPoly(r))].filter((p) => inScene(p, 0.5));
  if (ext.length && m.w * m.h >= SCENE_BIG) {
    const b = bbox(ext), cw = Math.max(0, b.x1 - b.x0), ch = Math.max(0, b.y1 - b.y0);
    if (cw * ch < SCENE_FILL * m.w * m.h) hints.push(`the sketch fills only ${r2(cw)} x ${r2(ch)} of the ${m.w} x ${m.h}-square scene (fine for open country; otherwise build the surroundings, or tell the GM the scene could be smaller: resize_scene works only while the sketch is empty)`);
  }
  for (const r of m.rooms) if (r.x < -EPS || r.y < -EPS || r.x + r.w > m.w + EPS || r.y + r.h > m.h + EPS) issues.push(issue("warn", "room.outside", `room "${r.label}" (${r.ref}) reaches outside the scene`, [r.ref], [r.x, r.y]));

  const order = { error: 0, warn: 1 };
  issues.sort((a, b) => order[a.level] - order[b.level]);
  const errors = issues.filter((x) => x.level === "error").length;
  const res = { ok: errors === 0, errors, warnings: issues.length - errors, rooms: rooms.map(({ region, ...r }) => r), issues, hints, roomOf };
  // for the auto-fix (autofix.mjs): the raster and each room's region, kept out of JSON / structured clones
  Object.defineProperty(res, "raster", { value: { R, regionOfRoom: new Map(rooms.map((r) => [r.ref, r.region])) }, enumerable: false });
  return res;
}

/** The check as text for the model (and the window). At most `max` issues listed. */
export function checkText(res, { max = 40 } = {}) {
  const out = [`check: ${res.errors} error(s), ${res.warnings} warning(s)`];
  if (res.rooms.length) out.push(`closed areas: ${res.rooms.map((r) => `${r.ref}${r.name ? ` "${r.name}"` : ""} ${r.box.w}x${r.box.h} at ${r.box.x},${r.box.y} doors ${r.doors}${r.reachable ? "" : " UNREACHABLE"}`).join("; ")}`);
  else out.push("closed areas: none");
  for (const x of res.issues.slice(0, max)) out.push(`${x.level === "error" ? "ERROR" : "warn"} ${x.code}: ${x.msg}`);
  if (res.issues.length > max) out.push(`(+${res.issues.length - max} more)`);
  for (const h of res.hints ?? []) out.push(`hint: ${h}`);
  return out.join("\n");
}

/** The band k squares deep on both sides of an opening (squares). */
function frontZone(d, k) {
  const L = dist(d.a, d.b) || 1, u = [(d.b[0] - d.a[0]) / L, (d.b[1] - d.a[1]) / L], n = [-u[1], u[0]];
  return [[d.a[0] + n[0] * k, d.a[1] + n[1] * k], [d.b[0] + n[0] * k, d.b[1] + n[1] * k], [d.b[0] - n[0] * k, d.b[1] - n[1] * k], [d.a[0] - n[0] * k, d.a[1] - n[1] * k]];
}

/** Centre of an object's shape (squares). */
function centroidOf(o) {
  const p = shapePoly(o);
  return [p.reduce((s, q) => s + q[0], 0) / p.length, p.reduce((s, q) => s + q[1], 0) / p.length];
}

export { inPoly, bbox, samePt };
