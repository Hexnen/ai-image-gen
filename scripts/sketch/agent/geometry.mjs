// Sketch agent (2026-12-08): plane geometry in GRID SQUARES (x right, y down, origin = the scene rectangle's top-left).
// PURE (dev/test-sketch-agent.mjs). The tools speak squares to the model; sketch-layout.mjs converts to canvas px.
//
// The heart is planPieces(): new wall pieces are merged with the walls already there ON THE SAME LINE, so rooms that share
// a wall never get two walls on top of each other, and a door put into a wall cuts that wall (the wall is split around it):
//   - a filler piece (wall, low, window when `fill`) only fills the part of its line no existing piece covers;
//   - an opening (door, secret, window, gap) replaces whatever lies on its span (the cut pieces are re-created around it;
//     "gap" leaves the span empty).

/** Tolerance in squares: points closer than this are one point; a piece shorter than this is dropped. */
export const EPS = 0.04;
export const OPENING_KINDS = Object.freeze(["door", "secret", "window", "gap"]);
/** Kinds that close a room (a low wall / fence does not). */
export const CLOSING_KINDS = Object.freeze(["wall", "door", "secret", "window"]);

export const r2 = (v) => Math.round(Number(v) * 100) / 100;
export const fmtPt = (p) => `${r2(p[0])},${r2(p[1])}`;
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
    if (!inset) return o.points.map((p) => [p[0], p[1]]);
    const c = centroid(o.points);
    return o.points.map((p) => { const d = dist(p, c) || 1; const k = Math.max(0, (d - inset) / d); return [c[0] + (p[0] - c[0]) * k, c[1] + (p[1] - c[1]) * k]; });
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
 * @param {{a:number[], b:number[], kind:string}[]} pieces   new pieces, applied in order; kind "gap" = an opening with nothing in it
 * @returns {{create:{a,b,kind}[], remove:string[], skipped:number, cut:string[]}}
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
    const onLine = work.filter((w) => collinear(a, b, w.a, w.b, tol)).map((w) => {
      const s0 = along(a, b, w.a), s1 = along(a, b, w.b);
      return { w, s0: Math.min(s0, s1), s1: Math.max(s0, s1) };
    }).filter((x) => x.s1 > tol && x.s0 < L - tol);
    if (!OPENING_KINDS.includes(kind)) {
      const parts = subtractIntervals([0, L], onLine.map((x) => [x.s0, x.s1]).sort((p, q) => p[0] - q[0]), tol);
      if (!parts.length) { skipped++; continue; }
      for (const [p0, p1] of parts) work.push({ id: `+${tmp++}`, kind, a: at(a, b, p0), b: at(a, b, p1) });
      continue;
    }
    // an opening: cut what lies on its span, keep the rest of the cut pieces, put the opening in
    for (const x of onLine) {
      work = work.filter((w) => w !== x.w);
      if (x.w.real) removed.add(x.w.id);
      for (const [p0, p1] of subtractIntervals([x.s0, x.s1], [[0, L]], tol)) work.push({ id: `+${tmp++}`, kind: x.w.kind, a: at(a, b, p0), b: at(a, b, p1) });
    }
    if (kind !== "gap") work.push({ id: `+${tmp++}`, kind, a, b });
  }
  const create = work.filter((w) => !w.real).map((w) => ({ a: w.a.map(r2), b: w.b.map(r2), kind: w.kind }));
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
