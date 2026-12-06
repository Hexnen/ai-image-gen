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

/** Generation modes of a type: "key" = paint on a flat key colour + chroma (D11 default; owner decision 2026-11-30: the
 * default for every type, new and migrated), "none" = an ordinary picture (cut with the Wycinanie tab's method),
 * "transparent" = the model's own transparent background (OpenAI models with `transparent: true` only; LESS RELIABLE:
 * D12 2026-11-30 got 0 of 10 usable, the models painted a scene; listed last in the tab). */
export const GEN_BG = Object.freeze(["key", "none", "transparent"]);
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

/**
 * The addition for the model-transparency road (D12 fix, 2026-11-30): the world style made GPT Image 2.5 / 2.6 paint a
 * full scenic background (alpha ~190–250 everywhere) although `background: "transparent"` was sent. Like keyPrompt, it
 * asks for an isolated figure with nothing behind it; the style still says how the figure is painted.
 */
export function alphaPrompt({ light = "" } = {}) {
  const l = cleanLight(light);
  return "\n--- BACKGROUND ---\n" +
    "BACKGROUND: fully transparent (alpha channel). An isolated character cut-out with NOTHING behind it: no scenery, " +
    "no city, no buildings, no sky, no landscape, no room, no floor, no horizon, no backdrop, no frame, no painted, " +
    "textured or coloured background, no cast shadow, no haze or atmosphere behind the character. " +
    "Every pixel that is not part of the character is completely transparent. " +
    "Keep the head and hair inside the frame with empty transparent space around them. " +
    "The art style above describes how the character is painted, NOT a setting to depict. " +
    (l
      ? `LIGHTING on the character: as if standing in this scene: ${l}. The character will be placed into that scene later: light the character for it, but do NOT paint the scene.`
      : `LIGHTING on the character: ${DEFAULT_LIGHT}.`);
}

/** The prompt with the transparent-background addition (nothing added to an empty prompt). */
export function withAlphaPrompt(prompt, opts = {}) {
  const p = String(prompt ?? "");
  if (!p.trim()) return p;
  return p.replace(/\s+$/, "") + alphaPrompt(opts);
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
  return [typeMethod === "openai" || typeMethod === "runware" ? typeMethod : "toonout"];
}

// ------------------------------------------------------------------ quality of a chroma cut

/**
 * Thresholds of the cut's checks (shares of the figure's visible area, alpha >= 128, unless said otherwise). Recalibrated
 * on the 15 D12 pictures (2026-11-30, dev/keycut-d12-rerun.mjs; dev/ux-character-flow.md §12.7):
 *  EDGE_R        px from a transparent pixel that are the outline's own soft edge (anti-aliasing, hair)
 *  SPILL_R       px from the transparent area beyond which a translucent pixel is "inside" the figure (INNER_MAX)
 *  TINT_KN       key tint of a pixel: its projection on the key axis (0 = none, 1 = the key itself) ...
 *  TINT_COS      ... and its hue: cosine between its chroma and the key's (1 = exactly the key's hue). Both = "tinted";
 *                the hue test keeps a navy / violet costume (cos ~0.6 on cyan) out
 *  TINT_A        alpha from which a pixel is visible enough to count as tinted
 *  SPILL_ZONE    px from the transparent area where tinted pixels are key spill (pockets between fingers, slivers
 *                at the hairline, background seen through hair); deeper tint is left alone (the keyOnFigure checks)
 *  SPILL_MAX     share of the figure in spill patches AFTER the local repair ("spill"). D12 bare cuts: visible
 *                spill 0.00031 (p1, hair gaps) / 0.00038 (p2) / 0.00153 (p5), clean 0.00004 / 0.00007 (p3, p4); the
 *                old ring measure (0.04–0.055 spilled vs 0.0015–0.075 clean) could not tell long hair from spill
 *  TINT_LO, GROW, GROW_COS  the pale rim of a repaired patch (tint >= TINT_LO, hue cosine >= GROW_COS) is repaired
 *                with it, at most GROW px out (D12 p2: the cheek sliver's mint-grey rim)
 *  POCKET_KN     peak key tint from which a tinted patch deeper than SPILL_ZONE is a key-coloured pocket enclosed by
 *                the figure (background between fingers, D12 p5) and counts / is repaired like spill
 *  REPAIR_COMP   largest tinted patch (share of the figure) the repair takes on; bigger = not local -> ToonOut
 *  REPAIR_MAX    all tinted patches near the edge together the repair takes on; more = not local -> ToonOut
 *  INNER_MAX     translucent pixels deeper inside the figure than SPILL_R (a key-coloured part of the figure was
 *                keyed out partly: "keyOnFigure")
 *  SHADE_Y       a source pixel of the key's hue but at most this share of the key's brightness is a SHADED key-coloured
 *                object (the background is flat): cut away farther than SPILL_R from the opaque figure, it is part of the
 *                figure ("keyOnFigure", share SHADE_MAX; catches a key-coloured garment cut out whole where it touches
 *                the picture's edge)
 *  EDGE_BAND     the left / right edges' upper share + the top row checked for junk left from an uneven background
 *  JUNK_MAX      share of those edge pixels still opaque ("unevenBg"; also alphaCut's painted-background edge test)
 *  SOFT_MAX      share of translucent pixels against the figure (a glow / haze: "soft"). D12 cuts: 0.002–0.016
 *  CLEAR_MIN/MAX share of transparent pixels of the picture (nothing removed / nothing left)
 *  ALPHA_SOFT_MAX share of the whole picture that is translucent in a model-transparency picture: more = a painted,
 *                half-transparent background, not a cut-out ("paintedBg"; D12: 0.52–0.998 on all 10)
 */
export const KEYCUT_QA = Object.freeze({
  EDGE_R: 2, SPILL_R: 8, TINT_KN: 0.12, TINT_COS: 0.85, TINT_A: 64, SPILL_ZONE: 24, SPILL_MAX: 0.0003,
  TINT_LO: 0.03, GROW: 4, GROW_COS: 0.7, POCKET_KN: 0.2, REPAIR_COMP: 0.001, REPAIR_MAX: 0.005,
  INNER_MAX: 0.004, SHADE_Y: 0.72, SHADE_MAX: 0.004, EDGE_BAND: 0.6, JUNK_MAX: 0.1, SOFT_MAX: 0.05,
  CLEAR_MIN: 0.02, CLEAR_MAX: 0.97, ALPHA_SOFT_MAX: 0.1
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

/** The key's chroma axis (colour minus its mean), its squared length and length. */
function keyAxisOf(key) {
  const km = (key[0] + key[1] + key[2]) / 3;
  const ax = [key[0] - km, key[1] - km, key[2] - km];
  const kk = ax[0] * ax[0] + ax[1] * ax[1] + ax[2] * ax[2] || 1;
  return { ax, kk, mag: Math.sqrt(kk) };
}

/** Key tint of a colour (projection on the key axis, 1 = the key) when its hue is the key's (TINT_COS), else 0. */
function tintOf(r, g, b, A, cosMin = KEYCUT_QA.TINT_COS) {
  const M = (r + g + b) / 3, vr = r - M, vg = g - M, vb = b - M;
  const dot = vr * A.ax[0] + vg * A.ax[1] + vb * A.ax[2];
  if (dot <= 0) return 0;
  const len = Math.sqrt(vr * vr + vg * vg + vb * vb);
  return len && dot / (len * A.mag) >= cosMin ? dot / A.kk : 0;
}

/**
 * Tinted visible pixels of a cut as patches (8-connected): each patch's pixels, mean tint and whether it is spill (it
 * reaches within SPILL_ZONE px of the transparent area, or it is a pocket deeper in whose peak tint is POCKET_KN).
 */
function tintPatches(rgba, w, h, key) {
  const Q = KEYCUT_QA, N = w * h, A = keyAxisOf(key);
  const clear = new Uint8Array(N), T = new Float32Array(N);
  let fig = 0;
  for (let i = 0; i < N; i++) {
    const o = i * 4, a = rgba[o + 3];
    if (a < 10) clear[i] = 1;
    if (a >= 128) fig++;
    if (a >= Q.TINT_A) { const t = tintOf(rgba[o], rgba[o + 1], rgba[o + 2], A); if (t >= Q.TINT_KN) T[i] = t; }
  }
  const d = distanceTo(clear, w, h, Q.SPILL_ZONE);
  const lab = new Uint8Array(N), stack = [], patches = [];
  for (let s = 0; s < N; s++) {
    if (!T[s] || lab[s]) continue;
    const px = [];
    let near = false, sum = 0, peak = 0;
    lab[s] = 1; stack.push(s);
    while (stack.length) {
      const i = stack.pop(), x = i % w, y = (i - x) / w;
      px.push(i); sum += T[i]; if (T[i] > peak) peak = T[i];
      if (d[i] <= Q.SPILL_ZONE) near = true;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if ((!dx && !dy) || xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        if (T[j] && !lab[j]) { lab[j] = 1; stack.push(j); }
      }
    }
    const tint = sum / px.length;
    patches.push({ px, near, tint, peak, spill: near || peak >= Q.POCKET_KN });
  }
  return { patches, fig, A };
}

/** Share of the figure in key-tinted spill patches (the "spill" check; see tintPatches). */
export function spillShare(rgba, w, h, key = [0, 255, 255]) {
  const { patches, fig } = tintPatches(rgba, w, h, key);
  return patches.reduce((a, p) => a + (p.spill ? p.px.length : 0), 0) / Math.max(1, fig);
}

/**
 * Local repair of key spill (D12 fix, 2026-11-30) instead of throwing the whole picture to ToonOut: the tinted patches
 * (8-connected) that reach within SPILL_ZONE px of the transparent area (a sliver at the hairline, background seen
 * through hair, the key tint around a glow's specks) and the strongly tinted pockets enclosed by the figure (background
 * between fingers: POCKET_KN) are unmixed from the key.
 * A tinted pixel is read as a foreground colour F over the key with alpha a: its key tint kn = 1 - a, so a = 1 - kn and
 * F = (c - kn·K) / a, which has no key tint left (a pale-key pocket in a glow becomes a soft, half-transparent light).
 * Only when every patch is small (REPAIR_COMP) and all of them together are (REPAIR_MAX); a patch too big is left as it
 * is (not local: the spill check fails and ToonOut cuts the picture).
 * @returns {{rgba:Uint8ClampedArray, fixed:number, patches:number, tooBig:boolean}}  fixed = pixels repaired
 */
export function repairSpill(src, w, h, key = [0, 255, 255]) {
  const Q = KEYCUT_QA;
  const rgba = new Uint8ClampedArray(src);
  const { patches, fig, A } = tintPatches(rgba, w, h, key);
  const near = patches.filter((p) => p.spill);
  const total = near.reduce((a, p) => a + p.px.length, 0);
  if (total > Q.REPAIR_MAX * fig) return { rgba, fixed: 0, patches: 0, tooBig: true };
  const capComp = Q.REPAIR_COMP * fig, N = w * h;
  const mark = new Uint8Array(N), front = [];
  let n = 0, tooBig = false;
  for (const p of near) {
    if (p.px.length > capComp) { tooBig = true; continue; }
    n++;
    for (const i of p.px) { mark[i] = 1; front.push(i); }
  }
  // the patches' pale rim (tint below TINT_KN but still the key's hue) goes with them, at most GROW px out
  let cur = front;
  for (let step = 0; step < Q.GROW && cur.length; step++) {
    const next = [];
    for (const i of cur) {
      const x = i % w, y = (i - x) / w;
      for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1]) {
        if (j < 0 || mark[j] || rgba[j * 4 + 3] < Q.TINT_A) continue;
        if (tintOf(rgba[j * 4], rgba[j * 4 + 1], rgba[j * 4 + 2], A, Q.GROW_COS) < Q.TINT_LO) continue;
        mark[j] = 1; next.push(j);
      }
    }
    cur = next;
  }
  let fixed = 0;
  for (let i = 0; i < N; i++) {
    if (!mark[i]) continue;
    const o = i * 4, r = rgba[o], g = rgba[o + 1], b = rgba[o + 2];
    const kn = Math.min(1, tintOf(r, g, b, A, Q.GROW_COS));
    const a = 1 - kn;
    fixed++;
    if (a <= 0.02) { rgba[o + 3] = 0; continue; }
    rgba[o] = Math.round((r - kn * key[0]) / a);
    rgba[o + 1] = Math.round((g - kn * key[1]) / a);
    rgba[o + 2] = Math.round((b - kn * key[2]) / a);
    rgba[o + 3] = Math.round(rgba[o + 3] * a);
  }
  return { rgba, fixed, patches: n, tooBig };
}

/**
 * Is a chroma cut good enough to use without ToonOut? `out` = the cut's straight-alpha RGBA (after repairSpill),
 * `before` (optional) = the same cut before the repair (the background and key-on-figure checks read it: the repair
 * makes pockets half-transparent on purpose), `key` = the key it found ([r, g, b]), `src` (optional) = the picture it
 * was cut from (`channels` per pixel) for the shaded-key check.
 * @returns {{ok:boolean, reason:string, m:{clear, inner, shaded, spill, junk, soft}}}  reason "" when ok
 */
export function chromaQuality(out, w, h, { key = [0, 255, 255], src = null, channels = 4, before = null } = {}) {
  const Q = KEYCUT_QA, N = w * h, base = before ?? out;
  const clearPx = new Uint8Array(N);
  let clear = 0, fig = 0, soft = 0;
  for (let i = 0; i < N; i++) {
    const a = base[i * 4 + 3];
    if (a < 10) { clearPx[i] = 1; clear++; }
    if (a >= 128) fig++;
    const ao = out[i * 4 + 3];
    if (ao > 12 && ao < 242) soft++;
  }
  const m = { clear: clear / N, inner: 0, shaded: 0, spill: 0, junk: 0, soft: soft / Math.max(1, fig) };
  const round = (o) => { for (const k of Object.keys(o)) o[k] = Math.round(o[k] * 1e5) / 1e5; return o; };
  const fail = (reason) => ({ ok: false, reason, m: round(m) });
  if (m.clear < Q.CLEAR_MIN) return fail("noTransparency");
  if (m.clear > Q.CLEAR_MAX || !fig) return fail("empty");
  // junk left by an uneven background on the left / right edges (upper part) and the top row
  let edgeN = 0, edgeOpaque = 0;
  const yMax = Math.max(1, Math.round(h * Q.EDGE_BAND));
  for (let y = 0; y < yMax; y++) for (const x of [0, w - 1]) { edgeN++; if (base[(y * w + x) * 4 + 3] >= 128) edgeOpaque++; }
  for (let x = 1; x < w - 1; x++) { edgeN++; if (base[x * 4 + 3] >= 128) edgeOpaque++; }
  m.junk = edgeOpaque / Math.max(1, edgeN);
  // translucency deep inside the figure; a shaded key-coloured object cut away
  const d = distanceTo(clearPx, w, h, Q.SPILL_R);
  let dOp = null;
  if (src) { const op = new Uint8Array(N); for (let i = 0; i < N; i++) op[i] = base[i * 4 + 3] >= 230 ? 1 : 0; dOp = distanceTo(op, w, h, Q.SPILL_R); }
  const A = keyAxisOf(key);
  let inner = 0, shaded = 0;
  const ks = key[0] + key[1] + key[2] || 1, kcr = key[0] / ks, kcg = key[1] / ks;
  const keyY = 0.299 * key[0] + 0.587 * key[1] + 0.114 * key[2];
  for (let i = 0; i < N; i++) {
    const a = base[i * 4 + 3];
    if (dOp && a < 230 && dOp[i] > Q.SPILL_R) {
      const o = i * channels, r = src[o], g = src[o + 1], b = src[o + 2], S = r + g + b, Y = 0.299 * r + 0.587 * g + 0.114 * b;
      if (S > 0 && Y > 24 && Y < keyY * Q.SHADE_Y && Math.hypot(r / S - kcr, g / S - kcg) < 0.12) {
        const M = S / 3, kn = ((r - M) * A.ax[0] + (g - M) * A.ax[1] + (b - M) * A.ax[2]) / A.kk;
        if (kn > 0.25) shaded++;
      }
    }
    if (a > 12 && a < 230 && d[i] > Q.SPILL_R) inner++;
  }
  m.inner = inner / fig;
  m.shaded = shaded / fig;
  m.spill = spillShare(out, w, h, key);
  if (m.junk > Q.JUNK_MAX) return fail("unevenBg");
  if (m.inner > Q.INNER_MAX || m.shaded > Q.SHADE_MAX) return fail("keyOnFigure");
  if (m.spill > Q.SPILL_MAX) return fail("spill");
  if (m.soft > Q.SOFT_MAX) return fail("soft");
  return { ok: true, reason: "", m: round(m) };
}

/**
 * The chroma cut of a picture painted on key `key` (id), with the local spill repair (repairSpill; `repair: false` =
 * the bare chroma cut, for comparisons). The asked key is tried first; when its band is not that key, the other two
 * (the model may have used another one). A found key whose cut fails a check is the answer (the other keys are not the
 * background then).
 * @returns {{ok:boolean, reason:string, key:string|null, rgba?:Uint8ClampedArray, stats?:object, m?:object,
 *   repaired?:boolean, fixed?:number}}  reason "noKey" (no key background at all) or a QA reason; rgba only when a key
 *   background was found; repaired = the bare cut would have failed the spill check and the repair made it pass;
 *   fixed = pixels the repair changed; m.spill0 = spill before the repair, m.fixed = fixed as a share of the picture
 */
export function keyCutout(src, w, h, { key = "cyan", channels = 4, tryOthers = true, repair = true } = {}) {
  const first = cleanKeyId(key);
  const order = tryOthers ? [first, ...KEY_IDS.filter((k) => k !== first)] : [first];
  for (const id of order) {
    const r = chromaCutout(src, w, h, { key: [...KEY_COLORS[id].rgb], channels });
    if (!r) continue;
    const k = r.stats.key;
    const spill0 = spillShare(r.rgba, w, h, k);
    const rep = repair ? repairSpill(r.rgba, w, h, k) : { rgba: r.rgba, fixed: 0 };
    const q = chromaQuality(rep.rgba, w, h, { key: k, src, channels, before: r.rgba });
    const m = { ...q.m, spill0: Math.round(spill0 * 1e5) / 1e5, fixed: Math.round((rep.fixed / (w * h)) * 1e5) / 1e5 };
    const repaired = q.ok && rep.fixed > 0 && spill0 > KEYCUT_QA.SPILL_MAX;
    return { ok: q.ok, reason: q.reason, key: id, rgba: rep.rgba, stats: r.stats, m, repaired, fixed: rep.fixed };
  }
  return { ok: false, reason: "noKey", key: null };
}

/** Alpha shares of a picture: fully clear, translucent, opaque, and visible (alpha >= 128) on the left / right / top band. */
function alphaShares(src, w, h) {
  const N = w * h, B = 8;
  let clear = 0, soft = 0, opaque = 0, bandN = 0, bandVis = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = src[(y * w + x) * 4 + 3];
    if (a < 8) clear++; else if (a < 248) soft++; else opaque++;
    if (x < B || x >= w - B || y < B) { bandN++; if (a >= 128) bandVis++; }
  }
  const r = (v) => Math.round(v * 1e4) / 1e4;
  return { clear: r(clear / N), soft: r(soft / N), opaque: r(opaque / N), edge: r(bandVis / Math.max(1, bandN)) };
}

/**
 * The cut of a picture that came back with its own transparency (Talking Heads alphaCutout: alpha normalised, colour
 * bled into the transparent area). Rejects (D12 fix) a picture with no alpha at all ("noAlpha") and one whose alpha is
 * spread over a painted background ("paintedBg": more than ALPHA_SOFT_MAX of the picture translucent, or the painted
 * background still visible on more than JUNK_MAX of the left / right / top band, also when a patch of it is really
 * transparent). @returns {{ok, reason, rgba?, m?}}  m = {clear, soft, opaque, edge}
 */
export function alphaCut(src, w, h) {
  const Q = KEYCUT_QA;
  if (!src || src.length < w * h * 4) return { ok: false, reason: "noAlpha" };
  const m = alphaShares(src, w, h);
  if (m.opaque >= 0.999) return { ok: false, reason: "noAlpha", m };
  if (m.soft > Q.ALPHA_SOFT_MAX || m.edge > Q.JUNK_MAX) return { ok: false, reason: "paintedBg", m };
  const r = alphaCutout(src, w, h, { channels: 4 });
  if (!r) return { ok: false, reason: "noAlpha", m };
  if (r.stats.transparent > Q.CLEAR_MAX) return { ok: false, reason: "empty", m };
  return { ok: true, reason: "", rgba: r.rgba, m };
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
