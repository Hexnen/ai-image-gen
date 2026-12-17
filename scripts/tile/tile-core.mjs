// W7-A/W7-B AI Tile: czysta geometria i planowanie (bez Foundry, bez canvas; testy: dev/test-ai-tile-core.mjs).
// Układ współrzędnych: px sceny (jak Tile.x/y/width/height). Kształt = zamknięty wielokąt [{x,y}, ...] bez powtórzonego
// pierwszego punktu na końcu. Decyzja właściciela (2026-11-19): na razie TYLKO prostokąt; geometria (bbox, punkty
// w batchu) zostaje ogólna, żeby inne kształty dało się dodać później, ale nie są zaimplementowane.
//
// W7-B (zmiana właściciela 2026-11-19, po teście na żywo): do modelu idzie JEDEN obraz = otoczenie zaznaczenia
// (domyślnie 2× szersze i 2× wyższe wokół tego samego środka, przycięte do granic płótna, potem dopasowane do proporcji
// modelu) z czerwonym obrysem tuż POZA zaznaczeniem; bez maski i bez drugiego obrazu. Model zwraca cały obraz; z wyniku
// wycinamy dokładnie zaznaczenie (znamy jego położenie w obrazie), skalujemy do kafelka, miękka krawędź jak dotąd.
import { normalizeOpenAISize, getModel, GEMINI_SIZES, GEMINI_EDGE } from "../providers/models.mjs";
import { openaiInputTokens, rulesFor } from "../image-cost.mjs";

export const TILE_TYPE_KEY = "moinens-ai-gen.tile";
/** Kształty dostępne w UI (na razie tylko prostokąt). */
export const SHAPES = Object.freeze(["rect"]);
/** Najmniejszy sensowny kształt (px sceny): krótszy bok bbox i pole. */
export const MIN_SIDE = 8;
export const MIN_AREA = 64;
/** Otoczenie: ile razy większe (szer. i wys.) od zaznaczenia; domyślnie 2, w oknie do wyboru. */
export const CONTEXT_FACTOR = 2;
export const CONTEXT_FACTORS = Object.freeze([1.5, 2, 3]);
/** Dłuższy bok wysyłanego obrazu dla dostawców z aspektem (Gemini / OpenRouter), najwyżej. */
export const GENERIC_EDIT_EDGE = 1536;
/** Obrys zaznaczenia w wysyłanym obrazie: kolor, grubość = ułamek dłuższego boku obrazu, minimum px. */
export const OUTLINE_COLOR = "#ff0000";
export const OUTLINE_FRAC = 0.004;
export const OUTLINE_MIN = 4;
/** Szkic-wskazówka (właściciel 2026-11-27): kolor kresek na mapie i na wysyłanym obrazie; grubości pędzla w px EKRANU. */
export const GUIDE_COLOR = "#0000ff";
export const GUIDE_BRUSHES = Object.freeze({ s: 4, m: 10, l: 22 });
/** Najcieńsza kreska na wysyłanym obrazie (px obrazu), żeby cienki szkic nie zniknął po zmniejszeniu. */
export const GUIDE_MIN_IMAGE_PX = 2;
/** Limity szkicu (ochrona ustawień i pamięci): kresek, punktów na kreskę. */
export const GUIDE_MAX_STROKES = 400;
export const GUIDE_MAX_POINTS = 4000;
/**
 * Zdanie dla modelu, gdy szkic jest wysyłany (pole {guide}; szablon bez {guide} dostaje je na końcu). Angielski jak
 * reszta szablonów; ten sam tekst dla OpenAI, Gemini i OpenRouter (wszyscy dostają ten sam jeden obraz + prompt).
 */
export const GUIDE_PROMPT = [
  "Inside the red rectangle the user drew a rough sketch with solid pure-blue lines.",
  "The blue lines are not part of the picture: treat them as a guide to the shape, position, size and direction of what to create there, together with the description, and draw it as a real part of the picture in its own art style.",
  "Do not copy the lines literally and do not leave any blue sketch lines in the result."
].join(" ");
/**
 * Freehand mask (owner 2026-12, tile-mask.mjs): when a mask is painted, the red line on the picture follows its shape
 * instead of the rectangle; this sentence (field {mask}; appended when a template has no {mask}) tells every provider so.
 */
export const MASK_PROMPT = [
  "Here the red line is not a rectangle: it is a freehand outline drawn around the exact area to edit.",
  "Wherever this prompt says red rectangle, it means the area inside that red outline; change nothing outside it."
].join(" ");
/** Dozwolone aspekty (jak providers): Gemini wg katalogu, OpenRouter bazowe. */
export const ASPECTS_BASE = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];
const GEMINI_PX = GEMINI_EDGE;
const GEMINI_ORDER = GEMINI_SIZES;

/**
 * Opcje okna. W7-B: maski już nie ma (test na żywo: maska całego prostokąta = model rysuje kadr od nowa), dawny klucz
 * `mask` z zapisów jest pomijany. `context` = współczynnik otoczenia (CONTEXT_FACTORS).
 */
export const DEFAULT_TILE_OPTS = Object.freeze({
  feather: 8,       // px sceny: miękka krawędź DO ŚRODKA prostokąta; 0 = ostra krawędź
  context: CONTEXT_FACTOR,
  count: 1,
  // Owner 2026-11-27 ("przycinajmy do czerwonego obszaru, z togglem"): the tile is cut to the red frame by default. Off =
  // W9 (the tile grows over the model's changes outside the frame). Replaces the W9 key `expand` (old saves ignored:
  // the owner changed the default). Switchable in the versions window, after the result is seen.
  crop: true,
  // Owner 2026-11-27: blue sketch drawn on the map inside the rectangle = a guide for the model (sent on the picture,
  // plus an English sentence in the prompt). The toggle keeps the strokes but stops sending them.
  guide: true,
  brush: "m",       // GUIDE_BRUSHES key: line width of the sketch brush
  maskSize: 48      // freehand mask brush diameter, screen px (tile-mask.mjs MASK_SIZE)
});

const bool = (v, d) => (v == null ? d : !(v === false || v === "false" || v === 0 || v === "0"));

/** Opcje okna z zapisu `tileOptions` (albo z formularza) + domyślne; nieznane klucze (dawne `mask`, `tokens`, `expand`) pomijane. */
export function normalizeTileOptions(saved = {}) {
  const s = saved && typeof saved === "object" ? saved : {};
  const d = DEFAULT_TILE_OPTS;
  const f = Number(s.context);
  return {
    feather: s.feather != null && Number.isFinite(Number(s.feather)) ? Math.min(256, Math.max(0, Math.round(Number(s.feather)))) : d.feather,
    context: CONTEXT_FACTORS.includes(f) ? f : d.context,
    count: Math.min(8, Math.max(1, Math.floor(Number(s.count)) || d.count)),
    crop: bool(s.crop, d.crop),
    guide: bool(s.guide, d.guide),
    brush: Object.hasOwn(GUIDE_BRUSHES, s.brush) ? s.brush : d.brush,
    maskSize: s.maskSize != null && s.maskSize !== "" && Number.isFinite(Number(s.maskSize)) ? Math.min(240, Math.max(4, Math.round(Number(s.maskSize)))) : d.maskSize
  };
}

/**
 * 2026-12-08: what the scene's picture is (scene/scene-mode.mjs): the {view} field of the template. A top-down map says so
 * and gets its grid scale ({scale}); a theatre-of-the-mind picture is an eye-level illustration without a grid scale.
 */
export const TILE_VIEWS = Object.freeze({
  map: "a top-down battle map",
  totm: "an eye-level illustration of a scene, drawn in perspective (not a map)"
});

/**
 * Domyślny szablon (W7-B, wg promptu sprawdzonego na żywo przez właściciela, gpt-image-2.6-flare medium).
 * Pola: {description} {grid} {distance} {units} {scene} {pos} {guide} {view} {scale}; {guide} = GUIDE_PROMPT, gdy idzie
 * niebieski szkic, inaczej pusty (2026-11-27; wcześniej zostawał pusty tylko dla starych własnych szablonów).
 * 2026-12-08: {view} = TILE_VIEWS[tryb sceny], {scale} = skala siatki tylko na mapie z góry (teatr umysłu: pusty, nawias
 * znika). Na mapie wynik jest słowo w słowo ten sam co szablon W9+{guide} (LEGACY_TILE_PROMPTS[3]).
 */
export const DEFAULT_TILE_PROMPT = [
  "This is {view}.",
  "Edit ONLY the area inside the red rectangle: {description}.",
  "{mask}",
  "{guide}",
  "The red rectangle is a hard border: if an object crosses the red line, change only the part of it inside the rectangle and leave the part outside exactly as it is, even if that cuts the object.",
  "Everything outside the red rectangle must stay exactly the same, pixel for pixel: do not redraw, repaint, clean up, sharpen, recolour or move anything there, including rubble, debris, cracks, shadows and the pixel-art style.",
  "Keep the same camera, zoom and scale ({scale}), lighting and art style.",
  "Do not zoom out, do not crop, do not add or remove objects unless asked.",
  "Make the edit meet the untouched surroundings seamlessly at the red line.",
  "Return the whole image with the same framing and remove the red rectangle outline.",
  "No grid lines, text or labels."
].join(" ");

/**
 * Wcześniejsze domyślne szablony: zapis równy któremuś z nich = nie zmieniany -> nowy domyślny.
 * [0] W7-A (dwa obrazy), [1] W7-B (jeden obraz z obrysem, przed zaostrzeniem granicy obrysu, W9), [2] W9 (bez {guide}),
 * [3] W9 + {guide} (2026-11-27, przed {view}/{scale} 2026-12-08), [4] {view}/{scale} bez {mask} (przed maską odręczną).
 */
export const LEGACY_TILE_PROMPTS = Object.freeze([
  [
    "You get two images of the same top-down battle map.",
    "Image 1 is the exact area to edit. Image 2 is a wider view of the map around it, for context only: the red rectangle in image 2 ({pos}) marks exactly where image 1 is.",
    "{guide}",
    "Edit image 1 like this: {description}.",
    "Keep the exact top-down orthographic camera, the lighting direction, colour palette, art style and scale of the map",
    "(one grid square is about {grid} px in image 1, which is {distance} {units}).",
    "Make the edges of image 1 continue seamlessly into the surrounding map shown in image 2.",
    "Return only the edited image 1 with the same framing. Do not reproduce image 2 or the red rectangle. No grid lines, text, labels, borders or frames."
  ].join(" "),
  [
    "This is a top-down battle map.",
    "Edit ONLY the area inside the red rectangle: {description}.",
    "Everything outside the red rectangle must stay exactly the same, pixel for pixel.",
    "Keep the same camera, zoom and scale (one grid square is about {grid} px, which is {distance} {units}), lighting and art style.",
    "Do not zoom out, do not crop, do not add or remove objects unless asked.",
    "Return the whole image with the same framing and remove the red rectangle outline.",
    "No grid lines, text or labels."
  ].join(" "),
  [
    "This is a top-down battle map.",
    "Edit ONLY the area inside the red rectangle: {description}.",
    "The red rectangle is a hard border: if an object crosses the red line, change only the part of it inside the rectangle and leave the part outside exactly as it is, even if that cuts the object.",
    "Everything outside the red rectangle must stay exactly the same, pixel for pixel: do not redraw, repaint, clean up, sharpen, recolour or move anything there, including rubble, debris, cracks, shadows and the pixel-art style.",
    "Keep the same camera, zoom and scale (one grid square is about {grid} px, which is {distance} {units}), lighting and art style.",
    "Do not zoom out, do not crop, do not add or remove objects unless asked.",
    "Make the edit meet the untouched surroundings seamlessly at the red line.",
    "Return the whole image with the same framing and remove the red rectangle outline.",
    "No grid lines, text or labels."
  ].join(" "),
  [
    "This is a top-down battle map.",
    "Edit ONLY the area inside the red rectangle: {description}.",
    "{guide}",
    "The red rectangle is a hard border: if an object crosses the red line, change only the part of it inside the rectangle and leave the part outside exactly as it is, even if that cuts the object.",
    "Everything outside the red rectangle must stay exactly the same, pixel for pixel: do not redraw, repaint, clean up, sharpen, recolour or move anything there, including rubble, debris, cracks, shadows and the pixel-art style.",
    "Keep the same camera, zoom and scale (one grid square is about {grid} px, which is {distance} {units}), lighting and art style.",
    "Do not zoom out, do not crop, do not add or remove objects unless asked.",
    "Make the edit meet the untouched surroundings seamlessly at the red line.",
    "Return the whole image with the same framing and remove the red rectangle outline.",
    "No grid lines, text or labels."
  ].join(" "),
  [
    "This is {view}.",
    "Edit ONLY the area inside the red rectangle: {description}.",
    "{guide}",
    "The red rectangle is a hard border: if an object crosses the red line, change only the part of it inside the rectangle and leave the part outside exactly as it is, even if that cuts the object.",
    "Everything outside the red rectangle must stay exactly the same, pixel for pixel: do not redraw, repaint, clean up, sharpen, recolour or move anything there, including rubble, debris, cracks, shadows and the pixel-art style.",
    "Keep the same camera, zoom and scale ({scale}), lighting and art style.",
    "Do not zoom out, do not crop, do not add or remove objects unless asked.",
    "Make the edit meet the untouched surroundings seamlessly at the red line.",
    "Return the whole image with the same framing and remove the red rectangle outline.",
    "No grid lines, text or labels."
  ].join(" ")
]);

const normTpl = (t) => String(t ?? "").replace(/\s+/g, " ").trim();
const LEGACY_SET = new Set(LEGACY_TILE_PROMPTS.map(normTpl));

/** Czy szablon to dawny domyślny (porównanie bez różnic w białych znakach, np. \r\n z pola tekstowego). */
export const isLegacyTilePrompt = (t) => LEGACY_SET.has(normTpl(t));

/** Szablon do użycia: pusty albo dawny domyślny -> obecny DEFAULT_TILE_PROMPT; własny szablon bez zmian. */
export const tilePromptTemplate = (t) => (!normTpl(t) || isLegacyTilePrompt(t) ? DEFAULT_TILE_PROMPT : t);


// ---------- liczby i prostokąty ----------

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Bounding box wielokąta (zaokrąglony NA ZEWNĄTRZ do całych px). */
export function bboxOf(points) {
  if (!points?.length) return { x: 0, y: 0, width: 0, height: 0 };
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of points) { x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y); }
  const x = Math.floor(x0), y = Math.floor(y0);
  return { x, y, width: Math.ceil(x1) - x, height: Math.ceil(y1) - y };
}

/** Pole wielokąta (wartość bezwzględna, wzór Gaussa). */
export function polygonArea(points) {
  let a = 0;
  for (let i = 0, n = points?.length ?? 0; i < n; i++) {
    const p = points[i], q = points[(i + 1) % n];
    a += p.x * q.y - q.x * p.y;
  }
  return Math.abs(a) / 2;
}

/** Punkt w wielokącie (even-odd). */
export function pointInPolygon(pt, points) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const a = points[i], b = points[j];
    if ((a.y > pt.y) !== (b.y > pt.y) && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** Czy kształt nadaje się do wysłania: >= 3 punkty, pole i boki powyżej minimum. */
export function validShape(points) {
  if (!Array.isArray(points) || points.length < 3) return { ok: false, reason: "points" };
  if (points.some((p) => !Number.isFinite(p?.x) || !Number.isFinite(p?.y))) return { ok: false, reason: "points" };
  const b = bboxOf(points);
  if (Math.min(b.width, b.height) < MIN_SIDE || polygonArea(points) < MIN_AREA) return { ok: false, reason: "small" };
  return { ok: true };
}

/** Prostokąt z dwóch narożników (dowolna kolejność), zaokrąglony do całych px sceny. */
export function rectPoints(a, b) {
  const x0 = Math.round(Math.min(a.x, b.x)), x1 = Math.round(Math.max(a.x, b.x));
  const y0 = Math.round(Math.min(a.y, b.y)), y1 = Math.round(Math.max(a.y, b.y));
  return [{ x: x0, y: y0 }, { x: x1, y: y0 }, { x: x1, y: y1 }, { x: x0, y: y1 }];
}

export const rectOf = (r) => rectPoints({ x: r.x, y: r.y }, { x: r.x + r.width, y: r.y + r.height });

/** Przecięcie dwóch prostokątów (null = rozłączne). */
export function intersect(a, b) {
  const x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.width, b.x + b.width), y1 = Math.min(a.y + a.height, b.y + b.height);
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null;
}

// ---------- wysyłany obraz: otoczenie, region i rozmiar żądania ----------

const parseAspect = (a) => { const [w, h] = String(a).split(":").map(Number); return w / h; };

/** Najbliższy dozwolony aspekt (log-odległość, jak providers/util.mjs nearestAspect). */
export function nearestAspect(ratio, allowed = ASPECTS_BASE) {
  let best = allowed[0], bd = Infinity;
  for (const a of allowed) {
    const d = Math.abs(Math.log(parseAspect(a) / ratio));
    if (d < bd) { bd = d; best = a; }
  }
  return best;
}

/** Dozwolone aspekty dla dostawcy/modelu (null = dowolny WxH, OpenAI). */
export function aspectsFor(provider, model) {
  if (provider === "openai") return null;
  if (provider === "gemini") return getModel("gemini", model)?.aspects ?? ASPECTS_BASE;
  return ASPECTS_BASE;
}

/**
 * Powiększ prostokąt (nigdy nie zmniejszaj) do proporcji `ratio` (w/h), symetrycznie wokół środka; potem przesuń, by
 * mieścił się w `bounds` (gdy się da: większy od bounds zostaje wyśrodkowany na bounds). Wynik w całych px.
 */
export function expandToAspect(rect, ratio, bounds) {
  let w = rect.width, h = rect.height;
  if (w / h < ratio) w = h * ratio; else h = w / ratio;
  w = Math.ceil(w); h = Math.ceil(h);
  if (ratio >= 1) h = Math.max(rect.height, Math.round(w / ratio)); else w = Math.max(rect.width, Math.round(h * ratio));
  let x = Math.round(rect.x + rect.width / 2 - w / 2), y = Math.round(rect.y + rect.height / 2 - h / 2);
  if (bounds) {
    x = w <= bounds.width ? clamp(x, bounds.x, bounds.x + bounds.width - w) : Math.round(bounds.x + bounds.width / 2 - w / 2);
    y = h <= bounds.height ? clamp(y, bounds.y, bounds.y + bounds.height - h) : Math.round(bounds.y + bounds.height / 2 - h / 2);
    // przesunięcie nie może odsłonić zaznaczenia
    x = Math.min(x, rect.x); y = Math.min(y, rect.y);
    x = Math.max(x, rect.x + rect.width - w); y = Math.max(y, rect.y + rect.height - h);
  }
  return { x, y, width: w, height: h };
}

/** Gemini imageSize: najmniejszy z modelu >= dłuższy bok, nie większy niż `cap` (konfiguracja typu). */
export function geminiSizeFor(model, longEdge, cap = "1K") {
  const sizes = getModel("gemini", model)?.sizes ?? ["1K"];
  const capIdx = GEMINI_ORDER.indexOf(cap);
  const allowed = sizes.filter((s) => capIdx < 0 || GEMINI_ORDER.indexOf(s) <= capIdx);
  const list = allowed.length ? allowed : [sizes[0]];
  return list.find((s) => GEMINI_PX[s] >= longEdge) ?? list[list.length - 1];
}

/**
 * Otoczenie zaznaczenia przed dopasowaniem proporcji: prostokąt `factor`× szerszy i wyższy wokół środka zaznaczenia,
 * PRZYCIĘTY do `bounds` (nie przesuwany), zawsze zawierający zaznaczenie. Przy krawędzi płótna zaznaczenie nie jest
 * wtedy pośrodku (pozycję liczy `selIn`).
 */
export function contextRect(bbox, bounds, factor = CONTEXT_FACTOR) {
  const f = Math.max(1, num(factor, CONTEXT_FACTOR));
  const cx = bbox.x + bbox.width / 2, cy = bbox.y + bbox.height / 2;
  const w = bbox.width * f, h = bbox.height * f;
  const full = { x: Math.round(cx - w / 2), y: Math.round(cy - h / 2), width: Math.round(w), height: Math.round(h) };
  let r = bounds ? intersect(full, bounds) ?? { ...bbox } : full;
  // zaznaczenie (nawet wystające poza bounds) zawsze w całości w środku
  const x0 = Math.min(r.x, bbox.x), y0 = Math.min(r.y, bbox.y);
  const x1 = Math.max(r.x + r.width, bbox.x + bbox.width), y1 = Math.max(r.y + r.height, bbox.y + bbox.height);
  r = { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
  const clipped = r.width !== full.width || r.height !== full.height || r.x !== full.x || r.y !== full.y;
  return { rect: r, full, clipped };
}

/** Położenie `bbox` w prostokącie `region` w ułamkach 0..1 (x0,y0 = lewy górny róg, x1,y1 = prawy dolny). */
export function selIn(bbox, region) {
  return {
    x0: (bbox.x - region.x) / region.width, y0: (bbox.y - region.y) / region.height,
    x1: (bbox.x + bbox.width - region.x) / region.width, y1: (bbox.y + bbox.height - region.y) / region.height
  };
}

/**
 * Plan wysyłanego obrazu (jedynego). Region = otoczenie zaznaczenia (`contextRect`) powiększone TYLKO do proporcji,
 * które model naprawdę zwraca (OpenAI: rozmiar po regułach API; Gemini/OpenRouter: najbliższy dozwolony aspekt),
 * w granicach płótna, nigdy nie odsłaniając otoczenia; dzięki temu wynik da się dokładnie odwzorować na scenę.
 * Rozmiar: OpenAI = px sceny regionu (bez powiększania), ograniczone dłuższym bokiem typu i regułami API, więc
 * zaznaczenie ma swoją natywną rozdzielczość, o ile region mieści się w limicie; Gemini: najmniejszy imageSize
 * ≥ dłuższy bok regionu (≤ limit typu); OpenRouter: 1024.
 * @param {object} p
 * @param {{x:number,y:number}[]} p.points  kształt (px sceny)
 * @param {{x,y,width,height}} [p.bounds]  gdzie region może leżeć (canvas.dimensions.rect)
 * @param {{provider:string, model:string, width:number, height:number, imageSize?:string}} p.cfg  konfiguracja typu
 * @param {number} [p.factor]  współczynnik otoczenia (domyślnie 2)
 * @returns {{bbox, context, region, request:{width,height,aspect?:string,imageSize?:string}, edit:{width,height},
 *   ratio:number, sel:{x0,y0,x1,y1}, factor:number, clipped:boolean}}
 */
export function planRegion({ points, bounds, cfg, factor = CONTEXT_FACTOR }) {
  const bbox = bboxOf(points);
  const ctx = contextRect(bbox, bounds, factor);
  const base = ctx.rect;
  const cap = Math.max(256, num(Math.max(num(cfg?.width, 1024), num(cfg?.height, 1024)), 2048));
  const provider = cfg?.provider ?? "openai";
  let request, ratio, edit;
  if (provider === "openai") {
    // rozmiar = otoczenie w px sceny, ograniczone limitem typu, potem reguły API (×16, < 2,9:1, min/max pikseli)
    const k = Math.min(1, cap / Math.max(base.width, base.height));
    const n = normalizeOpenAISize(base.width * k, base.height * k);
    request = { width: n.width, height: n.height };
    ratio = n.width / n.height;
    edit = { width: n.width, height: n.height };   // wysyłany obraz = rozmiar żądania (wynik 1:1 z wejściem)
  } else {
    const aspect = nearestAspect(base.width / base.height, aspectsFor(provider, cfg?.model));
    ratio = parseAspect(aspect);
    request = { aspect, width: 0, height: 0 };
    if (provider === "gemini") request.imageSize = geminiSizeFor(cfg?.model, Math.max(base.width, base.height), cfg?.imageSize ?? "1K");
    const long = provider === "gemini" ? Math.min(GENERIC_EDIT_EDGE, GEMINI_PX[request.imageSize] ?? 1024) : 1024;
    request.width = ratio >= 1 ? long : Math.round(long * ratio);
    request.height = ratio >= 1 ? Math.round(long / ratio) : long;
    edit = { width: request.width, height: request.height };
  }
  const region = expandToAspect(base, ratio, bounds);
  if (provider !== "openai") {
    // wymiary wysyłanego obrazu są tu dowolne: mały region nie potrzebuje 1536 px (najwyżej px sceny, min. 512)
    const long = Math.min(Math.max(edit.width, edit.height), Math.max(512, Math.max(region.width, region.height)));
    edit = ratio >= 1 ? { width: long, height: Math.max(1, Math.round(long / ratio)) } : { width: Math.max(1, Math.round(long * ratio)), height: long };
  }
  return { bbox, context: base, region, request, edit, ratio, sel: selIn(bbox, region), factor: num(factor, CONTEXT_FACTOR), clipped: ctx.clipped };
}

/**
 * Obrys zaznaczenia w obrazie w×h (px obrazu): 4 pasy tuż POZA zaznaczeniem, więc żaden czerwony piksel nie leży
 * w zaznaczeniu. Granice zaznaczenia zaokrąglone NA ZEWNĄTRZ (floor/ceil), grubość = max(OUTLINE_MIN,
 * round(OUTLINE_FRAC × dłuższy bok)); pasy przycięte do obrazu (zaznaczenie przy krawędzi płótna = brak pasa).
 * @returns {{lw:number, inner:{x0,y0,x1,y1}, bands:{x,y,width,height}[]}}
 */
export function outlineBands(sel, w, h) {
  const lw = Math.max(OUTLINE_MIN, Math.round(OUTLINE_FRAC * Math.max(w, h)));
  const ix0 = Math.floor(clamp(sel.x0, 0, 1) * w + 1e-6), iy0 = Math.floor(clamp(sel.y0, 0, 1) * h + 1e-6);
  const ix1 = Math.ceil(clamp(sel.x1, 0, 1) * w - 1e-6), iy1 = Math.ceil(clamp(sel.y1, 0, 1) * h - 1e-6);
  const raw = [
    { x: ix0 - lw, y: iy0 - lw, width: ix1 - ix0 + 2 * lw, height: lw },   // góra
    { x: ix0 - lw, y: iy1, width: ix1 - ix0 + 2 * lw, height: lw },        // dół
    { x: ix0 - lw, y: iy0, width: lw, height: iy1 - iy0 },                 // lewo
    { x: ix1, y: iy0, width: lw, height: iy1 - iy0 }                       // prawo
  ];
  const img = { x: 0, y: 0, width: w, height: h };
  return { lw, inner: { x0: ix0, y0: iy0, x1: ix1, y1: iy1 }, bands: raw.map((b) => intersect(b, img)).filter(Boolean) };
}

/** Położenie zaznaczenia w obrazie słowami (pole {pos}): "from 25% to 75% of its width and from 25% to 75% of its height". */
export function positionText(sel) {
  const p = (v) => `${Math.round(clamp(v, 0, 1) * 100)}%`;
  return `from ${p(sel.x0)} to ${p(sel.x1)} of its width and from ${p(sel.y0)} to ${p(sel.y1)} of its height`;
}

// ---------- koszt wejścia ----------

/** Obrazy wejściowe AI Tile: jeden (otoczenie z obrysem). */
export const INPUT_IMAGES = 1;

/**
 * Szacunek tokenów obrazu wejściowego (reguły OpenAI z image-cost.mjs; inni dostawcy: null). Obraz idzie bez zmniejszania.
 * @returns {{images:number, tokens:number|null, sent:{width,height}}}
 */
export function inputEstimate(cfg, edit) {
  const sent = { width: edit.width, height: edit.height };
  if (rulesFor(cfg?.provider ?? "openai", cfg?.model) !== "openai") return { images: INPUT_IMAGES, tokens: null, sent };
  return { images: INPUT_IMAGES, tokens: openaiInputTokens(edit.width, edit.height).tokens, sent };
}

// ---------- wynik modelu -> plik kafelka ----------

/**
 * Część wyniku odpowiadająca regionowi: przy różnicy proporcji > tol (1 %) środek wyniku przycięty do oczekiwanych
 * proporcji (model zwykle trzyma kadr wyśrodkowany). @returns {{sx,sy,sw,sh}} w px wyniku
 */
export function resultCrop(resultW, resultH, ratio, tol = 0.01) {
  const r = resultW / resultH;
  if (Math.abs(Math.log(r / ratio)) <= tol) return { sx: 0, sy: 0, sw: resultW, sh: resultH };
  if (r > ratio) { const sw = Math.round(resultH * ratio); return { sx: Math.round((resultW - sw) / 2), sy: 0, sw, sh: resultH }; }
  const sh = Math.round(resultW / ratio);
  return { sx: 0, sy: Math.round((resultH - sh) / 2), sw: resultW, sh };
}

/**
 * Jak wyciąć zaznaczenie z wyniku do pliku kafelka. Wynik (kadr `crop`) = region; zaznaczenie `bbox` leży w nim
 * w znanym miejscu, więc źródło = dokładnie prostokąt zaznaczenia w px wyniku (`sx..sx+sw`), cel = cały plik.
 * Skala pliku s = px wyniku na px sceny, ograniczona `maxEdge` pliku; plik ma wymiary bbox × s.
 * @returns {{scale:number, out:{width,height}, draw:{sx,sy,sw,sh,dx,dy,dw,dh}}}
 */
export function tileRaster({ bbox, region, resultW, resultH, ratio, maxEdge = 4096 }) {
  const crop = resultCrop(resultW, resultH, ratio ?? region.width / region.height);
  const kx = crop.sw / region.width, ky = crop.sh / region.height;   // px wyniku na px sceny
  let s = kx;
  const longOut = Math.max(bbox.width, bbox.height) * s;
  if (maxEdge > 0 && longOut > maxEdge) s *= maxEdge / longOut;
  const out = { width: Math.max(1, Math.round(bbox.width * s)), height: Math.max(1, Math.round(bbox.height * s)) };
  return {
    scale: s,
    out,
    draw: {
      sx: crop.sx + (bbox.x - region.x) * kx, sy: crop.sy + (bbox.y - region.y) * ky, sw: bbox.width * kx, sh: bbox.height * ky,
      dx: 0, dy: 0, dw: out.width, dh: out.height
    }
  };
}

/**
 * Alfa kafelka z miękką krawędzią DO ŚRODKA: prostokąt pliku zwężony o połowę krawędzi i rozmyty (sigma = 1/4
 * krawędzi), więc alfa ≈ 0 na brzegu pliku i 1 w odległości `featherPx` od brzegu. 0 = ostro (cały plik).
 * @returns {{x,y,width,height,blur:number}} w px pliku
 */
export function alphaRect(out, featherPx) {
  const f = Math.max(0, Math.min(num(featherPx, 0), Math.min(out.width, out.height) / 2));
  if (f < 0.5) return { x: 0, y: 0, width: out.width, height: out.height, blur: 0 };
  return { x: f / 2, y: f / 2, width: out.width - f, height: out.height - f, blur: f / 4 };
}

// ---------- W9: kafelek powiększony o zmiany modelu poza obrysem ----------

/**
 * Model (test właściciela, gpt-image-2.6-flare) przemalowuje obiekty przecinające obrys w całości, także poza nim; kafelek
 * przycięty do zaznaczenia gubił tę część i zostawał szew. Porównanie wysłanego obrazu z wynikiem POZA strefą obrysu
 * (zaznaczenie + obrys + margines) na uśrednionych komórkach, próg adaptacyjny do ogólnego szumu modelu, tylko skupiska
 * dotykające strefy obrysu; kafelek = prostokąt zaznaczenia ∪ te skupiska.
 *   cell     px obrazu analizy na komórkę (średnia w komórce = rozmycie; drobny szum znika)
 *   minDiff  najmniejsza średnia różnica komórki (0..255, średnia z |dR|,|dG|,|dB|) uznawana za zmianę
 *   noiseK   próg = max(minDiff, mediana + noiseK × MAD) różnic komórek poza strefą (model zmienia wszystko troszkę)
 *   minCells skupisko mniejsze (w komórkach ponad progiem) = szum
 *   bandK    strefa pominięta = zaznaczenie poszerzone o bandK × grubość obrysu + 1 px (czerwony obrys znika w wyniku)
 */
export const EXPAND_DEFAULTS = Object.freeze({ cell: 4, minDiff: 20, noiseK: 6, minCells: 3, bandK: 2 });
/** Dłuższy bok obrazu analizy (wysłany obraz i wynik zmniejszone do tego rozmiaru przed porównaniem). */
export const EXPAND_ANALYSIS_EDGE = 512;

const median = (arr) => {
  if (!arr.length) return 0;
  const s = Float64Array.from(arr).sort();
  const i = s.length >> 1;
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
};

/**
 * Czysta analiza różnic (bez canvas). `a` = wysłany obraz, `b` = wynik modelu w tym samym kadrze i rozmiarze w×h (RGBA).
 * @param {{a:ArrayLike<number>, b:ArrayLike<number>, w:number, h:number, sel:{x0,y0,x1,y1}, lw?:number, opts?:object}} p
 *   sel = zaznaczenie w ułamkach 0..1 obrazu; lw = grubość obrysu w px TEGO obrazu
 * @returns {{changed:boolean, rect:{x0,y0,x1,y1}, threshold:number, noise:{median:number, mad:number},
 *   components:{x0,y0,x1,y1,cells:number,touch:boolean,kept:boolean}[]}}  rect w ułamkach (zawsze zawiera `sel`),
 *   components w px obrazu
 */
export function expandFromDiff({ a, b, w, h, sel, lw = 1, opts = {} }) {
  const o = { ...EXPAND_DEFAULTS, ...opts };
  const cs = Math.max(1, Math.round(o.cell));
  const gw = Math.ceil(w / cs), gh = Math.ceil(h / cs), n = gw * gh;
  const sx0 = Math.floor(clamp(sel.x0, 0, 1) * w + 1e-6), sy0 = Math.floor(clamp(sel.y0, 0, 1) * h + 1e-6);
  const sx1 = Math.ceil(clamp(sel.x1, 0, 1) * w - 1e-6), sy1 = Math.ceil(clamp(sel.y1, 0, 1) * h - 1e-6);
  const m = Math.ceil(Math.max(0, num(lw, 1)) * o.bandK) + 1;
  const ex0 = sx0 - m, ey0 = sy0 - m, ex1 = sx1 + m, ey1 = sy1 + m;
  const diff = new Float32Array(n), valid = new Uint8Array(n), exc = new Uint8Array(n);
  for (let cy = 0; cy < gh; cy++) {
    for (let cx = 0; cx < gw; cx++) {
      const i = cy * gw + cx;
      const px0 = cx * cs, py0 = cy * cs, px1 = Math.min(w, px0 + cs), py1 = Math.min(h, py0 + cs);
      let sum = 0, cnt = 0, tot = 0;
      for (let y = py0; y < py1; y++) {
        const inY = y >= ey0 && y < ey1;
        for (let x = px0; x < px1; x++) {
          tot++;
          if (inY && x >= ex0 && x < ex1) { exc[i] = 1; continue; }
          const k = (y * w + x) * 4;
          sum += (Math.abs(a[k] - b[k]) + Math.abs(a[k + 1] - b[k + 1]) + Math.abs(a[k + 2] - b[k + 2])) / 3;
          cnt++;
        }
      }
      if (cnt >= tot * 0.25 && cnt > 0) { valid[i] = 1; diff[i] = sum / cnt; }
    }
  }
  // szum modelu: komórki w całości poza strefą
  const outside = [];
  for (let i = 0; i < n; i++) if (valid[i] && !exc[i]) outside.push(diff[i]);
  const med = median(outside);
  const mad = median(outside.map((v) => Math.abs(v - med)));
  const threshold = Math.max(o.minDiff, med + o.noiseK * mad);
  const sig = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (valid[i] && diff[i] > threshold) sig[i] = 1;
  // domknięcie o 1 komórkę (rozdarte przez przemalowanie skupisko = jedno); komórka strefy obrysu przy zmianie -> „dotyka”
  const dil = new Uint8Array(n);
  for (let cy = 0; cy < gh; cy++) for (let cx = 0; cx < gw; cx++) {
    if (!sig[cy * gw + cx]) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = cx + dx, y = cy + dy;
      if (x >= 0 && y >= 0 && x < gw && y < gh) dil[y * gw + x] = 1;
    }
  }
  const seen = new Uint8Array(n), components = [];
  // skupiska w px; zaznaczenie dołączane niżej w DOKŁADNYCH ułamkach (zaokrąglenie do px analizy nie może go poszerzyć)
  let rx0 = Infinity, ry0 = Infinity, rx1 = -Infinity, ry1 = -Infinity, changed = false;
  for (let s = 0; s < n; s++) {
    if (!dil[s] || seen[s]) continue;
    const stack = [s];
    seen[s] = 1;
    let cells = 0, touch = false, c0 = Infinity, r0 = Infinity, c1 = -Infinity, r1 = -Infinity;
    while (stack.length) {
      const i = stack.pop();
      const cx = i % gw, cy = (i / gw) | 0;
      if (exc[i]) touch = true;
      if (sig[i]) { cells++; c0 = Math.min(c0, cx); r0 = Math.min(r0, cy); c1 = Math.max(c1, cx); r1 = Math.max(r1, cy); }
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const x = cx + dx, y = cy + dy;
        if (x < 0 || y < 0 || x >= gw || y >= gh) continue;
        const j = y * gw + x;
        if (dil[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
      }
    }
    if (!cells) continue;
    const comp = { x0: c0 * cs, y0: r0 * cs, x1: Math.min(w, (c1 + 1) * cs), y1: Math.min(h, (r1 + 1) * cs), cells, touch, kept: false };
    comp.kept = touch && cells >= o.minCells;
    if (comp.kept) {
      changed = true;
      rx0 = Math.min(rx0, comp.x0); ry0 = Math.min(ry0, comp.y0); rx1 = Math.max(rx1, comp.x1); ry1 = Math.max(ry1, comp.y1);
    }
    components.push(comp);
  }
  const rect = changed
    ? { x0: Math.max(0, rx0) / w, y0: Math.max(0, ry0) / h, x1: Math.min(w, rx1) / w, y1: Math.min(h, ry1) / h }
    : { x0: clamp(sel.x0, 0, 1), y0: clamp(sel.y0, 0, 1), x1: clamp(sel.x1, 0, 1), y1: clamp(sel.y1, 0, 1) };
  if (changed) {   // zaznaczenie zawsze w całości (zaokrąglenie do px nie może go uciąć)
    rect.x0 = Math.min(rect.x0, clamp(sel.x0, 0, 1)); rect.y0 = Math.min(rect.y0, clamp(sel.y0, 0, 1));
    rect.x1 = Math.max(rect.x1, clamp(sel.x1, 0, 1)); rect.y1 = Math.max(rect.y1, clamp(sel.y1, 0, 1));
  }
  return { changed, rect, threshold, noise: { median: med, mad }, components };
}

/**
 * Ułamki obrazu (`frac` z expandFromDiff) -> prostokąt kafelka w px sceny: zaznaczenie `bbox` ∪ zmiany, na
 * POWIĘKSZONYCH bokach dodatkowo `pad` px sceny (miękka krawędź leży wtedy na niezmienionej mapie), zaokrąglone na
 * zewnątrz, przycięte do regionu (wysłany obraz) i `bounds` (płótno), nigdy mniejsze niż `bbox`. Bok rośnie dopiero
 * od `minGrow` px sceny (mniej = zaokrąglenia).
 * @returns {{rect:{x,y,width,height}, expanded:boolean, grow:{left,top,right,bottom}}}
 */
export function expandTileRect({ bbox, region, frac, bounds, pad = 0, minGrow = 2 }) {
  const lim = (bounds ? intersect(region, bounds) : region) ?? region;
  const fx = (f) => region.x + clamp(f, 0, 1) * region.width, fy = (f) => region.y + clamp(f, 0, 1) * region.height;
  const bx1 = bbox.x + bbox.width, by1 = bbox.y + bbox.height;
  const p = Math.max(0, num(pad, 0));
  let x0 = bbox.x, y0 = bbox.y, x1 = bx1, y1 = by1;
  if (frac) {
    const cx0 = Math.floor(fx(frac.x0)), cy0 = Math.floor(fy(frac.y0)), cx1 = Math.ceil(fx(frac.x1)), cy1 = Math.ceil(fy(frac.y1));
    if (bbox.x - cx0 >= minGrow) x0 = Math.max(lim.x, cx0 - p);
    if (bbox.y - cy0 >= minGrow) y0 = Math.max(lim.y, cy0 - p);
    if (cx1 - bx1 >= minGrow) x1 = Math.min(lim.x + lim.width, cx1 + p);
    if (cy1 - by1 >= minGrow) y1 = Math.min(lim.y + lim.height, cy1 + p);
  }
  x0 = Math.min(x0, bbox.x); y0 = Math.min(y0, bbox.y); x1 = Math.max(x1, bx1); y1 = Math.max(y1, by1);
  const grow = { left: bbox.x - x0, top: bbox.y - y0, right: x1 - bx1, bottom: y1 - by1 };
  return {
    rect: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 },
    expanded: grow.left > 0 || grow.top > 0 || grow.right > 0 || grow.bottom > 0,
    grow
  };
}

/** Punkty kształtu w układzie prostokąta `rect` przeskalowanego o `scale` (maska, kontekst, plik kafelka). */
export function pointsIn(points, rect, scale = 1, scaleY = scale) {
  return points.map((p) => ({ x: (p.x - rect.x) * scale, y: (p.y - rect.y) * scaleY }));
}

// ---------- co trafia na wysyłany obraz (render canvas.primary) ----------

/**
 * W8: warstwy moinen-maps w canvas.primary, które SĄ mapą (zostają na obrazie): 240 malowana woda, 245 drogi.
 * W8 (właściciel, po teście na The Warehouse): 247 NIE idzie do modelu. To cała warstwa zniszczeń moinen-maps
 * (destruction/display.mjs `layer(247)`: obiekty uszkodzeń - gruz, kratery, spalenizna, zalane dziury, rysy, cięcia -
 * plus ich statyczny cache i „gumki” z czystą mapą); nic z mapy w stanie nienaruszonym tam nie leży (tło sceny
 * destruction nie zmienia), więc bez 247 model widzi czystą mapę, a nie gruz jako jej część.
 * Reszta tej grupy to efekty / znaczniki / interfejs: 247 zniszczenia (j.w.),
 * 248 odbicia w wodzie i odłamki, 249 cząstki zniszczeń, 250 dzielnice (nakładka), 251 poświaty świateł, 252/253,
 * 255 auta i zmarszczki wody, 256/750/800 ogień i dym, 258 strefy (numery, ikony, podświetlenia), 705 zanurzenie,
 * 801 para, 819-825 presety (rakiety, błyskawice...), 990-1000 pogoda, 100 życie sceny Orbita (gwiazdy, chmury),
 * a także rysunki, Sequencer / pixel-vfx i wszystko z innych modułów.
 */
export const CAPTURE_MAP_LAYERS = Object.freeze([240, 245]);

/**
 * Czy dziecko canvas.primary narysować na wysyłanym obrazie. Właściciel (W8): do modelu idzie WYŁĄCZNIE mapa (tło sceny
 * + warstwy mapy moinen-maps) i kafelki w rejonie. Kafelki: wszystkie poniżej „overhead” (elewacja < foregroundElevation),
 * także UKRYTE przed graczami (MG je widzi i buduje z nich mapę; nowy AI Tile jest ukryty), w swojej kolejności
 * (elewacja, sort) i z alfą dokumentu. Nigdy: pierwszy plan / dachy, tokeny, pogoda, efekty, VFX, ogień, dym, znaczniki
 * stref, pinezki, rysunki, światła i wszystko nieznane.
 * @param {{kind:"background"|"foreground"|"tile"|"token"|"weather"|"other", sortLayer?:number, elevation?:number,
 *          overhead?:boolean}} c
 */
export function captureInclude(c) {
  switch (c?.kind) {
    case "background": return true;
    case "tile": return !c.overhead;
    case "foreground": case "token": case "weather": return false;
    default: return CAPTURE_MAP_LAYERS.includes(num(c?.sortLayer, NaN)) && num(c?.elevation, 0) === 0;
  }
}

// ---------- Tile ----------

/**
 * Dane Tile: bbox kształtu w px sceny, rotacja 0, elewacja `elevation` (domyślnie 0), sort nad kafelkami tej elewacji.
 * v14: x/y Tile to punkt KOTWICY kształtu (`texture.anchorX/Y`, domyślnie 0.5 = środek), nie lewy górny róg
 * (sprawdzone na żywo, lane 8: x/y = róg dało kafelek przesunięty o pół rozmiaru). Kotwica podana jawnie.
 * W9 (lane 8): Foundry zaokrągla Tile x/y do całych px, więc przy NIEPARZYSTYM boku środek (np. 2062,5) przesuwał kafelek
 * o pół piksela; wtedy kotwica = floor(bok/2)/bok (x/y całkowite, lewy górny róg dokładnie w bbox), przy parzystym 0.5.
 * @param {{x,y,width,height}} bbox
 * W8: `hidden` (domyślnie true): nowy kafelek widzi tylko MG (półprzezroczysty), gracze dopiero po odkryciu.
 * @param {{elevation?:number, sort?:number}[]} existing  kafelki sceny
 */
export function tileData({ bbox, src, existing = [], elevation = 0, hidden = true, flags }) {
  const same = existing.filter((t) => num(t.elevation, 0) === elevation).map((t) => num(t.sort, 0));
  const sort = same.length ? Math.max(...same) + 1 : 0;
  const hw = Math.floor(bbox.width / 2), hh = Math.floor(bbox.height / 2);
  return {
    x: bbox.x + hw, y: bbox.y + hh, width: bbox.width, height: bbox.height,
    rotation: 0, elevation, sort, hidden: !!hidden,
    texture: { src, anchorX: bbox.width > 0 ? hw / bbox.width : 0.5, anchorY: bbox.height > 0 ? hh / bbox.height : 0.5 },
    ...(flags ? { flags } : {})
  };
}

// ---------- prompt ----------

/** Szablon promptu z polami {description} {grid} {distance} {units} {scene} {guide} {mask} {pos} {view} {scale}; `vars.mode` = tryb sceny ("map" domyślnie, "totm"). */
export function renderTilePrompt(template, vars = {}) {
  const mode = vars.mode === "totm" ? "totm" : "map";
  const grid = String(Math.round(num(vars.grid, 0)) || "?");
  const v = {
    description: String(vars.description ?? "").trim().replace(/[.\s]+$/, ""),
    grid,
    distance: String(vars.distance ?? ""),
    units: String(vars.units ?? ""),
    view: TILE_VIEWS[mode],
    scale: mode === "map" ? `one grid square is about ${grid} px, which is ${vars.distance ?? ""} ${vars.units ?? ""}` : "",
    scene: String(vars.scene ?? ""),
    guide: String(vars.guide ?? ""),
    mask: String(vars.mask ?? ""),
    pos: String(vars.pos ?? ""),
    name: String(vars.scene ?? ""),
    type: "map tile"
  };
  let t = String(template || DEFAULT_TILE_PROMPT);
  // a GM's own template without {guide}: the sketch sentence still reaches the model, at the end
  if (v.guide && !t.includes("{guide}")) t += " {guide}";
  // the same for the freehand mask sentence (tile-mask.mjs)
  if (v.mask && !t.includes("{mask}")) t += " {mask}";
  return t.replace(/\{(description|grid|distance|units|scene|guide|mask|pos|name|type|view|scale)\}/g, (_, k) => v[k])
    .replace(/\(\s*\)/g, "").replace(/\s{2,}/g, " ").replace(/\s+([.,])/g, "$1").trim();
}

/** Rozmiar pola siatki w px OBRAZU 1: grid.size × (szer. obrazu / szer. regionu). */
export const gridInEdit = (gridSize, edit, region) => num(gridSize, 100) * (edit.width / region.width);

/** Dane geometrii zapisywane w batchu (małe: punkty względem bbox, zaokrąglone do 0,1 px). */
/** `mask` = already packed freehand mask (tile-mask.mjs packMask; relative to bbox) or null: the batch applies the same mask. */
export function packGeometry({ sceneId, bbox, region, ratio, points, feather, mask = null, levelId = "" }) {
  return {
    sceneId, bbox, region, ratio: Math.round(ratio * 1e6) / 1e6, feather: num(feather, 0),
    points: points.map((p) => [Math.round((p.x - bbox.x) * 10) / 10, Math.round((p.y - bbox.y) * 10) / 10]),
    ...(mask ? { mask } : {}), ...(levelId ? { levelId } : {})
  };
}

export function unpackGeometry(g) {
  return { ...g, points: (g?.points ?? []).map(([x, y]) => ({ x: x + g.bbox.x, y: y + g.bbox.y })) };
}

// ---------- szkic-wskazówka (niebieskie kreski, właściciel 2026-11-27) ----------
// Kreska = {w, pts:[[x,y], ...]} w px SCENY (w = grubość w px sceny). Szkic należy do prostokąta: przesunięcie
// prostokąta przesuwa kreski; na obrazie i na mapie kreski są przycinane do prostokąta (zaznaczenia).

const r1 = (v) => Math.round(v * 10) / 10;

/** Czyste, ograniczone kreski (z formularza / zapisu / API): liczby skończone, w > 0, co najmniej jeden punkt. */
export function normalizeStrokes(list) {
  const out = [];
  for (const s of Array.isArray(list) ? list : []) {
    const w = Number(s?.w);
    if (!(w > 0) || !Number.isFinite(w)) continue;
    const pts = [];
    for (const p of Array.isArray(s?.pts) ? s.pts : []) {
      const x = Number(Array.isArray(p) ? p[0] : p?.x), y = Number(Array.isArray(p) ? p[1] : p?.y);
      if (Number.isFinite(x) && Number.isFinite(y)) pts.push([r1(x), r1(y)]);
      if (pts.length >= GUIDE_MAX_POINTS) break;
    }
    if (pts.length) out.push({ w: r1(Math.min(w, 4096)), pts });
    if (out.length >= GUIDE_MAX_STROKES) break;
  }
  return out;
}

/** Czy odcinek a-b przecina prostokąt [x0,x1]×[y0,y1] (Liang-Barsky). */
function segHitsRect(ax, ay, bx, by, x0, y0, x1, y1) {
  let t0 = 0, t1 = 1;
  const dx = bx - ax, dy = by - ay;
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; } else { if (t < t0) return false; if (t < t1) t1 = t; }
    return true;
  };
  return clip(-dx, ax - x0) && clip(dx, x1 - ax) && clip(-dy, ay - y0) && clip(dy, y1 - ay);
}

/** Czy kreska (z grubością) dotyka prostokąta `rect` (px sceny). */
export function strokeTouchesRect(s, rect) {
  const h = (Number(s?.w) || 0) / 2;
  const x0 = rect.x - h, y0 = rect.y - h, x1 = rect.x + rect.width + h, y1 = rect.y + rect.height + h;
  const pts = s?.pts ?? [];
  if (pts.length === 1) return segHitsRect(pts[0][0], pts[0][1], pts[0][0], pts[0][1], x0, y0, x1, y1);
  for (let i = 1; i < pts.length; i++) if (segHitsRect(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], x0, y0, x1, y1)) return true;
  return false;
}

/** Kreski, które coś rysują w prostokącie (tylko one idą do modelu). */
export const strokesIn = (strokes, rect) => (strokes ?? []).filter((s) => strokeTouchesRect(s, rect));

/** Czy szkic idzie do modelu: przełącznik włączony i choć jedna kreska w prostokącie. */
export const guideUsed = (opts, strokes, bbox) => opts?.guide !== false && strokesIn(strokes, bbox).length > 0;

/** Przesuń kreski (przesunięcie prostokąta). */
export const translateStrokes = (strokes, dx, dy) => (strokes ?? []).map((s) => ({ w: s.w, pts: s.pts.map(([x, y]) => [r1(x + dx), r1(y + dy)]) }));

/**
 * Kreski z px sceny na px wysyłanego obrazu (region -> [0,w]x[0,h]); grubość × skala, najmniej GUIDE_MIN_IMAGE_PX.
 * @returns {{w:number, pts:number[][]}[]}
 */
export function strokesToImage(strokes, region, w, h) {
  const sx = w / region.width, sy = h / region.height, k = (sx + sy) / 2;
  return (strokes ?? []).map((s) => ({
    w: Math.max(GUIDE_MIN_IMAGE_PX, s.w * k),
    pts: s.pts.map(([x, y]) => [(x - region.x) * sx, (y - region.y) * sy])
  }));
}

/**
 * Prostokąt kafelka po decyzji „przytnij do czerwonej ramki”: przycięty = zaznaczenie; bez przycięcia = prostokąt W9
 * (zaznaczenie ∪ zmiany modelu poza obrysem), jeśli analiza go dała. Czyste. Z maską odręczną (`masked`) zawsze
 * zaznaczenie: zmieniają się tylko piksele w masce.
 * @param {{tileRect:object, expansion?:{expanded:boolean, rect:object}|null, crop:boolean, masked?:boolean}} p
 */
export const tileRectFor = ({ tileRect, expansion, crop, masked = false }) => (!masked && !crop && expansion?.expanded && expansion.rect ? expansion.rect : tileRect);
