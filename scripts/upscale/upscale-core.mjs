// Upscale (2026-11-29; od tej samej daty dla KAŻDEGO obrazu: mapa sceny, portret, token, przedmiot, makro, kafelek):
// czysta logika bez Foundry i bez DOM (testy: dev/test-upscale-core.mjs). Używana w oknie,
// w przepływie i w workerze (upscale-worker.mjs).
//
// Zasada: obraz (tło sceny, portret, token, kafelek…) dzielimy na kwadratowe kafle z zakładką, każdy kafel idzie do modelu jako obraz do
// edycji w rozmiarze, który model zwraca (R×R, wynik 1:1 z wejściem jak w AI Tile), model rysuje go ostrzej, a wyniki
// składamy z powrotem w jeden plik `scale`× większy. Szwy znikają, bo:
//  1) zakładka między sąsiadami jest mieszana płynnie (smoothstep, wagi sumują się do 1 w każdym pikselu),
//  2) niskie częstotliwości (kolor, jasność w skali ~1/32 kafla) każdego wyniku są dociągane do oryginału ("blokada
//     kolorów"), więc sąsiednie kafle nie różnią się odcieniem,
//  3) przesunięcie całego wyniku o kilka px (modele lubią przesunąć kadr) jest mierzone i cofane ("wyrównanie").
// Siatka sceny się nie zmienia: wymiary sceny / tokenu / kafelka zostają, zmienia się tylko plik (te same proporcje,
// więcej pikseli). Mały obraz = jeden kafel. Ustawienia każdego typu: zakładka „Upscale” w oknie typów (cfg.upscale).

import { STEPPE, STEPPE_EDGE, normalizeHff, passesFor, steppeTile, DEFAULT_HFF } from "./steppe-core.mjs";
// 2026-12-06: "runware" = a Runware upscale model (runware/runware-core.mjs): a paid engine of the same tile pipeline whose
// tiles go at their OWN resolution (UPSCALE_TILE source px, like Steppe's native tiles) and come back × the model's factor;
// the stitcher scales each result into its span (a factor above the wanted scale is shrunk, one below it is enlarged).
import { RUNWARE, UPSCALE_TILE } from "../runware/runware-core.mjs";
import { GEMINI_SIZES, GEMINI_EDGE } from "../providers/models.mjs";
import { TOP_DOWN_VIEW, MAP_SHADOWS } from "../sketch/view-words.mjs";
import { diffPaths, plain } from "../shared/sync/doc-write.mjs";

export const UPSCALE_TYPE_KEY = "moinens-ai-gen.upscale";
/** 2026-12-08 (owner: "nie mamy też rozróżnienia na top down i theater of the mind. powinno zmieniać prompty"): the
 *  "Theatre of the mind" image type: a scene drawn at eye level (an illustration of the place, not a tactical map). The same
 *  tabs as the Scene map type (Image = generation prompt, Upscale, Depth), so the GM edits its prompts the same way.
 *  Which type a scene uses: scene/scene-mode.mjs (the scene's flag `sceneMode`). */
export const TOTM_TYPE_KEY = "moinens-ai-gen.scene-totm";
/** 2026-12-06 (owner "1 podnieś", "map 3d" comparison): the Scene map type's own depth defaults: DA-V2 Large at 770 px
 *  (run in tiles, depth/tiles.mjs). Portraits / tokens keep the model's default (518). depth-settings.mjs schema v5. */
export const MAP_DEPTH_DEFAULTS = Object.freeze({ resolution: 770 });
/** Id obsługi wyników batcha (api.registerBatchApply). */
export const UPSCALE_APPLY_ID = "moinens-ai-gen.upscale";
/** Flaga sceny ze stanem zadania (wznawianie po błędzie / przeładowaniu, batch). */
export const UPSCALE_FLAG = "upscale";

/** Powiększenie do wyboru (domyślnie 2×). */
export const SCALES = Object.freeze([2, 3, 4]);
/** 2026-12-08 map variants (scripts/variant/): the same pipeline at 1× (the model redraws each tile changed, nothing enlarged).
 *  Not offered in the Upscale window; a 1× job skips the MIN_GAIN check. */
export const VARIANT_SCALE = 1;
/** Największy dłuższy bok wyniku do wyboru; 16383 = limit formatu WebP. Domyślnie 8192 (bezpieczne dla GPU z MAX_TEXTURE_SIZE 8192). */
export const OUT_EDGES = Object.freeze([4096, 6144, 8192, 12288, 16383]);
export const WEBP_MAX_EDGE = 16383;
/** Górny limit pikseli wyniku (płótno przeglądarki ~268 Mpx; tu z zapasem na pamięć workera). */
export const MAX_OUT_PIXELS = 160_000_000;
/** Poniżej takiego realnego powiększenia upscale nie ma sensu (mapa już jest blisko limitu). */
export const MIN_GAIN = 1.25;
/** Zakładka kafli: ułamek boku kafla (po obu stronach wspólnej krawędzi), najmniej OVERLAP_MIN px źródła. */
export const OVERLAP_FRAC = 0.125;
export const OVERLAP_MIN = 16;
/** Najmniejszy kafel (px źródła). */
export const MIN_TILE = 128;
/** Blokada kolorów: siatka komórek na kafel = bok kafla / LOCK_CELL px źródła (najmniej 4). */
export const LOCK_CELL = 32;
/** Blokada kolorów: największa poprawka jednego kanału (0..255). */
export const LOCK_MAX_DELTA = 96;
/** Wyrównanie: największe szukane przesunięcie = ułamek boku kafla (px źródła), najmniej 2. */
export const ALIGN_FRAC = 0.02;
/** Wyrównanie przyjęte tylko, gdy błąd spada co najmniej o tyle względem braku przesunięcia. */
export const ALIGN_GAIN = 0.97;
/** Obraz kontekstu (cały obraz z czerwoną ramką kafla), dłuższy bok. */
export const CONTEXT_EDGE = 768;
const GEMINI_PX = GEMINI_EDGE;
/** Bok kwadratu żądania OpenAI przy upscale (najtańszy na piksel w tabeli kosztów; 2.6 i 2.5 to umieją). */
export const OPENAI_EDGE = 2048;
/** Gemini bez wybranego rozmiaru w zakładce: 2K (4× pola 1K za ~1,5× ceny). */
export const GEMINI_DEFAULT_SIZE = "2K";
/** Kolor, na który spłaszczamy przezroczyste obrazy (tokeny, kafelki) przed wysłaniem; alfa wraca z oryginału. */
export const FLATTEN_COLOR = "#808080";

export const DEFAULT_UPSCALE_OPTS = Object.freeze({
  scale: 2,
  maxEdge: 4096,
  lock: true,      // blokada kolorów (niskie częstotliwości z oryginału)
  align: true,     // cofanie przesunięcia kadru przez model
  context: false,  // drugi obraz: cała mapa z ramką kafla (droższe wejście; OpenAI z 2 obrazami potrafi zwrócić przezroczyste tło)
  hint: ""         // dodatkowa wskazówka MG do promptu ({description})
});
/** Mapa sceny: większy limit (mapy bywają duże, 8192 działa prawie na każdej karcie). */
export const MAP_UPSCALE_OPTS = Object.freeze({ ...DEFAULT_UPSCALE_OPTS, maxEdge: 8192 });

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
const bool = (v, d) => (v == null ? d : !(v === false || v === "false" || v === 0 || v === "0" || v === ""));
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Opcje okna z zapisu / formularza + domyślne. */
export function normalizeUpscaleOptions(saved = {}, d = DEFAULT_UPSCALE_OPTS) {
  const s = saved && typeof saved === "object" ? saved : {};
  const sc = Number(s.scale), me = Number(s.maxEdge);
  return {
    scale: SCALES.includes(sc) || sc === VARIANT_SCALE ? sc : d.scale,
    maxEdge: OUT_EDGES.includes(me) ? me : d.maxEdge,
    lock: bool(s.lock, d.lock),
    align: bool(s.align, d.align),
    context: bool(s.context, d.context),
    hint: String(s.hint ?? d.hint).slice(0, 1000)
  };
}

/**
 * Domyślny szablon dla każdego typu (EN, edytowalny w zakładce Upscale). Jedno pole: {description} = wskazówka MG
 * (+ zdanie o obrazie kontekstu, gdy jest wysyłany); pusty znika.
 */
export const DEFAULT_UPSCALE_PROMPT = [
  "This image is a square tile cut out of a larger picture (or the whole picture); it was enlarged from a low-resolution original and looks soft.",
  "Redraw it as a sharp, high-resolution version of exactly the same picture: the same composition, every object in the same place, at the same size and angle, the same colours, lighting and art style.",
  "Add fine, natural detail and crisp edges; remove blur, pixelation, compression artefacts and noise.",
  "Do not add, remove, move, resize or restyle anything. Do not zoom, crop, rotate or shift the framing: the tile is stitched to its neighbours, so everything at the edges must continue straight out of the frame.",
  "No grid lines, text, labels, borders or frames.",
  "{description}"
].join(" ");

/** Mapa sceny: ten sam tekst, ale model wie, że to mapa z góry (domyślny szablon typu „Mapa sceny”). */
export const MAP_UPSCALE_PROMPT = DEFAULT_UPSCALE_PROMPT.replace("a larger picture (or the whole picture)", "a larger top-down battle map");

/**
 * The camera of a flat top-down map (fix 2026-12-09, a real NB3 8K city block came back with its buildings leaning outward,
 * brick fronts and fire escapes showing; owner: maps strictly top-down): the sketch paint's own flat-view words
 * (sketch/view-words.mjs) and what that means for buildings. "Generuj scenę" swaps exactly this sentence for its central-
 * perspective camera when that view is chosen (scene-gen-plan.mjs scenePrompt).
 * Fix 2026-12-09 (paid 3-view test, NB3 4K Comic): flat buildings still showed a half to one square strip of brick wall with
 * windows on two sides and long cast shadows, and an elevated rail came as a side-on X-braced truss: roofs fill the footprint
 * to its edge, raised structures show their top surface, shadows short (view-words.mjs MAP_SHADOWS; a style may set the light).
 */
export const MAP_VIEW_FLAT = `VIEW: ${TOP_DOWN_VIEW}. Buildings and other tall structures are seen as their roofs from straight above (roofing, chimneys, vents, water tanks, hatches), never their facades: each roof fills its building's whole footprint right up to the footprint's edge, with no strip of wall, brick or windows along any side, no wall faces, window rows, fire escapes or doors seen down their sides, and nothing leans outward toward the edges of the picture. Raised structures (bridges, elevated tracks, viaducts, overpasses, walkways, gantries) show only their top surface from above (deck, rails, walkway), never their side trusses, bracing or girders. ${MAP_SHADOWS.charAt(0).toUpperCase()}${MAP_SHADOWS.slice(1)}.`;
/**
 * The look words of the scene templates (owner: an art style decides the look alone): left out of the template when the run has
 * a style (scene-gen-plan.mjs scenePrompt); without one they stay, as before.
 */
export const MAP_LOOK = ", even lighting with soft shadows";
export const SCENE_LOOK = "; atmospheric, mood-setting lighting";

/**
 * 2026-12-04: the Scene map type's Image tab generates whole maps ("Generuj scenę", scene/scene-gen.mjs); its default
 * template ({description} = the GM's description). Before, the type kept the upscale text there (used by nothing).
 * 2026-12-09: the strict camera sentence (MAP_VIEW_FLAT) and the look words apart (MAP_LOOK); the older default text is in
 * LEGACY_MAP_GENERATE_PROMPTS (a saved type still holding it gets this one: module.mjs).
 */
export const MAP_GENERATE_PROMPT = [
  "A top-down battle map for a tabletop role-playing game, seen straight from above: {description}.",
  MAP_VIEW_FLAT,
  `Readable terrain, walls, doors and furniture at one consistent scale (a person would fill about one 5-foot square)${MAP_LOOK}.`,
  "Fill the whole picture edge to edge. No grid lines, text, labels, legend, compass, borders, frames, tokens or characters."
].join(" ");
/** Earlier defaults of the Scene map type's template (replaced by MAP_GENERATE_PROMPT where a saved type still has one). */
export const LEGACY_MAP_GENERATE_PROMPTS = Object.freeze([
  "A top-down battle map for a tabletop role-playing game, seen straight from above (orthographic, no perspective, no horizon): {description}. Readable terrain, walls, doors and furniture at one consistent scale (a person would fill about one 5-foot square), even lighting with soft shadows. Fill the whole picture edge to edge. No grid lines, text, labels, legend, compass, borders, frames, tokens or characters.",
  // 2026-12-09 first strict-camera default (before roofs to the footprint edge, raised structures from above, short shadows)
  "A top-down battle map for a tabletop role-playing game, seen straight from above: {description}. VIEW: strict orthographic view from directly above (90 degrees, like a satellite photo or a roof plan) for EVERYTHING: you see only the top of each thing, never its front or sides, no perspective, no isometric or three-quarter view, no horizon, no visible heights or wall faces. Buildings and other tall structures are seen as their roofs from straight above (roofing, chimneys, vents, water tanks, hatches), never their facades: no wall faces, window rows, fire escapes or doors seen down their sides, and nothing leans outward toward the edges of the picture. Readable terrain, walls, doors and furniture at one consistent scale (a person would fill about one 5-foot square), even lighting with soft shadows. Fill the whole picture edge to edge. No grid lines, text, labels, legend, compass, borders, frames, tokens or characters."
]);

/** Theatre of the mind (2026-12-08): the upscale text for an eye-level scene picture (the same text, no "map"). */
export const SCENE_UPSCALE_PROMPT = DEFAULT_UPSCALE_PROMPT.replace("a larger picture (or the whole picture)", "a larger eye-level illustration of a scene (or the whole picture)");

/**
 * Theatre of the mind (2026-12-08): the TOTM_TYPE_KEY type's default generation template ({description} = the GM's text).
 * 2026-12-09: the look words apart (SCENE_LOOK, left out under an art style); the older text in LEGACY_SCENE_GENERATE_PROMPTS.
 */
export const SCENE_GENERATE_PROMPT = [
  "An eye-level illustration of a place for theatre-of-the-mind play in a tabletop role-playing game (a cinematic establishing shot, not a map): {description}.",
  `Seen from a person's height with natural perspective, depth and a visible horizon or far wall, and rich environmental detail${SCENE_LOOK}.`,
  "Fill the whole picture edge to edge. No grid lines, text, labels, borders, frames or map symbols, and no characters close up in the foreground."
].join(" ");
/** Earlier defaults of the Theatre of the mind type's template. */
export const LEGACY_SCENE_GENERATE_PROMPTS = Object.freeze([
  "An eye-level illustration of a place for theatre-of-the-mind play in a tabletop role-playing game (a cinematic establishing shot, not a map): {description}. Seen from a person's height with natural perspective, depth and a visible horizon or far wall; atmospheric, mood-setting lighting and rich environmental detail. Fill the whole picture edge to edge. No grid lines, text, labels, borders, frames or map symbols, and no characters close up in the foreground."
]);

/** Zdanie dla drugiego obrazu (kontekst), dopisywane do {description}. */
export const CONTEXT_PROMPT = "The second image is the whole picture at low resolution; the red rectangle on it marks where this tile is. Use it only to keep the style and colours consistent; do not draw the second image or the red rectangle.";

/** Opis do pola {description}: wskazówka MG + zdanie o kontekście. */
export function upscaleDescription(opts) {
  const o = normalizeUpscaleOptions(opts);
  return [o.hint.trim(), o.context ? CONTEXT_PROMPT : ""].filter(Boolean).join(" ");
}

/**
 * Bok kwadratu, który model zwraca (px): OpenAI = OPENAI_EDGE; Gemini = imageSize (0.5K..8K, domyślnie 2K);
 * OpenRouter = 1024 (rozmiar nieznany, wynik i tak skalowany).
 */
export function requestEdge(provider, imageSize) {
  if (provider === STEPPE) return STEPPE_EDGE;   // output side of one Steppe model tile (in this browser, P21)
  if (provider === RUNWARE) return UPSCALE_TILE; // Runware: the SOURCE side of one tile (sent at its own resolution)
  if (provider === "openai") return OPENAI_EDGE;
  if (provider === "gemini") return GEMINI_PX[imageSize] ?? GEMINI_PX[GEMINI_DEFAULT_SIZE];
  return 1024;
}

/**
 * Ustawienia zakładki Upscale typu (cfg.upscale): przycisk na arkuszu / HUD (`enabled`), dostawca / model / jakość /
 * rozmiar Gemini (puste = jak w zakładce Obraz), szablon promptu i domyślne opcje okna.
 */
export function normalizeUpscaleSettings(saved = {}, defaults = {}) {
  const s = saved && typeof saved === "object" ? saved : {};
  const d = { enabled: true, provider: "", model: "", quality: "", imageSize: "", prompt: DEFAULT_UPSCALE_PROMPT, hff: DEFAULT_HFF, ...DEFAULT_UPSCALE_OPTS, ...defaults };
  const str = (v, dv, max = 80) => (v == null ? dv : String(v).slice(0, max));
  const prompt = str(s.prompt, d.prompt, 4000);
  return {
    ...normalizeUpscaleOptions(s, normalizeUpscaleOptions(d)),
    enabled: bool(s.enabled, d.enabled),
    // "steppe" = the local Steppe upscaler, run in this browser on WebGPU (free; steppe-core.mjs, steppe-web.mjs)
    provider: ["", "openai", "gemini", "openrouter", STEPPE, RUNWARE].includes(s.provider) ? s.provider : d.provider,
    model: str(s.model, d.model),
    quality: str(s.quality, d.quality, 16),
    imageSize: ["", ...GEMINI_SIZES].includes(s.imageSize) ? s.imageSize : d.imageSize,
    prompt: prompt.trim() ? prompt : d.prompt,
    // Steppe sharpness (high frequency feature, -1..1; -1 = the model chooses)
    hff: normalizeHff(s.hff, normalizeHff(d.hff))
  };
}

/** Krótki odcisk tekstu (stan zadania nie trzyma promptu, tylko to, czy się zmienił). */
export function textHash(t) {
  let h = 2166136261;
  for (const ch of String(t ?? "")) { h ^= ch.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return h.toString(36);
}

/**
 * Wymiary wyniku: źródło × scale, ograniczone dłuższym bokiem `maxEdge` (≤ 16383, WebP) i MAX_OUT_PIXELS; proporcje
 * jak źródło (zaokrąglenie do całych px). `scale` w wyniku = realne powiększenie.
 */
export function outputSize(srcW, srcH, scale = 2, maxEdge = 8192) {
  const W = Math.max(1, Math.round(num(srcW, 1))), H = Math.max(1, Math.round(num(srcH, 1)));
  let s = Math.max(1, num(scale, 2));
  const cap = Math.min(num(maxEdge, 8192), WEBP_MAX_EDGE);
  if (Math.max(W, H) * s > cap) s = cap / Math.max(W, H);
  if (W * H * s * s > MAX_OUT_PIXELS) s = Math.sqrt(MAX_OUT_PIXELS / (W * H));
  const width = Math.max(1, Math.min(cap, Math.round(W * s))), height = Math.max(1, Math.min(cap, Math.round(H * s)));
  return { width, height, scale: s, capped: s < num(scale, 2) - 1e-9, gain: Math.min(width / W, height / H) };
}

/**
 * Układ kafli na jednej osi długości `len`: `n` kafli o boku `tile` z zakładką ≥ `overlap`, rozłożonych równo
 * (pierwszy od 0, ostatni do końca). Krótsza oś niż kafel = jeden kafel tej długości.
 * @returns {{start:number, size:number}[]}
 */
export function axisLayout(len, tile, overlap) {
  len = Math.max(1, Math.round(len)); tile = Math.max(1, Math.round(tile));
  if (len <= tile) return [{ start: 0, size: len }];
  const o = clamp(Math.round(overlap), 0, Math.floor(tile / 2));
  const n = Math.max(2, Math.ceil((len - o) / (tile - o)));
  const step = (len - tile) / (n - 1);
  return Array.from({ length: n }, (_, i) => ({ start: i === n - 1 ? len - tile : Math.round(i * step), size: tile }));
}

/** Rozpięcia kafli osi w px wyniku: [a, b) z przelicznikiem k = px wyniku / px źródła (zaokrąglenie wspólnych krawędzi). */
export function outSpans(layout, k) {
  return layout.map(({ start, size }) => { const a = Math.round(start * k); return { a, b: Math.round((start + size) * k) }; });
}

const smooth = (t) => { const x = clamp(t, 0, 1); return x * x * (3 - 2 * x); };

/**
 * Wagi mieszania osi (dla każdego kafla tablica długości jego rozpięcia w px wyniku). W zakładce z poprzednim kafla
 * waga rośnie, w zakładce z następnym maleje (smoothstep; s(t) + s(1 - t) = 1), potem wszystko dzielone przez sumę w
 * danym pikselu, więc suma wag = 1 wszędzie (także przy potrójnej zakładce). `hard: true` = cięcie w połowie zakładki
 * (bez mieszania; tylko do porównań).
 * @returns {Float32Array[]}
 */
export function axisWeights(spans, outLen, { hard = false } = {}) {
  const n = spans.length;
  const raw = spans.map(({ a, b }, i) => {
    const w = new Float32Array(b - a);
    const prevEnd = i > 0 ? spans[i - 1].b : -Infinity, nextStart = i < n - 1 ? spans[i + 1].a : Infinity;
    for (let p = a; p < b; p++) {
      const c = p + 0.5;
      let v = 1;
      if (hard) {
        if (c < (a + prevEnd) / 2 || c > (nextStart + b) / 2) v = 0;
      } else {
        if (c < prevEnd) v *= smooth((c - a) / (prevEnd - a));
        if (c > nextStart) v *= smooth((b - c) / (b - nextStart));
      }
      w[p - a] = v;
    }
    return w;
  });
  const sum = new Float32Array(outLen);
  spans.forEach(({ a }, i) => { const w = raw[i]; for (let j = 0; j < w.length; j++) sum[a + j] += w[j]; });
  spans.forEach(({ a }, i) => {
    const w = raw[i];
    for (let j = 0; j < w.length; j++) {
      const s = sum[a + j];
      // piksel bez żadnej wagi (nie powinno się zdarzyć): ten kafel, który go pokrywa, bierze całość
      w[j] = s > 1e-6 ? w[j] / s : (spans.findIndex((sp) => a + j >= sp.a && a + j < sp.b) === i ? 1 : 0);
    }
  });
  return raw;
}

/**
 * Plan upscale'u mapy.
 * @param {object} p
 * @param {number} p.srcW  p.srcH  px pliku mapy
 * @param {number} p.R     bok kwadratu zwracanego przez model (requestEdge)
 * @param {object} [p.opts] opcje okna (scale, maxEdge)
 * @returns {{srcW, srcH, out:{width,height,scale,capped,gain}, R, T, O, kx, ky, cols, rows, colSpans, rowSpans,
 *   tiles:{idx,r,c,x,y,w,h,ox,oy,ow,oh,name}[], gx:number, ok:boolean, reason:string}}
 */
export function planUpscale({ srcW, srcH, R, opts, engine = "", whole = false }) {
  const o = normalizeUpscaleOptions(opts);
  const W = Math.max(1, Math.round(num(srcW, 1))), H = Math.max(1, Math.round(num(srcH, 1)));
  const out = outputSize(W, H, o.scale, o.maxEdge);
  const edge = Math.max(64, Math.round(num(R, 1024)));
  // bok kafla w px źródła: wynik kafla ≈ R (model rysuje w pełnej rozdzielczości), najwyżej krótszy bok mapy.
  // Steppe (P21, w przeglądarce): kafel modelu ma stały bok R / 2^passes (256 px źródła przy ×2, 128 przy ×3/×4) i wraca
  // ×2 / ×4; kafel planu mniejszy od niego (obraz mniejszy niż kafel) jest dopełniany do kafla modelu (jobPad).
  const steppe = engine === STEPPE;
  const runware = engine === RUNWARE;
  const passes = steppe ? passesFor(out.scale) : 0;
  const T = steppe ? Math.max(1, Math.min(Math.max(W, H), steppeTile(out.scale, edge)))
    : runware ? Math.max(1, Math.min(Math.max(W, H), edge))
    : Math.max(1, Math.min(W, H, Math.max(MIN_TILE, Math.floor(edge / out.scale))));
  // `whole` (map variants, 2026-12-08): ONE request for the whole picture at its own proportions (no square tiles, no seams)
  const O = whole || (T >= W && T >= H) ? 0 : Math.max(Math.min(OVERLAP_MIN, Math.floor(T / 4)), Math.round(T * OVERLAP_FRAC));
  const cols = whole ? [{ start: 0, size: W }] : axisLayout(W, T, O), rows = whole ? [{ start: 0, size: H }] : axisLayout(H, T, O);
  const kx = out.width / W, ky = out.height / H;
  const colSpans = outSpans(cols, kx), rowSpans = outSpans(rows, ky);
  const tiles = [];
  rows.forEach((rw, r) => cols.forEach((cl, c) => {
    tiles.push({
      idx: tiles.length, r, c, x: cl.start, y: rw.start, w: cl.size, h: rw.size,
      ox: colSpans[c].a, oy: rowSpans[r].a, ow: colSpans[c].b - colSpans[c].a, oh: rowSpans[r].b - rowSpans[r].a,
      name: tileName(r, c)
    });
  }));
  const gx = Math.max(4, Math.round((whole ? Math.min(W, H) : T) / LOCK_CELL));
  let ok = true, reason = "";
  if (o.scale > VARIANT_SCALE && out.gain < MIN_GAIN) { ok = false; reason = "gain"; }
  return { srcW: W, srcH: H, out, R: edge, T, O, kx, ky, cols, rows, colSpans, rowSpans, tiles, gx, ok, reason, engine: steppe ? STEPPE : runware ? RUNWARE : "", passes, whole: !!whole };
}

export const tileName = (r, c) => `t-${String(r).padStart(2, "0")}-${String(c).padStart(2, "0")}`;

/** Wysokość pasa składania (px wyniku) = najwyższy kafel. */
export const bandHeight = (plan) => Math.max(...plan.rowSpans.map((s) => s.b - s.a));

/**
 * Szacunek kosztu przed startem: liczba kafli × koszt jednego żądania (ten sam szacunek co limity: estimateInfo().limit
 * przy rozmiarze R×R, referencjach typu + 1 obraz kafla (+1 kontekst)).
 */
export function costEstimate(tileCount, perTile) {
  const n = Math.max(0, Math.floor(num(tileCount, 0))), p = Math.max(0, num(perTile, 0));
  return { tiles: n, perTile: p, total: n * p };
}

/** Obrazy wejściowe jednego żądania: kafel (+ kontekst). */
export const inputImages = (opts) => 1 + (normalizeUpscaleOptions(opts).context ? 1 : 0);

// ---------- piksele (RGBA Uint8ClampedArray, wiersz po wierszu) ----------

/** Średnie kanałów RGB w siatce gx×gy (granice komórek floor(i·w/gx)). @returns {Float32Array} gx·gy·3 */
export function cellMeans(rgba, w, h, gx, gy = gx) {
  const out = new Float32Array(gx * gy * 3);
  const cnt = new Float32Array(gx * gy);
  const cx = new Int32Array(w), cy = new Int32Array(h);
  for (let x = 0; x < w; x++) cx[x] = Math.min(gx - 1, Math.floor((x * gx) / w));
  for (let y = 0; y < h; y++) cy[y] = Math.min(gy - 1, Math.floor((y * gy) / h));
  for (let y = 0; y < h; y++) {
    const row = cy[y] * gx;
    for (let x = 0, i = y * w * 4; x < w; x++, i += 4) {
      const c = row + cx[x];
      out[c * 3] += rgba[i]; out[c * 3 + 1] += rgba[i + 1]; out[c * 3 + 2] += rgba[i + 2];
      cnt[c]++;
    }
  }
  for (let c = 0; c < gx * gy; c++) { const n = cnt[c] || 1; out[c * 3] /= n; out[c * 3 + 1] /= n; out[c * 3 + 2] /= n; }
  return out;
}

/** Współrzędne interpolacji biliniowej środków komórek (dla osi długości `len` i `g` komórek). */
function lerpAxis(len, g) {
  const i0 = new Int32Array(len), i1 = new Int32Array(len), t = new Float32Array(len);
  for (let p = 0; p < len; p++) {
    const f = ((p + 0.5) * g) / len - 0.5;
    const a = clamp(Math.floor(f), 0, g - 1);
    i0[p] = a; i1[p] = Math.min(g - 1, a + 1); t[p] = clamp(f - a, 0, 1);
  }
  return { i0, i1, t };
}

/**
 * Blokada kolorów: do wyniku kafla dodaj gładkie pole różnic (średnie komórek oryginału − średnie komórek wyniku,
 * ograniczone ±maxDelta, interpolowane biliniowo). Detal modelu zostaje, kolor i jasność w skali komórki są
 * z oryginału. Zmienia `rgba` w miejscu. @returns {{mean:number, max:number}} średnia i największa |poprawka|
 */
export function lockColours(rgba, w, h, srcMeans, gx, gy = gx, maxDelta = LOCK_MAX_DELTA) {
  const om = cellMeans(rgba, w, h, gx, gy);
  const d = new Float32Array(gx * gy * 3);
  let sum = 0, mx = 0;
  for (let i = 0; i < d.length; i++) {
    const v = clamp(srcMeans[i] - om[i], -maxDelta, maxDelta);
    d[i] = v; sum += Math.abs(v); mx = Math.max(mx, Math.abs(v));
  }
  const X = lerpAxis(w, gx), Y = lerpAxis(h, gy);
  for (let y = 0; y < h; y++) {
    const r0 = Y.i0[y] * gx, r1 = Y.i1[y] * gx, ty = Y.t[y];
    for (let x = 0, i = y * w * 4; x < w; x++, i += 4) {
      const a = (r0 + X.i0[x]) * 3, b = (r0 + X.i1[x]) * 3, c = (r1 + X.i0[x]) * 3, e = (r1 + X.i1[x]) * 3, tx = X.t[x];
      for (let k = 0; k < 3; k++) {
        const top = d[a + k] + (d[b + k] - d[a + k]) * tx, bot = d[c + k] + (d[e + k] - d[c + k]) * tx;
        rgba[i + k] = rgba[i + k] + top + (bot - top) * ty;   // Uint8ClampedArray: zaokrągla i obcina
      }
    }
  }
  return { mean: sum / d.length, max: mx };
}

/**
 * Map variants (2026-12-08): a colour change of the whole picture (night, winter, a new style) must not be locked back to the
 * original, but tiles of one variant must still agree. Per channel, the least-squares line res = a·src + b over the cell means
 * of ALL tiles (`acc` from accAffine) is the variant's common colour shift; each tile is then locked to that shifted original
 * (mapMeans) at a coarse grid, so tone seams go and the change stays. a ∈ [0.05, 4].
 */
export const newAffineAcc = () => ({ n: new Float64Array(3), sx: new Float64Array(3), sy: new Float64Array(3), sxx: new Float64Array(3), sxy: new Float64Array(3) });

/** Add cell means of one tile (original `src`, variant `res`, both gx·gy·3) to the accumulator. */
export function accAffine(acc, src, res) {
  for (let i = 0; i < src.length; i++) {
    const k = i % 3, x = src[i], y = res[i];
    acc.n[k]++; acc.sx[k] += x; acc.sy[k] += y; acc.sxx[k] += x * x; acc.sxy[k] += x * y;
  }
  return acc;
}

/** The fitted line per channel: {a:[3], b:[3]} (flat channel = a 1, b the mean difference). */
export function fitAffine(acc) {
  const a = [1, 1, 1], b = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    const n = acc.n[k];
    if (!n) continue;
    const mx = acc.sx[k] / n, my = acc.sy[k] / n, vx = acc.sxx[k] / n - mx * mx, cxy = acc.sxy[k] / n - mx * my;
    a[k] = vx > 1 ? clamp(cxy / vx, 0.05, 4) : 1;
    b[k] = my - a[k] * mx;
  }
  return { a, b };
}

/** Cell means mapped through the fitted line (the original's tone as the variant would have it). */
export function mapMeans(means, fit) {
  const out = new Float32Array(means.length);
  for (let i = 0; i < means.length; i++) { const k = i % 3; out[i] = clamp(fit.a[k] * means[i] + fit.b[k], 0, 255); }
  return out;
}

/** Grey values brought to mean 128 and spread 48 (shift search between a picture and its recoloured variant). In place. */
export function normalizeGray(g) {
  let s = 0, q = 0;
  for (let i = 0; i < g.length; i++) { s += g[i]; q += g[i] * g[i]; }
  const n = g.length || 1, m = s / n, sd = Math.sqrt(Math.max(0, q / n - m * m)) || 1;
  for (let i = 0; i < g.length; i++) g[i] = 128 + ((g[i] - m) / sd) * 48;
  return g;
}

/** Jasność (0..255) z RGBA. */
export function toGray(rgba, w, h) {
  const g = new Float32Array(w * h);
  for (let i = 0, j = 0; j < g.length; i += 4, j++) g[j] = 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2];
  return g;
}

/** Zmniejszenie jasności `f`× (średnia z bloków f×f). */
export function downGray(g, w, h, f) {
  const W = Math.max(1, Math.floor(w / f)), H = Math.max(1, Math.floor(h / f));
  const out = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    let s = 0;
    for (let yy = 0; yy < f; yy++) for (let xx = 0; xx < f; xx++) s += g[(y * f + yy) * w + x * f + xx];
    out[y * W + x] = s / (f * f);
  }
  return { g: out, w: W, h: H };
}

/** Średni |a(x,y) − b(x+dx, y+dy)| we wnętrzu (margines m), co `stride` px. */
export function shiftError(a, b, w, h, dx, dy, m, stride = 1) {
  let s = 0, n = 0;
  for (let y = m; y < h - m; y += stride) {
    const ra = y * w, rb = (y + dy) * w + dx;
    for (let x = m; x < w - m; x += stride) { s += Math.abs(a[ra + x] - b[rb + x]); n++; }
  }
  return n ? s / n : Infinity;
}

function searchShift(a, b, w, h, cx, cy, range, m, stride) {
  let best = { dx: cx, dy: cy, err: shiftError(a, b, w, h, cx, cy, m, stride) };
  for (let dy = cy - range; dy <= cy + range; dy++) for (let dx = cx - range; dx <= cx + range; dx++) {
    if (Math.abs(dx) > m || Math.abs(dy) > m) continue;
    const e = shiftError(a, b, w, h, dx, dy, m, stride);
    if (e < best.err - 1e-9) best = { dx, dy, err: e };
  }
  return best;
}

/**
 * O ile model przesunął treść kafla: (dx, dy) w px `a`, takie że b(x+dx, y+dy) ≈ a(x, y). `a` = oryginał, `b` =
 * wynik zmniejszony do tych samych w×h. Najpierw zgrubnie (1/4), potem dokładnie ±2 px wokół. Przesunięcie przyjęte
 * tylko, gdy błąd spada pod ALIGN_GAIN × błąd bez przesunięcia (szum nie przesuwa kafla).
 * @returns {{dx:number, dy:number, err:number, zero:number, used:boolean}}
 */
export function estimateShift(a, b, w, h, maxShift) {
  const M = Math.max(1, Math.round(maxShift));
  const zero = shiftError(a, b, w, h, 0, 0, M, 2);
  const f = w >= 128 && h >= 128 && M >= 4 ? 4 : 1;
  let cx = 0, cy = 0;
  if (f > 1) {
    const A = downGray(a, w, h, f), B = downGray(b, w, h, f);
    const mm = Math.max(1, Math.ceil(M / f));
    const c = searchShift(A.g, B.g, A.w, A.h, 0, 0, mm, mm, 1);
    cx = c.dx * f; cy = c.dy * f;
  }
  const fine = searchShift(a, b, w, h, cx, cy, f > 1 ? f : M, M, 2);
  const used = fine.err < zero * ALIGN_GAIN && (fine.dx !== 0 || fine.dy !== 0);
  return used ? { dx: fine.dx, dy: fine.dy, err: fine.err, zero, used } : { dx: 0, dy: 0, err: zero, zero, used: false };
}

/**
 * Składanie pasami (pamięć: jeden pas Float32 RGB szerokości wyniku × wysokość kafla zamiast całego obrazu).
 * Kafle dodawane wiersz po wierszu (`beginRow(oy)` przed pierwszym kaflem wiersza); wiersze wyniku, do których nic
 * już nie dojdzie, idą do `onRows(rgba, y0, n)` (RGBA, alfa 255).
 */
export class BandStitcher {
  constructor(width, height, bandH, onRows) {
    this.w = width; this.h = height; this.cap = Math.max(1, Math.min(bandH, height));
    this.acc = new Float32Array(width * this.cap * 3);
    this.y0 = 0;
    this.onRows = onRows;
    this.bytes = this.acc.byteLength;
  }

  beginRow(oy) {
    if (oy < this.y0) throw new Error(`BandStitcher: rows must go down (${oy} < ${this.y0}).`);
    this.#flush(Math.min(oy, this.h));
  }

  /** Dodaj kafel `rgba` (tw×th) w (ox, oy) z wagami osi wx (tw) i wy (th). */
  add(rgba, tw, th, ox, oy, wx, wy) {
    if (oy < this.y0 || oy + th > this.y0 + this.cap) throw new Error(`BandStitcher: tile rows ${oy}..${oy + th} outside the band ${this.y0}..${this.y0 + this.cap}.`);
    const W = this.w, acc = this.acc;
    for (let y = 0; y < th; y++) {
      const wyv = wy[y];
      if (!wyv) continue;
      const row = (oy - this.y0 + y) * W;
      for (let x = 0, i = y * tw * 4; x < tw; x++, i += 4) {
        const k = wx[x] * wyv;
        if (!k) continue;
        const j = (row + ox + x) * 3;
        acc[j] += rgba[i] * k; acc[j + 1] += rgba[i + 1] * k; acc[j + 2] += rgba[i + 2] * k;
      }
    }
  }

  finish() { this.#flush(this.h); }

  #flush(until) {
    const n = until - this.y0;
    if (n <= 0) return;
    const W = this.w, acc = this.acc;
    const out = new Uint8ClampedArray(W * n * 4);
    for (let p = 0, j = 0, i = 0; p < W * n; p++, j += 3, i += 4) { out[i] = acc[j]; out[i + 1] = acc[j + 1]; out[i + 2] = acc[j + 2]; out[i + 3] = 255; }
    this.onRows(out, this.y0, n);
    const keep = Math.max(0, this.cap - n) * W * 3;
    if (keep > 0) acc.copyWithin(0, n * W * 3);
    acc.fill(0, keep);
    this.y0 = until;
  }
}

// ---------- stan zadania (flaga sceny) ----------

/** Statusy kafli: p = czeka, d = gotowy (plik), f = błąd, b = w batchu. */
export const TILE_STATUS = Object.freeze({ pending: "p", done: "d", failed: "f", batch: "b" });

/** Nowy stan zadania (mały JSON bez sekretów: flaga sceny czytelna dla graczy). */
export function newJobState({ jobId, levelId, src, plan, cfg, opts, dir, field = "", typeKey = "", prompt = "", createdAt = Date.now(), extra = null }) {
  const n = plan.tiles.length;
  return {
    v: 1, jobId, levelId: levelId ?? "", field, typeKey, src, dir, promptHash: textHash(prompt),
    srcW: plan.srcW, srcH: plan.srcH, outW: plan.out.width, outH: plan.out.height, scale: plan.out.scale,
    R: plan.R, T: plan.T, O: plan.O, cols: plan.cols.length, rows: plan.rows.length,
    provider: cfg.provider, model: cfg.model, quality: cfg.quality ?? "", imageSize: cfg.imageSize ?? "",
    ...(cfg.provider === STEPPE ? { hff: normalizeHff(cfg.hff) } : {}),
    opts: normalizeUpscaleOptions(opts),
    status: Array(n).fill(TILE_STATUS.pending), paths: Array(n).fill(""), errors: Array(n).fill(""),
    spent: 0, batchId: "", result: "", original: "", applied: false, createdAt,
    // map variants: one whole-picture request (planUpscale `whole`) + what the caller keeps with the job (kind, variant)
    ...(plan.whole ? { whole: true } : {}),
    ...(extra && typeof extra === "object" ? extra : {})
  };
}

/**
 * The record left when a job is dropped while an upscale of it is on the map (map-chain upscaleKeep `keep`): no job (no tiles,
 * nothing to resume or stitch), only the used result and its original, as after "Use", so Restore still goes back to the
 * original. @returns {object}
 */
export function keptRecord(st, keep) {
  return {
    v: 1, jobId: "", levelId: st?.levelId ?? "", field: st?.field ?? "", typeKey: st?.typeKey ?? "", src: keep.original,
    status: [], paths: [], errors: [], spent: 0, batchId: "", result: keep.result, original: keep.original, applied: true,
    tilesCleared: true, createdAt: st?.createdAt ?? 0
  };
}

/** Czy zapisany stan pasuje do planu i konfiguracji (wznawianie tylko wtedy; inaczej nowe zadanie). */
export function sameJob(st, { src, plan, cfg, opts, field, prompt }) {
  if (!st || st.v !== 1) return false;
  const o = normalizeUpscaleOptions(opts);
  if (field !== undefined && (st.field ?? "") !== field) return false;
  if (prompt !== undefined && st.promptHash !== textHash(prompt)) return false;
  if (!!st.whole !== !!plan.whole) return false;
  return st.src === src && st.srcW === plan.srcW && st.srcH === plan.srcH && st.outW === plan.out.width && st.outH === plan.out.height &&
    st.T === plan.T && st.O === plan.O && st.R === plan.R && st.status?.length === plan.tiles.length &&
    st.provider === cfg.provider && st.model === cfg.model && (st.quality ?? "") === (cfg.quality ?? "") &&
    (st.imageSize ?? "") === (cfg.imageSize ?? "") && !!st.opts?.context === o.context && (st.opts?.hint ?? "") === o.hint &&
    (cfg.provider !== STEPPE || normalizeHff(st.hff) === normalizeHff(cfg.hff));
}

export function jobProgress(st) {
  const s = st?.status ?? [];
  const c = (k) => s.filter((v) => v === k).length;
  return { total: s.length, done: c("d"), failed: c("f"), pending: c("p"), batch: c("b"), complete: s.length > 0 && s.every((v) => v === "d") };
}

/** Kafle do zrobienia (czekające i z błędem; bez tych w batchu, chyba że `includeBatch`). */
export const todoTiles = (st, { includeBatch = false } = {}) =>
  (st?.status ?? []).map((v, i) => (v === "p" || v === "f" || (includeBatch && v === "b") ? i : -1)).filter((i) => i >= 0);

/**
 * Zmiana stanu jednego kafla (nowy obiekt; tablice kopiowane). AIG-7: koszt kafla idzie też do `costs[idx]` (zapis
 * kluczowany trzyma koszt przy kaflu, `spent` = baza + suma kosztów kafli, więc dwie strony księgujące naraz nie gubią kosztu).
 */
export function withTile(st, idx, status, { path, error, cost } = {}) {
  const n = st.status.length;
  const next = { ...st, status: [...st.status], paths: [...st.paths], errors: [...st.errors], costs: Array.from({ length: n }, (_, i) => Number(st.costs?.[i]) || 0) };
  next.status[idx] = status;
  if (path !== undefined) next.paths[idx] = path;
  next.errors[idx] = status === "f" ? String(error ?? "").slice(0, 300) : "";
  if (cost) {
    next.spent = round6((next.spent ?? 0) + Number(cost));
    next.costs[idx] = round6(next.costs[idx] + Number(cost));
  }
  return next;
}

const round6 = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;

// ---------- AIG-7: stan zadania zapisywany per kafel (moinen-sync S5, zapisy kluczowane) ----------
//
// Dawniej flaga zadania była jednym obiektem z tablicami `status` / `paths` / `errors`, zapisywanym w całości: dwie strony
// kończące kafle naraz (kafle Teraz w jednej karcie, wynik batcha w innej) gubiły kafel tej, która zapisała pierwsza.
// Teraz (decyzja właściciela 2026-12-02): `tiles.t<idx>` = {s, p, e, c} (status, ścieżka, błąd, koszt kafla), pola
// zadania osobno; zapis wysyła tylko zmienione klucze (diffPaths biblioteki). `spent` w dokumencie = baza (koszt
// zapisany przed migracją), koszt kafli dodawany przy odczycie. Stare tablice są czytane, gdy kafel nie ma jeszcze
// klucza, i znikają, gdy zadanie jest zastąpione albo usunięte (zapisanie wszystkich kafli z kopii tej strony mogłoby
// nadpisać kafel innej strony).

export const JOB_TILES = "tiles";
const LEGACY_ARRAYS = ["status", "paths", "errors"];
export const tileKey = (i) => `t${i}`;

/** Stan z dokumentu (nowy albo stary kształt) jako obiekt z tablicami, jak w pamięci (`costs` = koszt każdego kafla). */
export function fromStoredJob(raw) {
  if (!plain(raw)) return raw ?? null;
  const tiles = plain(raw[JOB_TILES]) ? raw[JOB_TILES] : {};
  const n = Number.isInteger(raw.tileCount) ? raw.tileCount : Array.isArray(raw.status) ? raw.status.length : 0;
  const status = [], paths = [], errors = [], costs = [];
  for (let i = 0; i < n; i++) {
    const e = plain(tiles[tileKey(i)]) ? tiles[tileKey(i)] : null;
    status[i] = e ? String(e.s ?? TILE_STATUS.pending) : String(raw.status?.[i] ?? TILE_STATUS.pending);
    paths[i] = e ? String(e.p ?? "") : String(raw.paths?.[i] ?? "");
    errors[i] = e ? String(e.e ?? "") : String(raw.errors?.[i] ?? "");
    costs[i] = e ? Number(e.c) || 0 : 0;
  }
  const { [JOB_TILES]: _t, tileCount: _n, status: _s, paths: _p, errors: _e, ...head } = raw;
  return { ...head, status, paths, errors, costs, spent: round6((Number(raw.spent) || 0) + costs.reduce((a, c) => a + c, 0)) };
}

/** Stan z pamięci w kształcie dokumentu (bez starych tablic). */
export function toStoredJob(st) {
  const { status = [], paths = [], errors = [], costs = [], spent = 0, ...head } = st;
  const tiles = {};
  let sum = 0;
  for (let i = 0; i < status.length; i++) {
    const c = Number(costs[i]) || 0;
    sum += c;
    tiles[tileKey(i)] = { s: String(status[i] ?? TILE_STATUS.pending), p: String(paths[i] ?? ""), e: String(errors[i] ?? ""), c };
  }
  return { ...head, tileCount: status.length, spent: round6((Number(spent) || 0) - sum), [JOB_TILES]: tiles };
}

/**
 * Zmiany (ścieżki z kropką), które zapisują `next` nad tym, co jest w dokumencie (`raw`), pod `prefix`
 * (`flags.<moduł>.<flaga>`). To samo zadanie: tylko zmienione pola zadania i zmienione kafle (kafla innej strony, którego ta
 * kopia jeszcze nie widzi, zapis nie dotyka); stare tablice zostają do zastąpienia zadania. Inne zadanie albo pusto: całość.
 * @returns {object} {} = nic do zapisania
 */
export function jobChanges(prefix, raw, next, del) {
  const stored = toStoredJob(next);
  if (!plain(raw) || raw.jobId !== next.jobId) return diffPaths(prefix, plain(raw) ? raw : undefined, stored, del);
  const viewTiles = toStoredJob(fromStoredJob(raw))[JOB_TILES];
  const { [JOB_TILES]: nextTiles, ...nextHead } = stored;
  const head = {};
  for (const [k, v] of Object.entries(raw)) if (k !== JOB_TILES && !LEGACY_ARRAYS.includes(k)) head[k] = v;
  return { ...diffPaths(prefix, head, nextHead, del), ...diffPaths(`${prefix}.${JOB_TILES}`, viewTiles, nextTiles, del) };
}

/** Nazwa pliku wyniku: <nazwa obrazu>-x<scale>-<id>. */
export function resultName(src, scale, jobId) {
  const stem = String(src ?? "image").split(/[\\/]/).pop().replace(/\.[^.]*$/, "").replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "image";
  const s = Math.round(num(scale, 2) * 100) / 100;
  return `${stem}-x${String(s).replace(".", "_")}-${String(jobId).slice(0, 8)}`;
}

/** Silnik planu zadania (Steppe i Runware dzielą inaczej: kafel w swojej rozdzielczości). */
export const engineOf = (st) => (st?.provider === STEPPE ? STEPPE : st?.provider === RUNWARE ? RUNWARE : "");
/** Dopełnienie kafli przy składaniu: Steppe wg zadania (jobPad), Runware 1 (kafel wysłany w swoim rozmiarze), inne 0. */
export const stitchPad = (st, jobPadOf) => (engineOf(st) === STEPPE ? jobPadOf(st) : engineOf(st) === RUNWARE ? 1 : 0);

/**
 * D220: opłacone kafle NIEZAKOŃCZONEGO zadania (bez wyniku), które nowe zadanie by wyrzuciło: gotowe albo wysłane
 * w batchu przez płatny silnik (kafle Steppe nic nie kosztują). Sklejone zadanie: wynik zostaje, nic opłaconego nie ginie.
 * @returns {{tiles:number, done:number, batch:number, spent:number}}  tiles 0 = nic opłaconego nie przepadnie
 */
export function paidTilesOf(st) {
  const none = { tiles: 0, done: 0, batch: 0, spent: 0 };
  if (!st?.jobId || st.result || st.tilesCleared || engineOf(st) === STEPPE) return none;
  const p = jobProgress(st);
  const tiles = p.done + p.batch;
  return tiles ? { tiles, done: p.done, batch: p.batch, spent: Number(st.spent) || 0 } : none;
}

/** Tło-wideo (webm/mp4…) nie jest obrazem: nie do upscale'u. */
export const isVideoPath = (p) => /\.(webm|mp4|m4v|ogv|ogg|mov)(\?|$)/i.test(String(p ?? ""));

// ---------- sprzątanie kafli (D190-D194) ----------
// Kafle (`<dir zadania>/t-RR-CC.<ext>`, bajty dostawcy, ~9 MB każdy) są potrzebne tylko do wznowienia i ponownego
// sklejenia. Foundry nie ma API do kasowania plików z przeglądarki: kafel zakończonego zadania jest NADPISYWANY
// „nagrobkiem” 1×1 px (kilkadziesiąt bajtów, ta sama nazwa; wzorzec TOMB z moinen-maps net/stream.mjs).

/** Nazwa pliku kafla (tylko takie pliki wolno zastąpić nagrobkiem). */
export const TILE_FILE_RE = /^t-\d{2,}-\d{2,}\.(png|webp|jpe?g)$/i;
/** Plik nie większy = już nagrobek (1×1 PNG / WebP / JPEG to 40-700 B; prawdziwy kafel ma setki KB). */
export const TOMB_MAX_BYTES = 1024;
/** Folder zadania: `<folder upscale celu>/<jobId>` (foundry.utils.randomID(12)). */
export const JOB_DIR_RE = /^[A-Za-z0-9]{12}$/;

/** Czy kafle tego stanu wolno zastąpić nagrobkami: komplet, wynik zapisany, jeszcze nie wyczyszczone. */
export function canClearTiles(st) {
  return !!st && !!st.dir && !!st.result && !st.tilesCleared && jobProgress(st).complete;
}

/** Stan po wyczyszczeniu kafli: ponowne sklejenie niemożliwe (kafle to nagrobki), wynik i „Użyj” zostają. */
export const withTilesCleared = (st, at = Date.now()) => ({ ...st, tilesCleared: true, tilesClearedAt: at });

const baseName = (p) => { const s = String(p ?? "").replace(/\/+$/, "").split("/").pop() ?? ""; try { return decodeURIComponent(s); } catch { return s; } };

/**
 * Plik wyniku zadania `jobId` wśród plików folderu upscale (resultName + slug zapisu: małe litery,
 * `…-x<skala>-<8 znaków id>-<znacznik czasu>.<ext>`, skala 2,81 = `x2-81`), albo null. Zbyt długa nazwa obrazu mogła uciąć id: wtedy null
 * (zadanie uznane za niezakończone, kafle zostają).
 */
export function resultFileOf(files, jobId) {
  const tag = String(jobId ?? "").slice(0, 8).toLowerCase();
  if (!/^[a-z0-9]{8}$/.test(tag)) return null;
  const re = new RegExp(`-x[0-9]+(?:[-_][0-9]+)?-${tag}-[0-9a-z]+\.(webp|png)$`);   // scale 2.81 -> "x2_81" -> slug "x2-81"
  return (files ?? []).find((f) => re.test(baseName(f).toLowerCase())) ?? null;
}

/**
 * Foldery zadań w folderze upscale celu, których kafle wolno zastąpić nagrobkami: nazwa = jobId, istnieje plik wyniku
 * tego zadania (sklejone = zakończone), a żaden stan zadania w świecie (`keep`: jobId z flag dokumentów) go nie wskazuje
 * (te czyści tylko ich własny stan, który zapamiętuje `tilesCleared`).
 * @returns {{dir:string, jobId:string, result:string}[]}
 */
export function finishedJobDirs({ dirs = [], files = [], keep = new Set() } = {}) {
  const out = [];
  for (const d of dirs) {
    const jobId = baseName(d);
    if (!JOB_DIR_RE.test(jobId) || keep.has(jobId)) continue;
    const result = resultFileOf(files, jobId);
    if (result) out.push({ dir: String(d).replace(/\/+$/, ""), jobId, result });
  }
  return out;
}

/** Pliki kafli folderu zadania, które jeszcze nie są nagrobkami (`sizes`: Map ścieżka → bajty; brak = nie wiadomo → czyścimy). */
export function tilesToClear(files, sizes = new Map()) {
  return (files ?? []).filter((f) => TILE_FILE_RE.test(baseName(f))).filter((f) => {
    const n = sizes.get(f);
    return !(Number.isFinite(n) && n <= TOMB_MAX_BYTES);
  });
}

// ---------- porzucone zadania (D210-D216, 2026-12-01) ----------
// Zadanie niezakończone, którego żaden stan już nie wskazuje (porzucone, zastąpione nowym, dokument usunięty), nie
// może być wznowione: jego kafle też idą na nagrobki. Folder upscale jest wspólny dla WSZYSTKICH światów Data
// (`ai-image-gen/upscale/<Dokument-nazwa>`), a przeglądarka widzi tylko stany swojego świata: dlatego zadanie dostaje
// przy starcie znacznik `job.json` (świat + jobId). Sprzątanie w tle rusza kafle niezakończonego zadania tylko z
// znacznikiem TEGO świata; foldery bez znacznika (sprzed D211) — tylko starą regułą D192 (jest wynik).

/** Znacznik folderu zadania (nie kafel: TILE_FILE_RE go nie łapie, nagrobek go nie rusza). */
export const JOB_MARKER = "job.json";

/** Treść znacznika: mały JSON bez sekretów. */
export const jobMarker = ({ jobId, world, uuid = "", flag = "", createdAt = Date.now() }) =>
  ({ v: 1, kind: "upscale-job", jobId: String(jobId ?? ""), world: String(world ?? ""), uuid: String(uuid ?? ""), flag: String(flag ?? ""), createdAt });

/** Czy znacznik mówi, że folder `jobId` należy do świata `world` (dokładnie; brak / obcy / zepsuty = nie). */
export function markerOwns(m, { jobId, world } = {}) {
  return !!m && typeof m === "object" && m.v === 1 && m.kind === "upscale-job" && !!world && m.world === world && !!jobId && m.jobId === jobId;
}

/** jobId wszystkich stanów upscale we flagach modułu jednego dokumentu (`upscale`, `upscaleToken`, każdy inny klucz ze stanem upscale). */
export function upscaleJobIdsOf(flags) {
  const out = [];
  if (!flags || typeof flags !== "object") return out;
  for (const [k, v] of Object.entries(flags)) {
    if (!v || typeof v !== "object" || typeof v.jobId !== "string" || !v.jobId) continue;
    if (k === UPSCALE_FLAG || k === `${UPSCALE_FLAG}Token` || /(^|\/)upscale\//.test(String(v.dir ?? ""))) out.push(v.jobId);
  }
  return out;
}

/**
 * jobId zadań, do których folderu batch może jeszcze zapisać kafel (`stillWrites(rec)`: rekord nie zakończony albo
 * czeka na „Ponów zapis”). Pozycje upscale'u: `meta.apply === UPSCALE_APPLY_ID`, jobId z `meta.payload.jobId`
 * (albo z id pozycji `<jobId>-<idx>`).
 */
export function busyJobIds(records, stillWrites) {
  const out = new Set();
  for (const r of records ?? []) {
    if (!r || !stillWrites(r)) continue;
    const items = Array.isArray(r.items) ? r.items : Object.values(r.items ?? {});
    for (const i of items) {
      if (i?.meta?.apply !== UPSCALE_APPLY_ID) continue;
      const id = String(i.meta.payload?.jobId ?? String(i.id ?? "").split("-")[0]);
      if (JOB_DIR_RE.test(id)) out.add(id);
    }
  }
  return out;
}

/**
 * Foldery zadań w folderze upscale celu do opróżnienia przez sprzątanie w tle. Nigdy: zadanie wskazywane przez stan
 * w świecie (`keep`) ani takie, do którego batch może jeszcze pisać (`busy`). Dalej:
 *  - znacznik (`markers`: jobId → obiekt) TEGO świata (`world`) → `why: "abandoned"` (bez względu na wynik: żaden stan nie wznowi);
 *  - znacznik obcy, zepsuty albo nieczytelny (`null`) → nic (inny świat mógł je wznowić);
 *  - brak znacznika (`undefined`, zadania sprzed D211) → tylko D192: jest plik wyniku → `why: "finished"`.
 * @returns {{dir:string, jobId:string, result:string|null, why:"abandoned"|"finished"}[]}
 */
export function sweepJobDirs({ dirs = [], files = [], keep = new Set(), busy = new Set(), markers = new Map(), world = "" } = {}) {
  const out = [];
  if (!world) return out;
  for (const d of dirs) {
    const jobId = baseName(d);
    if (!JOB_DIR_RE.test(jobId) || keep.has(jobId) || busy.has(jobId)) continue;
    const dir = String(d).replace(/\/+$/, "");
    const result = resultFileOf(files, jobId);
    const m = markers.get(jobId);
    if (m === undefined) { if (result) out.push({ dir, jobId, result, why: "finished" }); continue; }
    if (markerOwns(m, { jobId, world })) out.push({ dir, jobId, result, why: "abandoned" });
  }
  return out;
}
