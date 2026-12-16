// 2026-12-14 (owner: "na lewo od zębatki dodaj słowo splash"): a scene's splash pictures, the pure part (node tests:
// dev/test-splash.mjs): the styles, the prompt, the scene's record, what plays on entry and the free pencil sketch the reveal
// starts from. The Foundry side: splash.mjs; the list: scene/scene-tile.mjs.
//  - the record is the scene flag `splash` = {items: [{id, path, sketch, style, created}], current}: every picture is kept,
//    `current` is the one shown on entry ("" = the GM turned it off; absent = nothing chosen yet). Later settings (look,
//    enabling, map variants) add fields to the items or beside them;
//  - "on entry" is Sketch Reveal's transition: it asks for the picture through the hook "sketchReveal.resolveScene", only for
//    a scene without its own Sketch Reveal setting. Nothing of Sketch Reveal's is ever written.
import { MODULE_ID } from "../constants.mjs";
import { MAP_REFERENCE_SENTENCE } from "../scene/scene-gen-plan.mjs";

export const SPLASH_TYPE_KEY = `${MODULE_ID}.splash`;
export const SPLASH_FLAG = "splash";
/** World setting: the style the "new splash" window starts on. */
export const SPLASH_STYLE_SETTING = "splashStyle";
export const SPLASH_SHAPE = "16:9";

/** The styles (names: lang AIIMG.Splash.Style.<id>). The texts say only how the picture looks. */
export const SPLASH_STYLES = Object.freeze([
  { id: "comic", text: "a modern superhero comic-book cover painting: bold clean ink outlines, saturated cel colours with hard-edged shadows, dramatic rim light, a little halftone dot shading, high energy" },
  { id: "animated", text: "a frame of a modern adult superhero animated series: flat clean cel shading, crisp even linework, simple bold shapes, a clear bright palette, painted background with soft depth" },
  { id: "cinematic", text: "a still from a big-budget superhero film: photorealistic, wide anamorphic establishing shot, volumetric light, atmospheric haze, rich colour grade" },
  { id: "painted", text: "a painterly digital illustration: visible confident brushwork, rich natural colours, glowing light sources against cooler shade, soft atmospheric depth" },
  { id: "noir", text: "a noir comic panel: heavy black inks, stark high-contrast light and deep shadow, an almost monochrome palette with one accent colour, rain and reflections where they fit" },
  { id: "retro", text: "a vintage Silver Age comic page: thick ink lines, flat primary colours, large Ben-Day halftone dots, slightly yellowed paper, optimistic dramatic composition" }
].map(Object.freeze));
export const SPLASH_STYLE_DEFAULT = SPLASH_STYLES[0].id;
export const splashStyle = (id) => SPLASH_STYLES.find((s) => s.id === id) ?? null;
export const styleNameKey = (id) => `AIIMG.Splash.Style.${id}`;
/** The setting's choices: {id: lang key}. */
export const styleChoices = () => Object.fromEntries(SPLASH_STYLES.map((s) => [s.id, styleNameKey(s.id)]));

/** The image type's prompt template. */
export const SPLASH_PROMPT = "A full-screen splash picture that introduces a place in a superhero comic-book game, shown to the players as they arrive there: {description}. One single wide establishing shot of the place with a strong composition and depth, seen from a human or low dramatic viewpoint. No text, no lettering, no logo, no speech balloons, no panel borders, no grid, no user interface, no watermark.";

const norm = (t) => String(t ?? "").replace(/\s+/g, " ").trim();
/** The {description} of a run: the GM's words (none: the scene's name), then the art style. */
export function splashDescription(words, styleId, sceneName = "") {
  const d = norm(words).replace(/[.\s]+$/, "") || `the place called "${norm(sceneName)}"`;
  const style = splashStyle(styleId);
  return style ? `${d}. Art style: ${style.text}` : d;
}
/** The template of a run, when it differs from the type's: the map goes along as the model's guide. */
export const splashTemplate = (template, reference) => (reference ? `${String(template ?? "").trim()} ${MAP_REFERENCE_SENTENCE}` : null);

/* ---------- the scene's record ---------- */

export function splashRecord(scene) {
  const rec = scene?.flags?.[MODULE_ID]?.[SPLASH_FLAG];
  const items = (Array.isArray(rec?.items) ? rec.items : []).filter((i) => i?.id && i?.path);
  return { items, ...(typeof rec?.current === "string" ? { current: rec.current } : {}) };
}
export const currentSplash = (record) => record.items.find((i) => i.id === record.current) ?? null;
/** The record with `item` added, or null when it is there already. The first picture of a scene is the one that plays. */
export function withSplash(record, item) {
  if (record.items.some((i) => i.id === item.id || i.path === item.path)) return null;
  return { items: [...record.items, item], current: record.current ?? item.id };
}
/** A click on a picture: it plays from now on; a click on the one that plays turns the splash off. */
export const toggledSplash = (record, id) => ({ items: record.items, current: record.current === id ? "" : id });
/** Taken off the list. The one that played: nothing plays (another is never picked by itself). */
export const withoutSplash = (record, id) => ({ items: record.items.filter((i) => i.id !== id), current: record.current === id ? "" : record.current ?? "" });

/* ---------- on entry ---------- */

/** How the reveal plays until the GM changes it on the picture: the paint from second 0, the pencil drawing over it just as long (6 s), and the scene's name as the caption. */
export const SPLASH_REVEAL = Object.freeze({ effectId: "spread", intro: { enabled: true, seconds: 6, colorAt: 0 },
  title: { enabled: true, fromScene: true, subtitle: "" }, holdSec: 1.5, fadeSec: 0.5 });
/** Paper for a picture without a sketch (the sketch could not be made): a white pixel. */
export const BLANK_SKETCH = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==";

/** A picture's own reveal settings (the editor's), else the module's default. */
export const splashConfig = (item) => item?.config ?? SPLASH_REVEAL;
/** The record with `id`'s reveal settings replaced, or null when the picture is not on the list any more. */
export function withSplashConfig(record, id, config) {
  if (!record.items.some((i) => i.id === id)) return null;
  return { ...record, items: record.items.map((i) => (i.id === id ? { ...i, config } : i)) };
}

/** What Sketch Reveal plays for `item`, a picture of `scene`'s list, or null. */
export function itemReveal(scene, item) {
  if (!item) return null;
  const own = splashConfig(item);
  const config = item.sketch ? own : { ...own, intro: { ...own.intro, enabled: false } };
  return { sketchUrl: item.sketch || BLANK_SKETCH, paintedUrl: item.path, config, name: scene.name ?? "", trigger: "activate" };
}
/** What Sketch Reveal plays on entry into `scene`, or null. */
export const entryReveal = (scene) => itemReveal(scene, currentSplash(splashRecord(scene)));

/**
 * Will the splash show on entry into `scene`? "no-module" (Sketch Reveal is not active), "old" (it has no hook to take the
 * picture), "own" (the scene has the GM's own Sketch Reveal setting, which plays instead), "ok".
 */
export function entryState(scene, mod) {
  if (!mod?.active) return "no-module";
  if (mod.api && !mod.api.sceneHook) return "old";
  return scene?.flags?.["sketch-reveal"]?.enabled ? "own" : "ok";
}

/* ---------- the sketch ---------- */

/** Mean of a (2r+1)-wide window along one axis (edges repeat). */
function boxBlur(src, dst, w, h, r, vertical) {
  const lines = vertical ? w : h, len = vertical ? h : w, step = vertical ? w : 1, size = 2 * r + 1;
  for (let l = 0; l < lines; l++) {
    const base = vertical ? l : l * w;
    const at = (i) => src[base + (i < 0 ? 0 : i >= len ? len - 1 : i) * step];
    let sum = 0;
    for (let i = -r; i <= r; i++) sum += at(i);
    for (let i = 0; i < len; i++) {
      dst[base + i * step] = sum / size;
      sum += at(i + r + 1) - at(i - r);
    }
  }
}

/**
 * A pencil drawing of an RGBA picture, made here (no model, no cost): each pixel's lightness against its surroundings'
 * ("colour dodge"), so flat areas become paper and edges lines. -> RGBA of the same size, grey, opaque.
 */
export function pencilSketch(rgba, w, h) {
  const n = w * h, grey = new Float32Array(n), tmp = new Float32Array(n), soft = new Float32Array(n);
  for (let i = 0; i < n; i++) grey[i] = 0.299 * rgba[4 * i] + 0.587 * rgba[4 * i + 1] + 0.114 * rgba[4 * i + 2];
  const r = Math.max(2, Math.round(Math.max(w, h) / 250));
  boxBlur(grey, tmp, w, h, r, false);
  boxBlur(tmp, soft, w, h, r, true);
  const out = new Uint8ClampedArray(4 * n);
  for (let i = 0; i < n; i++) {
    const v = 255 * Math.min(1, (grey[i] + 4) / (soft[i] + 4)) ** 3;
    out[4 * i] = out[4 * i + 1] = out[4 * i + 2] = v;
    out[4 * i + 3] = 255;
  }
  return out;
}
