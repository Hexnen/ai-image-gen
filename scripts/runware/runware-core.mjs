// Runware (https://runware.ai, 2026-12-06): the pure parts, no Foundry globals (node-tested in dev/test-runware.mjs).
// Runware is NOT an image-generation provider here (providers/index.mjs stays OpenAI / Gemini / OpenRouter): it is one
// more engine for three tools, each in the place where the local engines already are:
//   cutout   task "removeBackground"     (cutout/cutout-flow.mjs, method "runware")
//   upscale  task "upscale"              (upscale/upscale-flow.mjs, provider "runware": tiles like the other engines)
//   depth    task "controlNetPreprocess" with model runware:controlnet-preprocess@depth
//            (depth/generative.mjs, the depth engine "runware": one of the Depth tab's engines, its model in depth.runware.model)
// The HTTP call, key, limits, call log and cost booking are in runware-client.mjs.
//
// Facts from the official docs, read 2026-12-06 (see dev/runware/decisions.md; the shapes marked CHECKED were seen in real calls):
//   REST  POST https://api.runware.ai/v1, body = JSON ARRAY of task objects, auth `Authorization: Bearer <key>`
//         (https://runware.ai/docs/models-api/authentication, https://runware.ai/docs/models-api/introduction)
//   CORS  preflight from a browser origin answers `access-control-allow-origin: *`, methods incl. POST, headers
//         Content-Type, Authorization (checked with curl 2026-12-06, no key)
//   every task: taskType, taskUUID (UUID v4), model (AIR id), inputs.image (UUID | URL | data URI | base64),
//         outputType ("URL" | "base64Data" | "dataURI"), outputFormat ("JPG" | "PNG" | "WEBP"), includeCost;
//         unknown fields are refused (additionalProperties: false in every model's schema.json)
//   reply {data:[{taskType, taskUUID, imageUUID, imageBase64Data | imageURL | imageDataURI, cost}]} (cutout, upscale),
//         {data:[{..., guideImageUUID, guideImageBase64Data | guideImageURL | guideImageDataURI, cost}]} (preprocess),
//         {errors:[{code, message, parameter?, taskType?, taskUUID?, retryAfter?}]}; a sync request waits up to 120 s,
//         CHECKED with real calls 2026-12-06: the reply row's taskType is NOT the request's ("imageBackgroundRemoval",
//         "imageUpscale", "imageControlNetPreProcess"; rows also carry inputImageUUID), so rows are matched by taskUUID only;
//         the key check answers 200 {data:[]} for a good key, 401 {errors:[{code:"invalidApiKey", taskUUID:"N/A"}]} for a bad
//         one; the depth guide image is an 8-bit RGB PNG (R = G = B) at the size sent, near = white;
//         then the row says status "processing" and the result is fetched with {taskType:"getResponse", taskUUID}
//         (https://runware.ai/docs/models-api/task-polling)
//   cost  `cost` = USD deducted, present with includeCost (https://runware.ai/docs/models-api/pricing); the prices below
//         are the "x-pricing" rows of each model's schema.json (https://runware.ai/docs/models/<slug>/schema.json)
// We always ask for base64Data: the result never goes through im.runware.ai (whose CORS headers are unverified).

export const RUNWARE = "runware";
export const RUNWARE_LABEL = "Runware";
export const RUNWARE_URL = "https://api.runware.ai/v1";
export const RUNWARE_DOCS = "https://runware.ai/docs";
/** The price rows of the docs are measured at a 1024×1024 input. */
export const PRICE_PX = 1024 * 1024;
/** A sync request waits up to 120 s at Runware; our own timeout of one request, then getResponse polling. */
export const REQUEST_TIMEOUT_MS = 150_000;
export const POLL_TOTAL_MS = 300_000;
export const POLL_START_MS = 2_000;
/** Longest side sent for a cutout / depth picture (the models work at ~1024 px inside; less upload, same mask). */
export const CUTOUT_SEND_EDGE = 2048;
export const DEPTH_SEND_EDGE = 2048;
/** Source side of one upscale tile (1024² stays under Clarity's input limit of 1 153 433 px). */
export const UPSCALE_TILE = 1024;

/**
 * Background removal models (capability remove-background, https://runware.ai/docs/models/index.json).
 * price = USD of one 1024² input (schema x-pricing "measured"); flat = a per-image price ("rates", output unit).
 */
export const CUTOUT_MODELS = Object.freeze([
  { id: "runware:112@5", label: "BiRefNet General", price: 0.0006, doc: "birefnet-general" },
  { id: "runware:112@10", label: "BiRefNet Portrait", price: 0.0006, doc: "birefnet-portrait" },
  { id: "runware:112@9", label: "BiRefNet Matting", price: 0.0006, doc: "birefnet-matting" },
  { id: "runware:112@8", label: "BiRefNet Massive", price: 0.0006, doc: "birefnet-massive-tr-dis5k-tr-tes" },
  { id: "runware:109@1", label: "RemBG v1.4", price: 0.0006, doc: "rembg-v1-4" },
  { id: "bria:2@1", label: "Bria RMBG 2.0", price: 0.018, flat: true, doc: "bria-rmbg-v2-0" }
]);
export const DEFAULT_CUTOUT_MODEL = CUTOUT_MODELS[0].id;

/**
 * Upscale models (capability upscale, images only). factors = the upscaleFactor values the schema takes (enum), or
 * {min, max} (a range: integers asked); prices = USD of one 1024² input per factor (x-pricing "measured"; a factor without
 * a measured row takes the dearest known one × factor²/4, marked `guess`); topaz = per output image by megapixels.
 * maxInputPx = the schema's input limit (Clarity only; others: none stated).
 */
export const UPSCALE_MODELS = Object.freeze([
  { id: "runware:504@1", label: "Real-ESRGAN", factors: [2, 4], prices: { 2: 0.0006, 4: 0.0013 }, doc: "real-esrgan" },
  { id: "runware:503@1", label: "SwinIR", factors: [2, 4], prices: { 2: 0.0032 }, doc: "swinir" },
  { id: "runware:501@1", label: "CCSR", factors: [2], prices: { 2: 0.0179 }, doc: "ccsr" },   // 0.0104 at 20 steps, 0.0179 at 40: the dearer
  { id: "runware:500@1", label: "Clarity", factors: { min: 1, max: 4 }, prices: { 2: 0.0298 }, maxInputPx: 1_153_433, doc: "clarity" },
  { id: "topazlabs:wonder@4", label: "Topaz Wonder 4", factors: { min: 1, max: 6 }, topaz: true, doc: "topazlabs-wonder-4" }
]);
export const DEFAULT_UPSCALE_MODEL = UPSCALE_MODELS[0].id;
/** Topaz Wonder 4: USD per image by output megapixels (schema x-pricing "rates"). */
export const TOPAZ_RATES = Object.freeze([[8, 0.0428], [16, 0.0856], [24, 0.1284], [32, 0.1712], [40, 0.214], [50, 0.2996], [64, 0.3424], [100, 0.5564], [128, 0.6848], [256, 1.3696]]);

/**
 * Depth (capability depth-estimation): the only model is the ControlNet depth preprocessor. Priced PER IMAGE (flat): the first
 * real call (2026-12-06) sent 1149×2048 (2.35 MP) and Runware booked cost 0.0013, the 1024² row, not the pixel-scaled 0.0030.
 */
export const DEPTH_MODELS = Object.freeze([
  { id: "runware:controlnet-preprocess@depth", label: "ControlNet Depth", price: 0.0013, flat: true, doc: "controlnet-preprocess-depth" }
]);
export const DEFAULT_DEPTH_MODEL = DEPTH_MODELS[0].id;

export const TASKS = Object.freeze({ cutout: "removeBackground", upscale: "upscale", depth: "controlNetPreprocess" });

const catalog = { cutout: CUTOUT_MODELS, upscale: UPSCALE_MODELS, depth: DEPTH_MODELS };
const defaults = { cutout: DEFAULT_CUTOUT_MODEL, upscale: DEFAULT_UPSCALE_MODEL, depth: DEFAULT_DEPTH_MODEL };

/** Models of one tool ("cutout" | "upscale" | "depth"). */
export const runwareModels = (tool) => (catalog[tool] ?? []).map((m) => ({ ...m }));
export const runwareModel = (tool, id) => (catalog[tool] ?? []).find((m) => m.id === id) ?? null;
/** A known model id of the tool, else its default. */
export const fitRunwareModel = (tool, id) => (runwareModel(tool, id) ? id : defaults[tool] ?? "");

const round4 = (v) => Math.ceil(v * 10000 - 1e-9) / 10000;

/** Size actually sent: the picture fitted inside `maxEdge` (never enlarged). */
export function sendSize(w, h, maxEdge) {
  const W = Math.max(1, Math.round(Number(w) || 1)), H = Math.max(1, Math.round(Number(h) || 1));
  const k = Math.min(1, (Number(maxEdge) || Infinity) / Math.max(W, H));
  return { width: Math.max(1, Math.round(W * k)), height: Math.max(1, Math.round(H * k)), scaled: k < 1 };
}

/** USD of a per-input-size price at w×h (linear in pixels above 1024², never below the 1024² price). */
const byPixels = (price, w, h) => round4(price * Math.max(1, ((Number(w) || 1024) * (Number(h) || 1024)) / PRICE_PX));

/** Upscale factor sent for a wanted scale: the smallest allowed one ≥ scale, else the largest (the stitcher scales the rest). */
export function upscaleFactor(modelId, scale) {
  const m = runwareModel("upscale", modelId) ?? runwareModel("upscale", DEFAULT_UPSCALE_MODEL);
  const want = Math.max(1, Math.ceil(Number(scale) - 1e-6) || 2);
  if (Array.isArray(m.factors)) return m.factors.find((f) => f >= want) ?? m.factors[m.factors.length - 1];
  return Math.min(m.factors.max, Math.max(m.factors.min, want));
}

/** Largest factor of a model (a scale above it is reached by the stitcher's resize, not the model). */
export const maxFactor = (modelId) => {
  const m = runwareModel("upscale", modelId);
  if (!m) return 0;
  return Array.isArray(m.factors) ? Math.max(...m.factors) : m.factors.max;
};

/**
 * Estimated USD of one task before it is sent (documented prices; the reply's `cost` is what is booked).
 * @param {"cutout"|"upscale"|"depth"} tool
 * @param {{model:string, w:number, h:number, factor?:number}} p  w×h = the size SENT
 * @returns {{usd:number, guess:boolean}}  guess = no measured row for this exact choice (a scaled one)
 */
export function estimateTask(tool, { model, w = 1024, h = 1024, factor = 2 } = {}) {
  const m = runwareModel(tool, model);
  if (!m) return { usd: tool === "upscale" ? 0.05 : 0.02, guess: true };
  if (tool === "upscale") {
    const f = upscaleFactor(m.id, factor);
    if (m.topaz) {
      const mp = (w * f * h * f) / 1e6;
      const row = TOPAZ_RATES.find(([cap]) => mp <= cap) ?? TOPAZ_RATES[TOPAZ_RATES.length - 1];
      return { usd: row[1], guess: mp > 256 };
    }
    if (m.prices[f] != null) return { usd: byPixels(m.prices[f], w, h), guess: false };
    const top = Math.max(...Object.values(m.prices));
    return { usd: byPixels(top * Math.max(1, (f * f) / 4), w, h), guess: true };
  }
  if (m.flat) return { usd: m.price, guess: false };
  return { usd: byPixels(m.price, w, h), guess: false };
}

/** UUID v4 (crypto.randomUUID when there is one). */
export function taskUUID(rng = globalThis.crypto) {
  if (typeof rng?.randomUUID === "function") return rng.randomUUID();
  const b = new Uint8Array(16);
  rng.getRandomValues(b);
  b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/**
 * The task object of one request (one element of the POSTed array). `image` = data URI / URL / base64 / UUID.
 * Only fields the model's schema has are sent (the API refuses unknown ones).
 */
export function buildTask(tool, { model, image, factor, uuid, format = "PNG" }) {
  const taskType = TASKS[tool];
  if (!taskType) throw new Error(`Runware: unknown tool ${tool}`);
  if (!image) throw new Error("Runware: no input image");
  const t = { taskType, taskUUID: uuid ?? taskUUID(), model, inputs: { image }, outputType: "base64Data", outputFormat: format, includeCost: true };
  if (tool === "upscale") t.upscaleFactor = upscaleFactor(model, factor);
  return t;
}

/** The getResponse poll of an earlier task (https://runware.ai/docs/models-api/task-polling). */
export const pollTask = (uuid) => ({ taskType: "getResponse", taskUUID: uuid });

/** The free key check: the authentication task alone (no inference, nothing billed). */
export const authTask = (apiKey) => ({ taskType: "authentication", apiKey });

/**
 * Read one reply. -> {state:"done", b64, mime, cost, uuid} | {state:"processing"} | {state:"error", code, message, retryAfter}
 * The image is the base64 field (preferred), else a data URI, else a URL (fetched by the caller).
 */
export function readReply(json, uuid) {
  const errs = Array.isArray(json?.errors) ? json.errors : [];
  const mine = errs.find((e) => !e?.taskUUID || e.taskUUID === uuid || e.taskUUID === "N/A") ?? errs[0];
  const rows = Array.isArray(json?.data) ? json.data : [];
  const row = rows.find((r) => r?.taskUUID === uuid) ?? (rows.length === 1 && rows[0]?.taskType !== "authentication" ? rows[0] : null);
  if (!row && mine) return { state: "error", code: String(mine.code ?? ""), message: String(mine.message ?? ""), retryAfter: Number(mine.retryAfter) || 0 };
  if (!row) return { state: "error", code: "noResult", message: "The reply has no result for this task." };
  if (row.status === "error") return { state: "error", code: String(row.code ?? row.error?.code ?? "taskError"), message: String(row.message ?? row.error?.message ?? "") };
  const b64 = row.imageBase64Data ?? row.guideImageBase64Data ?? null;
  const uri = row.imageDataURI ?? row.guideImageDataURI ?? null;
  const url = row.imageURL ?? row.guideImageURL ?? null;
  if (!b64 && !uri && !url) {
    if (row.status === "processing" || row.status === "pending" || row.status === undefined) return { state: "processing" };
    return { state: "error", code: "noResult", message: "The reply has no picture." };
  }
  const cost = Number(row.cost);
  let mime = "image/png", data = b64;
  if (!data && uri) {
    const m = /^data:([^;,]+);base64,(.*)$/s.exec(uri);
    if (m) { mime = m[1]; data = m[2]; }
  }
  return { state: "done", b64: data ?? null, url: data ? null : url, mime, cost: Number.isFinite(cost) && cost >= 0 ? cost : null, uuid: row.imageUUID ?? row.guideImageUUID ?? "" };
}

/**
 * Kind of a failure, for the short message ("AIIMG.Runware.Err.<kind>"): auth | balance | rate | server | request | network
 * | timeout. From the HTTP status and the error code of the docs (https://runware.ai/docs/models-api/errors).
 */
export function errorKind(status, code = "") {
  const c = String(code);
  if (status === 401 || /^(invalidApiKey|missingApiKey)$/i.test(c)) return "auth";
  if (status === 402 || /balance|credit|insufficient/i.test(c)) return "balance";
  if (status === 403) return "forbidden";
  if (status === 429 || /rateLimit|RequestTooLarge/i.test(c)) return "rate";
  if (status === 504 || /^timeout/i.test(c)) return "timeout";
  if (status >= 500 || /overloaded|provider/i.test(c)) return "server";
  return "request";
}

/** Error kinds after which further tiles / retries are pointless (a run stops). */
export const STOP_KINDS = Object.freeze(["auth", "balance", "forbidden"]);
