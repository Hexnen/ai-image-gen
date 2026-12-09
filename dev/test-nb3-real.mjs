// Nano Banana 3 after the first two REAL paid calls (2026-12-08; evidence: a 1K token portrait and the alleys sketch, both
// "generateContent (fallback from interactions)"). The shapes below are copied from those calls (bodies, the 400, usage), the
// pictures replaced by a tiny PNG. Fixes: (1) the Interactions body without `delivery` (the server refused "inline"), the
// answer read from model_output steps only, the fallback kept; (2) estimates price thinking, prompt text and input pictures;
// (3) the call log keeps thinking tokens; (4) a Gemini picture's real size per tier and aspect, the sketch's tier by its
// planned size. Node only, stubbed fetch: NO network, NO key, NO paid call. Run: node dev/test-nb3-real.mjs
import assert from "node:assert/strict";

globalThis.game = { user: { isGM: true, id: "gm", name: "GM" }, settings: { get: () => undefined }, i18n: { localize: (k) => k, format: (k) => k, has: () => false }, modules: new Map() };
class F { constructor(o) { this.o = o; } }
globalThis.foundry ??= { data: { fields: { NumberField: F, StringField: F, ObjectField: F, BooleanField: F, DataField: F, ArrayField: F, SchemaField: F } }, utils: { escapeHTML: (s) => s, randomID: () => "id" } };

const M = await import("../scripts/providers/models.mjs");
const gemini = await import("../scripts/providers/gemini.mjs");
const C = await import("../scripts/batch/cost.mjs");
const CL = await import("../scripts/cost-learning.mjs");
const { tokensFrom, toCSV } = await import("../scripts/call-log.mjs");

const NB3 = "gemini-nano-banana-3";
const KEY = "g-test-placeholder";
let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);
const within = (a, b, pct) => assert.ok(Math.abs(a / b - 1) <= pct, `${a} vs ${b}: off by ${((a / b - 1) * 100).toFixed(1)} %`);

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const B64 = Buffer.from([...PNG, ...PNG]).toString("base64");
const OTHER = Buffer.from([...PNG, ...PNG, ...PNG]).toString("base64"); // "our schematic", echoed back
const picture = new Blob([PNG], { type: "image/png" });

// ---------- the real calls (evidence.json / alleys_comic_persp_nb3_evidence.json) ----------
const PORTRAIT_PROMPT = "portret w stylu znanym z disco elysium: Fantasy tavern keeper token portrait, bez podkrążonych oczu Framed as a map token: head and shoulders, centred, filling a square frame, plain simple background.";
const REAL_400 = { error: { message: "Image delivery mode is not supported.", code: "invalid_request" } };
const PORTRAIT_USAGE = {
  promptTokenCount: 47, candidatesTokenCount: 1120, totalTokenCount: 2689,
  promptTokensDetails: [{ modality: "TEXT", tokenCount: 47 }], candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1120 }],
  thoughtsTokenCount: 1522, serviceTier: "standard"
};
const ALLEYS_USAGE = {
  promptTokenCount: 4332, candidatesTokenCount: 1120, totalTokenCount: 7031,
  promptTokensDetails: [{ modality: "TEXT", tokenCount: 3212 }, { modality: "IMAGE", tokenCount: 1120 }],
  candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 1120 }], thoughtsTokenCount: 1579, serviceTier: "standard"
};
const gcAnswer = (usage) => ({
  candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/jpeg", data: B64 }, thoughtSignature: "c2ln" }], role: "model" }, finishReason: "STOP", index: 0 }],
  usageMetadata: usage, modelVersion: NB3, responseId: "r"
});
const PORTRAIT_BILLED = 0.0450855, ALLEYS_BILLED = 2 * (4332 * 0.75 + 1120 * 15 + 1579 * 3.75) / 1e6; // 0.0519405
const ALLEYS_PROMPT_CHARS = 13804; // alleys_comic_persp_nb3_prompt.txt

function mockFetch(respond) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), body: typeof init.body === "string" ? JSON.parse(init.body) : init.body });
    const [status, json] = respond(String(url), calls.length);
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  };
  return calls;
}
const quiet = async (fn) => { const w = console.warn; console.warn = () => {}; try { return await fn(); } finally { console.warn = w; } };

// ---------- 1. Interactions body ----------
await test("1: the portrait's Interactions body = the real one minus response_format.delivery (the AI Studio guide's shape)", async () => {
  const calls = mockFetch(() => [200, { steps: [{ type: "model_output", content: [{ type: "image", data: B64, mime_type: "image/jpeg" }] }] }]);
  const r = await gemini.generate({ apiKey: KEY, model: NB3, prompt: PORTRAIT_PROMPT, width: 1024, height: 1024, imageSize: "1K", thinkingLevel: "medium" });
  assert.deepEqual(calls[0].body, {
    model: NB3, store: false, input: PORTRAIT_PROMPT,
    response_format: { type: "image", aspect_ratio: "1:1", image_size: "1K" }
  });
  assert.equal(r.route, "interactions");
  assert.equal(r.blob.type, "image/jpeg");
  // the sketch's body: the schematic first, then the prompt; 4:3 2K; still no delivery
  const c2 = mockFetch(() => [200, { steps: [{ type: "model_output", content: [{ type: "image", data: B64, mime_type: "image/jpeg" }] }] }]);
  await gemini.generate({ apiKey: KEY, model: NB3, prompt: "paint it", refs: [picture], width: 2336, height: 1752, imageSize: "2K", thinkingLevel: "medium" });
  assert.deepEqual(c2[0].body.input.map((p) => p.type), ["image", "text"]);
  assert.deepEqual(c2[0].body.response_format, { type: "image", aspect_ratio: "4:3", image_size: "2K" });
  for (const m of ["gemini-nano-banana-2.1", NB3]) assert.ok(!("delivery" in gemini.buildInteractionsBody({ model: m, prompt: "p", parts: [], aspect: "1:1", size: "1K", think: "" }).response_format), m);
});

await test("1: the real 400 still falls back to generateContent (one try each), priced from the real usage: $0.0450855", async () => {
  const calls = mockFetch((url) => (url.endsWith("/interactions") ? [400, REAL_400] : [200, gcAnswer(PORTRAIT_USAGE)]));
  const r = await quiet(() => gemini.generate({ apiKey: KEY, model: NB3, prompt: PORTRAIT_PROMPT, width: 1024, height: 1024, imageSize: "1K", thinkingLevel: "medium" }));
  assert.equal(calls.length, 2);
  assert.equal(r.route, "generateContent (fallback from interactions)");
  assert.deepEqual(calls[1].body, {
    contents: [{ parts: [{ text: PORTRAIT_PROMPT }] }],
    generationConfig: { response_modalities: ["TEXT", "IMAGE"], image_config: { aspect_ratio: "1:1", image_size: "1K" } }
  }, "the generateContent body that worked, unchanged");
  near(r.cost, PORTRAIT_BILLED, 1e-12);
  assert.ok(gemini.isUnsupportedStatus(400, REAL_400.error.message));
  // a 400 that is not "unsupported" (a bad key, a blocked prompt) is not retried elsewhere
  const c2 = mockFetch(() => [400, { error: { message: "API key not valid. Please pass a valid API key.", code: "invalid_request" } }]);
  await assert.rejects(gemini.generate({ apiKey: KEY, model: NB3, prompt: "p", imageSize: "1K" }));
  assert.equal(c2.length, 1);
});

await test("1: the answer is read from model_output steps only: our echoed input (user_input) and thought images are never the result", async () => {
  const steps = (extra) => ({
    id: "ix", status: "completed",
    steps: [
      { type: "user_input", content: [{ type: "image", data: OTHER, mime_type: "image/png" }, { type: "text", text: "paint the schematic ".repeat(40) }] },
      { type: "thought", signature: "c2ln", summary: [{ type: "image", data: OTHER, mime_type: "image/png" }] },
      ...extra
    ],
    usage: { total_input_tokens: 4332, total_output_tokens: 1120, total_thought_tokens: 1579, input_tokens_by_modality: [{ modality: "text", tokens: 3212 }, { modality: "image", tokens: 1120 }], output_tokens_by_modality: [{ modality: "image", tokens: 1120 }] }
  });
  assert.deepEqual(gemini.findImage(steps([{ type: "model_output", content: [{ type: "text", text: "here" }, { type: "image", data: B64, mime_type: "image/jpeg" }] }])), { data: B64, mime: "image/jpeg" });
  assert.equal(gemini.findImage(steps([{ type: "model_output", content: [{ type: "text", text: "I can't paint that." }] }])), null, "a refusal is not our schematic");
  mockFetch(() => [200, steps([{ type: "model_output", content: [{ type: "text", text: "I can't paint that." }] }])]);
  await assert.rejects(gemini.generate({ apiKey: KEY, model: NB3, prompt: "p", refs: [picture], imageSize: "1K" }), (e) => {
    assert.match(e.message, /I can't paint that\./);
    assert.doesNotMatch(e.message, /paint the schematic/, "the error quotes the model, not our prompt");
    near(e.cost, ALLEYS_BILLED, 1e-12); // billed anyway: priced from the Interactions usage
    return true;
  });
  // the SDK's convenience field still wins; generateContent answers unchanged
  assert.deepEqual(gemini.findImage({ output_image: { data: B64, mime_type: "image/jpeg" }, steps: [] }), { data: B64, mime: "image/jpeg" });
  assert.deepEqual(gemini.findImage(gcAnswer(PORTRAIT_USAGE)), { data: B64, mime: "image/jpeg" });
});

// ---------- 2. estimates ----------
await test("2: the table estimate prices thinking, prompt text and the schematic: both real calls within 3 % (were 25 % and 34 % low)", () => {
  const portrait = C.estimateSyncCost("gemini", NB3, [{ imageSize: "1K", thinkingLevel: "medium", promptChars: PORTRAIT_PROMPT.length }]);
  within(portrait, PORTRAIT_BILLED, 0.03);
  const alleys = C.estimateSyncCost("gemini", NB3, [{ imageSize: "1K", thinkingLevel: "medium", refs: [1], promptChars: ALLEYS_PROMPT_CHARS }]);
  within(alleys, ALLEYS_BILLED, 0.03);
  // the default level ("" = the model's own, medium) prices like medium; Batch is half
  near(C.estimateSyncCost("gemini", NB3, [{ imageSize: "1K", promptChars: PORTRAIT_PROMPT.length }]), portrait, 1e-15);
  near(C.estimateBatchCost("gemini", NB3, [{ imageSize: "1K", thinkingLevel: "medium", refs: [1], promptChars: ALLEYS_PROMPT_CHARS }]) * 2, alleys, 1e-15);
  // levels order; the tokens per part
  const at = (thinkingLevel) => C.estimateSyncCost("gemini", NB3, [{ imageSize: "1K", thinkingLevel }]);
  assert.ok(at("minimal") < at("medium") && at("medium") < at("high"));
  assert.deepEqual(C.geminiEstimateTokens(NB3, { imageSize: "1K", refs: 1, promptChars: ALLEYS_PROMPT_CHARS }), { in: Math.ceil(ALLEYS_PROMPT_CHARS / 4) + 1120, image: 1120, thoughts: 1580 });
  assert.equal(M.GEMINI_REF_TOKENS, ALLEYS_USAGE.promptTokensDetails[1].tokenCount, "one picture in = the schematic's real token count");
  assert.ok(M.getModel("gemini", NB3).thoughts.medium >= Math.max(PORTRAIT_USAGE.thoughtsTokenCount, ALLEYS_USAGE.thoughtsTokenCount));
});

await test("2: the window's path (generate-flow estimateInfo) passes the thinking level; the learned path prices Gemini's prompt text too", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../scripts/generate-flow.mjs", import.meta.url), "utf8");
  assert.match(src, /imageSize: cfg\.imageSize, thinkingLevel: cfg\.thinkingLevel, promptChars \};/);
  // Gemini text rate per tier, batch half
  near(C.textTokenPrice("gemini", "sync", NB3), 1.5 / 1e6, 1e-18);
  near(C.textTokenPrice("gemini", "batch", NB3), 0.75 / 1e6, 1e-18);
  near(C.textTokenPrice("gemini", "sync", "gemini-3-pro-image"), 2 / 1e6, 1e-18);
  assert.equal(C.textTokenPrice("openrouter"), 0);
  // three logged sketch paints (tokens as the fixed log keeps them: img split from text) -> base + this prompt's text
  const key = { provider: "gemini", model: NB3, imageSize: "1K", thinkingLevel: "medium", refsCount: 1 };
  const rows = [0, 1, 2].map((i) => ({ ...key, ts: `2026-12-08T22:0${i}:00Z`, status: "ok", costKind: "actual", kind: "fast", cost: ALLEYS_BILLED, tokens: tokensFrom(gcAnswer(ALLEYS_USAGE)) }));
  const l = CL.summarize(rows).get(CL.learnKey(key, "sync"));
  assert.ok(l && l.n === 3 && l.split === true);
  near(l.base, ALLEYS_BILLED - 3212 * 1.5 / 1e6, 1e-12);
  const same = CL.learnedPrice(l, { provider: "gemini", model: NB3, promptChars: 3212 * 4 });
  near(same.display, ALLEYS_BILLED, 1e-12);
  assert.ok(CL.learnedPrice(l, { provider: "gemini", model: NB3, promptChars: 20000 }).display > same.display, "a longer prompt costs more");
  // rows logged before the fix (no tokens.img): their cost already holds the text, so the median stands (never counted twice)
  const old = rows.map((r) => ({ ...r, tokens: { in: 4332, out: 1120 } }));
  const lo = CL.summarize(old).get(CL.learnKey(key, "sync"));
  assert.equal(lo.split, false);
  assert.deepEqual(CL.learnedPrice(lo, { provider: "gemini", model: NB3, promptChars: 20000 }), { display: lo.median, limit: CL.learnedLimit(lo) });
  // the batch record's path: items carry the thinking level and the prompt (estimateBatchInfo -> estimateBatchCost)
  const info = CL.estimateBatchInfo("gemini", NB3, [{ imageSize: "1K", thinkingLevel: "medium", refs: [1], promptChars: ALLEYS_PROMPT_CHARS }]);
  within(info.display * 2, ALLEYS_BILLED, 0.03);
});

// ---------- 3. call log ----------
await test("3: the call log keeps thinking tokens (billed outside out) and the picture part of the input", () => {
  assert.deepEqual(tokensFrom(gcAnswer(PORTRAIT_USAGE)), { in: 47, out: 1120, img: 0, imgOut: 1120, thoughts: 1522 });
  assert.deepEqual(tokensFrom(gcAnswer(ALLEYS_USAGE)), { in: 4332, out: 1120, img: 1120, imgOut: 1120, thoughts: 1579 });
  const t = tokensFrom(gcAnswer(PORTRAIT_USAGE));
  assert.equal(t.in + t.out + t.thoughts, PORTRAIT_USAGE.totalTokenCount, "in + out + thoughts = what was billed");
  // Interactions Usage (OpenAPI schema)
  assert.deepEqual(tokensFrom({ usage: { total_input_tokens: 4332, total_output_tokens: 1120, total_thought_tokens: 1579, input_tokens_by_modality: [{ modality: "text", tokens: 3212 }, { modality: "image", tokens: 1120 }] } }), { in: 4332, out: 1120, img: 1120, thoughts: 1579 });
  // OpenAI rows unchanged
  assert.deepEqual(tokensFrom({ usage: { input_tokens: 3480, output_tokens: 2574, input_tokens_details: { image_tokens: 1518, text_tokens: 1962 } } }), { in: 3480, out: 2574, img: 1518 });
  assert.deepEqual(tokensFrom({ usage: { input_tokens: 10, output_tokens: 20 } }), { in: 10, out: 20 });
  // CSV has a thinking column
  const csv = toCSV([{ ts: "t", provider: "gemini", tokens: t }]).split("\r\n");
  const cols = csv[0].split(",");
  assert.equal(csv[1].split(",")[cols.indexOf("tokensThoughts")], "1522");
});

// ---------- 4. real picture size per tier ----------
await test("4: Gemini pictures have their real size per tier and aspect (the real NB3 1K 4:3 came back 1152x864)", () => {
  const d = (m, s, w, h) => { const x = M.geminiDims(m, s, w, h); return x && [x.width, x.height]; };
  assert.deepEqual(d(NB3, "1K", 1536, 1152), [1152, 864], "the real alleys call");
  assert.deepEqual(d(NB3, "1K", 1024, 1024), [1024, 1024]);
  assert.deepEqual(d(NB3, "2K", 2416, 1744), [2336, 1752]);
  assert.deepEqual(d(NB3, "8K", 1920, 1080), [10880, 6120]);
  assert.deepEqual(d(NB3, "2K", 800, 1000), [1817, 2272]);
  assert.deepEqual(d(NB3, "0.5K", 1024, 1024), [1024, 1024], "NB3 has no 0.5K: 1K");
  assert.deepEqual(d("gemini-nano-banana-2.1", "1K", 1536, 1152), [1200, 896]);
  assert.deepEqual(d("gemini-3.1-flash-image", "0.5K", 1600, 900), [688, 384]);
  assert.deepEqual(d("gemini-3-pro-image", "4K", 2100, 900), [6336, 2688]);
  assert.equal(M.geminiDims("google/gemini-nano-banana-3", "1K", 1, 1), null, "not a Gemini catalogue model");
});

await test("4: the sketch's tier reaches the planned map (2416x1744 -> 2K), never below the type's own tier; the price effect", () => {
  assert.equal(M.geminiTierFor(NB3, 2416, 1744, "1K"), "2K");
  assert.equal(M.geminiTierFor(NB3, 2416, 1744, ""), "2K");
  assert.equal(M.geminiTierFor(NB3, 2416, 1744, "4K"), "4K", "a GM's higher choice stays");
  assert.equal(M.geminiTierFor(NB3, 1024, 1024, "1K"), "1K");
  assert.equal(M.geminiTierFor(NB3, 3840, 2160, "1K"), "4K");
  assert.equal(M.geminiTierFor("gemini-3.1-flash-lite-image", 2416, 1744, "1K"), "1K", "the only tier it has");
  assert.equal(M.geminiTierFor("gemini-3.1-flash-image", 900, 600, "0.5K"), "1K");
  // the alleys paint at 2K: $0.0504 image + thinking + the schematic + the prompt's text
  const p2k = C.estimateSyncCost("gemini", NB3, [{ imageSize: "2K", thinkingLevel: "medium", refs: [1], promptChars: ALLEYS_PROMPT_CHARS }]);
  near(p2k, (1680 * 30 + 899 * 7.5 + (Math.ceil(ALLEYS_PROMPT_CHARS / 4) + 1120) * 1.5) / 1e6, 1e-12);
  console.log(`     alleys paint, NB3 2K medium: Now $${p2k.toFixed(4)}, Batch $${(p2k / 2).toFixed(4)} (1K was billed $${ALLEYS_BILLED.toFixed(4)})`);
});

// ---------- 5. thinking by size tier (fix 2026-12-09, real NB3 4K / 8K batch sketch paints) ----------
// the alleys sketch prompt (13,809 chars of text) + its schematic, Batch: billed 4K $0.06379875, 8K $0.19427625 (8K thought
// 5,580 tokens, 2K 899, 4K 1,026, 1K 1,522 / 1,579 at medium); the table estimate was 8 % low at 8K (thinking priced as 1,580)
await test("5: thinking is estimated per size tier where measured: NB3 8K / 4K real batch paints within 1 % (8K was 8 % low)", () => {
  const t = (level, size) => M.geminiThoughtTokens(NB3, level, size);
  assert.deepEqual(["1K", "2K", "4K", "8K"].map((s) => t("medium", s)), [1580, 899, 2210, 5580]);
  assert.equal(t("medium", ""), 1580, "no size: the level's figure, as before");
  assert.equal(t("", "8K"), 5580, "the default level = medium");
  assert.equal(t("high", "8K"), 9039, "high has its own measured row (fix 2026-12-09), not medium's tier share");
  assert.equal(t("minimal", "8K"), Math.round(M.getModel("gemini", NB3).thoughts.minimal * 5580 / 1580), "a level without its own row scales by the tier's share");
  assert.ok(t("minimal", "8K") < t("medium", "8K") && t("medium", "8K") < t("high", "8K"));
  // a model without measured tiers keeps its level figure at every size
  assert.equal(M.geminiThoughtTokens("gemini-nano-banana-2.1", "medium", "4K"), M.geminiThoughtTokens("gemini-nano-banana-2.1", "medium"));
  assert.equal(C.geminiEstimateTokens(NB3, { imageSize: "8K", thinkingLevel: "medium" }).thoughts, 5580, "the estimate path reads the tier");
  const item = (imageSize) => ({ imageSize, thinkingLevel: "medium", refs: [1], promptChars: 13809 });
  within(C.estimateBatchCost("gemini", NB3, [item("8K")]), 0.19427625, 0.01);
  // 4K medium: the median of four real runs (2026-12-09, n=4: this paint 1,026 + three "Generuj scenę" 9:16 runs 3,377 / 2,443 /
  // 1,976 thought tokens, no references, ~540 prompt tokens, billed $0.06977 / $0.066272 / $0.06447): each within 8 %
  // (the 1,026 alone priced the scene runs 6-14 % low)
  within(C.estimateBatchCost("gemini", NB3, [item("4K")]), 0.06379875, 0.08);
  const scene4k = C.estimateBatchCost("gemini", NB3, [{ imageSize: "4K", thinkingLevel: "medium", refs: [], promptChars: 2100 }]);
  for (const billed of [0.06977, 0.066272, 0.06447]) within(scene4k, billed, 0.07);
  near(C.estimateSyncCost("gemini", NB3, [item("8K")]), C.estimateBatchCost("gemini", NB3, [item("8K")]) * 2, 1e-12);
});

// ---------- 6. thinking HIGH (fix 2026-12-09, real NB3 4K high batch alleys sketch paint) ----------
// the batch result line's usageMetadata as Google returned it (image data / signature cut); the record estimated $0.06782325
// (high guessed as twice medium: 2,052 thought tokens at 4K) and was billed $0.0957225 (9,539 thought tokens)
const HIGH_4K_USAGE = {
  promptTokenCount: 4335, candidatesTokenCount: 3780, totalTokenCount: 17654,
  promptTokensDetails: [{ modality: "IMAGE", tokenCount: 1120 }, { modality: "TEXT", tokenCount: 3215 }],
  candidatesTokensDetails: [{ modality: "IMAGE", tokenCount: 3780 }], thoughtsTokenCount: 9539, serviceTier: "SERVICE_TIER_STANDARD"
};
const HIGH_4K_BILLED = 0.0957225, HIGH_4K_OLD_ESTIMATE = 0.06782325;
await test("6: thinking high is the measured ~9.3x medium: NB3 4K high batch paint estimated within 1 % of the bill (was 29 % low)", () => {
  // the usage prices to the bill, thoughts at the text-output rate
  near(C.geminiBatchCost(HIGH_4K_USAGE, NB3), HIGH_4K_BILLED, 1e-12);
  assert.deepEqual(tokensFrom(gcAnswer(HIGH_4K_USAGE)), { in: 4335, out: 3780, img: 1120, imgOut: 3780, thoughts: 9539 });
  // the estimate path (geminiThoughtTokens via geminiEstimateTokens) gives the measured thought count at 4K high
  assert.equal(M.geminiThoughtTokens(NB3, "high", "4K"), HIGH_4K_USAGE.thoughtsTokenCount);
  assert.equal(C.geminiEstimateTokens(NB3, { imageSize: "4K", thinkingLevel: "high", refs: 1, promptChars: ALLEYS_PROMPT_CHARS }).thoughts, 9539);
  // medium and its tiers are unchanged by the fix
  assert.deepEqual(["1K", "2K", "4K", "8K"].map((s) => M.geminiThoughtTokens(NB3, "medium", s)), [1580, 899, 2210, 5580]);
  const item = { imageSize: "4K", thinkingLevel: "high", refs: [1], promptChars: ALLEYS_PROMPT_CHARS };
  const est = C.estimateBatchCost("gemini", NB3, [item]);
  within(est, HIGH_4K_BILLED, 0.01);
  assert.ok(Math.abs(HIGH_4K_OLD_ESTIMATE / HIGH_4K_BILLED - 1) > 0.25, "the old guess really was far off");
  near(C.estimateSyncCost("gemini", NB3, [item]), est * 2, 1e-12);
  // the table is only the fallback: with 3 real runs of this kind in the log the learned price takes over (cost-learning)
  const rows = [0, 1, 2].map((i) => ({ ts: `2026-12-09T0${i}:00:00Z`, status: "ok", costKind: "actual", kind: "batch-result",
    provider: "gemini", model: NB3, imageSize: "4K", thinkingLevel: "high", refsCount: 1, cost: HIGH_4K_BILLED,
    tokens: tokensFrom(gcAnswer(HIGH_4K_USAGE)) }));
  CL.setLearned(CL.summarize(rows));
  try {
    const info = CL.estimateBatchInfo("gemini", NB3, [item]);
    // learned: the logged cost without its prompt text + this prompt's text; equals the table here (both rebuild the same bill),
    // the limit carries the learned margin (the table's limit is its estimate)
    near(info.display, HIGH_4K_BILLED - 3215 * 0.75 / 1e6 + Math.ceil(ALLEYS_PROMPT_CHARS / 4) * 0.75 / 1e6, 1e-12);
    near(info.limit, info.display * CL.LIMIT_MARGIN, 1e-12);
  } finally { CL.setLearned(new Map()); }
});

// ---------- 7. thinking HIGH is ~9k at every tier (fix 2026-12-09, real NB3 8K high batch "Generuj scenę") ----------
// real thought tokens: 8K high 9,039, 4K high 9,539, 8K medium 5,580, 4K medium 1,026, 2K medium 899, 1K medium ~1,550. The old
// rule (high = 9.3x medium at every tier) priced the 8K high scene $0.365 in Batch; billed $0.2043 (2:3 8K picture, the
// 2,022-character prompt of scratchpad scenegen-8k-high/prompt.txt, no reference)
const SCENE_8K_BILLED = 0.2043, SCENE_8K_OLD = 0.365, SCENE_8K_PROMPT_CHARS = 2022;
await test("7: thinking per level x tier from the measurements: NB3 8K high batch scene estimated within 1 % of the bill (was +79 %)", () => {
  const t = (level, size) => M.geminiThoughtTokens(NB3, level, size);
  assert.deepEqual(["4K", "8K"].map((s) => t("high", s)), [9539, 9039], "measured");
  assert.deepEqual(["1K", "2K"].map((s) => t("high", s)), [9300, 9300], "assumed ~9k (labelled in the catalogue)");
  assert.deepEqual(["1K", "2K", "4K", "8K"].map((s) => t("medium", s)), [1580, 899, 2210, 5580], "medium unchanged");
  assert.equal(t("high", ""), 9300, "no tier: the level's figure");
  for (const s of ["1K", "2K", "4K", "8K"]) assert.ok(t("high", s) > t("medium", s) && t("high", s) < 10000, `${s}: high ~9k, above medium`);
  const est = C.estimateBatchCost("gemini", NB3, [{ imageSize: "8K", thinkingLevel: "high", refs: [], promptChars: SCENE_8K_PROMPT_CHARS }]);
  within(est, SCENE_8K_BILLED, 0.01);
  assert.ok(SCENE_8K_OLD / SCENE_8K_BILLED > 1.7, "the old estimate really was far off");
  // the learned price still wins with 3 real runs of the kind (cost-learning, unchanged)
  const rows = [0, 1, 2].map((i) => ({ ts: `2026-12-09T1${i}:00:00Z`, status: "ok", costKind: "actual", kind: "batch-result",
    provider: "gemini", model: NB3, imageSize: "8K", thinkingLevel: "high", refsCount: 0, cost: 0.25 }));
  CL.setLearned(CL.summarize(rows));
  try { const d = CL.estimateBatchInfo("gemini", NB3, [{ imageSize: "8K", thinkingLevel: "high", refs: [] }]).display; assert.ok(Math.abs(d - 0.25) < 0.01, `learned ${d}`); }
  finally { CL.setLearned(new Map()); }
});

console.log(`${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
