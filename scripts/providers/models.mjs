// Katalog modeli: możliwości (rozmiary, jakości, thinking) i ceny. Jedno źródło prawdy dla
// providerów, batcha i UI. Dane z oficjalnych stron OpenAI/Google (research 2026-10).
// Wszystko, co nie było sprawdzone z prawdziwym kluczem, jest oznaczone `unverified`.

// OpenAI: rodziny gpt-image-2.6 i gpt-image-2.5 (Flare i Sunburst); starsze modele GPT Image zostały usunięte z katalogu.
// W6-F: 2.6 (wydany 2026-11-04) jest domyślny. Id zweryfikowane na stronach modeli OpenAI (2026-11-18):
// https://developers.openai.com/api/docs/models/gpt-image-2.6-flare i .../gpt-image-2.6-sunburst — te same stawki co 2.5
// ($5 / $8 / $30 za 1M), Image API generations + edits: tak, Batch (/v1/batch): NIE, Responses: nie.
// Przewodnik (developers.openai.com/api/docs/guides/image-generation): 2.6 ma te same jakości (low..max, auto) i te same
// reguły rozmiaru co 2.5 (×16, 1:3–3:1, krawędź ≤ 3840, 655 360–8 294 400 px), bez dopisku „> 2560x1440 eksperymentalne”.
export const OPENAI_QUALITIES_25 = ["low", "medium", "high", "xhigh", "max", "auto"];
export const OPENAI_QUALITIES_26 = OPENAI_QUALITIES_25;

// Ceny za 1M tokenów (USD).
export const OPENAI_RATES = {
  sync: { textIn: 5, imageIn: 8, imageOut: 30 },
  batch: { textIn: 2.5, imageIn: 4, imageOut: 15 },
};

// gpt-image-2.5 (sunburst i flare mają TEN SAM koszt tokenowy przy tej samej jakości i rozmiarze).
// Tokeny wyjścia na obraz: NIEZALEŻNE POMIARY osób trzecich (nie dane OpenAI; OpenAI podaje tylko stawki za 1M tokenów
// i kalkulator, którego nie da się odczytać): tosea.ai (2048x1152, 41 wywołań), OneWave (1024x1024 high $0,0532),
// kirahina note.com (1536x1024 high 1372 tok.). Liczba tokenów NIE rośnie liniowo z pikselami (kwadrat 1024² jest droższy
// niż 2048x1152), więc nie skalujemy po polu: inne rozmiary idą krzywą outputShape (niżej), dopasowaną do naszych płatnych wywołań.
// Uczący się szacunek (cost-learning.mjs) ma pierwszeństwo po 3 próbkach z logu.
export const OPENAI_25_TOKENS = {
  low: 196, medium: 439, high: 1772, xhigh: 3122, max: 7024, auto: 1772, // 1024x1024, górna granica
};
// gpt-image-2.6 (Flare; Sunburst tyle samo przy low/medium, przy high +19 tok.): tokeny wyjścia 1024x1024 z podsumowania
// właściciela (pomiary osób trzecich, nie dane OpenAI; low / medium / high potwierdzone naszymi płatnymi wywołaniami 1024x1024:
// 824 / 1449 / 1758). Inne rozmiary: outputShape (niżej). auto = high.
// Uwaga: 2.6 przy low/medium jest ok. 4× droższy niż 2.5.
export const OPENAI_26_TOKENS = {
  low: 824, medium: 1449, high: 1756, xhigh: 3122, max: 7024, auto: 1756, // 1024x1024
};
/**
 * How a picture's output tokens follow its size (fix 2026-12-09: the window showed $0.0803 for a 2416x1744 high sketch paint
 * that was billed $0.099; the old rule, the 1024x1024 count flat up to ~2.4 Mpx then +90% by 4K, priced 2,243 output tokens for
 * the 2,574 billed, and 2,234 for the 3,569 a 2048x2048 high picture is billed). FITTED TO OUR OWN BILLED CALLS (usage
 * output_tokens in the call log, Data/ai-image-gen/_log 2026-10..12: 24 sizes from 720x912 to 2512x1680, 2.5 and 2.6, low /
 * medium / high, every one within 8%): tokens = tokens(1024x1024) x s^short x L^long x exp(aspect x ln(L/s)^2), s / L = the
 * shorter / longer side in units of 1024 px. The same curve for every quality and both families (1536x1024 / 1024x1024 =
 * 0.78 to 0.81 in all of them). Not measured: xhigh / max (the same curve is assumed) and sides over 2,560 px (extrapolated).
 */
export const OUTPUT_SHAPE = Object.freeze({ short: 1.388, long: -0.428, aspect: -0.23 });
/** tokens(width x height) / tokens(1024 x 1024) by OUTPUT_SHAPE (1 for a 1024 square). */
export function outputShape(width, height) {
  const w = Number(width) || 1024, h = Number(height) || 1024;
  const s = Math.log(Math.min(w, h) / 1024), L = Math.log(Math.max(w, h) / 1024), r = L - s;
  return Math.exp(OUTPUT_SHAPE.short * s + OUTPUT_SHAPE.long * L + OUTPUT_SHAPE.aspect * r * r);
}

/** Tabela tokenów wyjścia (1024x1024) dla id modelu OpenAI (także "openai/…" przez OpenRouter): 2.6 albo 2.5. */
export const openaiTokenTable = (modelId = "") => (/gpt-image-2\.6/i.test(String(modelId)) ? OPENAI_26_TOKENS : OPENAI_25_TOKENS);

function scaleTokens(table, quality, width, height) {
  return Math.round((table[quality] ?? table.medium) * outputShape(width, height));
}

/** Ostrożna liczba tokenów wyjścia obrazu dla gpt-image-2.5. */
export function openai25OutputTokens(quality, width, height) {
  return scaleTokens(OPENAI_25_TOKENS, quality, width, height);
}

/** Ostrożna liczba tokenów wyjścia obrazu dla modelu OpenAI (tabela wg rodziny 2.6 / 2.5). */
export function openaiOutputTokens(modelId, quality, width, height) {
  return scaleTokens(openaiTokenTable(modelId), quality, width, height);
}

/** Ostrożna cena SYNC obrazu OpenAI (USD): dolna granica szacunku i fallback, gdy odpowiedź nie ma `usage`. */
export function openaiPriceFloor(quality, width, height, modelId = "") {
  return openaiOutputTokens(modelId, quality, width, height) * OPENAI_RATES.sync.imageOut / 1e6;
}

/** Konserwatywny szacunek za obraz przez OpenRouter (brak cennika w kodzie): gpt-image/pro drogie, reszta tania. */
export function openrouterEstimate(modelId = "") {
  const m = String(modelId).toLowerCase();
  return m.startsWith("openai/") || m.includes("pro") ? 0.25 : 0.08;
}

const PRESETS_25 = ["1024x1024", "1536x1024", "1024x1536", "1536x864", "2048x2048"];

/** Every Gemini image size tier, smallest first (one list for the catalogue, the editors, tiles and upscale). */
export const GEMINI_SIZES = Object.freeze(["0.5K", "1K", "2K", "4K", "8K"]);
/** Edge of a square picture at each Gemini size tier (a tier fixes the pixel budget, the aspect only reshapes it). */
export const GEMINI_EDGE = Object.freeze({ "0.5K": 512, "1K": 1024, "2K": 2048, "4K": 4096, "8K": 8192 });

/** Najbliższy z dozwolonych aspektów ("w:h") dla zadanych wymiarów/aspektu. */
export function nearestAspect({ aspectRatio, width, height }, allowed) {
  let r;
  if (aspectRatio && /^\d+:\d+$/.test(aspectRatio)) {
    const [w, h] = aspectRatio.split(":").map(Number);
    r = w / h;
  } else if (width && height) r = width / height;
  else return allowed.includes("1:1") ? "1:1" : allowed[0];
  let best = allowed[0], bd = Infinity;
  for (const a of allowed) {
    const [w, h] = a.split(":").map(Number);
    const d = Math.abs(Math.log(w / h / r));
    if (d < bd) { bd = d; best = a; }
  }
  return best;
}

/**
 * The REAL pixel size of a Gemini picture per aspect and size tier (AI Studio image guide, "Aspect ratios and image size",
 * 2026-12-08): a tier is not a square edge reshaped (NB3 4:3 1K = 1152x864, checked on a real call 2026-12-08; 4:5 2K =
 * 1817x2272). Two tables: Nano Banana 3 ("nb3", 1K..8K) and the older models ("classic": 3.1 Flash Image 0.5K..4K; Nano
 * Banana 2.1, 2 Lite and Pro return the same rows for the tiers and aspects they have).
 */
const dimsTable = (sizes, rows) => Object.freeze(Object.fromEntries(rows.trim().split("\n").map((l) => {
  const [aspect, ...dims] = l.trim().split(/\s+/);
  return [aspect, Object.freeze(Object.fromEntries(dims.map((d, i) => [sizes[i], d.split("x").map(Number)])))];
})));
export const GEMINI_DIMS = Object.freeze({
  nb3: dimsTable(["1K", "2K", "4K", "8K"], `
    1:1 1024x1024 2048x2048 4096x4096 8192x8192
    1:4 512x2048 1024x4096 2048x8192 4096x16384
    1:8 352x2816 704x5632 1408x11264 2816x22528
    2:3 832x1248 1664x2496 3328x4992 6656x9984
    3:2 1248x832 2496x1664 4992x3328 9984x6656
    3:4 864x1152 1752x2336 3504x4672 7008x9344
    4:1 2048x512 4096x1024 8192x2048 16384x4096
    4:3 1152x864 2336x1752 4672x3504 9344x7008
    4:5 895x1120 1817x2272 3634x4544 7268x9088
    5:4 1120x895 2272x1817 4544x3634 9088x7268
    8:1 2816x352 5632x704 11264x1408 22528x2816
    9:16 756x1344 1530x2720 3060x5440 6120x10880
    16:9 1344x756 2720x1530 5440x3060 10880x6120
    21:9 1493x640 3061x1312 6122x2624 12244x5248`),
  classic: dimsTable(["0.5K", "1K", "2K", "4K"], `
    1:1 512x512 1024x1024 2048x2048 4096x4096
    1:4 256x1024 512x2048 1024x4096 2048x8192
    1:8 192x1536 384x3072 768x6144 1536x12288
    2:3 424x632 848x1264 1696x2528 3392x5056
    3:2 632x424 1264x848 2528x1696 5056x3392
    3:4 448x600 896x1200 1792x2400 3584x4800
    4:1 1024x256 2048x512 4096x1024 8192x2048
    4:3 600x448 1200x896 2400x1792 4800x3584
    4:5 464x576 928x1152 1856x2304 3712x4608
    5:4 576x464 1152x928 2304x1856 4608x3712
    8:1 1536x192 3072x384 6144x768 12288x1536
    9:16 384x688 768x1376 1536x2752 3072x5504
    16:9 688x384 1376x768 2752x1536 5504x3072
    21:9 792x168 1584x672 3168x1344 6336x2688`),
});

/**
 * Input tokens of one picture sent to a Gemini 3 image model (a reference, the sketch's schematic): 1,120 (the default
 * "high" media resolution; real call 2026-12-08: the 1536x1152 schematic = promptTokensDetails IMAGE 1120).
 */
export const GEMINI_REF_TOKENS = 1120;

const ASPECTS_BASE = ["1:1", "2:3", "3:2", "3:4", "4:3", "4:5", "5:4", "9:16", "16:9", "21:9"];
const ASPECTS_WIDE = [...ASPECTS_BASE, "1:4", "4:1", "1:8", "8:1"];

export const MODELS = {
  // The FIRST entry is the default model for new OpenAI types (defaultModelId, DEFAULT_CONFIG, provider switch, retired saves).
  openai: [
    {
      // W6-F default: Flare = OpenAI's "fast, high-quality everyday" variant, same token price as Sunburst, and the variant
      // the owner's cost summary is built on. No Batch API for 2.6 (OpenAI model page), so `batch: false`.
      id: "gpt-image-2.6-flare", label: "GPT Image 2.6 Flare", note: "flare26", family: "2.6", batch: false,
      // The guide's transparent-background sentence is model-agnostic (not repeated in the 2.6 section): not checked live for 2.6.
      transparent: true,
      qualities: OPENAI_QUALITIES_26, defaultQuality: "medium", presets: PRESETS_25, maxRefs: 16, // 16: reseller figure, unverified
    },
    {
      id: "gpt-image-2.6-sunburst", label: "GPT Image 2.6 Sunburst", note: "sunburst26", family: "2.6", batch: false,
      transparent: true, // as Flare 2.6 (unverified live)
      qualities: OPENAI_QUALITIES_26, defaultQuality: "medium", presets: PRESETS_25, maxRefs: 16,
    },
    {
      id: "gpt-image-2.5-flare", label: "GPT Image 2.5 Flare", note: "flare25", family: "2.5", batch: true, // default until W6-F
      transparent: true, // OpenAI image guide: both 2.5 models take background:"transparent" with output_format png/webp
      qualities: OPENAI_QUALITIES_25, defaultQuality: "medium", presets: PRESETS_25, maxRefs: 16,
    },
    {
      id: "gpt-image-2.5-sunburst", label: "GPT Image 2.5 Sunburst", note: "detailed", family: "2.5", batch: true, // same token cost as Flare, ~50% slower (independent tests)
      transparent: true, // same as Flare (OpenAI image guide)
      qualities: OPENAI_QUALITIES_25, defaultQuality: "medium", presets: PRESETS_25, maxRefs: 16,
    },
  ],
  // Gemini: the FIRST entry (Nano Banana 3, owner 2026-12-08) is the default for new Gemini types and provider switches.
  gemini: [
    {
      // Nano Banana 3 (2026-12-08; AI Studio model page + pricing page, Vertex guide): Interactions API and generateContent, Batch
      // API yes, no free tier, input limit 131,072 tokens. Same token rates as 2.1 ($1.50 in / $7.50 text+thinking / $30 image
      // per 1M; batch half); per image 1K $0.0336 (1,120 tok), 2K $0.0504 (1,680), 4K $0.113 (3,780), 8K $0.3402 (11,340).
      // 8K needs the v1beta API version (we use v1beta). Thinking minimal / medium (default) / high. Up to 14 references.
      // Native alpha: response_format.background "transparent" (Interactions) / image_config.background (generateContent).
      // Real calls 2026-12-08 (1K, medium): generateContent works; Interactions refused `delivery` (fixed, not re-sent yet).
      id: "gemini-nano-banana-3", label: "Nano Banana 3", note: "nb3",
      api: "interactions", // like 2.1: AI Studio's image guide shows Interactions; fallback -> generateContent
      // dense perception by prompt (metric depth, surface normals; lossless PNG asked): only this model, only Gemini directly
      // (the paid pilot of 2026-12-09 on Interactions; OpenRouter's image API cannot ask for PNG)
      perception: true,
      tier: "nb3", dims: "nb3", sizes: ["1K", "2K", "4K", "8K"], defaultSize: "1K",
      thinking: ["minimal", "medium", "high"], defaultThinking: "medium",
      // thinking tokens billed per picture (at the text-output rate), by level, when the size tier is not known (the per-tier
      // table `thoughtsBySize` below wins where it has the level and tier):
      // - medium: MEASURED, the real calls of 2026-12-08 (1,522 for a 47-token portrait prompt, 1,579 for a 3,212-token sketch
      //   prompt + schematic; the dearer one).
      // - high: ~9k at every tier (MEASURED at 4K 9,539 and 8K 9,039; fix 2026-12-09: was 9.3x medium per tier, which priced an
      //   8K high batch scene $0.365 against $0.2043 billed). The figure here is the ASSUMED value of the unmeasured tiers.
      // - minimal: NOT measured (assumed a quarter of medium).
      // Unmeasured figures hold until the log has real runs of that kind (the learned price then takes over).
      thoughts: { minimal: 400, medium: 1580, high: 9300 },
      // thinking per level x size tier (fix 2026-12-09, real NB3 calls; the level does not scale with the tier the same way):
      // - medium MEASURED at every tier (batch sketch paints 2026-12-08: 1K 1,522 / 1,579, 2K 899, 8K 5,580); 4K MEASURED n=4, the
      //   median 2,210 (sketch paint 1,026 + the three "Generuj scenę" 9:16 Batch runs of 2026-12-09: 3,377 / 2,443 / 1,976; the
      //   1,026 alone priced those runs 6-14% low);
      // - high MEASURED at 4K (9,539, batch alleys sketch paint) and 8K (9,039, batch "Generuj scenę" city block, 2:3); 1K and 2K
      //   NOT measured: ASSUMED ~9k like the measured tiers (`thoughts.high`).
      // A level missing here scales its `thoughts` figure by the default level's tier share (minimal: geminiThoughtTokens).
      thoughtsBySize: {
        medium: { "1K": 1580, "2K": 899, "4K": 2210, "8K": 5580 },
        high: { "1K": 9300, "2K": 9300, "4K": 9539, "8K": 9039 }
      },
      aspects: ASPECTS_WIDE, maxRefs: 14, modalities: ["TEXT", "IMAGE"],
      transparent: true,
      price: { "1K": 0.0336, "2K": 0.0504, "4K": 0.113, "8K": 0.3402 },
      batchPrice: { "1K": 0.0168, "2K": 0.0252, "4K": 0.0567, "8K": 0.1701 },
      tokens: { "1K": 1120, "2K": 1680, "4K": 3780, "8K": 11340 },
    },
    {
      // Per-image rows (AI Studio pricing page + gemini-nano-banana-2.1 model page, checked 2026-12-08): 1K 1,120 tok $0.0336,
      // 2K 1,680 $0.0504, 4K 3,780 $0.113 (was 3,767 here; 2,520 is the 3.1 Flash Image 4K row, not 2.1's); batch half.
      id: "gemini-nano-banana-2.1", label: "Nano Banana 2.1",
      api: "interactions", // dokumentacja pokazuje tylko Interactions API; fallback → generateContent
      tier: "nb21", sizes: ["1K", "2K", "4K"], defaultSize: "1K",
      thinking: ["minimal", "medium", "high"], defaultThinking: "medium",
      thoughts: { minimal: 400, medium: 1580, high: 3160 }, // NOT measured for 2.1 (any level): NB3's first guesses (same levels)
      aspects: ASPECTS_WIDE, maxRefs: 14, modalities: ["TEXT", "IMAGE"],
      price: { "1K": 0.0336, "2K": 0.0504, "4K": 0.113 },
      batchPrice: { "1K": 0.0168, "2K": 0.0252, "4K": 0.0567 },
      tokens: { "1K": 1120, "2K": 1680, "4K": 3780 },
    },
    {
      // Per-image rows (AI Studio pricing page + gemini-3.1-flash-image model page, checked 2026-12-08; $60/M image out):
      // 0.5K 747 tok $0.045, 1K 1,120 $0.067, 2K 1,680 $0.101, 4K 2,520 $0.151 (was 750 / 1,683 here). Batch rows not published
      // on those pages: half of Now kept.
      id: "gemini-3.1-flash-image", label: "Nano Banana 2", api: "generateContent",
      tier: "flash", sizes: ["0.5K", "1K", "2K", "4K"], defaultSize: "1K",
      thinking: ["minimal", "high"], defaultThinking: "minimal",
      aspects: ASPECTS_WIDE, maxRefs: 14, modalities: ["TEXT", "IMAGE"],
      price: { "0.5K": 0.045, "1K": 0.067, "2K": 0.101, "4K": 0.151 },
      batchPrice: { "0.5K": 0.022, "1K": 0.034, "2K": 0.05, "4K": 0.076 },
      tokens: { "0.5K": 747, "1K": 1120, "2K": 1680, "4K": 2520 },
    },
    {
      // AI Studio pricing page (checked 2026-12-08): 1K 1,120 tok $0.0336, batch $0.0168.
      id: "gemini-3.1-flash-lite-image", label: "Nano Banana 2 Lite", note: "cheapest", api: "generateContent",
      tier: "lite", sizes: ["1K"], defaultSize: "1K",
      thinking: ["minimal", "high"], defaultThinking: "minimal",
      aspects: ASPECTS_BASE, maxRefs: 14, modalities: ["IMAGE"], // zweryfikowane w roleplay
      price: { "1K": 0.0336 }, batchPrice: { "1K": 0.0168 }, tokens: { "1K": 1120 },
    },
    {
      // AI Studio pricing page + gemini-3-pro-image model page (checked 2026-12-08; $120/M image out): 1K and 2K 1,120 tok
      // $0.134, 4K 2,000 $0.24. Batch rows not published there: half of Now kept.
      id: "gemini-3-pro-image", label: "Nano Banana Pro", api: "generateContent",
      tier: "pro", sizes: ["1K", "2K", "4K"], defaultSize: "1K",
      thinking: [], defaultThinking: "", // thinking zawsze włączone, nie do ustawienia
      aspects: ASPECTS_BASE, maxRefs: 9, modalities: ["TEXT", "IMAGE"],
      price: { "1K": 0.134, "2K": 0.134, "4K": 0.24 },
      batchPrice: { "1K": 0.067, "2K": 0.067, "4K": 0.12 },
      tokens: { "1K": 1120, "2K": 1120, "4K": 2000 },
    },
  ],
  // Ids come from OpenRouter's public Images API list (GET /api/v1/images/models, 2026-10). No per-image prices:
  // the list gives none, so costs stay a conservative estimate (openrouterEstimate) until usage.cost arrives.
  openrouter: [
    // W6-F: openai/gpt-image-2.6-* are on that list too (checked 2026-11-18). OpenRouter's first model stays Nano Banana 2.1.
    { id: "google/gemini-nano-banana-2.1", label: "Nano Banana 2.1" },
    // listed on GET /api/v1/images/models (checked 2026-12-08): resolution 1K/2K/4K there (no 8K), 14 aspects, 14 references
    { id: "google/gemini-nano-banana-3", label: "Nano Banana 3", note: "newest" },
    { id: "openai/gpt-image-2.6-flare", label: "GPT Image 2.6 Flare", note: "flare26or" },
    { id: "openai/gpt-image-2.6-sunburst", label: "GPT Image 2.6 Sunburst", note: "sunburst26" },
    { id: "openai/gpt-image-2.5-flare", label: "GPT Image 2.5 Flare", note: "flare25" },
    { id: "openai/gpt-image-2.5-sunburst", label: "GPT Image 2.5 Sunburst", note: "detailed" },
    { id: "google/gemini-3.1-flash-lite-image", label: "Nano Banana 2 Lite", note: "cheapest" },
    { id: "google/gemini-3.1-flash-image", label: "Nano Banana 2" },
    { id: "google/gemini-3-pro-image", label: "Nano Banana Pro" },
  ],
};

export const getModel = (provider, id) => (MODELS[provider] ?? []).find((m) => m.id === id) ?? null;

/**
 * Does this model take a transparent background? Only models with an explicit `transparent: true` do (OpenAI's image
 * guide for gpt-image-2.5 sunburst/flare; Gemini Nano Banana 3, native alpha). Everything else is unknown or unsupported
 * and gets no switch: older Gemini models (no native alpha, only matting/chroma key after the fact) and OpenRouter models
 * (the `background` field is not documented there).
 */
export const supportsTransparent = (provider, id) =>
  (provider === "openai" || provider === "gemini") && getModel(provider, id)?.transparent === true;

/** 2026-12-09: does this model take NB3's dense perception prompts (metric depth, normals) with a lossless PNG reply? */
export const supportsPerception = (provider, id) => provider === "gemini" && getModel(provider, id)?.perception === true;

/** Pierwszy model providera (domyślny dla nowych konfiguracji). */
export const defaultModelId = (provider) => MODELS[provider]?.[0]?.id ?? "";

/** Does the MODEL allow batch (its provider must too: providers/index.mjs supportsBatchFor)? Only `batch: false` says no (gpt-image-2.6). */
export const modelHasBatch = (provider, id) => getModel(provider, id)?.batch !== false;

const r16 = (v) => Math.round(v / 16) * 16;
const MAX_RATIO = 2.9;

/**
 * Normalizacja rozmiaru gpt-image-2.5 do reguł API: wielokrotność 16, krawędź ≤ 3840,
 * proporcje < 3:1 (ostrożnie 2.9), 655 360 ≤ piksele ≤ 8 294 400. Zachowuje proporcje przy skalowaniu.
 * (> 2560x1440 jest oznaczone przez OpenAI jako eksperymentalne.)
 */
export function normalizeOpenAISize(width, height) {
  let w = Number(width) || 1024, h = Number(height) || 1024;
  // proporcje: dokumentacja mówi „between 1:3 and 3:1" (końce niejasne), więc zostajemy ostrożnie poniżej 3:1
  if (w / h > MAX_RATIO) h = w / MAX_RATIO;
  if (h / w > MAX_RATIO) w = h / MAX_RATIO;
  const MIN = 655_360, MAX = 8_294_400;
  let px = w * h;
  if (px < MIN) { const k = Math.sqrt(MIN / px); w *= k; h *= k; }
  px = w * h;
  if (px > MAX) { const k = Math.sqrt(MAX / px); w *= k; h *= k; }
  if (Math.max(w, h) > 3840) { const k = 3840 / Math.max(w, h); w *= k; h *= k; }
  w = Math.max(16, r16(w)); h = Math.max(16, r16(h));
  // zaokrąglenia mogą wypchnąć poza limity o 1 krok: skoryguj
  while (w * h > MAX) { if (w >= h) w -= 16; else h -= 16; }
  while (w * h < MIN) { if (w <= h) w += 16; else h += 16; }
  if (w / h > MAX_RATIO) w = Math.floor((h * MAX_RATIO) / 16) * 16;
  if (h / w > MAX_RATIO) h = Math.floor((w * MAX_RATIO) / 16) * 16;
  return { width: w, height: h };
}

/** Rozmiar żądania OpenAI ("WxH"): dowolny rozmiar po normalizacji do reguł API; bez wymiarów z proporcji albo 1024x1024. */
export function openaiSizeFor(_modelId, { width, height, aspectRatio } = {}) {
  let w = Number(width), h = Number(height);
  if (!(w > 0 && h > 0)) {
    if (aspectRatio && /^\d+:\d+$/.test(aspectRatio)) ({ width: w, height: h } = dimsForAspect(aspectRatio));
    else { w = 1024; h = 1024; }
  }
  const n = normalizeOpenAISize(w, h);
  return `${n.width}x${n.height}`;
}


const gcd = (a, b) => (b ? gcd(b, a % b) : a);
const aspectOf = (a) => a.split(":").map(Number);
// Aspekty obsługiwane przez OpenRouter /images (jak w openrouter.mjs).
const OPENROUTER_ASPECTS = ASPECTS_BASE;

/** Aspekty, które provider/model faktycznie przyjmuje (null = dowolny rozmiar WxH / koszyki OpenAI). */
export function allowedAspects(provider, modelId) {
  if (provider === "gemini") return getModel("gemini", modelId)?.aspects ?? null;
  if (provider === "openrouter") return OPENROUTER_ASPECTS;
  return null;
}

/**
 * The aspects ("w:h") a window may offer for `provider` / `modelId` (2026-12-09, "Generuj scenę" shapes): the model's own list
 * (allowedAspects: NB3 14, OpenRouter 10); OpenAI takes any size within its ratio rule (normalizeOpenAISize), so the common
 * ratios that fit it (ASPECTS_BASE, at most 21:9).
 */
export const offeredAspects = (provider, modelId) => [...(allowedAspects(provider, modelId)
  ?? ASPECTS_BASE.filter((a) => { const [w, h] = aspectOf(a); return Math.max(w / h, h / w) <= MAX_RATIO; }))];

/** Wymiary reprezentujące aspekt "a:b": preset 1024/1536, inaczej krok 16 z dłuższym bokiem ~1536. */
function dimsForAspect(aspect) {
  let [a, b] = aspectOf(aspect);
  const g = gcd(a, b); a /= g; b /= g;
  for (const id of [...PRESETS_25]) {
    const [pw, ph] = id.split("x").map(Number);
    if (pw * b === ph * a && pw <= 1536 && ph <= 1536) return { width: pw, height: ph };
  }
  const k = 16 * Math.max(1, Math.round(1536 / (16 * Math.max(a, b))));
  return { width: a * k, height: b * k };
}

/**
 * Rozmiar dozwolony dla modelu (czysta funkcja, idempotentna): OpenAI 2.5 → reguły API,
 * Gemini/OpenRouter → najbliższy obsługiwany aspekt
 * (rozmiar pikseli określa wtedy imageSize, nie WxH). Rozmiar już dozwolony zostaje bez zmian.
 */
export function fitSizeFor(provider, modelId, width, height) {
  const w = Number(width) || 1024, h = Number(height) || 1024;
  if (provider === "openai") {
    const n = normalizeOpenAISize(w, h);
    return { ...n, changed: n.width !== w || n.height !== h };
  }
  const allowed = allowedAspects(provider, modelId);
  if (!allowed) return { width: w, height: h, changed: false };
  // porównanie przez iloczyn krzyżowy: "7:3" i "21:9" to ten sam aspekt
  if (allowed.some((asp) => { const [a, b] = aspectOf(asp); return a * h === b * w; })) return { width: w, height: h, changed: false };
  let best = allowed[0], bd = Infinity;
  for (const asp of allowed) {
    const [a, b] = aspectOf(asp);
    const d = Math.abs(Math.log(a / b / (w / h)));
    if (d < bd) { bd = d; best = asp; }
  }
  const out = dimsForAspect(best);
  return { ...out, changed: out.width !== w || out.height !== h };
}

/** Jakość dopuszczalna dla modelu OpenAI; nieznana → domyślna. */
export function fitOpenAIQuality(modelId, quality) {
  const m = getModel("openai", modelId);
  const list = m?.qualities ?? OPENAI_QUALITIES_25;
  return list.includes(quality) ? quality : (m?.defaultQuality ?? "medium");
}

/** Rozmiar Gemini dopuszczalny dla modelu (np. 0.5K → 1K dla 2.1). */
export function fitGeminiSize(modelId, size) {
  const m = getModel("gemini", modelId);
  if (!m) return size || "1K";
  if (m.sizes.includes(size)) return size;
  const order = GEMINI_SIZES;
  const want = order.indexOf(size);
  let best = m.defaultSize, bd = Infinity;
  for (const s of m.sizes) {
    const d = Math.abs(order.indexOf(s) - (want < 0 ? order.indexOf("1K") : want));
    if (d < bd) { bd = d; best = s; }
  }
  return best;
}

/**
 * Real pixel size of a Gemini picture: the model's table row (GEMINI_DIMS) for the aspect the model will be sent (the nearest
 * it takes to width / height, as providers/gemini.mjs does) at the tier it will be sent (fitGeminiSize). Null for a model
 * outside the catalogue (OpenRouter ids too).
 * @returns {{width:number, height:number, aspect:string, size:string} | null}
 */
export function geminiDims(modelId, size, width, height) {
  const m = getModel("gemini", modelId);
  if (!m) return null;
  const aspect = nearestAspect({ width: Number(width) || 1024, height: Number(height) || 1024 }, m.aspects ?? ASPECTS_BASE);
  const tier = fitGeminiSize(modelId, size);
  const wh = GEMINI_DIMS[m.dims ?? "classic"]?.[aspect]?.[tier];
  return wh ? { width: wh[0], height: wh[1], aspect, size: tier } : null;
}

/** Share of the wanted pixel count a Gemini tier may fall short by and still count as reaching it (NB3 4:3 2K = 4.09 Mpx for 4.21). */
export const GEMINI_TIER_FILL = 0.85;

/**
 * The Gemini size tier for a picture planned at width x height (the sketch map's pixel size, the way OpenAI is sent that size):
 * the smallest tier the model has whose real picture (geminiDims) reaches the planned pixel count (GEMINI_TIER_FILL), never
 * below `floor` (the type's own tier: a GM's higher choice stays); the largest when none reaches it.
 * `fill` (2026-12-09): the caller's own share (a depth map is smooth and is upsampled along the picture's edges: 0.6).
 */
export function geminiTierFor(modelId, width, height, floor = "", fill = GEMINI_TIER_FILL) {
  const m = getModel("gemini", modelId);
  if (!m) return fitGeminiSize(modelId, floor);
  const want = (Number(width) || 0) * (Number(height) || 0);
  const min = GEMINI_SIZES.indexOf(fitGeminiSize(modelId, floor || m.defaultSize));
  const tiers = m.sizes.filter((s) => GEMINI_SIZES.indexOf(s) >= min);
  const px = (s) => { const d = geminiDims(modelId, s, width, height); return d ? d.width * d.height : GEMINI_EDGE[s] ** 2; };
  return tiers.find((s) => px(s) >= want * fill) ?? tiers.at(-1) ?? m.defaultSize;
}

/**
 * Thinking tokens one picture is billed for at `level` (catalogue `thoughts`; "" / unknown = the model's default level; 0 = no
 * figure) and size tier `size` (catalogue `thoughtsBySize[level][tier]` where it has them; a level without its own row: its
 * figure scaled by the tier's share of the default level's row; no `size` or an unknown tier = `thoughts` alone).
 */
export function geminiThoughtTokens(modelId, level, size = "") {
  const m = getModel("gemini", modelId);
  const lv = fitGeminiThinking(modelId, level);
  const base = Number(m?.thoughts?.[lv]) || 0;
  if (!size) return base;
  const tier = fitGeminiSize(modelId, size);
  const own = Number(m?.thoughtsBySize?.[lv]?.[tier]);
  if (own > 0) return own;
  const bySize = Number(m?.thoughtsBySize?.[m?.defaultThinking]?.[tier]);
  const ref = Number(m?.thoughts?.[m?.defaultThinking]) || 0;
  return bySize > 0 && ref > 0 ? Math.round(base * bySize / ref) : base;
}

/** Thinking dopuszczalny dla modelu; brak wsparcia → "". */
export function fitGeminiThinking(modelId, level) {
  const m = getModel("gemini", modelId);
  if (!m || !m.thinking.length) return "";
  return m.thinking.includes(level) ? level : m.defaultThinking;
}
