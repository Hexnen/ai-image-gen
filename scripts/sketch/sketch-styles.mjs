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
    text: "Pen-and-ink drawing on warm cream parchment, like a hand-drawn map in an old-school adventure module, scanned from the printed page. Everything is drawn by hand with black ink: confident outlines of uneven weight on every edge, and ALL tone made only with ink marks: parallel hatching, cross-hatching for darker tone, stippled dots for rough or soft surfaces, short strokes for grain and cracks; wall tops solid black or densely cross-hatched; shadows as denser hatching beside things. Colour, if any, is a few flat, pale, transparent washes (sepia, faded olive, dusty blue, ochre) laid under the ink, never modelled or shaded. Bare parchment shows between the lines, and large plain surfaces stay mostly bare parchment with a few sparse marks. Light sources as small pale warm washes ringed with stippling. It must read as a drawing made of lines and dots, not a painting or a render: no smooth gradients, no airbrush, no soft blending, no photographic or painted texture, no glossy highlights, no paper edges, no compass, no title, no lettering."
  }),
  Object.freeze({
    id: "comic", nameKey: "AIIMG.Sketch.StyleName.comic", name: "Comic",
    text: "Modern comic-book art, inked and coloured like a printed comic page. Bold, clean black ink contour lines of varying weight around every shape, thinner ink lines inside. FLAT cel colour: each surface is one solid flat colour with at most one or two hard-edged darker shadow shapes cut into it; no soft shading, no gradients, no painted or blended texture. Surface texture only as a few graphic black ink strokes on the flat colour (cracks, grain, tufts, scuffs). Printed Ben-Day halftone dot screens everywhere: every shadow shape and every mid-tone (ground, roofs, wall tops, objects alike) is filled with a regular pattern of round dots, big and clearly visible at a glance, the dots larger where the tone is darker; the halftone is the main texture of the whole picture, never left out. A bright, saturated, limited palette. Light sources as crisp bright shapes with hard-edged pools of flat lighter colour around them. It must read as a coloured comic drawing, not a painting or a render: no photographic or painterly texture, no airbrush, no soft glow, no panels, no speech balloons, no lettering."
  })
]);
const BUILTIN = new Map(BUILTIN_STYLES.map((s) => [s.id, s]));
/**
 * Earlier default texts of the built-ins: a saved text equal to one of these is no edit of the GM's (the job
 * LEGACY_SKETCH_PROMPTS does for the template), so the better default reaches that world too. Add the old text here whenever
 * a built-in text changes.
 */
export const LEGACY_STYLE_TEXTS = Object.freeze({
  // a983525 (the first three; alleys test 2026-12-09: Ink still looked rendered with little hatching, Comic looked painted)
  ink: Object.freeze(["Hand-inked map drawn with a fine pen on warm parchment, like an old-school adventure module: the artist's own confident black ink linework on every edge, surfaces and textures shown with stippling and cross-hatching, wall tops solid or densely hatched, shading as hatching rather than soft gradients, a muted palette of ink, sepia and parchment with sparse washes of faded watercolour, light sources as small warm washes. No photographic textures, no glossy rendering, no paper edges, no compass, no title, no lettering."]),
  comic: Object.freeze([
    // ad18832 (second alleys run 2026-12-09: no halftone in either comic paint)
    "Modern comic-book art, inked and coloured like a printed comic page. Bold, clean black ink contour lines of varying weight around every shape, thinner ink lines inside. FLAT cel colour: each surface is one solid flat colour with at most one or two hard-edged darker shadow shapes cut into it; no soft shading, no gradients, no painted or blended texture. Surface texture only as a few graphic black ink strokes on the flat colour (cracks, grain, tufts, scuffs). Ben-Day halftone dot screens (regular round dots, clearly visible) fill the shadow shapes and some mid-tones. A bright, saturated, limited palette. Light sources as crisp bright shapes with hard-edged pools of flat lighter colour around them. It must read as a coloured comic drawing, not a painting or a render: no photographic or painterly texture, no airbrush, no soft glow, no panels, no speech balloons, no lettering.",
    // a983525 (the first comic text)
    "Modern comic-book art: the artist's own bold, clean black ink outlines of varying weight, flat cel-shaded colour with one or two hard-edged shadow tones, a bright saturated palette, simple graphic texture marks (a few strokes for grain, cracks or tufts) instead of photographic detail, light sources as crisp glowing shapes with hard-edged pools of light, halftone dots only in the deepest shadows. No gradients, no photographic textures, no panels, no speech balloons, no lettering."])
});

/**
 * Fixed frame of every style text in the prompt (the layout rules stay, the plan's words win over the style). v2 (fix
 * 2026-12-09, alleys test: with a style the painter invented layout: inner walls, bathrooms and beds in an empty apartment
 * block, a low wall across an alley): the style is the rendering only and the frame says what it may never change.
 */
export const STYLE_HEAD = "ART STYLE (the look only: how things are drawn, coloured and shaded; it replaces only the realistic look asked for above; the plan stays binding: the layout, the view, the walls, doors, windows, lights and every other rule above stay exactly as they are):";
export const STYLE_TAIL = "The style never changes the plan's structure or its things: it adds no walls, partitions, doorways, ledges, fences, railings or other barriers the plan does not draw, removes nothing the plan draws and moves nothing. What each thing is and what it is made of still comes from the plan, its words, the named walls and the description of the place below; the style decides only how it is drawn.";

const norm = (t) => String(t ?? "").replace(/\s+/g, " ").trim();
const cut = (t, n) => norm(t).slice(0, n).trim();

/** The setting cleaned up: {texts: {builtinId: text}, own: [{id, name, text}]} (unknown ids, empty, default and earlier default texts gone). */
export function normalizeSaved(raw) {
  const texts = {};
  for (const [id, t] of Object.entries(raw?.texts ?? {})) {
    const s = BUILTIN.get(id), v = cut(t, TEXT_MAX);
    if (s && v && v !== norm(s.text) && !(LEGACY_STYLE_TEXTS[id] ?? []).some((x) => norm(x) === v)) texts[id] = v;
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
