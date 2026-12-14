// Map variants (2026-12-08, owner after comparing with BatlGrid's one-click night / winter / ruined / overgrown variants,
// time-of-day shift and restyle): the GM makes a variant of a level's map that keeps the exact framing, so walls, grid,
// tokens, tiles and the depth map still line up. Pure rules here (node tests: dev/test-variant.mjs); the run is the upscale's
// own tile pipeline at 1× (upscale-flow.mjs: tiles, Now / Batch, job state, stitching in the worker), driven by
// variant-flow.mjs; the window is variant-app.mjs.
//
// Prompts: one image type per variant ("Map variant: Night" …, group "Map variants"), so the GM edits each variant's prompt,
// model, quality and style references in the types window exactly as any other type's (its Image tab). {type} in a template
// is what the picture is (by the scene's mode: a top-down battle map, or an eye-level picture of a place), {description}
// is the GM's own text for this run.
//
// Where the variants are kept: the scene flag `variants.<levelId>` = {v, base, items: [{id, preset, label, path, from, at,
// cost, hint}]}. `base` is the level's own map the variants were made from (the "Original" of the list); the level's map is
// whichever of them is set. Upscale ("Use as the map" / "Restore"), flatten and sketch keep their own "original" records and
// each restores only while the level still shows ITS result, so the four never write over each other's record. When the level
// shows a picture that is neither the base nor a variant (another tool changed it), the next variant is made from that
// picture; the old base stays in the list as an earlier map (all of them share the framing, so every entry still lines up).
// Flatten (flatten-core "the chain"): a variant made from a flattened map holds its baked tiles, so every entry remembers the
// flattened file it holds (`flat` on items, `baseFlat` for the base, "" = none); an entry is shown only while that flattening is
// in effect, and an entry without baked tiles is not shown while the level is flattened (switchBlock).
import { MODULE_ID } from "../constants.mjs";
import { VARIANT_SCALE, WEBP_MAX_EDGE } from "../upscale/upscale-core.mjs";
import { resultsOf, inLineage } from "../flatten/flatten-core.mjs";

/** The variants, in the window's order. "restyle" = another art style, "custom" = the GM's own text. */
export const VARIANT_PRESETS = Object.freeze(["night", "dusk", "winter", "ruined", "overgrown", "flooded", "burned", "restyle", "custom"]);
/** The image type of a variant (its Image tab = provider, model, quality, prompt, style references). */
export const variantTypeKey = (preset) => `${MODULE_ID}.variant-${VARIANT_PRESETS.includes(preset) ? preset : "custom"}`;
/** The preset of a variant type key (or ""). */
export const presetOfType = (key) => { const m = String(key ?? "").match(/\.variant-([a-z]+)$/); return m && VARIANT_PRESETS.includes(m[1]) ? m[1] : ""; };

/** Scene flag with the level records; scene flag with the running job (upscale-core job state, kind "variant"). */
export const VARIANTS_FLAG = "variants";
export const VARIANT_JOB_FLAG = "variantJob";
export const VARIANT_KIND = "variant";
/** What happens when the variant is ready: "show" = it becomes the level's map (the original stays in the list), "keep". */
export const APPLY_MODES = Object.freeze(["show", "keep"]);
/** How the picture is sent: "auto" (one request when it fits, else tiles), "whole" (always one request), "tiles". */
export const SPLITS = Object.freeze(["auto", "whole", "tiles"]);
/** "auto": one request while the picture is at most this much bigger than the request's longer side (a little softer). */
export const WHOLE_SLACK = 1.25;

/** {type} by the scene's mode (scene/scene-mode.mjs): the prompts say what the picture IS. */
export const TYPE_WORDING = Object.freeze({
  map: "top-down battle map, seen straight from above,",
  totm: "eye-level illustration of a place, seen from a person's height (not a map),"
});
export const typeWording = (mode) => TYPE_WORDING[mode === "totm" ? "totm" : "map"];

// ---------- the default prompts (one per type; built from the same three parts, the GM edits the whole text) ----------

const HEAD = "This image is a tile cut out of a larger {type} or the whole picture.";
const KEEP = [
  "Keep exactly the same composition and layout: every wall, door, path, building, object and landmark stays in the same place, at the same size, angle and shape, so the new picture lines up with the old one.",
  "Do not zoom, crop, rotate or shift the framing; everything at the edges continues straight out of the frame (tiles are stitched to their neighbours)."
].join(" ");
const TAIL = "No grid lines, text, labels, borders or frames.";

/** What each variant changes (the middle part of its default prompt). */
export const VARIANT_CHANGE = Object.freeze({
  night: "Show the same place at night: dark, cool moonlit tones and deep shadows; light sources that belong there (lanterns, torches, windows, fires, magic) glow warmly and cast pools of light ({description}).",
  dusk: "Show the same place at dusk: low golden-orange sunlight, long soft shadows and a warm glow fading into cool blue ({description}).",
  winter: "Show the same place in deep winter: snow over the ground, roofs and plants, frost and ice on water, bare trees, cold pale light ({description}).",
  ruined: "Show the same place ruined and long abandoned: cracked, crumbling walls (still standing where walls are), rubble, debris, broken furniture, dust and decay ({description}).",
  overgrown: "Show the same place overgrown by nature: moss, vines, tall grass and roots spreading over floors and walls, small plants growing from cracks ({description}).",
  flooded: "Show the same place flooded: shallow murky water covering the low ground and floors, reflections and wet surfaces; walls and raised objects stay above the water ({description}).",
  burned: "Show the same place after a fire: scorched and blackened surfaces, ash, charred wood and furniture, soot stains, a few smouldering embers ({description}).",
  restyle: "Redraw the same place in another art style: {description}. When more pictures follow the tile, they show the wanted art style (style only, not their content).",
  custom: "Change the same place as follows: {description}."
});

/** The default prompt template of a variant type. */
export const variantPrompt = (preset) => [HEAD, VARIANT_CHANGE[preset] ?? VARIANT_CHANGE.custom, KEEP, TAIL].join(" ");

/** The sentence about the context picture (added after the template, only when one is sent). */
export const VARIANT_CONTEXT_PROMPT = "Another image shows the whole picture at low resolution, as it is now, with a red rectangle marking where this tile is: use it to understand the place and to apply the change the same way across the whole picture; do not draw it or the red rectangle.";

/** Variants whose change is the GM's text: "custom" always; "restyle" unless its type has style pictures. */
export const needsHint = (preset, refsCount = 0) => preset === "custom" || (preset === "restyle" && !(refsCount > 0));

// ---------- the run ----------

/**
 * One request or tiles: "whole" / "tiles" as asked; "auto" = one request while the picture's longer side is at most
 * WHOLE_SLACK × the request's longer side (`reqW` × `reqH`: the request reshaped to the picture's proportions).
 */
export function chooseWhole({ w, h, reqW, reqH, split = "auto" } = {}) {
  if (split === "whole") return true;
  if (split === "tiles") return false;
  const long = Math.max(Number(w) || 0, Number(h) || 0), req = Math.max(Number(reqW) || 0, Number(reqH) || 0);
  return long > 0 && req > 0 && long <= req * WHOLE_SLACK;
}

/** A request of the same pixel budget (`edge`²) reshaped to `aspect` (w / h), sides in multiples of 16 (the model's rules apply after). */
export function aspectSize(edge, aspect) {
  const a = Number(aspect) > 0 ? Number(aspect) : 1, area = Math.max(64, Number(edge) || 1024) ** 2;
  const h = Math.sqrt(area / a), w = h * a;
  const r16 = (v) => Math.max(64, Math.round(v / 16) * 16);
  return { width: r16(w), height: r16(h) };
}

/**
 * The upscale options of a variant run: 1×, the picture's own size (WebP limit only), no lock to the original's colours
 * (the variant changes them; tiles agree through VARIANT_STITCH instead), frame-shift correction on, the whole-picture
 * context image for tiles (a global change must be applied alike in every tile; one request needs none).
 */
export function variantOpts({ hint = "", context = true, whole = false } = {}) {
  return { scale: VARIANT_SCALE, maxEdge: WEBP_MAX_EDGE, lock: false, align: true, context: !whole && !!context, hint: String(hint ?? "").slice(0, 1000) };
}

/**
 * The stitch options of a variant (upscale-worker stitch): the result fills its tile as sent (stretch), tiles are locked to
 * the variant's COMMON colour shift on a coarse grid (256 px cells, at most ±48: glows and shadows smaller than a cell stay),
 * the frame shift is searched on normalised grey (a darker picture still matches its original) and at most 32 px.
 */
export const VARIANT_STITCH = Object.freeze({ stretch: true, lockGlobal: true, lockCell: 256, lockMax: 48, alignNorm: true, alignMax: 32 });

/** File name stem of a variant: <old name>-<preset> (no folders, no extension, no earlier variant suffix). */
export function variantName(src, preset, fallback = "map") {
  const p = VARIANT_PRESETS.includes(preset) ? preset : "custom";
  const base = String(src ?? "").split(/[?#]/)[0].split("/").pop().replace(/\.[^.]+$/, "")
    .replace(new RegExp(`-(${VARIANT_PRESETS.join("|")})(-[0-9a-z]+)*$`, "i"), "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);
  return `${base || fallback}-${p}`;
}

// ---------- the level's record ----------

/** The level's record (scene document or plain data), or null. */
export const recordOf = (scene, levelId) => scene?.flags?.[MODULE_ID]?.[VARIANTS_FLAG]?.[levelId] ?? null;

/** What `path` is in the record: "base", an item id, or "" (not in it). */
export function entryOf(rec, path) {
  if (!rec || !path) return "";
  if (rec.base === path) return "base";
  return rec.items?.find((i) => i.path === path)?.id ?? "";
}

/**
 * The flattened file whose tiles are baked into `path` ("" = none): a file of the flatten record `flatRec`, or the mark of the
 * variants list entry (items made before the marks: made from a file of `flatRec`).
 */
export function flatMarkOf(flatRec, rec, path) {
  if (!path) return "";
  if (resultsOf(flatRec).includes(path)) return path;
  if (!rec) return "";
  if (rec.base === path) return rec.baseFlat ?? "";
  const it = rec.items?.find((i) => i.path === path);
  if (!it) return "";
  if (typeof it.flat === "string") return it.flat;
  return it.from && resultsOf(flatRec).includes(it.from) ? it.from : "";
}

/**
 * Why `to` may not become the level's map now ("" = it may): "flattened" = the level is flattened (its tiles hidden) and `to`
 * lacks some of them (no baked tiles, or made before the level was flattened again: only the newest flattened file holds every
 * hidden tile); "flatGone" = `to` holds tiles baked by a flattening that is not in effect (they would show twice).
 */
export function switchBlock(flatRec, rec, to) {
  const mark = flatMarkOf(flatRec, rec, to);
  if (flatRec) return inLineage(flatRec, mark) && mark === (flatRec.result ?? resultsOf(flatRec).at(-1)) ? "" : "flattened";
  return mark ? "flatGone" : "";
}

/**
 * The picture a new variant is made from: the record's base while the level shows the base or a variant holding the same
 * baked tiles as the base; a variant of another flattening state = the picture it was made from (when that holds the same),
 * else itself; a picture not in the list = itself.
 */
export function sourceFor(rec, current, flatRec = null) {
  const e = entryOf(rec, current);
  if (!rec?.base || !e) return current;
  const mark = flatMarkOf(flatRec, rec, current);
  if (flatMarkOf(flatRec, rec, rec.base) === mark) return rec.base;
  const it = rec.items?.find((i) => i.id === e);
  if (it && it.preset !== "original" && it.from && flatMarkOf(flatRec, rec, it.from) === mark) return it.from;
  return current;
}

/** A short label of an item: the preset's name (localised by the caller) + the GM's text, cut. */
export function hintExcerpt(hint, max = 48) {
  const s = String(hint ?? "").replace(/\s+/g, " ").trim();
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

/**
 * The record after a finished variant `item` ({id, preset, path, from, …}): no record = a new one with base `item.from`; a
 * record whose base is not `item.from` (the level's map was changed by another tool) gets `item.from` as its new base and
 * keeps the old base as an "original" item (an earlier map, still the same framing). The same path twice = replaced.
 */
export function withVariant(rec, item) {
  const items = [...(rec?.items ?? [])];
  const flat = typeof item.flat === "string" ? item.flat : "";
  let base = rec?.base ?? item.from, baseFlat = rec?.base ? rec.baseFlat ?? flat : flat;
  if (rec?.base && item.from && rec.base !== item.from) {
    if (!items.some((i) => i.path === rec.base)) items.push({ id: `o${Number(rec.at) || Date.now()}`, preset: "original", label: "", path: rec.base, from: "", at: rec.at ?? 0, cost: 0, hint: "", flat: rec.baseFlat ?? "" });
    base = item.from; baseFlat = flat;
  }
  const next = items.filter((i) => i.path !== item.path && i.path !== base);
  next.push({ ...item, flat });
  return { v: 1, base, baseFlat, items: next, at: rec?.at ?? item.at ?? Date.now() };
}

/** The record without item `id` (its file stays on the server: Foundry cannot delete files). */
export function withoutVariant(rec, id) {
  if (!rec) return null;
  return { ...rec, items: (rec.items ?? []).filter((i) => i.id !== id) };
}

/** The lang key of an entry's name (the window and the Scenes tab list). */
export const entryNameKey = (e) => (e.id === "base" ? "AIIMG.Variant.Original" : e.preset === "original" ? "AIIMG.Variant.Earlier" : `AIIMG.Variant.Preset.${e.preset}`);

/** The record's entries in the window's order: the base first, then the variants (newest last). */
export function entriesOf(rec) {
  if (!rec?.base) return [];
  return [{ id: "base", preset: "base", path: rec.base, flat: rec.baseFlat ?? "" }, ...(rec.items ?? [])];
}
