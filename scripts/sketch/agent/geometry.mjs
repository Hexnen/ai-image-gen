// Sketch agent (2026-12-08): plane geometry in GRID SQUARES (x right, y down, origin = the scene rectangle's top-left).
// PURE (dev/test-sketch-agent.mjs). The tools speak squares to the model; sketch-layout.mjs converts to canvas px.
//
// The heart is planPieces(): new wall pieces are merged with the walls already there ON THE SAME LINE, so rooms that share
// a wall never get two walls on top of each other, and a door put into a wall cuts that wall (the wall is split around it):
//   - a filler piece (wall, low, window when `fill`) only fills the part of its line no existing piece covers;
//   - an opening (door, secret, window, gap) replaces whatever lies on its span (the cut pieces are re-created around it;
//     a "gap" is a piece too: an open passage that blocks nothing, sketch-layout.mjs wallData).

/** Tolerance in squares: points closer than this are one point; a piece shorter than this is dropped. */
export const EPS = 0.04;
export const OPENING_KINDS = Object.freeze(["door", "secret", "window", "gap", "gate", "bars"]);
/** Kinds that close a room (a low wall / fence does not; bars do: a cell behind bars is closed, see-through; a gap is an open
 *  passage that blocks nothing but marks the room's edge: an open-fronted smithy or an archway still bounds its room). */
export const CLOSING_KINDS = Object.freeze(["wall", "door", "secret", "window", "gate", "bars", "gap"]);
/** Kinds one walks through with a door leaf (doors, secret doors, gates). */
export const DOOR_KINDS = Object.freeze(["door", "secret", "gate"]);
/** Kinds that join the areas on their two sides (doors + open passages). */
export const PASSAGE_KINDS = Object.freeze([...DOOR_KINDS, "gap"]);
/** Kinds an opening may be set in (everything closing, and low walls: a gate in a village fence). */
export const HOST_KINDS = Object.freeze([...CLOSING_KINDS, "low"]);
/** Chord length (squares) of round rooms and arcs: short enough that a 5-square hut reads round (31 chords), long enough
 *  that a door spans whole chords. */
export const CURVE_STEP = 0.5;

export const r2 = (v) => Math.round(Number(v) * 100) / 100;
export const fmtPt = (p) => `${r2(p[0])},${r2(p[1])}`;
/** A span "a->b" with its ends in reading order (west end first; on a north-south line the north end first). */
export const fmtSpan = (a, b) => {
  const first = a[0] < b[0] - 1e-6 || (Math.abs(a[0] - b[0]) <= 1e-6 && a[1] <= b[1]);
  return first ? `${fmtPt(a)}->${fmtPt(b)}` : `${fmtPt(b)}->${fmtPt(a)}`;
};
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
const cross = (a, b) => a[0] * b[1] - a[1] * b[0];
export const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
export const samePt = (a, b, tol = EPS) => dist(a, b) <= tol;

/** Distance from point p to segment ab, and the parameter t (0..1) of the nearest point. */
export function pointSeg(p, a, b) {
  const ab = sub(b, a), L2 = dot(ab, ab);
  const t = L2 ? Math.max(0, Math.min(1, dot(sub(p, a), ab) / L2)) : 0;
  const q = [a[0] + ab[0] * t, a[1] + ab[1] * t];
  return { d: dist(p, q), t, q };
}

/** Do segments ab and cd intersect (touching counts when `touch`)? */
export function segsCross(a, b, c, d, { touch = true } = {}) {
  const d1 = cross(sub(b, a), sub(c, a)), d2 = cross(sub(b, a), sub(d, a));
  const d3 = cross(sub(d, c), sub(a, c)), d4 = cross(sub(d, c), sub(b, c));
  const e = 1e-9;
  if (((d1 > e && d2 < -e) || (d1 < -e && d2 > e)) && ((d3 > e && d4 < -e) || (d3 < -e && d4 > e))) return true;
  if (!touch) return false;
  return pointSeg(c, a, b).d < 1e-7 || pointSeg(d, a, b).d < 1e-7 || pointSeg(a, c, d).d < 1e-7 || pointSeg(b, c, d).d < 1e-7;
}

/** Corners of a (rotated) rectangle {x, y, w, h, rotation°} turning around its centre. */
export function rectCorners({ x, y, w, h, rotation = 0 }) {
  const cx = x + w / 2, cy = y + h / 2, r = (Number(rotation) || 0) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([u, v]) => [cx + u * c - v * s, cy + u * s + v * c]);
}

/** Polygon of a placeholder (squares): rect / ellipse (16-gon) with rotation, or its points. `inset` shrinks it (squares). */
export function shapePoly(o, inset = 0) {
  if (o.shape === "polygon" && Array.isArray(o.points) && o.points.length >= 3) {
    // a corner repeated right after itself (a closing point equal to the first: real run 2026-12-08, a keyhole ring ditch)
    // is one corner: its zero-length edge had no direction and slanted the inset top
    const same = (p, q) => Math.abs(p[0] - q[0]) < 1e-9 && Math.abs(p[1] - q[1]) < 1e-9;
    let pts = o.points.map((p) => [p[0], p[1]]).filter((p, i, a) => i === 0 || !same(p, a[i - 1]));
    if (pts.length > 3 && same(pts[0], pts.at(-1))) pts.pop();
    if (pts.length < 3) pts = o.points.map((p) => [p[0], p[1]]);
    const rot = (Number(o.rotation) || 0) * Math.PI / 180;
    if (rot) {
      // a rotated polygon turns around its box centre (as the schematic and Foundry draw it)
      const b = bbox(pts), cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2, c = Math.cos(rot), s = Math.sin(rot);
      pts = pts.map(([x, y]) => [cx + (x - cx) * c - (y - cy) * s, cy + (x - cx) * s + (y - cy) * c]);
    }
    if (!inset) return pts;
    return insetPoly(pts, inset);
  }
  const w = Math.max(0.01, o.w - 2 * inset), h = Math.max(0.01, o.h - 2 * inset);
  const x = o.x + (o.w - w) / 2, y = o.y + (o.h - h) / 2;
  if (o.shape !== "ellipse") return rectCorners({ x, y, w, h, rotation: o.rotation });
  const cx = x + w / 2, cy = y + h / 2, r = (Number(o.rotation) || 0) * Math.PI / 180;
  const out = [];
  for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2, u = Math.cos(a) * w / 2, v = Math.sin(a) * h / 2;
    out.push([cx + u * Math.cos(r) - v * Math.sin(r), cy + u * Math.sin(r) + v * Math.cos(r)]);
  }
  return out;
}

/**
 * A polygon moved `d` inward, edge by edge (mitred corners, capped): a terrain area's level top inside its bank. (Fix
 * 2026-12-08, real run: a ring ditch is a path polygon round a bailey; scaling toward the centroid moved its INNER edge
 * the wrong way.) An edge that runs back along another edge (the seam of a closed path's ring, pathPolygon) stays put, so
 * a ring stays a ring. When the result is not a clean shape inside the polygon (a thin concave arm), the old scaling toward
 * the centroid is used.
 */
export function insetPoly(pts, d) {
  const n = pts.length;
  const scaled = () => { const c = centroid(pts); return pts.map((p) => { const L = dist(p, c) || 1; const k = Math.max(0, (L - d) / L); return [c[0] + (p[0] - c[0]) * k, c[1] + (p[1] - c[1]) * k]; }); };
  if (n < 3 || !(d > 0)) return pts.map((p) => [p[0], p[1]]);
  let s = 0;
  for (let i = 0; i < n; i++) { const a = pts[i], b = pts[(i + 1) % n]; s += a[0] * b[1] - b[0] * a[1]; }
  if (Math.abs(s) < 1e-12) return scaled();
  const sgn = s > 0 ? 1 : -1;   // y down: s > 0 = clockwise on screen; the inward normal of edge (a -> b) is sgn * (-dy, dx)
  const same = (p, q) => Math.abs(p[0] - q[0]) < 1e-6 && Math.abs(p[1] - q[1]) < 1e-6;
  const edges = [];
  for (let i = 0; i < n; i++) {
    const a = pts[i], b = pts[(i + 1) % n], L = dist(a, b);
    const seam = pts.some((p, j) => same(p, b) && same(pts[(j + 1) % n], a));
    edges.push({ a, b, L, off: seam ? 0 : d, nrm: L > 1e-9 ? [sgn * -(b[1] - a[1]) / L, sgn * (b[0] - a[0]) / L] : [0, 0] });
  }
  const out = [];
  for (let i = 0; i < n; i++) {
    const e1 = edges[(i - 1 + n) % n], e2 = edges[i], v = pts[i];
    const p1 = [e1.a[0] + e1.nrm[0] * e1.off, e1.a[1] + e1.nrm[1] * e1.off], u1 = e1.L > 1e-9 ? [(e1.b[0] - e1.a[0]) / e1.L, (e1.b[1] - e1.a[1]) / e1.L] : null;
    const p2 = [e2.a[0] + e2.nrm[0] * e2.off, e2.a[1] + e2.nrm[1] * e2.off], u2 = e2.L > 1e-9 ? [(e2.b[0] - e2.a[0]) / e2.L, (e2.b[1] - e2.a[1]) / e2.L] : null;
    let q = null;
    if (u1 && u2) {
      const den = u1[0] * u2[1] - u1[1] * u2[0];
      if (Math.abs(den) > 1e-6) { const t = ((p2[0] - p1[0]) * u2[1] - (p2[1] - p1[1]) * u2[0]) / den; q = [p1[0] + u1[0] * t, p1[1] + u1[1] * t]; }
    }
    // parallel edges (a straight corner, or a seam running on along an edge: a keyhole ring's slit): the moved edge's line
    if (!q) { const e = u2 && (e2.off || !u1) ? e2 : u1 ? e1 : e2; q = [v[0] + e.nrm[0] * e.off, v[1] + e.nrm[1] * e.off]; }
    // a mitre at a sharp corner is capped (it would shoot far across the shape)
    const m = dist(q, v), cap = 3 * d;
    if (m > cap) q = [v[0] + (q[0] - v[0]) * cap / m, v[1] + (q[1] - v[1]) * cap / m];
    out.push(q);
  }
  // a clean result: same winding, and every moved corner inside the polygon
  let s2 = 0;
  for (let i = 0; i < n; i++) { const a = out[i], b = out[(i + 1) % n]; s2 += a[0] * b[1] - b[0] * a[1]; }
  if (Math.sign(s2) !== Math.sign(s) || Math.abs(s2) > Math.abs(s)) return scaled();
  // (a corner on a seam lies on the seam's line: no inside test there)
  for (let i = 0; i < n; i++) if (edges[i].off && edges[(i - 1 + n) % n].off && !same(out[i], pts[i]) && !inPoly(out[i], pts)) return scaled();
  return out;
}

export function centroid(pts) {
  const n = pts.length || 1;
  return [pts.reduce((s, p) => s + p[0], 0) / n, pts.reduce((s, p) => s + p[1], 0) / n];
}

export function bbox(pts) {
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
}
const boxesMeet = (a, b) => a.x0 <= b.x1 && b.x0 <= a.x1 && a.y0 <= b.y1 && b.y0 <= a.y1;

/** Point in polygon (even-odd). */
export function inPoly(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > p[1]) !== (yj > p[1]) && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Does segment ab enter polygon `poly` (an end inside, or crossing an edge)? */
export function segHitsPoly(a, b, poly) {
  if (inPoly(a, poly) || inPoly(b, poly) || inPoly([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], poly)) return true;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (segsCross(a, b, poly[j], poly[i])) return true;
  return false;
}

/** Do two polygons overlap (an edge crossing or one inside the other)? */
export function polysOverlap(A, B) {
  if (!boxesMeet(bbox(A), bbox(B))) return false;
  for (let i = 0, j = A.length - 1; i < A.length; j = i++) for (let k = 0, l = B.length - 1; k < B.length; l = k++) if (segsCross(A[j], A[i], B[l], B[k], { touch: false })) return true;
  return inPoly(A[0], B) || inPoly(B[0], A);
}

// ---------- pieces on one line ----------

/** Is segment cd on the line of ab (both ends within tol of it) and ab long enough to have a direction? */
export function collinear(a, b, c, d, tol = EPS) {
  const L = dist(a, b);
  if (L < tol) return false;
  const lineDist = (p) => Math.abs(cross(sub(b, a), sub(p, a))) / L;
  return lineDist(c) <= tol && lineDist(d) <= tol;
}

/** Parameter of p along a->b in squares (0 at a). */
const along = (a, b, p) => { const L = dist(a, b) || 1; return dot(sub(p, a), sub(b, a)) / L; };
const at = (a, b, t) => { const L = dist(a, b) || 1; return [a[0] + ((b[0] - a[0]) * t) / L, a[1] + ((b[1] - a[1]) * t) / L]; };

/** [t0, t1] minus a list of [s0, s1] intervals (all sorted, along one line) -> the uncovered parts. */
export function subtractIntervals([t0, t1], cuts, tol = EPS) {
  let parts = [[t0, t1]];
  for (const [s0, s1] of cuts) {
    const next = [];
    for (const [p0, p1] of parts) {
      if (s1 <= p0 + tol || s0 >= p1 - tol) { next.push([p0, p1]); continue; }
      if (s0 > p0 + tol) next.push([p0, s0]);
      if (s1 < p1 - tol) next.push([s1, p1]);
    }
    parts = next;
  }
  return parts.filter(([p0, p1]) => p1 - p0 > tol);
}

/**
 * Merge new pieces into the existing walls of the sketch.
 * @param {{id:string, kind:string, a:number[], b:number[]}[]} existing  walls already there (squares)
 * @param {{a:number[], b:number[], kind:string, label?:string, height?:number}[]} pieces   new pieces, applied in order; kind "gap" = an open passage
 * @returns {{create:{a,b,kind,label?,height?}[], remove:string[], skipped:number, cut:string[]}}
 *   remove: ids of existing walls that an opening cut (their remainder is in `create`); skipped: filler pieces already covered
 */
export function planPieces(existing, pieces, tol = EPS) {
  // working set: existing (id) + planned (tmp); planned ones that get cut are simply dropped from `create`
  let work = existing.map((w) => ({ ...w, a: [...w.a], b: [...w.b], real: true }));
  let tmp = 0, skipped = 0;
  const removed = new Set();
  for (const pc of pieces) {
    const a = [Number(pc.a[0]), Number(pc.a[1])], b = [Number(pc.b[0]), Number(pc.b[1])];
    const L = dist(a, b);
    if (L <= tol) continue;
    const kind = String(pc.kind ?? "wall");
    // a wall's own word and height go with its pieces (a vault door named at build time; a palisade cut by a gate keeps its word)
    const own = { ...(pc.label ? { label: pc.label } : {}), ...(pc.height != null ? { height: pc.height } : {}) };
    const ownOf = (w) => ({ ...(w.label ? { label: w.label } : {}), ...(w.height != null ? { height: w.height } : {}) });
    const onLine = work.filter((w) => collinear(a, b, w.a, w.b, tol)).map((w) => {
      const s0 = along(a, b, w.a), s1 = along(a, b, w.b);
      return { w, s0: Math.min(s0, s1), s1: Math.max(s0, s1) };
    }).filter((x) => x.s1 > tol && x.s0 < L - tol);
    if (!OPENING_KINDS.includes(kind)) {
      const parts = subtractIntervals([0, L], onLine.map((x) => [x.s0, x.s1]).sort((p, q) => p[0] - q[0]), tol);
      if (!parts.length) { skipped++; continue; }
      for (const [p0, p1] of parts) work.push({ id: `+${tmp++}`, kind, a: at(a, b, p0), b: at(a, b, p1), ...own });
      continue;
    }
    // an opening: cut what lies on its span, keep the rest of the cut pieces, put the opening in
    for (const x of onLine) {
      work = work.filter((w) => w !== x.w);
      if (x.w.real) removed.add(x.w.id);
      for (const [p0, p1] of subtractIntervals([x.s0, x.s1], [[0, L]], tol)) work.push({ id: `+${tmp++}`, kind: x.w.kind, a: at(a, b, p0), b: at(a, b, p1), ...ownOf(x.w) });
    }
    work.push({ id: `+${tmp++}`, kind, a, b, ...own });
  }
  const create = work.filter((w) => !w.real).map((w) => ({ a: w.a.map(r2), b: w.b.map(r2), kind: w.kind, ...(w.label ? { label: w.label } : {}), ...(w.height != null ? { height: w.height } : {}) }));
  return { create, remove: [...removed], cut: [...removed], skipped };
}

/** The four sides of a rectangle as segments, clockwise from the top: n (west->east), e (north->south), s (west->east), w (north->south). */
export function rectSides({ x, y, w, h }) {
  return {
    n: [[x, y], [x + w, y]],
    e: [[x + w, y], [x + w, y + h]],
    s: [[x, y + h], [x + w, y + h]],
    w: [[x, y], [x, y + h]]
  };
}

/**
 * Pieces of a rectangular room: its sides (only those in `sides`) as wall, then each opening on its side.
 * opening: {side, at (squares from the side's west / north end to the opening's start), width (default 1), kind}
 * -> {pieces, errors[]}
 */
export function roomPieces(rect, { sides = ["n", "e", "s", "w"], openings = [], wallKind = "wall" } = {}) {
  const S = rectSides(rect), pieces = [], errors = [];
  for (const k of sides) if (S[k]) pieces.push({ a: S[k][0], b: S[k][1], kind: wallKind });
  for (const [i, o] of openings.entries()) {
    const side = S[o?.side];
    if (!side) { errors.push(`openings[${i}]: side must be n, e, s or w`); continue; }
    const len = dist(side[0], side[1]), width = Number(o.width ?? 1) || 1, from = Number(o.at ?? (len - width) / 2);
    if (!(width > 0) || from < -EPS || from + width > len + EPS) { errors.push(`openings[${i}]: at ${r2(from)} + width ${r2(width)} is outside the ${len}-square side`); continue; }
    const kind = OPENING_KINDS.includes(o.kind) ? o.kind : "door";
    pieces.push({ a: at(side[0], side[1], from), b: at(side[0], side[1], from + width), kind });
  }
  return { pieces, errors };
}

// ---------- organic shapes (2026-12-08 v2, owner: "nie wszystko prostokąty") ----------

/** Area of a polygon (absolute). */
export function polyArea(pts) {
  let s = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) s += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]);
  return Math.abs(s) / 2;
}

/**
 * Points along a circular arc (squares; y down, so angles turn clockwise on screen: 0 = east, 90 = south).
 * Chords about `step` long (doors fit one chord); from == to (or |to - from| >= 360) = a whole circle (closed, first point
 * not repeated: the caller closes it). -> {points, closed}
 */
export function arcPoints({ x, y, r, from = 0, to = 360, step = 1 }) {
  const R = Math.max(0.1, Number(r) || 0);
  let a0 = Number(from) || 0, a1 = Number(to);
  if (!Number.isFinite(a1)) a1 = a0 + 360;
  const full = Math.abs(a1 - a0) >= 360 - 1e-9 || a1 === a0;
  if (full) a1 = a0 + 360;
  const sweep = ((a1 - a0) * Math.PI) / 180;
  const n = Math.max(full ? 8 : 2, Math.ceil(Math.abs(sweep) * R / Math.max(0.25, step)));
  const pts = [];
  for (let i = 0; i <= (full ? n - 1 : n); i++) {
    const t = (a0 * Math.PI) / 180 + (sweep * i) / n;
    pts.push([r2(x + R * Math.cos(t)), r2(y + R * Math.sin(t))]);
  }
  return { points: pts, closed: full };
}

/** An ellipse as a closed ring of points (chords about `step` long). */
export function ellipsePoints({ x, y, w, h, step = 1 }) {
  const rx = w / 2, ry = h / 2, cx = x + rx, cy = y + ry;
  const per = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
  const n = Math.max(8, Math.ceil(per / Math.max(0.25, step)));
  return Array.from({ length: n }, (_, i) => { const t = (i / n) * Math.PI * 2; return [r2(cx + rx * Math.cos(t)), r2(cy + ry * Math.sin(t))]; });
}

/**
 * A smooth curve through the given points (centripetal-free uniform Catmull-Rom), sampled about every `step` squares.
 * The given points stay on the curve. closed: the curve returns to the first point (ring, first point not repeated).
 */
export function smoothPoints(points, { closed = false, step = 0.75 } = {}) {
  const P = points.map((p) => [Number(p[0]), Number(p[1])]);
  if (P.length < 3) return P.map((p) => p.map(r2));
  const n = P.length, out = [];
  const get = (i) => (closed ? P[(i + n) % n] : P[Math.max(0, Math.min(n - 1, i))]);
  const segs = closed ? n : n - 1;
  for (let i = 0; i < segs; i++) {
    const p0 = get(i - 1), p1 = get(i), p2 = get(i + 1), p3 = get(i + 2);
    const k = Math.max(1, Math.ceil(dist(p1, p2) / Math.max(0.2, step)));
    for (let j = 0; j < k; j++) {
      const t = j / k, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([r2(f(p0[0], p1[0], p2[0], p3[0])), r2(f(p0[1], p1[1], p2[1], p3[1]))]);
    }
  }
  if (!closed) out.push(P[n - 1].map(r2));
  return out;
}

/**
 * A path of `width` along a polyline (a road, a river, a trail) as one polygon outline (mitred joins, flat ends).
 * closed (or a polyline whose last point is its first: fix 2026-12-08, a ring ditch round a bailey had a notch at its
 * flat ends): a RING, joined all round, as one outline: the outer edge, a seam across to the inner edge, the inner edge
 * back and the seam again (the seam has no width, so the ring is filled all round; insetPoly keeps it).
 */
export function pathPolygon(points, width, { closed = false } = {}) {
  let P = points.map((p) => [Number(p[0]), Number(p[1])]).filter((p, i, a) => i === 0 || dist(p, a[i - 1]) > 1e-6);
  const ring = (closed || (P.length >= 4 && dist(P[0], P.at(-1)) <= 1e-6)) && P.length >= 3;
  if (ring && dist(P[0], P.at(-1)) <= 1e-6) P = P.slice(0, -1);
  const h = Math.max(0.05, Number(width) || 1) / 2;
  if (P.length < 2 || (ring && P.length < 3)) return [];
  const n = P.length;
  const normal = (a, b) => { const L = dist(a, b) || 1; return [-(b[1] - a[1]) / L, (b[0] - a[0]) / L]; };
  const left = [], right = [];
  for (let i = 0; i < n; i++) {
    const prev = ring ? P[(i - 1 + n) % n] : P[i - 1], next = ring ? P[(i + 1) % n] : P[i + 1];
    const n0 = prev ? normal(prev, P[i]) : null, n1 = next ? normal(P[i], next) : null;
    let nv = n0 && n1 ? [n0[0] + n1[0], n0[1] + n1[1]] : (n0 ?? n1);
    const L = Math.hypot(nv[0], nv[1]) || 1;
    nv = [nv[0] / L, nv[1] / L];
    // mitre length, capped (a hairpin would shoot far out)
    const cos = n0 && n1 ? Math.max(0.35, nv[0] * n1[0] + nv[1] * n1[1]) : 1;
    const m = h / cos;
    left.push([r2(P[i][0] + nv[0] * m), r2(P[i][1] + nv[1] * m)]);
    right.push([r2(P[i][0] - nv[0] * m), r2(P[i][1] - nv[1] * m)]);
  }
  if (ring) return [...left, left[0], right[0], ...right.slice(1).reverse(), right[0]];
  return [...left, ...right.reverse()];
}

/** Shortest distance from p to the edges of a polygon. */
export function edgeDist(p, poly) {
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) d = Math.min(d, pointSeg(p, poly[j], poly[i]).d);
  return d;
}

/**
 * The visual centre of a polygon: the inside point farthest from its edges (pole of inaccessibility, grid search refined
 * twice). Works for concave shapes (an L-shaped hall's name sits in its widest part, not in the notch).
 * -> {p:[x,y], d} (d = distance to the nearest edge)
 */
export function poleOf(poly, { cells = 24 } = {}) {
  const b = bbox(poly), c = centroid(poly);
  let best = { p: c, d: inPoly(c, poly) ? edgeDist(c, poly) : -1 };
  let x0 = b.x0, y0 = b.y0, w = b.x1 - b.x0, h = b.y1 - b.y0;
  // equal clearance (a long rect, a road, a trapezoid: a whole middle line ties): the point nearest the centroid, not the
  // first one found (that was the left end: area words sat off-centre)
  const tol = Math.max(w, h) * 1e-6;
  for (let round = 0; round < 3; round++) {
    const sx = w / cells, sy = h / cells;
    for (let i = 0; i <= cells; i++) for (let j = 0; j <= cells; j++) {
      const p = [x0 + i * sx, y0 + j * sy];
      if (!inPoly(p, poly)) continue;
      const d = edgeDist(p, poly);
      if (d > best.d + tol || (d >= best.d - tol && dist(p, c) < dist(best.p, c))) best = { p, d };
    }
    x0 = best.p[0] - sx * 2; y0 = best.p[1] - sy * 2; w = sx * 4; h = sy * 4;
  }
  return best;
}

/** Is polygon A wholly inside polygon B (every corner inside or on the edge, no edge crossing)? */
export function polyInside(A, B, tol = 1e-6) {
  if (!A.every((p) => inPoly(p, B) || edgeDist(p, B) <= tol)) return false;
  for (let i = 0, j = A.length - 1; i < A.length; j = i++) for (let k = 0, l = B.length - 1; k < B.length; l = k++) if (segsCross(A[j], A[i], B[l], B[k], { touch: false })) return false;
  return true;
}

/**
 * The wall pieces of an opening of `width` centred near point p, on the nearest wall of `walls` ({a, b, kind}).
 * A long straight wall: one piece on its line, centred on the nearest point (kept inside the wall). A curved wall made of
 * short chords (arcs, smooth lines, round rooms): the chords around the point, walked along the curve until they cover
 * about the width, each becoming a piece of the opening (a door in a round tower spans one or two chords).
 * -> {pieces:[{a,b,kind}], at:[x,y], d, wall, width} | null (no wall within `snap`)
 */
export function openingPieces(walls, p, { width = 1, kind = "door", snap = 0.6 } = {}) {
  const near = walls.map((w) => ({ w, ...pointSeg(p, w.a, w.b) })).sort((x, y) => x.d - y.d)[0];
  if (!near || near.d > snap) return null;
  const { w } = near, L = dist(w.a, w.b);
  if (L >= width - EPS) {
    const u = [(w.b[0] - w.a[0]) / L, (w.b[1] - w.a[1]) / L];
    const t = Math.max(width / 2, Math.min(L - width / 2, near.t * L));
    const a = [w.a[0] + u[0] * (t - width / 2), w.a[1] + u[1] * (t - width / 2)], b = [w.a[0] + u[0] * (t + width / 2), w.a[1] + u[1] * (t + width / 2)];
    return { pieces: [{ a: a.map(r2), b: b.map(r2), kind }], at: near.q.map(r2), d: near.d, wall: w, width: r2(width) };
  }
  // a curve of chords: walk to both sides through shared ends while the direction turns less than 40 degrees
  const dir = (s) => { const l = dist(s.a, s.b) || 1; return [(s.b[0] - s.a[0]) / l, (s.b[1] - s.a[1]) / l]; };
  const run = [w];
  let total = L;
  // grow first toward the end the point is nearer (a point on a chord's corner gets the two chords meeting there: centred)
  const ends = near.t < 0.5 ? [[w.a, w], [w.b, w]] : [[w.b, w], [w.a, w]];
  let guard = 0;
  while (total < width * 0.9 && guard++ < 40) {
    let grew = false;
    for (let k = 0; k < 2 && total < width * 0.9; k++) {
      const [pt, from] = ends[k];
      const nx = walls.find((o) => !run.includes(o) && o.kind === w.kind && (samePt(o.a, pt) || samePt(o.b, pt)) && Math.abs(dot(dir(o), dir(from))) > Math.cos((40 * Math.PI) / 180));
      if (!nx) continue;
      run.push(nx); total += dist(nx.a, nx.b);
      ends[k] = [samePt(nx.a, pt) ? nx.b : nx.a, nx];
      grew = true;
    }
    if (!grew) break;
  }
  return { pieces: run.map((s) => ({ a: s.a.map(r2), b: s.b.map(r2), kind })), at: near.q.map(r2), d: near.d, wall: w, width: r2(total) };
}

/**
 * Openings as the reader counts them: pieces of one kind joined end to end along a curve (a door in a round hut spans two
 * half-square chords) are ONE opening. -> runs: [{kind, pieces:[wall…], a, b}] (a, b = the run's free ends), in input order.
 */
export function openingRuns(walls) {
  const dirOf = (s) => { const l = dist(s.a, s.b) || 1; return [(s.b[0] - s.a[0]) / l, (s.b[1] - s.a[1]) / l]; };
  const parent = walls.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < walls.length; i++) for (let j = i + 1; j < walls.length; j++) {
    const A = walls[i], B = walls[j];
    if (A.kind !== B.kind || !OPENING_KINDS.includes(A.kind)) continue;
    const shared = [A.a, A.b].some((p) => samePt(p, B.a) || samePt(p, B.b));
    if (shared && Math.abs(dot(dirOf(A), dirOf(B))) > Math.cos((40 * Math.PI) / 180)) parent[find(j)] = find(i);
  }
  const groups = new Map();
  walls.forEach((w, i) => { if (!OPENING_KINDS.includes(w.kind)) return; const r = find(i); groups.set(r, [...(groups.get(r) ?? []), w]); });
  return [...groups.values()].map((pieces) => {
    const ends = pieces.flatMap((w) => [w.a, w.b]).filter((p, _, all) => all.filter((q) => samePt(p, q)).length === 1);
    const [a, b] = ends.length === 2 ? ends : [pieces[0].a, pieces.at(-1).b];
    return { kind: pieces[0].kind, pieces, a, b };
  });
}

/** Does segment ab touch the axis-aligned box {x0, y0, x1, y1}? */
export function segHitsBox(a, b, box) {
  const poly = [[box.x0, box.y0], [box.x1, box.y0], [box.x1, box.y1], [box.x0, box.y1]];
  return segHitsPoly(a, b, poly);
}

/**
 * Stacking (2026-12-08, owner: a plaza -> a well on it -> a bucket; a rug -> a table -> items on it): each shape's level =
 * 1 + the highest level among the larger shapes its centre lies in (shapes overhead neither stand on anything nor carry
 * anything). Deterministic (ties by input order). -> number[] (0 = on the ground)
 * @param {{poly:number[][], layer?:string}[]} shapes
 */
export function stackDepths(shapes) {
  const info = shapes.map((s, i) => ({ i, poly: s.poly, layer: s.layer ?? "object", area: polyArea(s.poly), c: centroid(s.poly) }));
  const order = [...info].sort((a, b) => b.area - a.area || a.i - b.i);
  const depth = new Array(shapes.length).fill(0);
  for (const s of order) {
    if (s.layer === "overhead") continue;
    let d = 0;
    for (const t of order) {
      if (t === s || t.layer === "overhead" || !(t.area > s.area || (t.area === s.area && t.i < s.i))) continue;
      // furniture never carries a ground area (a rug is not "on" a table)
      if (s.layer === "floor" && t.layer !== "floor") continue;
      if (inPoly(s.c, t.poly)) d = Math.max(d, depth[t.i] + 1);
    }
    depth[s.i] = d;
  }
  return depth;
}
