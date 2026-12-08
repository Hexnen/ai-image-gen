// Sketch agent v2 (2026-12-08, adopted from BatlGrid's client-side layout repair): a DETERMINISTIC auto-fix of the walls
// the agent calls instead of spending model rounds on mechanical errors. PURE (dev/test-sketch-agent.mjs): it works on the
// squares model (check.mjs toSquares) and returns the new wall list; tools.mjs writes the difference to the scene.
//
// Steps, in order, each kept only when the check does not get worse (revert-if-worse; compared: errors, then rooms with no
// way in, then warnings):
//   1. tidy: walls within 0.25 square of horizontal / vertical are made exactly so; wall ends within 0.25 square of another
//      end are merged, an end within 0.25 of another wall's side is put onto it;
//   2. doors: a door / gate not set in a wall is moved onto the nearest parallel wall within 1 square (cutting it);
//   3. rooms: every closed room with no way in gets a 1-square door on its best wall (shared with a reachable room first,
//      then to the outside; away from corners; the middle of the wall first);
//   4. entrance: a building with no door from outside gets one, in the room whose name reads like an entrance (hall, entry,
//      tavern, shop…), else the largest room (optional: a cellar or a vault may stay sealed).
import { EPS, CLOSING_KINDS, PASSAGE_KINDS, HOST_KINDS, r2, fmtPt, dist, samePt, pointSeg, planPieces } from "./geometry.mjs";
import { checkSketch, MIN_ROOM } from "./check.mjs";

/** How close (squares) two wall ends must be to be merged, and how far off axis a wall may be to be straightened. */
export const WELD = 0.25;
/** Straighten only a wall that is off axis by a slip of the hand (under ~1.7 degrees): a deliberate slant (an organic
 *  fence, a skewed house, a curve's chords) is kept. */
export const SLIP = 0.03;
/** Room names that read like the way in (English, BatlGrid's list + a few of ours). */
export const ENTRANCE_RE = /\b(entry|entrance|foyer|vestibule|lobby|hall|great hall|tavern|taproom|common|main|shop|store|reception|nave|atrium|hangar|bay|gatehouse|courtyard|yard|barn)\b/i;

const score = (res) => [res.errors, res.rooms.filter((r) => !r.reachable).length, res.warnings];
/** Is check result a worse than b? */
export function worse(a, b) {
  const x = score(a), y = score(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

let tmpSeq = 0;
const copyWalls = (walls) => walls.map((w) => ({ ...w, a: [...w.a], b: [...w.b] }));
const withWalls = (m, walls) => ({ ...m, walls });

/** Apply a planPieces result to a working wall list (removed ids out, new pieces in with temporary ids). */
function applyPlanTo(walls, plan) {
  const gone = new Set(plan.remove);
  const out = walls.filter((w) => !gone.has(w.id));
  for (const c of plan.create) { const id = `+fix${++tmpSeq}`; out.push({ id, ref: id, cls: "Wall", kind: c.kind, a: c.a, b: c.b }); }
  return out;
}

/** Move every wall end at p to q. */
function moveEnd(walls, p, q) {
  const from = [...p];
  for (const w of walls) {
    if (samePt(w.a, from)) w.a = [...q];
    if (samePt(w.b, from)) w.b = [...q];
  }
}

// ---------- step 1: tidy ----------
function tidy(walls) {
  const W = copyWalls(walls);
  let n = 0;
  for (const w of W) {
    const dx = Math.abs(w.b[0] - w.a[0]), dy = Math.abs(w.b[1] - w.a[1]);
    const snap = (c) => { const s = Math.round(c * 2) / 2; return Math.abs(s - c) <= WELD ? s : r2(c); };
    if (dx > EPS && dx <= WELD && dy >= 1 && dx <= dy * SLIP) {
      const x = snap((w.a[0] + w.b[0]) / 2);
      const A = [x, w.a[1]], B = [x, w.b[1]];
      moveEnd(W, w.a, A); moveEnd(W, w.b, B); n++;
    } else if (dy > EPS && dy <= WELD && dx >= 1 && dy <= dx * SLIP) {
      const y = snap((w.a[1] + w.b[1]) / 2);
      const A = [w.a[0], y], B = [w.b[0], y];
      moveEnd(W, w.a, A); moveEnd(W, w.b, B); n++;
    }
  }
  // merge near ends (the end shared by more walls, or the one on the half-square grid, stays)
  const ends = () => W.flatMap((w) => [w.a, w.b]);
  const weight = (p) => ends().filter((q) => samePt(p, q)).length + (Math.abs(p[0] * 2 - Math.round(p[0] * 2)) < 1e-6 && Math.abs(p[1] * 2 - Math.round(p[1] * 2)) < 1e-6 ? 0.5 : 0);
  for (let guard = 0; guard < 200; guard++) {
    const E = ends();
    let pair = null;
    for (let i = 0; i < E.length && !pair; i++) for (let j = i + 1; j < E.length; j++) { const d = dist(E[i], E[j]); if (d > EPS && d <= WELD) { pair = [E[i], E[j]]; break; } }
    if (!pair) break;
    const [p, q] = weight(pair[0]) >= weight(pair[1]) ? pair : [pair[1], pair[0]];
    moveEnd(W, q, [...p]); n++;
  }
  // an end close to another wall's side, touching nothing: onto that side
  for (const w of W) for (const k of ["a", "b"]) {
    const p = w[k];
    const touching = W.some((o) => o !== w && pointSeg(p, o.a, o.b).d <= EPS);
    if (touching) continue;
    const near = W.filter((o) => o !== w && CLOSING_KINDS.includes(o.kind)).map((o) => ({ o, ...pointSeg(p, o.a, o.b) })).filter((x) => x.d > EPS && x.d <= WELD && x.t > 0 && x.t < 1).sort((x, y) => x.d - y.d)[0];
    if (near) { moveEnd(W, p, near.q.map(r2)); n++; }
  }
  return { walls: W.filter((w) => dist(w.a, w.b) > EPS), n };
}

// ---------- step 2: doors set in no wall ----------
function snapDoors(walls) {
  let W = copyWalls(walls), n = 0;
  // a gate in a fence (low wall) is set in a wall: never moved
  const free = (d) => [d.a, d.b].some((p) => !W.some((o) => o !== d && HOST_KINDS.includes(o.kind) && pointSeg(p, o.a, o.b).d <= EPS));
  for (const d of W.filter((w) => PASSAGE_KINDS.includes(w.kind) && free(w))) {
    const L = dist(d.a, d.b) || 1, u = [(d.b[0] - d.a[0]) / L, (d.b[1] - d.a[1]) / L];
    const mid = [(d.a[0] + d.b[0]) / 2, (d.a[1] + d.b[1]) / 2];
    const host = W.filter((o) => o !== d && (o.kind === "wall" || o.kind === "bars") && dist(o.a, o.b) >= L - EPS).map((o) => {
      const Lo = dist(o.a, o.b), v = [(o.b[0] - o.a[0]) / Lo, (o.b[1] - o.a[1]) / Lo];
      return { o, v, par: Math.abs(u[0] * v[0] + u[1] * v[1]), ...pointSeg(mid, o.a, o.b) };
    }).filter((x) => x.par > 0.95 && x.d <= 1).sort((x, y) => x.d - y.d)[0];
    if (!host) continue;
    const Lo = dist(host.o.a, host.o.b), t = Math.max(L / 2, Math.min(Lo - L / 2, host.t * Lo));
    const a = [host.o.a[0] + host.v[0] * (t - L / 2), host.o.a[1] + host.v[1] * (t - L / 2)], b = [host.o.a[0] + host.v[0] * (t + L / 2), host.o.a[1] + host.v[1] * (t + L / 2)];
    W = W.filter((w) => w !== d);
    W = applyPlanTo(W, planPieces(W, [{ a: a.map(r2), b: b.map(r2), kind: d.kind }]));
    n++;
  }
  return { walls: W, n };
}

// ---------- steps 3 / 4: new doors ----------
/**
 * The best 1-square (or `width`) span for a door out of a room: on its plain walls, at least half a square from the wall's
 * ends where the wall allows, scored by what lies behind it. -> {a, b, score} | null
 */
function bestSpan(m, res, roomRef, { width = 1, toOutside = false } = {}) {
  const { R, regionOfRoom } = res.raster;
  const g = regionOfRoom.get(roomRef);
  if (g == null) return null;
  const reach = new Map(res.rooms.map((r) => [regionOfRoom.get(r.ref), r]));
  let best = null;
  for (const w of m.walls) {
    if (w.kind !== "wall") continue;
    const L = dist(w.a, w.b);
    if (L < width - EPS) continue;
    const u = [(w.b[0] - w.a[0]) / L, (w.b[1] - w.a[1]) / L], n = [-u[1], u[0]];
    const margin = L >= width + 1 ? 0.5 : (L - width) / 2;
    for (let s = margin; s <= L - width - margin + 1e-9; s += 0.5) {
      const q = [w.a[0] + u[0] * (s + width / 2), w.a[1] + u[1] * (s + width / 2)];
      const p1 = [q[0] + n[0] * 0.3, q[1] + n[1] * 0.3], p2 = [q[0] - n[0] * 0.3, q[1] - n[1] * 0.3];
      const g1 = R.regionAt(p1), g2 = R.regionAt(p2);
      if (g1 !== g && g2 !== g) continue;
      const other = g1 === g ? g2 : g1, behind = g1 === g ? p2 : p1;
      let sc;
      if (other === R.outside) {
        if (behind[0] < 0.3 || behind[1] < 0.3 || behind[0] > m.w - 0.3 || behind[1] > m.h - 0.3) continue;   // the scene's edge
        sc = toOutside ? 0 : 100;
      } else {
        if (toOutside) continue;
        const r = reach.get(other);
        if (!r || r.area < MIN_ROOM) continue;          // a pocket
        sc = r.reachable ? 0 : 50;
      }
      sc += Math.abs(s + width / 2 - L / 2) * 0.5 - Math.min(L, 8) * 0.01;   // the middle of a long wall first
      if (!best || sc < best.score - 1e-9) best = { a: [w.a[0] + u[0] * s, w.a[1] + u[1] * s].map(r2), b: [w.a[0] + u[0] * (s + width), w.a[1] + u[1] * (s + width)].map(r2), score: sc };
    }
  }
  return best;
}

function addDoor(m, res, roomRef, opts) {
  const span = bestSpan(m, res, roomRef, opts);
  if (!span) return null;
  return { walls: applyPlanTo(m.walls, planPieces(m.walls, [{ a: span.a, b: span.b, kind: "door" }])), span };
}

/**
 * The auto-fix of a sketch (squares model). -> {walls, steps:[{step, kept, n, msg}], before, after}
 * walls: the new wall list (kept ids = existing walls, possibly moved; ids starting "+" = new pieces)
 */
export function autoFix(m, { tidy: doTidy = true, doors = true, rooms = true, entrance = true } = {}) {
  let W = copyWalls(m.walls);
  const before = checkSketch(withWalls(m, W));
  let cur = before;
  const steps = [];
  const tryStep = (step, fn) => {
    const r = fn(W, cur);
    if (!r || !r.n) { steps.push({ step, kept: false, n: 0, msg: "nothing to do" }); return; }
    const res = checkSketch(withWalls(m, r.walls));
    if (worse(res, cur)) { steps.push({ step, kept: false, n: r.n, msg: `reverted (it made the check worse: ${res.errors} error(s) instead of ${cur.errors})` }); return; }
    W = r.walls; cur = res;
    steps.push({ step, kept: true, n: r.n, msg: r.msg ?? `${r.n} change(s)` });
  };
  if (doTidy) tryStep("tidy", (walls) => tidy(walls));
  if (doors) tryStep("doors", (walls) => { const r = snapDoors(walls); return { ...r, msg: `${r.n} door(s) moved into a wall` }; });
  if (rooms) {
    // one room at a time: a new door changes what is reachable
    const made = [];
    for (let guard = 0; guard < 30; guard++) {
      const room = cur.rooms.find((r) => !r.reachable && !made.includes(r.ref));
      if (!room) break;
      made.push(room.ref);
      const r = addDoor(withWalls(m, W), cur, room.ref, {});
      if (!r) { steps.push({ step: "rooms", kept: false, n: 0, msg: `no wall of ${room.name ? `"${room.name}"` : room.ref} can take a door` }); continue; }
      tryStep("rooms", () => ({ walls: r.walls, n: 1, msg: `door ${fmtPt(r.span.a)}->${fmtPt(r.span.b)} into ${room.name ? `"${room.name}"` : `area ${room.ref}`}` }));
    }
  }
  if (entrance && cur.issues.some((x) => x.code === "room.noEntrance") && cur.rooms.length) {
    const named = cur.rooms.filter((r) => ENTRANCE_RE.test(r.name));
    const pick = [...(named.length ? named : cur.rooms)].sort((a, b) => b.area - a.area);
    let done = false;
    for (const room of pick) {
      const width = room.area >= 60 ? 2 : 1;
      const r = addDoor(withWalls(m, W), cur, room.ref, { toOutside: true, width });
      if (!r) continue;
      tryStep("entrance", () => ({ walls: r.walls, n: 1, msg: `entrance ${width > 1 ? "double door" : "door"} ${fmtPt(r.span.a)}->${fmtPt(r.span.b)} into ${room.name ? `"${room.name}"` : `area ${room.ref}`}` }));
      done = true;
      break;
    }
    if (!done) steps.push({ step: "entrance", kept: false, n: 0, msg: "no outer wall can take an entrance" });
  }
  return { walls: W, steps, before, after: cur };
}

/** The difference between the model's walls and a new wall list: {update:[{id, a, b, kind}], remove:[id], create:[{a, b, kind}]} */
export function wallDiff(oldWalls, newWalls) {
  const byId = new Map(newWalls.map((w) => [w.id, w]));
  const update = [], remove = [];
  for (const w of oldWalls) {
    const n = byId.get(w.id);
    if (!n) { remove.push(w.id); continue; }
    if (!samePt(n.a, w.a, 1e-6) || !samePt(n.b, w.b, 1e-6) || n.kind !== w.kind) update.push({ id: w.id, a: n.a, b: n.b, kind: n.kind });
  }
  const create = newWalls.filter((w) => String(w.id).startsWith("+")).map((w) => ({ a: w.a, b: w.b, kind: w.kind }));
  return { update, remove, create };
}
