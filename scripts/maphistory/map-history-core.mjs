// The map's version history (2026-12-08, owner: "wspólna historia wersji mapy", "szkic powinien się zapisywać jako wersja 0 w
// momencie akceptacji i wysłania do generowania", and the AI Tile history with before / after and one-click revert).
// Pure rules here (node tests: dev/test-map-history.mjs, and the jumps inside the flatten chain model: dev/test-flatten-chain.mjs);
// the Foundry part (hooks, thumbnails, files, documents) is map-history.mjs, the window map-history-app.mjs.
//
// ONE TIMELINE PER SCENE LEVEL (scene flag `mapHistory.<levelId>` = {v, items, flats}): every map picture the level has shown,
// once per file (shown again = the same entry, `seen` moves): the original, a flattening, a sketch painting, an upscale, a map
// variant, a picture set by hand; plus the SKETCH LAYOUTS (kind "layout": the walls / lights / objects / rooms of a sketch the GM
// sent to be painted, "version 0" of that painting, a JSON file in squares + the schematic as its thumbnail), once per content
// too (fingerprint `fp`, whatever the documents' order: the same sketch sent again = the same entry, `seen` moves). An entry holds
// paths and a little metadata only (v14 sends scene flags to every client): thumbnails are small WebP files next to the module's
// other files, never data URLs.
//
// HOW A JUMP LIVES WITH THE TOOLS' OWN RECORDS. The tools (flatten, sketch, upscale, variants) keep their records and their one
// Restore rule (scene/map-chain.mjs restoreDecision); a jump does NOT add a layer they would have to look through, and it never
// rewrites their records. It changes exactly two things, the ones a picture needs to be shown correctly:
//  1) the FLATTEN STATE: each entry remembers which flattening was in effect while it was on show (`fr` = that flatten record's
//     newest file, its full record kept once in `flats`). A jump puts that record back (or none) and hides / shows the tiles to
//     match it (alignTiles: the same tileFlattenPatch / tileRestorePatch flatten itself uses; tiles are never deleted). So the
//     baked tiles are hidden exactly while a picture holding them is on show (no doubled tiles) and no hidden tile is missing
//     from the picture unless the picture was painted / set over it, as when it was first shown;
//  2) the PICTURE (upscale-flow setSource), with the depth carried (scene-map carryMapDepth: depth relink + Map Parallax's per-map
//     values) only between pictures of one FRAME (`group`: flatten, upscale and variants keep the framing of the picture they were
//     made from; an original, a painting and a picture set by hand start their own).
// Every other record stays as it is, and the tools keep working on what is on show: a tool whose result is on show again restores
// normally, one whose result is not under the picture on show leaves the picture ("keep") and undoes the rest, a job made from an
// older picture is not shown (staleSource). One thing the records alone cannot tell after a jump: a picture holding baked tiles
// that no tool's record names any more (an upscale of a flattened map after the upscale's Restore, shown again by a jump). Each
// entry knows the flattened file its picture holds (`held`, heldMark), and map-chain layerOf asks it (heldOf) for a picture no
// tool claims, so flatten's Restore still treats it as part of the flattening (the original back, never the tiles twice).
// Nothing is ever deleted: files stay, entries stay, the flatten records a jump replaces stay in `flats`.
//
// AI TILES (scene flag `tileHistory` = {v, items}): every pasted AI tile, with a before / after thumbnail of its place, its
// state (shown / hidden / reverted / gone / flattened), one-click revert (the tile document is taken off the scene, its data kept
// in the entry) and show again (the same data back). A tile baked into a flattened map cannot be reverted (its pixels are in the
// map): flatten's Restore first.
import { MODULE_ID } from "../constants.mjs";
import { resultsOf, flatTilesOf, isFlatDoc, FLAT_FLAG } from "../flatten/flatten-core.mjs";
import { layerOf, heldMark } from "../scene/map-chain.mjs";
import { hashKey } from "../depth/post.mjs";

/** Scene flag with the level timelines; scene flag with the AI tile list (named in the always-loaded entry). */
export { HISTORY_FLAG, TILE_HISTORY_FLAG } from "./map-history-entry.mjs";
import { HISTORY_FLAG, TILE_HISTORY_FLAG } from "./map-history-entry.mjs";
/** Entry kinds (the window's names: AIIMG.MapHistory.Kind.<kind>). */
export const KINDS = Object.freeze(["original", "flatten", "sketch", "upscale", "variant", "hand", "layout"]);
/** Kinds that start a frame of their own (depth is not carried into / out of them by a jump). */
const OWN_FRAME = new Set(["original", "sketch", "hand"]);
/** `fr` of an entry whose flatten state is not known (the history began mid-way through repeated flattenings). */
export const FR_UNKNOWN = "?";
/** Longest note kept in an entry. */
export const NOTE_MAX = 80;
/** Longest side of a thumbnail (px) and its WebP quality. */
export const THUMB_EDGE = 320;
export const THUMB_QUALITY = 0.72;

const clip = (s, n = NOTE_MAX) => { const t = String(s ?? "").replace(/\s+/g, " ").trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const uniq = (a) => [...new Set(a.filter(Boolean))];

// ---------- the timeline of a level ----------

/** The level's timeline (scene document or plain data), or null. */
export const recordOf = (scene, levelId) => scene?.flags?.[MODULE_ID]?.[HISTORY_FLAG]?.[levelId ?? ""] ?? null;

/** The entry showing picture `path` (not a layout), or null. */
export const entryOf = (rec, path) => (path ? rec?.items?.find((i) => i.kind !== "layout" && i.path === path) ?? null : null);

/** The flattened file a picture holds by the timeline ("" = none / not known): map-chain layerOf's `heldOf`. */
export const heldOf = (rec) => (p) => entryOf(rec, p)?.held ?? "";

/** The key of a flatten record in `flats` (its newest file; every flattening makes a new one), "" = none. */
export const flatKey = (flat) => (flat ? flat.result ?? resultsOf(flat).at(-1) ?? "" : "");

/** A copy of a flatten record as kept in `flats` (plain data). */
const snap = (flat) => JSON.parse(JSON.stringify(flat));

/**
 * The kept flatten records: a LIST, never an object keyed by file path (Foundry's update expands the dots of a path key into
 * nested objects: "a/b.webp" would be stored as {"a/b": {webp: …}}; found live 2026-12-08).
 */
export const flatsOf = (rec) => (Array.isArray(rec?.flats) ? rec.flats : []);

/** The kept flatten record of key `key` (null = none). */
export const flatOf = (rec, key) => (key ? flatsOf(rec).find((f) => flatKey(f) === key) ?? null : null);

/** `flats` with `flat` kept (once per key). */
const withFlat = (rec, flat) => {
  const flats = [...flatsOf(rec)];
  const key = flatKey(flat);
  if (key && !flats.some((f) => flatKey(f) === key)) flats.push(snap(flat));
  return flats;
};

/**
 * The flatten state of `from` (the picture on show before the change that brought `path`) when the history begins: the record
 * now, unless that change WAS a flattening of `from` (flatten writes its record before the picture): then the record before it
 * (none after one flattening; the kept snapshot of the one before, else not known).
 */
function stateBefore(rec, flat, path) {
  if (!flat || !resultsOf(flat).includes(path) || flat.result !== path) return flatKey(flat);
  const rs = resultsOf(flat);
  if (rs.length <= 1 || (flat.n ?? 1) <= 1) return "";
  const prev = rs.at(-2);
  return flatOf(rec, prev) ? prev : FR_UNKNOWN;
}

/**
 * The timeline after the level showed `path` (a picture change: a tool, a Restore, a picture set by hand, a jump). `from`: the
 * picture before (the first change also records it, as the "original"); `flat`: the flatten record now. A new picture gets a
 * pending entry (its kind / frame / held mark are found by settle, once the tool wrote its own record); a picture shown again
 * moves its `seen` and takes the flatten state now (the truth while it is on show: settle corrects a Restore that drops the record
 * after the picture). `id()` makes entry ids.
 */
export function withShown(rec, { path, from = "", flat = null, at = Date.now(), id = () => `h${at.toString(36)}` } = {}) {
  if (!path) return rec;
  const items = [...(rec?.items ?? [])];
  const flats = withFlat(rec, flat);
  const key = flatKey(flat);
  if (!items.some((i) => i.kind !== "layout") && from && from !== path) {
    const fr = stateBefore(rec, flat, path);
    items.push({ id: id(), kind: "original", path: from, at: at - 1, seen: at - 1, fr, held: "", group: "", below: "", note: "", deps: [], pending: true });
  }
  const i = items.findIndex((e) => e.kind !== "layout" && e.path === path);
  if (i >= 0) items[i] = { ...items[i], seen: at, fr: key };
  else items.push({ id: id(), kind: "hand", path, at, seen: at, fr: key, held: "", group: "", below: "", prev: from || "", note: "", deps: [], pending: true });
  return { v: 1, items, flats };
}

/**
 * What a picture is, by the tools' records now: {kind, below, note, deps, info}. A map variant's list entry first (its own preset /
 * text), then the tool whose result it is (map-chain layerOf), else a picture set by hand.
 */
export function classify(path, chain = {}) {
  const it = chain.vrec?.items?.find((i) => i.path === path && i.preset !== "original" && i.from && i.from !== path);
  if (it) return { kind: "variant", below: it.from, note: clip(it.label || it.hint || ""), info: { p: it.preset }, deps: [it.from] };
  const l = layerOf(path, { ...chain, heldOf: null });
  if (!l || l.tool === "variant") return { kind: "hand", below: "", note: "", info: {}, deps: [] };
  if (l.tool === "flatten") {
    const f = chain.flat;
    return { kind: "flatten", below: l.below, note: "", info: { t: f?.tiles?.length ?? 0, n: f?.n ?? 1 }, deps: [l.below] };
  }
  if (l.tool === "sketch") return { kind: "sketch", below: l.below, note: "", info: {}, deps: uniq([l.below, chain.sketch?.raw]) };
  const s = Number(chain.upscale?.opts?.scale) || 0;
  return { kind: "upscale", below: l.below, note: "", info: s ? { x: s } : {}, deps: [l.below] };
}

/**
 * The timeline after its pending entries learned what they are (the tools have written their records) and the flatten state
 * of the picture on show was checked: no flatten record now = the picture on show is shown without one (a Restore that dropped
 * the record after it set the picture). A picture first taken for one set by hand that a tool's record now names (the tool set
 * the picture before its record) is corrected too. `current` = the picture on show; `chain` = readChain's records. Returns the
 * same object when nothing changed.
 */
export function settled(rec, { current = "", ...chain } = {}) {
  if (!rec?.items?.length) return rec;
  let changed = false;
  const items = rec.items.map((e) => ({ ...e }));
  const byPath = new Map(items.filter((e) => e.kind !== "layout").map((e) => [e.path, e]));
  for (const e of items) {
    if (e.kind === "layout" || !(e.pending || e.kind === "hand")) continue;
    const c = e.kind === "original" ? { kind: "original", below: "", note: "", info: {}, deps: [] } : classify(e.path, chain);
    if (!e.pending && c.kind === "hand") continue;
    const held = heldMark(e.path, chain) || e.held || "";
    // flatten draws the picture on show (`prev`), not its record's first original: both are what it depends on
    const deps = c.kind === "flatten" ? uniq([...c.deps, e.prev]) : c.deps;
    Object.assign(e, { kind: c.kind, below: c.below, note: c.note, info: c.info, deps, held, pending: false });
    changed = true;
  }
  // frames: a look of a picture keeps that picture's framing: a variant / an upscale the picture it was made from (`below`),
  // a flattening the picture on show it drew (`prev`; its record's original may be older); an original, a painting and a picture
  // set by hand start their own. Oldest first, so a frame is known before the looks made of it.
  for (const e of [...items].sort((a, b) => (a.at ?? 0) - (b.at ?? 0))) {
    if (e.kind === "layout") continue;
    const src = byPath.get(e.kind === "flatten" ? e.prev || e.below : e.below || e.prev);
    const g = OWN_FRAME.has(e.kind) || !src || src === e ? e.id : src.group || e.id;
    if (e.group !== g) { e.group = g; changed = true; }
  }
  if (!chain.flat && current) {
    const e = byPath.get(current);
    if (e && e.fr) { e.fr = ""; changed = true; }
  }
  return changed ? { ...rec, items } : rec;
}

/** The timeline with entry `id` changed by `patch` (an object, or fn(entry) -> object). */
export function withEntry(rec, id, patch) {
  if (!rec) return rec;
  return { ...rec, items: rec.items.map((e) => (e.id === id ? { ...e, ...(typeof patch === "function" ? patch(e) : patch) } : e)) };
}

/**
 * The timeline with a new sketch layout entry (version 0 of a painting): {id, layout (JSON path), thumb, at, note, info, fp}.
 * `fp` = layoutFingerprint of its file: a layout sent again unchanged is the SAME entry (sameLayout / withLayoutSeen), as a
 * picture shown again is.
 */
export function withLayout(rec, { id, layout, thumb = "", at = Date.now(), note = "", info = {}, fp = "" } = {}) {
  const items = [...(rec?.items ?? [])];
  items.push({ id, kind: "layout", layout, path: "", thumb, at, seen: at, note: clip(note), info, deps: uniq([layout]), ...(fp ? { fp } : {}) });
  return { v: 1, items, flats: [...flatsOf(rec)] };
}

/**
 * The layout entry holding exactly this sketch (fingerprint `fp`), or null (fix 2026-12-09, alleys test: three paints of an
 * unchanged sketch added three identical "layout" versions, each with its own JSON and thumbnail). The rule of the pictures:
 * ONE ENTRY PER CONTENT, sent again = the same entry, its `seen` moves. Entries from before fingerprints never match.
 */
export const sameLayout = (rec, fp) => (fp ? rec?.items?.find((e) => e.kind === "layout" && e.fp === fp) ?? null : null);

/** The timeline after layout entry `id` was sent again at `at` (its `seen` moves; nothing else changes). */
export const withLayoutSeen = (rec, id, at = Date.now()) => withEntry(rec, id, (e) => ({ seen: Math.max(e.seen ?? 0, at) }));

/** The entries in the window's order: oldest first. */
export const entriesOf = (rec) => [...(rec?.items ?? [])].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));

// ---------- a jump ----------

/**
 * What a jump to entry `v` does while the level shows `current` under flatten record `flat`:
 * {same} (it is on show), {refuse: "layout" | "unknown" | "noPicture"}, or {flat: the record to put in effect (null = none),
 * flatChanged, carry (the depth goes with the picture: one frame)}.
 */
export function jumpPlan(rec, v, { current = "", flat = null } = {}) {
  if (!v) return { refuse: "notFound" };
  if (v.kind === "layout") return { refuse: "layout" };
  if (!v.path) return { refuse: "noPicture" };
  if (v.path === current) return { same: true };
  if (v.fr === FR_UNKNOWN) return { refuse: "unknown" };
  const target = flatOf(rec, v.fr);
  if (v.fr && !target) return { refuse: "unknown" };
  const cur = entryOf(rec, current);
  return { flat: target, flatChanged: flatKey(flat) !== flatKey(target), carry: !!cur?.group && cur.group === v.group };
}

/**
 * The tiles to change so flatten record `target` is the one in effect on level `levelId` (`docs` = the scene's tile documents):
 * {show: flagged tiles of the level it does not hold (flatten-core tileRestorePatch), hide: its tiles that are not flagged
 * (tileFlattenPatch)}. Tiles it names that are gone are skipped; nothing is deleted.
 */
export function alignTiles(docs, levelId, target) {
  const want = new Set(target?.tiles ?? []);
  const show = flatTilesOf(docs, levelId).filter((d) => !want.has(d._id ?? d.id));
  const hide = (docs ?? []).filter((d) => want.has(d._id ?? d.id) && !isFlatDoc(d));
  return { show, hide };
}

// ---------- the sketch layout (version 0) ----------

const sq = (v, size) => Math.round((Number(v) / size) * 100) / 100;

/**
 * A layout (sketch-layout readLayout: canvas px) -> a spec in grid squares from the scene rectangle's top-left corner, the form
 * sketch-layout specToData / sketch-flow applySpec build documents from (`units: "squares"`). Light radii: squares.
 */
export function layoutToSpec(layout) {
  const size = Number(layout?.grid?.size) || 100, rx = Number(layout?.rect?.x) || 0, ry = Number(layout?.rect?.y) || 0;
  const P = (x, y) => [sq(Number(x) - rx, size), sq(Number(y) - ry, size)];
  const pts = (list) => (list ?? []).map((p) => P(p[0], p[1]));
  const box = (o) => { const [x, y] = P(o.x, o.y); return { x, y, w: sq(o.w, size), h: sq(o.h, size) }; };
  return {
    // a wall's own height and word (a named run: "chain-link fence") are part of the sketch (fix 2026-12-09: lost on a restore)
    walls: (layout?.walls ?? []).map((w) => ({ a: P(...w.a), b: P(...w.b), kind: w.kind, ...(w.height != null ? { height: w.height } : {}), ...(w.label ? { label: w.label } : {}) })),
    lights: (layout?.lights ?? []).map((l) => { const [x, y] = P(l.x, l.y); return { x, y, bright: sq(l.bright, size), dim: sq(l.dim, size), ...(l.color ? { color: l.color } : {}) }; }),
    objects: (layout?.objects ?? []).map((o) => ({
      label: o.label, shape: o.shape ?? "rect", ...(o.shape === "polygon" ? { points: pts(o.points) } : box(o)),
      ...(o.rotation ? { rotation: o.rotation } : {}), ...(o.layer && o.layer !== "object" ? { layer: o.layer } : {}), ...(o.block ? { block: o.block } : {}),
      // its own height and terrain (raised / sunken ground, slope, ramp) too (sketch-layout terrainFields)
      ...(o.height != null ? { height: o.height } : {}), ...(o.elevation != null ? { elevation: o.elevation } : {}), ...(o.slope != null ? { slope: o.slope } : {}), ...(o.ramp != null ? { ramp: o.ramp } : {})
    })),
    rooms: (layout?.rooms ?? []).map((r) => ({ label: r.label, shape: r.shape ?? "rect", ...(r.shape === "polygon" ? { points: pts(r.points) } : box(r)), ...(r.open ? { open: true } : {}) }))
  };
}

/** Counts of a spec (the entry's note): walls (all kinds), lights, objects, rooms. */
export const specCounts = (spec) => ({ w: spec?.walls?.length ?? 0, l: spec?.lights?.length ?? 0, o: spec?.objects?.length ?? 0, r: spec?.rooms?.length ?? 0 });

/** The JSON file of a sketch layout version. */
export const layoutFile = (layout, spec = layoutToSpec(layout)) => ({ v: 1, kind: "sketch-layout", grid: layout?.grid ?? null, rect: layout?.rect ?? null, spec });

/**
 * A layout file's fingerprint: the same sketch gives the same one whatever the order of its documents (each list sorted by
 * content: a Restore re-creates documents in another order) and whichever documents hold it. Different walls, words, heights,
 * lights, objects, rooms, grid or scene rectangle give another. A short string (scene flags go to every client).
 */
export function layoutFingerprint(file) {
  const sorted = (list) => (list ?? []).map((x) => JSON.stringify(x)).sort();
  const sp = file?.spec ?? {};
  const g = file?.grid ?? {};
  return hashKey(JSON.stringify({ grid: [g.size, g.distance, g.units, g.type], rect: file?.rect ?? null, walls: sorted(sp.walls), lights: sorted(sp.lights), objects: sorted(sp.objects), rooms: sorted(sp.rooms) }));
}

/**
 * The documents a layout restore replaces on the level (a fresh readLayout of the scene, no put-away placeholders):
 * {Wall, AmbientLight, Drawing, Tile} -> ids. Walls painting put around objects are not part of a layout (readLayout skips them).
 */
export function layoutDocIds(layout) {
  const out = { Wall: [], AmbientLight: [], Drawing: [], Tile: [] };
  for (const w of layout?.walls ?? []) if (w.id) out.Wall.push(w.id);
  for (const l of layout?.lights ?? []) if (l.id) out.AmbientLight.push(l.id);
  for (const o of layout?.objects ?? []) if (o.id && !o.stored) out[o.source === "Tile" ? "Tile" : "Drawing"].push(o.id);
  for (const r of layout?.rooms ?? []) if (r.id && !r.stored) out.Drawing.push(r.id);
  return out;
}

// ---------- AI tiles ----------

/** The scene's AI tile list, or null. */
export const tileRecordOf = (scene) => scene?.flags?.[MODULE_ID]?.[TILE_HISTORY_FLAG] ?? null;

/** The list after a pasted AI tile: {id (entry), tile (document id), src, rect {x, y, w, h}, before, after, at, note, level}. */
export function withTile(rec, e) {
  const items = (rec?.items ?? []).filter((i) => i.tile !== e.tile);
  items.push({ before: "", after: "", note: "", level: "", ...e, note: clip(e.note) });
  return { v: 1, items };
}

/**
 * The state of an AI tile entry: "reverted" (taken off by the history; its data kept), "gone" (deleted by hand: nothing to bring
 * back), "flat" (baked into a flattened map: cannot be reverted), "hidden" (hidden from players), "shown".
 */
export function tileState(e, doc) {
  if (e?.data && !doc) return "reverted";
  if (!doc) return "gone";
  if (isFlatDoc(doc)) return "flat";
  return doc.hidden ? "hidden" : "shown";
}

/** "" or why entry `e` (with its document `doc`) cannot be reverted now. */
export const revertBlock = (e, doc) => { const s = tileState(e, doc); return s === "flat" ? "flattened" : s === "reverted" || s === "gone" ? s : ""; };

/** The data kept when a tile is reverted: its document data without the id (it comes back as a new document). */
export function keptTileData(data) {
  const d = JSON.parse(JSON.stringify(data ?? {}));
  delete d._id;
  if (d.flags?.[MODULE_ID]?.[FLAT_FLAG]) delete d.flags[MODULE_ID][FLAT_FLAG];
  return d;
}
