// 2026-12-08 "style graficzne" of "Mapa ze szkicu": the LOOK of the painted map (rendering, palette, linework, how materials
// and light are drawn). Never the layout: what each mark becomes stays in SKETCH_PROMPT (sketch-render.mjs), and what a thing
// is made of comes from the plan's words, the wall words and the GM's description, which follow the style in the prompt and
// win over it (the fixed STYLE_HEAD / STYLE_TAIL say so; a GM's own text cannot drop them).
// "" (no style) = the painting as before: the prompt is byte-identical to the one without styles.
// The choice is the scene's (flag STYLE_FLAG, saved at once like the paint view); a painting records it in its sketch state.
// The GM edits the texts and adds own styles in the styles window (sketch-styles-app.mjs), world setting STYLES_SETTING:
// {texts: {builtinId: text}, own: [{id, name, text}]}. A text equal to the current default is never stored, so a better
// default reaches every world (the job LEGACY_SKETCH_PROMPTS does for the template). Pure: no Foundry globals.
import { MODULE_ID } from "../constants.mjs";
import { SKETCH_FLAG } from "./sketch-layout.mjs";

/** Scene flag: the chosen style id ("" = none). */
export const STYLE_FLAG = "sketchStyle";
/** World setting: the GM's texts of the built-in styles and own styles. */
export const STYLES_SETTING = "sketchStyles";
/** Max own styles, and the max length of a style text (a style is a paragraph, not a second template). */
export const OWN_MAX = 12;
export const TEXT_MAX = 1500;
export const NAME_MAX = 40;

/**
 * The three built-in styles (owner 2026-12-08: "na start trzy"). The default (realistic) stays the no-style painting.
 * Texts describe only the look; they name no materials of their own (stone, timber...): the place decides those.
 */
export const BUILTIN_STYLES = Object.freeze([
  Object.freeze({
    id: "painted", nameKey: "AIIMG.Sketch.StyleName.painted", name: "Painted",
    text: "Hand-painted digital battle-map art, like a commercial battle-map pack: visible soft brushwork, rich but natural colours, painterly textures on every surface instead of photographic ones, crisp readable shapes with soft dark contact shadows where things meet the ground, light sources glowing warm against slightly cooler shade. Clean and readable when zoomed out on a game table; no photographic grain, no noise, no blur."
  }),
  Object.freeze({
    id: "ink", nameKey: "AIIMG.Sketch.StyleName.ink", name: "Ink",
    text: "Hand-inked map drawn with a fine pen on warm parchment, like an old-school adventure module: the artist's own confident black ink linework on every edge, surfaces and textures shown with stippling and cross-hatching, wall tops solid or densely hatched, shading as hatching rather than soft gradients, a muted palette of ink, sepia and parchment with sparse washes of faded watercolour, light sources as small warm washes. No photographic textures, no glossy rendering, no paper edges, no compass, no title, no lettering."
  }),
  Object.freeze({
    id: "comic", nameKey: "AIIMG.Sketch.StyleName.comic", name: "Comic",
    text: "Modern comic-book art: the artist's own bold, clean black ink outlines of varying weight, flat cel-shaded colour with one or two hard-edged shadow tones, a bright saturated palette, simple graphic texture marks (a few strokes for grain, cracks or tufts) instead of photographic detail, light sources as crisp glowing shapes with hard-edged pools of light, halftone dots only in the deepest shadows. No gradients, no photographic textures, no panels, no speech balloons, no lettering."
  })
]);
const BUILTIN = new Map(BUILTIN_STYLES.map((s) => [s.id, s]));

/** Fixed frame of every style text in the prompt (the layout rules stay, the plan's words win over the style). */
export const STYLE_HEAD = "ART STYLE (it decides only the look and replaces the realistic look asked for above; the layout, the view, the walls, doors, windows, lights and every other rule above stay exactly as they are):";
export const STYLE_TAIL = "What each thing is and what it is made of still comes from the plan, its words, the named walls and the description of the place below; the style decides only how it is drawn.";

const norm = (t) => String(t ?? "").replace(/\s+/g, " ").trim();
const cut = (t, n) => norm(t).slice(0, n).trim();

/** The setting cleaned up: {texts: {builtinId: text}, own: [{id, name, text}]} (unknown ids, empty and default texts gone). */
export function normalizeSaved(raw) {
  const texts = {};
  for (const [id, t] of Object.entries(raw?.texts ?? {})) {
    const s = BUILTIN.get(id), v = cut(t, TEXT_MAX);
    if (s && v && v !== norm(s.text)) texts[id] = v;
  }
  const own = [], seen = new Set();
  for (const o of Array.isArray(raw?.own) ? raw.own : []) {
    const id = String(o?.id ?? "").trim(), name = cut(o?.name, NAME_MAX), text = cut(o?.text, TEXT_MAX);
    if (!/^own-[a-z0-9]+$/.test(id) || seen.has(id) || !name || !text || own.length >= OWN_MAX) continue;
    seen.add(id);
    own.push({ id, name, text });
  }
  return { texts, own };
}

/**
 * Every style the GM can pick, in the selector's order: the built-ins (GM's text when edited), then own styles.
 * `localize(key, fallback)` names the built-ins. -> [{id, name, text, builtin, edited, defaultText?}]
 */
export function styleList(saved, localize = (k, f) => f) {
  const s = normalizeSaved(saved);
  return [
    ...BUILTIN_STYLES.map((b) => ({ id: b.id, name: localize(b.nameKey, b.name), text: s.texts[b.id] ?? b.text, builtin: true, edited: b.id in s.texts, defaultText: b.text })),
    ...s.own.map((o) => ({ ...o, builtin: false, edited: false }))
  ];
}

/** The style of an id (null = none: "", unknown or a deleted own style). */
export const resolveStyle = (id, saved, localize) => (id ? styleList(saved, localize).find((s) => s.id === id) ?? null : null);

/**
 * The style to paint with: the id's current text; for an id no longer in the list (an own style since deleted) the text the
 * last painting recorded (`record` = sketch state `style`), so a repaint paints the same. null = none.
 */
export function pickStyle(id, saved, record = null, localize) {
  if (!id) return null;
  const s = resolveStyle(id, saved, localize);
  if (s) return s;
  return record?.id === id && norm(record.text) ? { id, name: cut(record.name, NAME_MAX) || id, text: cut(record.text, TEXT_MAX), builtin: false, edited: false, recorded: true } : null;
}

/** The scene's style id: its flag, else the one its last painting used, else "" (none). Never throws. */
export function sceneStyleId(scene) {
  const f = scene?.flags?.[MODULE_ID]?.[STYLE_FLAG];
  if (typeof f === "string") return f;
  const st = scene?.flags?.[MODULE_ID]?.[SKETCH_FLAG]?.style?.id;
  return typeof st === "string" ? st : "";
}

/** The style block of the prompt ("" for none). */
export const styleText = (style) => (style && norm(style.text) ? `${STYLE_HEAD} ${norm(style.text)} ${STYLE_TAIL}` : "");

/**
 * The {description} field with the style first (the place, rooms, words, view, terrain, wall words and openings after it, so
 * they are read as the specifics). No style: the description unchanged.
 */
export function withStyle(description, style) {
  const s = styleText(style);
  if (!s) return description;
  const d = String(description ?? "");
  return d ? `${s}\n${d}` : s;
}

/** What a painting records (sketch state `style`): enough to repaint the same even after the text was edited. null = none. */
export const styleRecord = (style) => (style ? { id: style.id, name: style.name, text: norm(style.text) } : null);

/** A new own-style id not in `saved`. */
export function newOwnId(saved, rnd = Math.random) {
  const used = new Set(normalizeSaved(saved).own.map((o) => o.id));
  for (;;) { const id = `own-${Math.floor(rnd() * 36 ** 6).toString(36)}`; if (!used.has(id)) return id; }
}
