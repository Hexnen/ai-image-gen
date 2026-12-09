// Nano Banana 3 (gemini-nano-banana-3, 2026-12-08): catalogue, request shapes (Now: Interactions + generateContent fallback;
// Batch: the JSONL line) per size / thinking level / transparent background, price per size and mode, usage parsing.
// Node only, stubbed fetch: NO network, NO real key (the placeholder below only reaches the stub), NO paid call.
// Run from the module folder: node dev/test-nb3.mjs
import assert from "node:assert/strict";

globalThis.game = { user: { isGM: true, id: "gm", name: "GM" }, settings: { get: () => undefined }, i18n: { localize: (k) => k, format: (k) => k, has: () => false }, modules: new Map() };
class F { constructor(o) { this.o = o; } }
globalThis.foundry ??= { data: { fields: { NumberField: F, StringField: F, ObjectField: F, BooleanField: F, DataField: F, ArrayField: F, SchemaField: F } }, utils: { escapeHTML: (s) => s, randomID: () => "id" } };

const M = await import("../scripts/providers/models.mjs");
const providers = await import("../scripts/providers/index.mjs");
const gemini = await import("../scripts/providers/gemini.mjs");
const { submitGemini } = await import("../scripts/batch/gemini.mjs");
const C = await import("../scripts/batch/cost.mjs");
const { tokensFrom } = await import("../scripts/call-log.mjs");
const { tierQualityField } = await import("../scripts/tiers.mjs");
const { generatedSize } = await import("../scripts/output-preview.mjs");
const { requestEdge, normalizeUpscaleSettings } = await import("../scripts/upscale/upscale-core.mjs");
const { geminiSizeFor } = await import("../scripts/tile/tile-core.mjs");

const NB3 = "gemini-nano-banana-3";
const KEY = "g-test-placeholder";
let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const B64 = Buffer.from([...PNG, ...PNG]).toString("base64"); // > 64 chars, like a real picture
const picture = new Blob([PNG], { type: "image/png" });

/** Interactions-style answer: steps with a model_output image, Usage per the OpenAPI schema. */
const ixAnswer = (usage) => ({
  id: "ix", status: "completed",
  steps: [{ type: "model_output", content: [{ type: "text", text: "here" }, { type: "image", data: B64, mime_type: "image/png" }] }],
  usage,
});
function mockFetch(respond) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init, body: typeof init.body === "string" ? JSON.parse(init.body) : init.body });
    const [status, json] = respond(String(url), calls.length);
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  };
  return calls;
}

// ---------- catalogue ----------
await test("catalogue: Nano Banana 3 is the default Gemini model (owner 2026-12-08), before 2.1, 1K..8K, thinking minimal/medium/high, alpha, 14 refs", () => {
  const m = M.getModel("gemini", NB3);
  assert.ok(m);
  assert.equal(M.defaultModelId("gemini"), NB3, "owner 2026-12-08: NB3 is the default model for Gemini");
  assert.deepEqual(M.MODELS.gemini.slice(0, 2).map((x) => x.id), [NB3, "gemini-nano-banana-2.1"]);
  assert.deepEqual(m.sizes, ["1K", "2K", "4K", "8K"]);
  assert.equal(m.defaultSize, "1K");
  assert.deepEqual(m.thinking, ["minimal", "medium", "high"]);
  assert.equal(m.defaultThinking, "medium");
  assert.equal(m.api, "interactions");
  assert.equal(m.maxRefs, 14);
  assert.deepEqual(m.modalities, ["TEXT", "IMAGE"]);
  for (const a of ["1:1", "16:9", "21:9", "1:4", "4:1", "1:8", "8:1"]) assert.ok(m.aspects.includes(a), a);
  assert.equal(M.supportsTransparent("gemini", NB3), true);
  assert.equal(M.supportsTransparent("gemini", "gemini-nano-banana-2.1"), false, "older Gemini models: no native alpha");
  assert.equal(M.supportsTransparent("gemini", "gemini-3-pro-image"), false);
  assert.equal(providers.supportsBatchFor("gemini", NB3), true);
  assert.equal(providers.noBatchReason("gemini", NB3), "");
});
await test("catalogue: OpenRouter lists google/gemini-nano-banana-3 (its first model stays 2.1; no transparent switch there)", () => {
  assert.ok(M.getModel("openrouter", "google/gemini-nano-banana-3"));
  assert.equal(M.defaultModelId("openrouter"), "google/gemini-nano-banana-2.1");
  assert.equal(M.supportsTransparent("openrouter", "google/gemini-nano-banana-3"), false);
  assert.equal(providers.supportsBatchFor("openrouter", "google/gemini-nano-banana-3"), false);
});
await test("sizes: 8K only where a model has it; 0.5K -> 1K and 8K kept for NB3; 8K -> 4K for 2.1; shared size tables", () => {
  assert.equal(M.fitGeminiSize(NB3, "8K"), "8K");
  assert.equal(M.fitGeminiSize(NB3, "0.5K"), "1K");
  assert.equal(M.fitGeminiSize(NB3, ""), "1K");
  assert.equal(M.fitGeminiSize("gemini-nano-banana-2.1", "8K"), "4K");
  assert.equal(M.fitGeminiSize("gemini-3.1-flash-image", "8K"), "4K");
  assert.equal(M.fitGeminiThinking(NB3, "high"), "high");
  assert.equal(M.fitGeminiThinking(NB3, "xhigh"), "medium");
  assert.deepEqual(tierQualityField("gemini").options, ["0.5K", "1K", "2K", "4K", "8K"]);
  assert.deepEqual(generatedSize({ provider: "gemini", width: 1024, height: 1024, imageSize: "8K" }), { w: 8192, h: 8192, approx: true });
  assert.equal(requestEdge("gemini", "8K"), 8192);
  assert.equal(normalizeUpscaleSettings({ imageSize: "8K" }).imageSize, "8K");
  assert.equal(geminiSizeFor(NB3, 6000, "8K"), "8K");
  assert.equal(geminiSizeFor(NB3, 6000, "4K"), "4K", "the type's cap still wins");
});

// ---------- Now: Interactions ----------
await test("Now (Interactions): 1K, default thinking omitted, store:false, refs first then the prompt, no background", async () => {
  const calls = mockFetch(() => [200, ixAnswer({ total_input_tokens: 400, total_output_tokens: 1120 })]);
  const r = await gemini.generate({ apiKey: KEY, model: NB3, prompt: "a fox", refs: [picture], width: 1024, height: 1024, imageSize: "1K", thinkingLevel: "medium" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/interactions");
  assert.equal(calls[0].init.headers["x-goog-api-key"], KEY);
  const b = calls[0].body;
  assert.equal(b.model, NB3);
  assert.equal(b.store, false);
  assert.deepEqual(b.input.map((p) => p.type), ["image", "text"]);
  assert.equal(b.input[1].text, "a fox");
  assert.deepEqual(b.response_format, { type: "image", aspect_ratio: "1:1", image_size: "1K" });
  assert.equal(b.generation_config, undefined, "medium is the model's default: not sent");
  assert.equal(r.route, "interactions");
  assert.equal(r.blob.type, "image/png");
});
await test("Now (Interactions): 8K + thinking high + 16:9 + transparent -> image_size 8K, thinking_level high, background transparent, PNG", async () => {
  const calls = mockFetch(() => [200, ixAnswer({})]);
  await gemini.generate({ apiKey: KEY, model: NB3, prompt: "p", width: 1920, height: 1080, imageSize: "8K", thinkingLevel: "high", transparent: true });
  const b = calls[0].body;
  assert.equal(b.input, "p", "no refs: plain text input");
  assert.deepEqual(b.response_format, { type: "image", aspect_ratio: "16:9", image_size: "8K", background: "transparent", mime_type: "image/png" });
  assert.deepEqual(b.generation_config, { thinking_level: "high" });
});
await test("Now (Interactions): thinking minimal sent; opaque edit -> background opaque (no mime); unknown 0.5K -> 1K", async () => {
  const calls = mockFetch(() => [200, ixAnswer({})]);
  await gemini.generate({ apiKey: KEY, model: NB3, prompt: "p", refs: [picture], width: 768, height: 1024, imageSize: "0.5K", thinkingLevel: "minimal", opaque: true });
  const b = calls[0].body;
  assert.deepEqual(b.response_format, { type: "image", aspect_ratio: "3:4", image_size: "1K", background: "opaque" });
  assert.deepEqual(b.generation_config, { thinking_level: "minimal" });
});
await test("older Gemini models never get a background field (transparent ignored)", async () => {
  const calls = mockFetch(() => [200, ixAnswer({})]);
  await gemini.generate({ apiKey: KEY, model: "gemini-nano-banana-2.1", prompt: "p", width: 1024, height: 1024, imageSize: "4K", transparent: true });
  assert.equal(calls[0].body.response_format.background, undefined);
  assert.equal(calls[0].body.response_format.mime_type, undefined);
  const c2 = mockFetch(() => [200, { candidates: [{ content: { parts: [{ inlineData: { data: B64, mimeType: "image/png" } }] } }] }]);
  await gemini.generate({ apiKey: KEY, model: "gemini-3.1-flash-image", prompt: "p", width: 1024, height: 1024, imageSize: "1K", transparent: true });
  assert.equal(c2[0].body.generationConfig.image_config.background, undefined);
});

// ---------- Now: generateContent fallback ----------
await test("Now (fallback): Interactions 404 -> generateContent with image_size 8K, background TRANSPARENT, thinking_config high", async () => {
  const calls = mockFetch((url) => url.endsWith("/interactions")
    ? [404, { error: { message: "model not found" } }]
    : [200, { candidates: [{ content: { parts: [{ text: "x" }, { inlineData: { data: B64, mimeType: "image/png" } }] } }], usageMetadata: { promptTokenCount: 300, candidatesTokenCount: 11340, thoughtsTokenCount: 500 } }]);
  const warn = console.warn; console.warn = () => {};
  let r;
  try { r = await gemini.generate({ apiKey: KEY, model: NB3, prompt: "p", refs: [picture], width: 2100, height: 900, imageSize: "8K", thinkingLevel: "high", transparent: true }); }
  finally { console.warn = warn; }
  assert.equal(calls.length, 2);
  assert.equal(calls[1].url, `https://generativelanguage.googleapis.com/v1beta/models/${NB3}:generateContent`);
  const b = calls[1].body;
  assert.deepEqual(b.contents[0].parts.map((p) => Object.keys(p)[0]), ["inline_data", "text"]);
  assert.deepEqual(b.generationConfig, {
    response_modalities: ["TEXT", "IMAGE"],
    image_config: { aspect_ratio: "21:9", image_size: "8K", background: "TRANSPARENT" },
    thinking_config: { thinking_level: "high" },
  });
  assert.equal(r.route, "generateContent (fallback from interactions)");
  // cost = max(table $0.3402, usage at standard rates): 300*1.5 + 11340*30 + 500*7.5 per 1M
  near(r.cost, Math.max(0.3402, (300 * 1.5 + 11340 * 30 + 500 * 7.5) / 1e6), 1e-9);
});
await test("Now: a 400 that is not 'unsupported' (e.g. blocked prompt) does NOT fall back", async () => {
  const calls = mockFetch(() => [400, { error: { message: "Request contains an invalid argument." } }]);
  await assert.rejects(gemini.generate({ apiKey: KEY, model: NB3, prompt: "p", imageSize: "1K" }));
  assert.equal(calls.length, 1);
});

// ---------- Batch line ----------
await test("Batch: batchGenerateContent JSONL line: 8K, 4:5, thinking high, background TRANSPARENT; default thinking omitted; opaque", async () => {
  let jsonl = "";
  const calls = mockFetch((url) => {
    if (url.includes("/upload/v1beta/files")) return [200, { file: { name: "files/f1", uri: "https://x/files/f1" } }];
    if (url.endsWith(":batchGenerateContent")) return [200, { name: "batches/b1" }];
    return [404, {}];
  });
  const items = [
    { id: "a", prompt: "one", refs: [picture], width: 1024, height: 1280, imageSize: "8K", thinkingLevel: "high", transparent: true },
    { id: "b", prompt: "two", refs: [], width: 1024, height: 1024, imageSize: "2K", thinkingLevel: "medium" },
    { id: "c", prompt: "three", refs: [picture], width: 1024, height: 1024, imageSize: "4K", opaque: true },
  ];
  const r = await submitGemini({ apiKey: KEY, model: NB3, items });
  assert.equal(r.remoteId, "batches/b1");
  for (const c of calls) if (c.url.includes("/upload/") && c.body instanceof Blob) {
    const t = await c.body.text();
    if (t.includes(".jsonl")) jsonl = t;
  }
  const lines = jsonl.split(/\r?\n/).filter((l) => l.startsWith("{\"key\"")).map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  const [a, b, c] = lines.map((l) => l.request.generation_config);
  assert.deepEqual(a, { response_modalities: ["TEXT", "IMAGE"], image_config: { aspect_ratio: "4:5", image_size: "8K", background: "TRANSPARENT" }, thinking_config: { thinking_level: "high" } });
  assert.deepEqual(b, { response_modalities: ["TEXT", "IMAGE"], image_config: { aspect_ratio: "1:1", image_size: "2K" } });
  assert.deepEqual(c.image_config, { aspect_ratio: "1:1", image_size: "4K", background: "OPAQUE" });
  assert.deepEqual(lines[0].request.contents[0].parts.map((p) => Object.keys(p)[0]), ["text", "file_data", "text"]);
  const create = calls.find((x) => x.url.endsWith(":batchGenerateContent"));
  assert.equal(create.url, `https://generativelanguage.googleapis.com/v1beta/models/${NB3}:batchGenerateContent`);
});

// ---------- price ----------
await test("price table (Google's per-image rows): Now 1K/2K/4K/8K = $0.0336/0.0504/0.113/0.3402; Batch $0.0168/0.0252/0.0567/0.1701", () => {
  const now = { "1K": 0.0336, "2K": 0.0504, "4K": 0.113, "8K": 0.3402 };
  const batch = { "1K": 0.0168, "2K": 0.0252, "4K": 0.0567, "8K": 0.1701 }; // 4K: Google rounds the Now row (3,780 x $30/M = 0.1134)
  for (const s of Object.keys(now)) {
    assert.equal(gemini.imageCost(NB3, s), now[s]);
    assert.equal(M.getModel("gemini", NB3).batchPrice[s], batch[s]);
    near(M.getModel("gemini", NB3).tokens[s] * 15 / 1e6, batch[s], 1e-9);
  }
});
await test("every Gemini image model's per-size tokens / prices match AI Studio's pricing page (2026-12-08)", () => {
  // [tokens, Now price] per size, image output rate per 1M tokens
  const rows = {
    "gemini-nano-banana-3": [30, { "1K": [1120, 0.0336], "2K": [1680, 0.0504], "4K": [3780, 0.113], "8K": [11340, 0.3402] }],
    "gemini-nano-banana-2.1": [30, { "1K": [1120, 0.0336], "2K": [1680, 0.0504], "4K": [3780, 0.113] }],
    "gemini-3.1-flash-image": [60, { "0.5K": [747, 0.045], "1K": [1120, 0.067], "2K": [1680, 0.101], "4K": [2520, 0.151] }],
    "gemini-3.1-flash-lite-image": [30, { "1K": [1120, 0.0336] }],
    "gemini-3-pro-image": [120, { "1K": [1120, 0.134], "2K": [1120, 0.134], "4K": [2000, 0.24] }],
  };
  for (const [id, [rate, sizes]] of Object.entries(rows)) {
    const m = M.getModel("gemini", id);
    assert.deepEqual(m.sizes, Object.keys(sizes), id);
    for (const [s, [tok, usd]] of Object.entries(sizes)) {
      assert.equal(m.tokens[s], tok, `${id} ${s} tokens`);
      assert.equal(m.price[s], usd, `${id} ${s} price`);
      near(tok * rate / 1e6, usd, 0.0006); // Google rounds the price row to 3-4 decimals
    }
  }
});
await test("estimates: batch = tokens x $15/M + thinking (medium, per size tier: 1,580 / 899 / 2,210 / 5,580) x $3.75/M + (1,120/ref + 150 text) x $0.75/M; Now = 2x batch", () => {
  const exp = { "1K": 1120, "2K": 1680, "4K": 3780, "8K": 11340 };
  // thinking measured per tier at medium (real batch sketch paints 2026-12-08; catalogue thoughtsBySize, fix 2026-12-09)
  const think = { "1K": 1580, "2K": 899, "4K": 2210, "8K": 5580 };
  for (const [s, tok] of Object.entries(exp)) {
    const it = [{ imageSize: s, refs: [1, 2] }];
    const batch = C.estimateBatchCost("gemini", NB3, it);
    near(batch, tok * 15 / 1e6 + think[s] * 3.75 / 1e6 + (1120 * 2 + 150) * 0.75 / 1e6, 1e-12);
    near(C.estimateSyncCost("gemini", NB3, it), batch * 2, 1e-12);
  }
  // an image alone (no prompt / refs) matches Google's per-image price at both rates
  near(11340 * 15 / 1e6, 0.1701, 1e-9);
  near(11340 * 30 / 1e6, 0.3402, 1e-9);
  assert.equal(C.geminiTierOf(NB3), "nb3");
  assert.equal(C.geminiTierOf("gemini-nano-banana-2.1"), "nb21");
});

// ---------- usage ----------
await test("usage: Interactions Usage (output_tokens_by_modality, thoughts) priced per modality; generateContent unchanged", () => {
  const ix = { total_input_tokens: 1000, total_output_tokens: 1200, total_thought_tokens: 300, output_tokens_by_modality: [{ modality: "image", tokens: 1120 }, { modality: "text", tokens: 80 }] };
  near(C.geminiBatchCost(ix, NB3), (1000 * 0.75 + 1120 * 15 + (80 + 300) * 3.75) / 1e6, 1e-12);
  near(C.geminiSyncCost(ix, NB3), 2 * (1000 * 0.75 + 1120 * 15 + (80 + 300) * 3.75) / 1e6, 1e-12);
  const gc = { promptTokenCount: 1000, candidatesTokenCount: 1200, thoughtsTokenCount: 300, candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1120 }] };
  near(C.geminiBatchCost(gc, NB3), C.geminiBatchCost(ix, NB3), 1e-12);
  // without a breakdown every output token counts as image (the safe side)
  near(C.geminiBatchCost({ total_input_tokens: 0, total_output_tokens: 1120 }, NB3), 1120 * 15 / 1e6, 1e-12);
});
await test("usage: the call log reads Interactions token counts (total_input_tokens / total_output_tokens)", () => {
  assert.deepEqual(tokensFrom(ixAnswer({ total_input_tokens: 512, total_output_tokens: 1680 })), { in: 512, out: 1680 });
  assert.deepEqual(tokensFrom({ usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 9 } }), { in: 7, out: 9 });
});
await test("Now cost: Interactions usage above the table wins; a refusal (no image) still carries its billed cost", async () => {
  mockFetch(() => [200, ixAnswer({ total_input_tokens: 2000, total_output_tokens: 1680, total_thought_tokens: 4000, output_tokens_by_modality: [{ modality: "image", tokens: 1680 }] })]);
  const r = await gemini.generate({ apiKey: KEY, model: NB3, prompt: "p", imageSize: "2K" });
  near(r.cost, (2000 * 1.5 + 1680 * 30 + 4000 * 7.5) / 1e6, 1e-12);
  assert.ok(r.cost > 0.0504);
  mockFetch(() => [200, { steps: [{ type: "model_output", content: [{ type: "text", text: "I can't" }] }], usage: { total_input_tokens: 100, total_output_tokens: 10 } }]);
  await assert.rejects(gemini.generate({ apiKey: KEY, model: NB3, prompt: "p", imageSize: "1K" }), (e) => e.cost > 0);
});

console.log(`${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
