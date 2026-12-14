// W6-G: settings of the future "Add depth" feature (depth map + parallax window), stored per image type under
// `cfg.depth`. Pure module (no Foundry globals): defaults, validation, model catalogue. Nothing here computes depth or
// downloads anything; the editor stores these values for the implementation that will read them later.
// Source of every model id, size and licence: dev/depth-model-research.md (commit 0ab5239) and the links it cites.
// Sizes marked `estimated` and every speed class are OUR estimates (research tag [W]), not measurements.

/** Schema version of `cfg.depth`; bump only with a migration in normalizeDepth.
 *  v2 (W6-I): engine "generative" + `gen` (provider, model, quality, imageSize, prompt). A v1 save normalises to v2 with the
 *  generative defaults and keeps every v1 value.
 *  v3 (W6-M, owner's depth tests): new default prompt, default model GPT Image 2.6 Sunburst at quality low, `gen.maxLong`
 *  (longest output side) and `gen.styleRef` (optional style-example depth map). A v2 save whose prompt is still the OLD
 *  default gets the new one; if its whole gen block was untouched (old prompt + Flare 2.6 + medium) it also gets the new
 *  model and quality. Anything the GM edited stays as it is.
 *  v4 (2026-11-24, user decision after a measured test): default model GPT Image 2.5 Sunburst at quality low (it has the
 *  Batch API: $0.0067 a map in a batch, as well aligned as 2.6 Sunburst sync at $0.0236). A save whose gen block is the
 *  untouched v3 default (2.6 Sunburst + low + the v3 default prompt) moves to the new model; anything else stays.
 *  v5 (2026-12-06, owner "1 podnieś" after the "map 3d" comparison): a registered image type may bring its own depth
 *  defaults (`defaults.depth`, passed to normalizeDepth as `typeDefaults`); the Scene map type runs DA-V2 Large at 770 px
 *  (upscale-core.mjs MAP_DEPTH_DEFAULTS). A pre-v5 save of such a type whose resolution is still the model's old default
 *  moves to the type's resolution; any other value stays. Types without own defaults (portraits, tokens) are unchanged.
 *  v6 (2026-12-09, owner "dodaj nb3 do generowania głębi"): Gemini image models (Nano Banana 3) are a first-class depth model:
 *  `gen.imageSize` may be "auto" (the default: the size tier whose real picture reaches the source as read, models.mjs
 *  geminiTierFor) and `gen.thinkingLevel` is new (default "minimal": a depth map copies the source's composition, it plans
 *  nothing). A pre-v6 save that is not on Gemini still holds the old unused "1K": it moves to "auto"; a Gemini save keeps its tier.
 *  v7 (2026-12-09, owner "dodaj obsługę" of Nano Banana 3 dense perception): `gen.code` ("metric" = NB3's trained metric-depth
 *  task, a rainbow picture decoded exactly: depth/nb3.mjs; "grey" = the free-form grey prompt as before) and `gen.normals` (a
 *  second NB3 call: the surface normals saved next to the map for the relief light). Read only by a model with
 *  `perception` (models.mjs: Nano Banana 3 directly); every other model sends exactly what it sent before. No migration: a
 *  save without them takes the defaults (metric + normals). */
export const DEPTH_SCHEMA = 7;

/** "generative" (W6-I, experimental) = an image model of the module's own providers draws the depth map (paid call).
 *  "runware" (2026-12-06, owner: Runware one choice among the depth engines, not hidden under the image models) = Runware's
 *  depth model (controlNetPreprocess, model in `runware.model`): a real depth estimator behind a paid API (no prompt,
 *  quality or style example). Every engine is only ever the one the settings / the caller name: nothing picks Runware by
 *  itself (a key alone never changes the engine). */
export const ENGINES = Object.freeze(["browser", "runware", "generative"]);
/** Engines that make a paid call (estimate + the GM's yes first). */
export const PAID_ENGINES = Object.freeze(["runware", "generative"]);
export const isPaidEngine = (engine) => PAID_ENGINES.includes(engine);

/**
 * 2026-12-06: the ONE rule of "this type's images get depth" (before, the Depth tab switch and the Pipeline tab's Depth step
 * disagreed: the pipeline made maps for actor types whose Depth tab said off, and the readiness board then called depth off).
 * On = the Depth tab's switch (`depth.enabled`), or, for an actor type (the only ones with a pipeline), the Pipeline tab's
 * Depth step. Read by the readiness board, the scene map's automatic depth and the automatic token depth. The portrait
 * menu's manual "Dodaj głębię" stays offered on every actor portrait (a click is the consent; it uses this for the others).
 * @param {object} cfg  a type's config (config-store getConfig: depth and pipeline normalised)
 */
export function depthOnFor(cfg, { actor = false } = {}) {
  return !!cfg?.depth?.enabled || (!!actor && cfg?.pipeline?.depth === true);
}

/**
 * 2026-12-06 (owner: "uruchom też to co na później"): does a token picture just made by Fast or Batch get its depth map
 * by itself? Only with the setting on, depth on for the actor's type (depthOnFor), the FREE engine (a paid engine never
 * runs by itself: provisional, dev/auto-token-depth.md) and no map for that picture yet.
 * @returns {{run:boolean, why:""|"setting"|"off"|"paid"|"hasMap"}}
 */
export function autoTokenDepthDecision({ setting = true, cfg = null, hasMap = false } = {}) {
  if (!setting) return { run: false, why: "setting" };
  if (!depthOnFor(cfg, { actor: true })) return { run: false, why: "off" };
  if (isPaidEngine(cfg?.depth?.engine)) return { run: false, why: "paid" };
  if (hasMap) return { run: false, why: "hasMap" };
  return { run: true, why: "" };
}
/** Image-model providers of the "generative" engine. Runware is its own engine (a stored gen.provider "runware" of the first
 *  Runware build is read as engine "runware": normalizeDepth). */
export const GEN_PROVIDERS = Object.freeze(["openai", "gemini", "openrouter"]);
/** The first Runware build kept Runware as gen.provider "runware" under the engine "generative". */
const OLD_RUNWARE_PROVIDER = "runware";
/** Default prompt of the generative engine (W6-M): the owner's prompt, verbatim. Best in the owner's tests on GPT Image 2.6
 *  Sunburst low (correlation with a ground-truth map 0.91-0.96, almost no light leaking in from the portrait). */
export const GEN_PROMPT_DEFAULT = `Create a grayscale depth map from the input image.

Preserve the original composition, geometry, proportions and object boundaries.

Represent depth as luminance:
- Pure white: closest objects.
- Light gray: foreground.
- Mid gray: middle distance.
- Dark gray: background.
- Pure black: farthest areas.

Use smooth, continuous depth transitions.
Objects closer to the camera must be brighter than objects farther away.
Maintain clear depth separation between overlapping objects.
Avoid shadows, lighting effects, textures, colors and artistic interpretation.

Output a single-channel grayscale depth map.
Do not add, remove or modify objects.`;
/** The W6-I default (schema v2). Only used to recognise an untouched old default in the v2 -> v3 migration. */
export const GEN_PROMPT_DEFAULT_V2 = "Convert this image into a depth map. Output only the depth map: a smooth grayscale image where white is nearest to the camera and black is farthest. Keep exactly the same framing, composition, proportions and outlines as the input image, pixel-aligned. No colour, no text, no labels, no borders, no lighting or shading changes, no added or removed objects, no stylisation.";
/** The W6-I default model / quality (schema v2): an untouched v2 gen block moves to the v3 defaults. */
export const GEN_V2_DEFAULTS = Object.freeze({ provider: "openai", model: "gpt-image-2.6-flare", quality: "medium" });
/** The W6-M default model / quality (schema v3): an untouched v3 gen block moves to the v4 defaults. */
export const GEN_V3_DEFAULTS = Object.freeze({ provider: "openai", model: "gpt-image-2.6-sunburst", quality: "low" });
/** v6: the Gemini size tier of a depth map picked from the source's size (generative.mjs genDepthConfig). */
export const GEN_IMAGE_SIZE_AUTO = "auto";
/** v6: thinking levels a depth run may ask for (each model keeps only its own: models.mjs fitGeminiThinking). */
export const GEN_THINKING_LEVELS = Object.freeze(["minimal", "medium", "high"]);
/**
 * v6: added after the depth prompt for a Gemini image model (Nano Banana 3). A Gemini picture comes at the tier's own size and
 * the nearest aspect it has (not the size asked, as OpenAI), so the framing is said in words: the map is stretched over the
 * source pixel for pixel, a border or a recomposed crop would shift every edge (the alignment check only warns).
 */
export const GEN_GEMINI_FRAME = "Image 1 is the source picture. Keep its exact framing edge to edge: the same crop and aspect ratio, every object at the same place and size, no borders, frames, padding, vignette, text or labels.";
/** v7: how a perception model (Nano Banana 3) draws the depth: its metric-depth task (rainbow, decoded exactly) or the grey prompt. */
export const GEN_CODES = Object.freeze(["metric", "grey"]);
/**
 * v7: NB3 metric depth prompt (the cookbook's colour scale, the wording of the paid pilot of 2026-12-09 that decoded cleanly on
 * Industrial Yard). The colour scale must stay exactly as it is: depth/nb3.mjs decodes this path.
 */
export const NB3_DEPTH_PROMPT = "[TASK: MONOCULAR_METRIC_DEPTH] Produce a pixel-aligned metric depth map registered 1:1 to this image, using a continuous rainbow color gradient for true distance in meters: black at 0m, dark red at 0.38m, red at 0.80m, orange at 1.28m, yellow at 1.83m, yellow-green at 2.47m, green at 3.23m, aquamarine at 4.14m, cyan at 5.28m, sky blue at 6.73m, blue at 8.71m, violet at 11.6m, magenta at 16.5m, pink at 27.4m, pale pink at 50m, and white at infinity.";
/**
 * v7: the depth prompt's lines for a top view. 2026-12-14 (owner: "the prompt cannot say 'this map' and assume what is on
 * it; the heights are oddly specific"): only what the camera and the colours mean, nothing about the picture's content.
 */
export const NB3_DEPTH_TOP = "The view is straight down: an orthographic camera only a little higher than the tallest thing in the scene. The ground or floor is the farthest surface, the same distance everywhere with no gradient across the picture, and everything above it is nearer by its real height, judged from what the picture shows. Paint only depth colour, one smooth colour per surface: no outlines, contour lines, ink strokes or dark edges (an edge is just where two depth colours meet), no textures, original colors or shadows. Do not treat the picture as a flat surface: estimate the depth of the scene it represents.";
/** 2026-12-14: the top view's lines when the GM said where the place is (NB3_DEPTH_TOP with that one difference each). */
export const NB3_DEPTH_TOP_INDOOR = `${NB3_DEPTH_TOP} The place is indoors, seen with the ceiling removed: the floor is the farthest surface, walls are the tallest things, and whatever stands or lies on the floor stays clearly distinct from it by its height.`;
export const NB3_DEPTH_TOP_OUTDOOR = `${NB3_DEPTH_TOP.replace("The ground or floor is the farthest surface, the same distance everywhere with no gradient across the picture, and everything above it is nearer by its real height", "The ground follows its real relief (flat where it is flat; slopes, hills, hollows and water at their own height), with no gradient that comes only from the position in the picture, and everything standing on it is nearer by its real height")} The place is outdoors under an open sky.`;
/** 2026-12-14: one sentence about the place, for every other depth prompt (a picture not seen from above, the grey prompt). */
export const DEPTH_PLACE_LINE = Object.freeze({ indoor: "The place is indoors.", outdoor: "The place is outdoors; open sky is the farthest thing." });
/** v7: the depth prompt's closing line for any other picture. */
export const NB3_DEPTH_ANY = "Sharp silhouettes at every object edge. Paint only depth colour: no outlines, contour lines, ink strokes or dark edges (an edge is just where two depth colours meet), no textures, original colors or shadows. Do not treat the picture as a flat surface: estimate the depth of the scene it represents.";
/** v7: NB3 surface normals prompt (the pilot's wording; the encoding must stay: depth/nb3.mjs NORMALS_ENCODING). */
export const NB3_NORMALS_PROMPT = "[TASK: SURFACE_NORMAL_ESTIMATION] Generate a camera-space 3D surface normal map aligned 1:1 with every pixel of this image (+x right, +y up, +z toward viewer; R = (1 - nx)/2 * 255, G = (1 + ny)/2 * 255, B = (1 + nz)/2 * 255): camera-facing (+Z) is light blue (128, 128, 255), left-facing (-X) is pinkish red (255, 128, 128), right-facing (+X) is teal (0, 128, 128), upward-facing (+Y) is light green (128, 255, 128), downward-facing (-Y) is purple (128, 0, 128), tilted up+camera is pale cyan (128, 218, 218), tilted down+camera is indigo-violet (128, 37, 218), tilted left+camera is orchid pink (218, 128, 218), and tilted right+camera is medium blue (37, 128, 218). Preserve flat planes, smooth curved surfaces, thin structures, and sharp orientation boundaries while stripping away all lighting, shadows, and textures.";
/** v7: the normals prompt's line for a top view (2026-12-14: no assumptions about the content). */
export const NB3_NORMALS_TOP = "The view is straight down, so the ground or floor and other level surfaces face the camera (light blue). Estimate the 3D shape of the scene the picture represents, including any visible sides, not the flat canvas, and ignore painted markings, stains and drawn outlines.";
/** v7: the normals prompt's closing line for any other picture. */
export const NB3_NORMALS_ANY = "Estimate the 3D shape of the scene represented in the picture, not the flat canvas, and ignore painted markings, stains and cracks.";
/** Put before the prompt when a style example is sent as the second image (owner's wording). */
export const GEN_STYLE_PREFIX = "Generate a depth map in the style of image 2 (the style example) for the picture in image 1 (the source). Image 2 only shows the desired look of the depth map; do not copy its content or shape.";
export const GEN_PROMPT_MAX = 2000;
export const GEN_STYLE_PATH_MAX = 1024;
export const PRECISIONS = Object.freeze(["fp16", "q4f16", "fp32"]);
/** Lossless only: 16-bit grayscale PNG, or 16 bit packed into R (high) + G (low) of an 8-bit PNG (mask in B). */
export const OUTPUT_FORMATS = Object.freeze(["png16", "png-rg16"]);
export const SPEEDS = Object.freeze(["fast", "medium", "slow"]);

/**
 * Depth models. `sizes` = download size in MB per precision (research §3.1, §3.2, §5.3); `resolutions` = processing
 * size in px with a quality tier; `speed` = rough class on the owner's RTX 3070 Ti, an estimate (research §5, [W]).
 */
export const DEPTH_MODELS = Object.freeze([
  Object.freeze({
    key: "da2-large", id: "onnx-community/depth-anything-v2-large", label: "Depth Anything V2 Large",
    engine: "browser", runtime: "transformers.js", licence: "CC BY-NC 4.0",
    source: "https://huggingface.co/onnx-community/depth-anything-v2-large",
    sizes: Object.freeze({ fp16: 669, q4f16: 235, fp32: 1340 }), defaultPrecision: "fp16",
    // 770: the Scene map default since 2026-12-06 ("map 3d" comparison: sharper than 518 in tiles, seams 0.008; live on WebGPU)
    resolutions: Object.freeze([{ px: 518, tier: "standard" }, { px: 770, tier: "high" }]), defaultResolution: 518,
    speed: "medium", output: "disparity", note: "da2Large"
  }),
  Object.freeze({
    key: "da2-small", id: "onnx-community/depth-anything-v2-small", label: "Depth Anything V2 Small",
    engine: "browser", runtime: "transformers.js", licence: "Apache-2.0",
    source: "https://huggingface.co/onnx-community/depth-anything-v2-small",
    sizes: Object.freeze({ fp16: 49.6, q4f16: 19.1, fp32: 99.1 }), defaultPrecision: "fp16",
    resolutions: Object.freeze([{ px: 518, tier: "standard" }]), defaultResolution: 518,
    speed: "fast", output: "disparity", note: "da2Small", wasm: true
  }),
  Object.freeze({
    key: "da3-mono-large-onnx", id: "Jens-Duttke/Depth-Anything-3-MONO-ONNX", label: "Depth Anything 3 Mono-Large (ONNX)",
    engine: "browser", runtime: "onnxruntime-web", licence: "Apache-2.0", experimental: true,
    source: "https://huggingface.co/Jens-Duttke/Depth-Anything-3-MONO-ONNX",
    sizes: Object.freeze({ fp16: 688, q4f16: 352 }), defaultPrecision: "q4f16",
    // its own file names at the repo root (HF tree 2026-11-29); output = disparity (the export already applies 1 / (depth + 0.2))
    files: Object.freeze({ fp16: "da-v3-mono-large_fp16_opset21_optimized.onnx", q4f16: "da-v3-mono-large_q4f16_opset21_optimized.onnx" }),
    // only these square sizes work (other sizes give NaN, research §3.2)
    resolutions: Object.freeze([{ px: 252, tier: "draft" }, { px: 364, tier: "fast" }, { px: 518, tier: "standard" }, { px: 728, tier: "high" }, { px: 1036, tier: "max" }]),
    defaultResolution: 518, speed: "medium", output: "disparity", note: "da3OnnxExp"
  })
]);

/** Figure-mask models (research §7.1). ToonOut is the test candidate (full BiRefNet tuned on anime); size unknown. */
export const MASK_MODELS = Object.freeze([
  Object.freeze({
    key: "birefnet-lite", id: "onnx-community/BiRefNet_lite", label: "BiRefNet lite", licence: "MIT",
    source: "https://huggingface.co/onnx-community/BiRefNet_lite", sizes: Object.freeze({ fp16: 115, fp32: 224 }), note: "birefnet"
  }),
  Object.freeze({
    key: "toonout", id: "joelseytre/toonout", label: "ToonOut (BiRefNet, anime)", licence: "MIT", experimental: true,
    source: "https://huggingface.co/joelseytre/toonout", sizes: Object.freeze({}), note: "toonout"
  })
]);

/** Ranges of the numeric settings: [min, max, step]. Gamma 0.7-0.9 per research §7.2 step 6. */
export const RANGES = Object.freeze({
  lowPct: [0, 10, 0.5],
  highPct: [90, 100, 0.5],
  edgeSnap: [0, 1, 0.05],
  dilatePx: [0, 8, 1],
  smoothPx: [0, 8, 1],
  gamma: [0.7, 0.9, 0.01],
  strength: [0, 1, 0.05],
  sway: [0, 1, 0.05],
  // W6-M: longest side of the generated depth image (px). Output area is ~1 MP with the source's shape, then capped here.
  genMaxLong: [1024, 2048, 16]
});

export const modelByKey = (key) => DEPTH_MODELS.find((m) => m.key === key) ?? null;
export const maskByKey = (key) => MASK_MODELS.find((m) => m.key === key) ?? null;
export const modelsFor = (engine) => DEPTH_MODELS.filter((m) => m.engine === engine);

/** Default model of an engine: in the browser V2 Large with WebGPU, V2 Small without it (research §1). */
export function defaultModelKey(engine, { webgpu = true } = {}) {
  // generative: `model` keeps the local browser model (used for the side-by-side compare); the image model is in `gen`
  return webgpu ? "da2-large" : "da2-small";
}

/** Fresh defaults. `webgpu` = does this browser have navigator.gpu (only decides the default model). */
export function depthDefaults({ webgpu = true } = {}) {
  const model = modelByKey(defaultModelKey("browser", { webgpu }));
  return {
    v: DEPTH_SCHEMA,
    enabled: false,
    engine: "browser",
    model: model.key,
    precision: model.defaultPrecision,
    resolution: model.defaultResolution,
    fallback: true,              // browser: no WebGPU / out of memory -> V2 Small
    mask: { enabled: true, model: "birefnet-lite" },
    post: { normalize: true, lowPct: 1, highPct: 99, flyingPixels: true, guided: true, edgeSnap: 1, dilatePx: 3, smoothPx: 3, gamma: 0.8 },
    output: { format: "png16", maskChannel: true },
    // W6-M: Sunburst 2.6 sync at low was the best in the owner's tests (medium/high gave no gain); others stay selectable
    // v6: imageSize / thinkingLevel are read by Gemini models only (auto tier from the source's size, minimal thinking)
    gen: { provider: "openai", model: "gpt-image-2.5-sunburst", quality: "low", imageSize: GEN_IMAGE_SIZE_AUTO, thinkingLevel: "minimal", prompt: GEN_PROMPT_DEFAULT, maxLong: 1280, styleRef: "",
      // v7: Nano Banana 3 only (models.mjs `perception`): its metric-depth task and the surface normals (a second call)
      code: "metric", normals: true, align: false },
    // engine "runware": the AIR id of its depth model ("" = Runware's default depth model, runware-core.mjs fitRunwareModel)
    runware: { model: "" },
    parallax: { strength: 0.5, sway: 0.3, light: true, rim: true, dust: false }
  };
}

const bool = (v, d) => (v === undefined || v === null || v === "" ? d : v === true || v === "true" || v === "on" || v === 1 || v === "1");
const pick = (v, list, d) => (list.includes(v) ? v : d);
function num(v, [min, max, step], d) {
  const n = Number(v);
  if (v === null || v === undefined || v === "" || !Number.isFinite(n)) return d;
  const snapped = Math.round((Math.min(max, Math.max(min, n)) - min) / step) * step + min;
  return Math.round(Math.min(max, snapped) * 1000) / 1000;
}

/**
 * W6-M: path of the optional style-example depth map. A Data-relative path or an http(s) URL; anything else
 * (data:/blob:/javascript: URLs, control characters, over GEN_STYLE_PATH_MAX) is dropped to "" (= no style example).
 */
export function cleanStylePath(v) {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s || s.length > GEN_STYLE_PATH_MAX || /[\u0000-\u001f\u007f]/.test(s)) return "";
  if (/^[a-z][a-z0-9+.-]*:/i.test(s) && !/^https?:\/\//i.test(s)) return "";
  return s;
}

/** Precisions a model offers, in PRECISIONS order. */
export const precisionsOf = (model) => PRECISIONS.filter((p) => model?.sizes?.[p] != null);

/**
 * Clamp any stored / submitted value into the schema. Unknown keys are dropped, a model that does not belong to the
 * engine is replaced by the engine's default, precision and resolution must be ones the model has, the output is
 * never lossy. `typeDefaults` = the image type's own depth defaults (v5: only `resolution` is read). Idempotent:
 * normalizeDepth(normalizeDepth(x, e, t), e, t) deep-equals normalizeDepth(x, e, t).
 */
export function normalizeDepth(raw, env = {}, typeDefaults = null) {
  const d = depthDefaults(env);
  const r = raw && typeof raw === "object" ? raw : {};
  // the first Runware build: engine "generative" + gen.provider "runware" -> engine "runware" (its model moves along; the
  // image-model block gets its defaults back). Self-identifying, so no schema bump; idempotent.
  const oldRw = r.gen?.provider === OLD_RUNWARE_PROVIDER;
  const engine = oldRw && (r.engine ?? "generative") === "generative" ? "runware" : pick(r.engine, ENGINES, d.engine);
  let model = modelByKey(r.model);
  // the paid engines keep the local browser model (side-by-side compare, alignment reference)
  const modelEngine = isPaidEngine(engine) ? "browser" : engine;
  if (!model || model.engine !== modelEngine) model = modelByKey(defaultModelKey(modelEngine, env));
  const precs = precisionsOf(model);
  const res = model.resolutions.map((x) => x.px);
  // v5: the type's own default resolution when this model has it (else the model's); a pre-v5 save still at the model's
  // default (never moved off it) takes the type's default
  const typeRes = Number(typeDefaults?.resolution);
  const dRes = res.includes(typeRes) ? typeRes : model.defaultResolution;
  const savedRes = Number(r.resolution);
  const resolution = !res.includes(savedRes) || (!(Number(r.v) >= 5) && savedRes === model.defaultResolution) ? dRes : savedRes;
  const p = r.post ?? {};
  const o = r.output ?? {};
  const x = r.parallax ?? {};
  const m = r.mask ?? {};
  // (the old block keeps its prompt, size cap and style example; only the Runware provider / model leave it)
  const g = oldRw ? { ...r.gen, provider: d.gen.provider, model: d.gen.model } : r.gen ?? {};
  const rw = r.runware ?? {};
  // "@" for Runware's AIR ids (runware:controlnet-preprocess@depth)
  const gid = (v, dflt) => (typeof v === "string" && /^[A-Za-z0-9._:/@-]{1,120}$/.test(v.trim()) ? v.trim() : dflt);
  const rwModel = gid(rw.model, oldRw ? gid(r.gen.model, "") : "");
  let gprompt = typeof g.prompt === "string" && g.prompt.trim() ? g.prompt.trim().slice(0, GEN_PROMPT_MAX) : d.gen.prompt;
  const gprovider = pick(g.provider, GEN_PROVIDERS, d.gen.provider);
  // v2 -> v3 migration (W6-M): only an UNTOUCHED old default is replaced; a missing `v` counts as old
  let gmodel = g.model, gquality = g.quality;
  if (!(Number(r.v) >= 3) && gprompt === GEN_PROMPT_DEFAULT_V2) {
    gprompt = d.gen.prompt;
    if (gprovider === GEN_V2_DEFAULTS.provider && g.model === GEN_V2_DEFAULTS.model && g.quality === GEN_V2_DEFAULTS.quality) {
      gmodel = d.gen.model; gquality = d.gen.quality;
    }
  } else if (Number(r.v) === 3 && gprompt === GEN_PROMPT_DEFAULT && gprovider === GEN_V3_DEFAULTS.provider
    && g.model === GEN_V3_DEFAULTS.model && g.quality === GEN_V3_DEFAULTS.quality) {
    // v3 -> v4: the untouched v3 default (2.6 Sunburst low) moves to 2.5 Sunburst low (batch-capable, same quality)
    gmodel = d.gen.model; gquality = d.gen.quality;
  }
  // v6: a pre-v6 save off Gemini still holds the old default "1K" (never read by its model): the auto tier from now on
  let gsize = gid(g.imageSize, d.gen.imageSize);
  if (!(Number(r.v) >= 6) && gprovider !== "gemini" && gsize === "1K") gsize = d.gen.imageSize;
  const post = {
    normalize: bool(p.normalize, d.post.normalize),
    lowPct: num(p.lowPct, RANGES.lowPct, d.post.lowPct),
    highPct: num(p.highPct, RANGES.highPct, d.post.highPct),
    flyingPixels: bool(p.flyingPixels, d.post.flyingPixels),
    guided: bool(p.guided, d.post.guided),
    edgeSnap: num(p.edgeSnap, RANGES.edgeSnap, d.post.edgeSnap),
    dilatePx: num(p.dilatePx, RANGES.dilatePx, d.post.dilatePx),
    smoothPx: num(p.smoothPx, RANGES.smoothPx, d.post.smoothPx),
    gamma: num(p.gamma, RANGES.gamma, d.post.gamma)
  };
  return {
    v: DEPTH_SCHEMA,
    enabled: bool(r.enabled, d.enabled),
    engine,
    model: model.key,
    precision: precs.includes(r.precision) ? r.precision : model.defaultPrecision,
    resolution,
    fallback: bool(r.fallback, d.fallback),
    mask: { enabled: bool(m.enabled, d.mask.enabled), model: maskByKey(m.model) ? m.model : d.mask.model },
    post,
    output: { format: pick(o.format, OUTPUT_FORMATS, d.output.format), maskChannel: bool(o.maskChannel, d.output.maskChannel) },
    // provider/model/quality are checked against the live provider catalogue where they are used (depth/generative.mjs):
    // this module stays free of the provider code. A model id from another provider falls back there.
    gen: {
      provider: gprovider,
      model: gid(gmodel, gprovider === d.gen.provider ? d.gen.model : ""),
      quality: gid(gquality, d.gen.quality),
      imageSize: gsize,
      thinkingLevel: pick(g.thinkingLevel, GEN_THINKING_LEVELS, d.gen.thinkingLevel),
      prompt: gprompt,
      maxLong: num(g.maxLong, RANGES.genMaxLong, d.gen.maxLong),
      styleRef: cleanStylePath(g.styleRef),
      code: pick(g.code, GEN_CODES, d.gen.code),
      normals: bool(g.normals, d.gen.normals),
      // 2026-12-14 (owner): warping a generated map onto the picture is legacy and off unless ticked (depth/align.mjs)
      align: bool(g.align, d.gen.align)
    },
    runware: { model: rwModel },
    parallax: {
      strength: num(x.strength, RANGES.strength, d.parallax.strength),
      sway: num(x.sway, RANGES.sway, d.parallax.sway),
      light: bool(x.light, d.parallax.light),
      rim: bool(x.rim, d.parallax.rim),
      dust: bool(x.dust, d.parallax.dust)
    }
  };
}

/** 2026-12-09: the image-model fields one run may choose for itself (the scene map's run window, api.depth.run `gen`). */
export const RUN_GEN_KEYS = Object.freeze(["provider", "model", "quality", "imageSize", "thinkingLevel"]);

/**
 * One run's own choice over a type's depth settings (raw, before normalizeDepth; nothing is saved): `engine` ("" = the type's),
 * `gen` = RUN_GEN_KEYS of this run only (the prompt and the style example stay the type's), `mask: false` = no figure mask
 * (a map has no figure). Shared by api.depth.run / the scene map's Now run (entry.mjs) and its Batch run (scene-map.mjs).
 */
export function withRunChoice(raw, { engine = "", gen = null, mask = null } = {}) {
  let d = raw && typeof raw === "object" ? raw : {};
  if (engine) d = { ...d, engine };
  if (gen && typeof gen === "object") {
    const own = Object.fromEntries(RUN_GEN_KEYS.filter((k) => typeof gen[k] === "string" && gen[k]).map((k) => [k, gen[k]]));
    // 2026-12-14: does this run draw the surface normals too (the run windows' own tick)
    if (typeof gen.normals === "boolean") own.normals = gen.normals;
    if (typeof gen.align === "boolean") own.align = gen.align;
    if (Object.keys(own).length) d = { ...d, gen: { ...(d.gen ?? {}), ...own } };
  }
  if (mask === false) d = { ...d, mask: { ...(d.mask ?? {}), enabled: false } };
  return d;
}

/**
 * Merge the flat form fields named `depth.<path>` (FormDataExtended: checkboxes are booleans, disabled fields are
 * absent) over the previous value, then normalise. A field missing from the form keeps its previous value.
 */
export function depthFromForm(flat, prev, env = {}, typeDefaults = null) {
  const out = structuredClone(normalizeDepth(prev, env, typeDefaults));
  for (const [k, v] of Object.entries(flat ?? {})) {
    if (!k.startsWith("depth.")) continue;
    const path = k.slice(6).split(".");
    let node = out;
    // own keys of the normalised schema only (no __proto__ / constructor walk)
    for (const seg of path.slice(0, -1)) {
      if (!Object.hasOwn(node, seg) || !node[seg] || typeof node[seg] !== "object") { node = null; break; }
      node = node[seg];
    }
    const leaf = path.at(-1);
    if (node && Object.hasOwn(node, leaf) && typeof node[leaf] !== "object") node[leaf] = v;
  }
  return normalizeDepth(out, env, typeDefaults);
}

/** "669 MB", "1.34 GB", "19.1 MB"; null/undefined -> "". */
export function fmtMB(mb) {
  if (mb == null || !Number.isFinite(Number(mb))) return "";
  const n = Number(mb);
  if (n >= 1000) return `${(n / 1000).toFixed(2).replace(/\.?0+$/, "")} GB`;
  return `${n % 1 ? n.toFixed(1) : n} MB`;
}

/** "fp16 669 MB · q4f16 235 MB · fp32 1.34 GB" (with a leading "~" when the sizes are our estimate). */
export function sizeLine(model) {
  const t = (model.sizesEstimated ? "~" : "");
  return PRECISIONS.filter((p) => model.sizes?.[p] != null).map((p) => `${p} ${t}${fmtMB(model.sizes[p])}`).join(" · ");
}
