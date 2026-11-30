// 2026-11-30 character pipeline, phase 3 (dev/ux-character-flow.md §5): generation on a flat key colour + a chroma cut
// right after it, ToonOut as the automatic free fallback; or (OpenAI models that take it) the model's own transparent
// background. Pure parts only (no Foundry globals), node-tested in dev/test-keycut.mjs:
//  - the generation modes of a type (tab "Potok": genBg) and what one run's generation gets (genPrep),
//  - the key colour of a run (D37-like, picked by itself: the type's choice, else the first key the description does
//    not name and the actor's earlier runs did not find on the figure),
//  - the prompt addition (the Talking Heads anchor recipe's background clause + its key footer, with the D9 lighting),
//  - the chroma cut (vendored Talking Heads chroma.mjs) with quality checks, and the native-alpha cut,
//  - the cutout step's method chain (chroma / alpha first, ToonOut as the fallback; never a paid method by itself).
// Runner side: pipeline-run.mjs (step "cutout"); the prompt goes in through generate-flow buildPrompt (cfg.keyBg).
import { chromaCutout, alphaCutout } from "./chroma.mjs";

/** Generation modes of a type: "key" = paint on a flat key colour + chroma (D11 default), "transparent" = the model's
 * own transparent background (OpenAI models with `transparent: true` only), "none" = an ordinary picture (cut with the
 * Wycinanie tab's method). */
export const GEN_BG = Object.freeze(["key", "transparent", "none"]);
export const DEFAULT_GEN_BG = "key";
export const KEY_IDS = Object.freeze(["cyan", "magenta", "green"]);
/** The type's key colour choice: "auto" (picked per run) or one fixed key. */
export const KEY_CHOICES = Object.freeze(["auto", ...KEY_IDS]);

/** The three keys of Talking Heads (expr/catalog.mjs KEY_COLORS, ported verbatim: hex, rgb, name, where the model shifts a key-coloured element). */
export const KEY_COLORS = Object.freeze({
  cyan: Object.freeze({ hex: "#00FFFF", rgb: Object.freeze([0, 255, 255]), name: "cyan", shift: "toward deep blue (more violet, darker) or toward pure green (more yellow)" }),
  magenta: Object.freeze({ hex: "#FF00FF", rgb: Object.freeze([255, 0, 255]), name: "magenta", shift: "toward violet-purple (more blue, less red) or toward warm rose-red (more red, less blue)" }),
  green: Object.freeze({ hex: "#00FF00", rgb: Object.freeze([0, 255, 0]), name: "green", shift: "toward cyan (more blue) or olive (more yellow)" })
});
export const keyColor = (id) => KEY_COLORS[id] ?? KEY_COLORS.cyan;
export const cleanKeyId = (id) => (KEY_COLORS[id] ? id : "cyan");

/** The key-colour guard (Talking Heads keyFooter, verbatim): always the LAST part of the prompt. */
export function keyFooter(id) {
  const k = keyColor(id);
  return "\n--- TECHNICAL CONSTRAINT ---\n" +
    "This image will be processed by a chroma-key pipeline that REMOVES every pixel " +
    `close to ${k.hex}. The character must not contain that color or anything close to ` +
    `it — no ${k.name} clothing, eyes, jewelry, highlights or reflections; shift any ${k.name} ` +
    `element ${k.shift}. Pure ${k.name} is RESERVED ` +
    `for the background only. No ${k.name} light spill on the character, hair or outfit.`;
}

/** Lighting of the figure when the type gives no description of its background (the Talking Heads anchor's own). */
export const DEFAULT_LIGHT = "clean even lighting with a soft key from the left";
export const LIGHT_MAX = 300;
const cleanLight = (s) => String(s ?? "").replace(/\s+/g, " ").trim().replace(/\.+$/, "").slice(0, LIGHT_MAX);

/**
 * The addition that makes the model paint the figure on a flat key colour (the Talking Heads anchor's background clause
 * for a new picture instead of a repaint), with the lighting of D9: `light` = the type's description of the background
 * the figure will be composed on (tab "Tło"), so the figure is lit as if it stood there.
 */
export function keyPrompt(id, { light = "" } = {}) {
  const k = keyColor(id), l = cleanLight(light);
  return "\n--- BACKGROUND ---\n" +
    `BACKGROUND: a single completely uniform flat pure ${k.name} (${k.hex}) filling the ` +
    "entire background behind the character edge-to-edge, no gradients, no texture, " +
    "no shading, no vignettes, no floor, no horizon, no cast shadow on the background. " +
    `Keep the head and hair inside the frame with some ${k.name} around them. ` +
    (l
      ? `LIGHTING on the character: as if standing in this scene: ${l}. The character will be placed into that scene later: light the character for it, but do NOT paint the scene.`
      : `LIGHTING on the character: ${DEFAULT_LIGHT}.`) +
    keyFooter(id);
}

/** The prompt with the key addition (nothing added to an empty prompt or for an unknown key). */
export function withKeyPrompt(prompt, id, opts = {}) {
  const p = String(prompt ?? "");
  if (!p.trim() || !KEY_COLORS[id]) return p;
  return p.replace(/\s+$/, "") + keyPrompt(id, opts);
}

/** Colour words (English prompt words + Polish) that put a key colour on the figure. */
const WORDS = Object.freeze({
  cyan: /(?<!\p{L})(cyan|teal|turquoise|aqua|aquamarine|cerulean|sky[- ]?blue|cyjan\p{L}*|turkus\p{L}*|morsk\p{L}*|błękit\p{L}*)(?!\p{L})/iu,
  magenta: /(?<!\p{L})(magenta|fuchsia|pink|purple|violet|lilac|róż\p{L}*|fiolet\p{L}*|purpur\p{L}*|amarant\p{L}*|liliow\p{L}*)(?!\p{L})/iu,
  green: /(?<!\p{L})(green|lime|emerald|chartreuse|jade|zielon\p{L}*|zieleń|szmaragd\p{L}*|limonk\p{L}*|seledyn\p{L}*)(?!\p{L})/iu
});

/** Which keys does a text name (as colours of the figure)? */
export const keysNamedIn = (text) => KEY_IDS.filter((id) => WORDS[id].test(String(text ?? "")));

/**
 * The key colour of one run. A fixed type choice wins; "auto" takes the first key (cyan, magenta, green: the Talking
 * Heads order) that the description does not name and that an earlier run of this actor did not find on the figure
 * (`avoid`); when every key is named, the first one not avoided; at worst cyan.
 */
export function pickKeyColour({ choice = "auto", text = "", avoid = [] } = {}) {
  if (KEY_IDS.includes(choice)) return choice;
  const av = new Set((Array.isArray(avoid) ? avoid : []).filter((k) => KEY_IDS.includes(k)));
  const named = new Set(keysNamedIn(text));
  return KEY_IDS.find((k) => !av.has(k) && !named.has(k)) ?? KEY_IDS.find((k) => !av.has(k)) ?? "cyan";
}

/**
 * What one run's generation gets. `applies` = the pipeline runs for this target (GM, actor portrait type); `cutoutOn` =
 * this run's cutout switch; `fast` = "Teraz" (a batch result may be applied without a preview and without the pipeline,
 * so it is never painted on a key colour: D42); `canTransparent` = the run's model takes a transparent background.
 * @returns {{prep: "key"|"alpha"|"", key?: string, why: string}}  why: "" or why the type's mode was not used as is
 */
export function genPrep({ mode = DEFAULT_GEN_BG, applies = false, cutoutOn = false, fast = true, canTransparent = false, keyChoice = "auto", text = "", avoid = [] } = {}) {
  const m = GEN_BG.includes(mode) ? mode : DEFAULT_GEN_BG;
  if (!applies) return { prep: "", why: "notPipeline" };
  if (!cutoutOn) return { prep: "", why: "noCutout" };
  if (m === "none") return { prep: "", why: "off" };
  if (!fast) return { prep: "", why: "batch" };
  if (m === "transparent" && canTransparent) return { prep: "alpha", why: "" };
  return { prep: "key", key: pickKeyColour({ choice: keyChoice, text, avoid }), why: m === "transparent" ? "noTransparent" : "" };
}

/**
 * The cutout step's methods in order. A picture painted on a key colour: chroma, then ToonOut; with the model's own
 * transparency: its alpha, then ToonOut; an ordinary picture: the Wycinanie tab's method. The fallback is always ToonOut
 * (free); a paid method only on the GM's click (the existing offer after a GPU failure).
 */
export function cutoutChain(prep, typeMethod = "toonout") {
  if (prep === "key") return ["chroma", "toonout"];
  if (prep === "alpha") return ["alpha", "toonout"];
  return [typeMethod === "openai" ? "openai" : "toonout"];
}

// ------------------------------------------------------------------ quality of a chroma cut

/**
 * Thresholds of the cut's checks (shares of the figure's opaque area unless said otherwise):
 *  EDGE_R        px from a transparent pixel that are the outline's own soft edge (anti-aliasing, hair)
 *  SPILL_R       px of the ring along the outline checked for key spill: translucent pixels deeper than EDGE_R, or
 *                opaque ones still tinted with the key (spill deeper than chroma's 2 px despill band)
 *  SPILL_KN      key tint of a pixel (projection on the key axis, 0 = none, 1 = the key itself) that counts as spill
 *  SPILL_MAX     share of that ring spilled ("spill")
 *  INNER_MAX     translucent pixels deeper inside the figure than SPILL_R (a key-coloured part of the figure was
 *                keyed out partly: "keyOnFigure")
 *  SHADE_Y       a source pixel of the key's hue but at most this share of the key's brightness is a SHADED key-coloured
 *                object (the background is flat): cut away farther than SPILL_R from the opaque figure, it is part of the
 *                figure ("keyOnFigure", share SHADE_MAX; catches a key-coloured garment cut out whole where it touches
 *                the picture's edge)
 *  EDGE_BAND     the left / right edges' upper share + the top row checked for junk left from an uneven background
 *  JUNK_MAX      share of those edge pixels still opaque ("unevenBg")
 *  SOFT_MAX      share of translucent pixels in the whole picture against the figure (a glow / haze: "soft")
 *  CLEAR_MIN/MAX share of transparent pixels of the picture (nothing removed / nothing left)
 */
export const KEYCUT_QA = Object.freeze({
  EDGE_R: 2, SPILL_R: 8, SPILL_KN: 0.2, SPILL_MAX: 0.15, INNER_MAX: 0.004, SHADE_Y: 0.72, SHADE_MAX: 0.004, EDGE_BAND: 0.6, JUNK_MAX: 0.1, SOFT_MAX: 0.25,
  CLEAR_MIN: 0.02, CLEAR_MAX: 0.97
});
/** Order in which a failed check is reported (the first that fails is the reason). */
export const QA_REASONS = Object.freeze(["noTransparency", "empty", "unevenBg", "keyOnFigure", "spill", "soft"]);

/** City-block distance (px, capped at `cap`) of every pixel to the nearest pixel of `seed` (two-pass chamfer). */
function distanceTo(seed, w, h, cap) {
  const N = w * h, d = new Uint8Array(N);
  const big = Math.min(255, cap + 1);
  for (let i = 0; i < N; i++) d[i] = seed[i] ? 0 : big;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    if (!d[i]) continue;
    let v = d[i];
    if (x > 0 && d[i - 1] + 1 < v) v = d[i - 1] + 1;
    if (y > 0 && d[i - w] + 1 < v) v = d[i - w] + 1;
    d[i] = v;
  }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) {
    const i = y * w + x;
    if (!d[i]) continue;
    let v = d[i];
    if (x < w - 1 && d[i + 1] + 1 < v) v = d[i + 1] + 1;
    if (y < h - 1 && d[i + w] + 1 < v) v = d[i + w] + 1;
    d[i] = v;
  }
  return d;
}

/**
 * Is a chroma cut good enough to use without ToonOut? `out` = the cut's straight-alpha RGBA, `key` = the key it found
 * ([r, g, b]), `src` (optional) = the picture it was cut from (`channels` per pixel) for the shaded-key check.
 * @returns {{ok:boolean, reason:string, m:{clear, inner, shaded, spill, junk, soft}}}  reason "" when ok
 */
export function chromaQuality(out, w, h, { key = [0, 255, 255], src = null, channels = 4 } = {}) {
  const Q = KEYCUT_QA, N = w * h;
  const clearPx = new Uint8Array(N);
  let clear = 0, fig = 0, soft = 0;
  for (let i = 0; i < N; i++) {
    const a = out[i * 4 + 3];
    if (a < 10) { clearPx[i] = 1; clear++; }
    if (a >= 128) fig++;
    if (a > 12 && a < 242) soft++;
  }
  const m = { clear: clear / N, inner: 0, shaded: 0, spill: 0, junk: 0, soft: soft / Math.max(1, fig) };
  const round = (o) => { for (const k of Object.keys(o)) o[k] = Math.round(o[k] * 1e4) / 1e4; return o; };
  const fail = (reason) => ({ ok: false, reason, m: round(m) });
  if (m.clear < Q.CLEAR_MIN) return fail("noTransparency");
  if (m.clear > Q.CLEAR_MAX || !fig) return fail("empty");
  // junk left by an uneven background on the left / right edges (upper part) and the top row
  let edgeN = 0, edgeOpaque = 0;
  const yMax = Math.max(1, Math.round(h * Q.EDGE_BAND));
  for (let y = 0; y < yMax; y++) for (const x of [0, w - 1]) { edgeN++; if (out[(y * w + x) * 4 + 3] >= 128) edgeOpaque++; }
  for (let x = 1; x < w - 1; x++) { edgeN++; if (out[x * 4 + 3] >= 128) edgeOpaque++; }
  m.junk = edgeOpaque / Math.max(1, edgeN);
  // translucency deep inside the figure and key spill in the opaque ring along the outline
  const d = distanceTo(clearPx, w, h, Q.SPILL_R);
  let dOp = null;
  if (src) { const op = new Uint8Array(N); for (let i = 0; i < N; i++) op[i] = out[i * 4 + 3] >= 230 ? 1 : 0; dOp = distanceTo(op, w, h, Q.SPILL_R); }
  const km = (key[0] + key[1] + key[2]) / 3;
  const ax = [key[0] - km, key[1] - km, key[2] - km];
  const kk = ax[0] * ax[0] + ax[1] * ax[1] + ax[2] * ax[2] || 1;
  let inner = 0, ring = 0, tinted = 0, shaded = 0;
  const ks = key[0] + key[1] + key[2] || 1, kcr = key[0] / ks, kcg = key[1] / ks;
  const keyY = 0.299 * key[0] + 0.587 * key[1] + 0.114 * key[2];
  for (let i = 0; i < N; i++) {
    const a = out[i * 4 + 3];
    if (dOp && a < 230 && dOp[i] > Q.SPILL_R) {
      const o = i * channels, r = src[o], g = src[o + 1], b = src[o + 2], S = r + g + b, Y = 0.299 * r + 0.587 * g + 0.114 * b;
      if (S > 0 && Y > 24 && Y < keyY * Q.SHADE_Y && Math.hypot(r / S - kcr, g / S - kcg) < 0.12) {
        const M = S / 3, kn = ((r - M) * ax[0] + (g - M) * ax[1] + (b - M) * ax[2]) / kk;
        if (kn > 0.25) shaded++;
      }
    }
    if (a <= 12) continue;
    const translucent = a < 230;
    if (d[i] > Q.SPILL_R) { if (translucent) inner++; continue; }
    if (d[i] <= Q.EDGE_R) continue;
    ring++;
    if (translucent) { tinted++; continue; }
    const r = out[i * 4], g = out[i * 4 + 1], b = out[i * 4 + 2], M = (r + g + b) / 3;
    const kn = ((r - M) * ax[0] + (g - M) * ax[1] + (b - M) * ax[2]) / kk;
    if (kn > Q.SPILL_KN) tinted++;
  }
  m.inner = inner / fig;
  m.shaded = shaded / fig;
  m.spill = tinted / Math.max(1, ring);
  if (m.junk > Q.JUNK_MAX) return fail("unevenBg");
  if (m.inner > Q.INNER_MAX || m.shaded > Q.SHADE_MAX) return fail("keyOnFigure");
  if (m.spill > Q.SPILL_MAX) return fail("spill");
  if (m.soft > Q.SOFT_MAX) return fail("soft");
  return { ok: true, reason: "", m: round(m) };
}

/**
 * The chroma cut of a picture painted on key `key` (id). The asked key is tried first; when its band is not that key,
 * the other two (the model may have used another one). A found key whose cut fails a check is the answer (the other
 * keys are not the background then).
 * @returns {{ok:boolean, reason:string, key:string|null, rgba?:Uint8ClampedArray, stats?:object, m?:object}}
 *   reason "noKey" (no key background at all) or a QA reason; rgba only when a key background was found
 */
export function keyCutout(src, w, h, { key = "cyan", channels = 4, tryOthers = true } = {}) {
  const first = cleanKeyId(key);
  const order = tryOthers ? [first, ...KEY_IDS.filter((k) => k !== first)] : [first];
  for (const id of order) {
    const r = chromaCutout(src, w, h, { key: [...KEY_COLORS[id].rgb], channels });
    if (!r) continue;
    const q = chromaQuality(r.rgba, w, h, { key: r.stats.key, src, channels });
    return { ok: q.ok, reason: q.reason, key: id, rgba: r.rgba, stats: r.stats, m: q.m };
  }
  return { ok: false, reason: "noKey", key: null };
}

/**
 * The cut of a picture that came back with its own transparency (Talking Heads alphaCutout: alpha normalised, colour
 * bled into the transparent area). @returns {{ok, reason, rgba?, m?}}  reason "noAlpha" when the picture has none
 */
export function alphaCut(src, w, h) {
  const r = alphaCutout(src, w, h, { channels: 4 });
  if (!r) return { ok: false, reason: "noAlpha" };
  const clear = r.stats.transparent;
  if (clear > KEYCUT_QA.CLEAR_MAX) return { ok: false, reason: "empty", m: { clear } };
  return { ok: true, reason: "", rgba: r.rgba, m: { clear } };
}

/**
 * The run-level answer of the cutout step's first method (pure): use it, or fall back to ToonOut with the reason.
 * `res` = keyCutout / alphaCut result. @returns {{use:boolean, fallback:boolean, reason:string, avoidKey:string|null}}
 * avoidKey = a key found ON the figure: the actor's next generations pick another one.
 */
export function judgeFirstCut(res) {
  if (res?.ok) return { use: true, fallback: false, reason: "", avoidKey: null };
  return { use: false, fallback: true, reason: res?.reason || "noKey", avoidKey: res?.reason === "keyOnFigure" ? res.key ?? null : null };
}

/** Add a key to the actor's avoid list (newest first, each once, at most two: one key always stays). */
export function avoidList(prev, key) {
  const list = (Array.isArray(prev) ? prev : []).filter((k) => KEY_IDS.includes(k));
  if (!KEY_IDS.includes(key)) return list.slice(0, 2);
  return [key, ...list.filter((k) => k !== key)].slice(0, 2);
}
