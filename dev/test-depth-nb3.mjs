// Nano Banana 3 for generative depth (owner 2026-12-09: "I dodaj nb3 do generowania głębi"). Node only, stubbed fetch and
// deps: NO network, NO real key (the placeholder below only reaches the stub), NO paid call.
// Covers: settings v6 (auto size tier, thinking level, migration, a run's own choice), the request (tier from the source's
// size, the real Gemini picture size, aspect, thinking, opaque, the frame line in the prompt), the price (Now and Batch:
// picture + thinking per tier + prompt text + input picture), the real Interactions / batch JSONL bodies, a returned 8-bit
// grey picture read back at the source size, the scene map's run window choice and the wiring. Run: node dev/test-depth-nb3.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.game = { user: { isGM: true, id: "gm", name: "GM" }, settings: { get: () => undefined }, i18n: { localize: (k) => k, format: (k) => k, has: () => false }, modules: new Map() };
class F { constructor(o) { this.o = o; } }
globalThis.foundry ??= { data: { fields: { NumberField: F, StringField: F, ObjectField: F, BooleanField: F, DataField: F, ArrayField: F, SchemaField: F } }, utils: { escapeHTML: (s) => s, randomID: () => "id" }, applications: { api: {} } };

const S = await import("../scripts/depth-settings.mjs");
const G = await import("../scripts/depth/generative.mjs");
const B = await import("../scripts/depth/gen-batch.mjs");
const M = await import("../scripts/providers/models.mjs");
const providers = await import("../scripts/providers/index.mjs");
const C = await import("../scripts/batch/cost.mjs");
const { estimateInfo } = await import("../scripts/generate-flow.mjs");
const { depthPriceInfo } = await import("../scripts/depth/price.mjs");
const R = await import("../scripts/scene/scene-depth-run.mjs");
const { imageToDepth, postProcess } = await import("../scripts/depth/post.mjs");
const { submitGemini } = await import("../scripts/batch/gemini.mjs");

const NB3 = "gemini-nano-banana-3";
const KEY = "g-test-placeholder";
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const near = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

const { normalizeDepth, depthDefaults, withRunChoice, DEPTH_SCHEMA, GEN_PROMPT_DEFAULT, GEN_GEMINI_FRAME, GEN_STYLE_PREFIX } = S;
// v7 (2026-12-09): these tests pin NB3's GREY route (gen.code "grey", no normals): the request it sent before the dense
// perception was added must stay byte for byte the same. The metric / normals route: dev/test-depth-nb3-perception.mjs.
const nb3 = (gen = {}, rest = {}) => normalizeDepth({ engine: "generative", ...rest, gen: { provider: "gemini", model: NB3, code: "grey", normals: false, ...gen } });
// the city scene (i2MqcWNonscreapO, 8192x4608) as a scene-map depth run reads it (scene-map.mjs MAP_DEPTH_MAX_SIDE 4096)
const CITY = { width: 4096, height: 2304 };
const PORTRAIT = { width: 1024, height: 1536 };

// ---------- settings ----------
await test("settings v6: Gemini size tier 'auto' and thinking 'minimal' by default; tiers and levels kept, junk dropped", () => {
  assert.equal(DEPTH_SCHEMA, 7);
  const g = depthDefaults().gen;
  assert.deepEqual([g.imageSize, g.thinkingLevel], ["auto", "minimal"]);
  assert.deepEqual([g.provider, g.model], ["openai", "gpt-image-2.5-sunburst"], "the default depth model is unchanged");
  const n = nb3({ imageSize: "8K", thinkingLevel: "high" });
  assert.deepEqual([n.gen.provider, n.gen.model, n.gen.imageSize, n.gen.thinkingLevel], ["gemini", NB3, "8K", "high"]);
  assert.equal(nb3({ thinkingLevel: "ultra" }).gen.thinkingLevel, "minimal");
  assert.deepEqual(normalizeDepth(n), n, "idempotent");
});

await test("v6 migration: a pre-v6 save off Gemini moves its unused '1K' to 'auto'; a Gemini save keeps its tier", () => {
  assert.equal(normalizeDepth({ v: 5, gen: { provider: "openai", imageSize: "1K" } }).gen.imageSize, "auto");
  assert.equal(normalizeDepth({ gen: { provider: "openai", imageSize: "1K" } }).gen.imageSize, "auto", "no v counts as old");
  assert.equal(normalizeDepth({ v: 5, gen: { provider: "gemini", model: NB3, imageSize: "1K" } }).gen.imageSize, "1K");
  assert.equal(normalizeDepth({ v: 5, gen: { provider: "gemini", model: NB3, imageSize: "2K" } }).gen.imageSize, "2K");
  // after v6 a GM's 1K on OpenAI stays (a later switch to Gemini then uses it)
  assert.equal(normalizeDepth({ v: 6, gen: { provider: "openai", imageSize: "1K" } }).gen.imageSize, "1K");
  const m = normalizeDepth({ v: 5, gen: { provider: "openai", imageSize: "1K" } });
  assert.deepEqual(normalizeDepth(m), m);
});

await test("a run's own choice (withRunChoice): engine, the five model fields only, no mask; the type's prompt and style stay", () => {
  const type = { engine: "browser", mask: { enabled: true }, gen: { provider: "openai", model: "gpt-image-2.5-sunburst", prompt: "own", styleRef: "a/s.webp" } };
  const r = withRunChoice(type, { engine: "generative", gen: { provider: "gemini", model: NB3, imageSize: "auto", thinkingLevel: "medium", prompt: "x", styleRef: "y" }, mask: false });
  assert.deepEqual([r.engine, r.mask.enabled, r.gen.provider, r.gen.model, r.gen.imageSize, r.gen.thinkingLevel, r.gen.prompt, r.gen.styleRef],
    ["generative", false, "gemini", NB3, "auto", "medium", "own", "a/s.webp"]);
  assert.equal(type.engine, "browser", "the type's settings are not changed");
  assert.equal(withRunChoice(type, {}), type, "no choice: the type's own object");
  assert.equal(withRunChoice(type, { gen: { quality: "" } }), type, "empty values are no choice");
});

// ---------- the request ----------
await test("size tier from the source: city 4096x2304 -> 4K 5440x3060 (16:9), portrait -> 1K 832x1248, full 8192x4608 -> 8K", () => {
  const c = G.genDepthConfig(nb3(), CITY);
  assert.deepEqual([c.provider, c.model, c.imageSize, c.autoSize, c.width, c.height, c.thinkingLevel, c.opaque, c.transparent],
    ["gemini", NB3, "4K", true, 5440, 3060, "minimal", true, false]);
  assert.equal(M.nearestAspect({ width: c.width, height: c.height }, M.getModel("gemini", NB3).aspects), "16:9");
  const p = G.genDepthConfig(nb3(), PORTRAIT);
  assert.deepEqual([p.imageSize, p.width, p.height], ["1K", 832, 1248]);
  assert.deepEqual(G.genGeminiSize(NB3, "auto", { width: 8192, height: 4608 }), { imageSize: "8K", width: 10880, height: 6120, auto: true });
  // 2048x1152 needs 2.36 Mpx: 2K (2720x1530 = 4.16 Mpx) is the first tier that reaches it
  assert.equal(G.genDepthConfig(nb3(), { width: 2048, height: 1152 }).imageSize, "2K");
  // a fixed tier is the GM's: kept whatever the source
  const f = G.genDepthConfig(nb3({ imageSize: "2K", thinkingLevel: "high" }), CITY);
  assert.deepEqual([f.imageSize, f.autoSize, f.width, f.height, f.thinkingLevel], ["2K", false, 2720, 1530, "high"]);
});

await test("other Gemini models: tiers and thinking fitted to the model; OpenRouter never gets 'auto'; OpenAI unchanged", () => {
  // Nano Banana 2 (3.1 Flash Image): 0.5K..4K, thinking minimal / high
  const nb2 = G.genDepthConfig(normalizeDepth({ gen: { provider: "gemini", model: "gemini-3.1-flash-image", thinkingLevel: "medium" } }), CITY);
  assert.deepEqual([nb2.imageSize, nb2.thinkingLevel], ["4K", "minimal"]);
  const or = G.genDepthConfig(normalizeDepth({ gen: { provider: "openrouter", model: "google/gemini-nano-banana-3" } }), CITY);
  assert.equal(or.imageSize, "1K");
  assert.equal(or.thinkingLevel, "");
  const oa = G.genDepthConfig(normalizeDepth({ gen: { provider: "openai" } }), CITY);
  assert.deepEqual([oa.width, oa.height, oa.thinkingLevel, oa.opaque], [1280, 720, "", undefined], "OpenAI keeps its 1280 cap and no opaque flag");
});

await test("prompt: Gemini gets the frame line after the depth prompt (also after a GM's own); OpenAI's prompt is unchanged", () => {
  const d = nb3();
  const c = G.genDepthConfig(d, CITY);
  assert.equal(G.genPrompt(d, { cfg: c }), `${GEN_PROMPT_DEFAULT}\n\n${GEN_GEMINI_FRAME}`);
  assert.equal(G.genPrompt(d, { style: true, cfg: c }), `${GEN_STYLE_PREFIX}\n\n${GEN_PROMPT_DEFAULT}\n\n${GEN_GEMINI_FRAME}`);
  assert.ok(G.genPrompt(nb3({ prompt: "my depth" }), { cfg: c }).startsWith("my depth\n\n"));
  assert.equal(G.genPrompt(normalizeDepth({}), { cfg: G.genDepthConfig(normalizeDepth({}), CITY) }), GEN_PROMPT_DEFAULT);
  assert.ok(G.genPrompt(d, { cfg: { provider: "openrouter", model: "google/gemini-nano-banana-3" } }).endsWith(GEN_GEMINI_FRAME));
  assert.match(GEN_GEMINI_FRAME, /no borders/);
});

// ---------- price ----------
await test("price Now: picture 3,780 tok + thinking at 4K minimal + prompt text + one input picture, sync rates", () => {
  const d = nb3();
  const cfg = G.genDepthConfig(d, CITY);
  const promptChars = G.genPrompt(d, { cfg }).length;
  const t = C.geminiEstimateTokens(NB3, { imageSize: "4K", thinkingLevel: "minimal", refs: 1, promptChars });
  assert.equal(t.image, 3780);
  assert.equal(t.thoughts, Math.round(400 * 2210 / 1580), "minimal scaled by the 4K share (thoughtsBySize)");
  const want = (t.image * 30 + t.thoughts * 7.5 + t.in * 1.5) / 1e6;   // NB3 sync: $30 image / $7.50 text out / $1.50 in per 1M
  const e = R.sceneDepthEstimate(d, CITY, "now");
  near(e.usd, want, 1e-12);
  assert.ok(e.usd > 0.113 && e.usd < 0.13, `${e.usd}`);
  assert.deepEqual([e.provider, e.imageSize, e.thinkingLevel, e.autoSize, e.size.width, e.size.height, e.canBatch, e.mode], ["gemini", "4K", "minimal", true, 5440, 3060, true, "now"]);
  // the reference goes at Gemini's generic cap (1536 long side), priced as 1,120 tokens whatever its size
  assert.deepEqual(e.ref, { width: 1536, height: 864 });
  // the same request's price through estimateInfo with the prompt's length
  near(estimateInfo(cfg, 1, "sync", { promptChars }).display, want, 1e-12);
});

await test("price Batch: half of Now; medium / high thinking cost more; 8K and a style example are priced too", () => {
  const d = nb3();
  const now = R.sceneDepthEstimate(d, CITY, "now"), batch = R.sceneDepthEstimate(d, CITY, "batch");
  near(batch.usd, now.usd / 2, 1e-12);
  assert.equal(batch.mode, "batch");
  const med = R.sceneDepthEstimate(nb3({ thinkingLevel: "medium" }), CITY, "now").usd;
  const high = R.sceneDepthEstimate(nb3({ thinkingLevel: "high" }), CITY, "now").usd;
  assert.ok(now.usd < med && med < high, `${now.usd} < ${med} < ${high}`);
  const e8 = R.sceneDepthEstimate(nb3(), { width: 8192, height: 4608 }, "now");
  assert.equal(e8.imageSize, "8K");
  assert.ok(e8.usd > 0.34, `${e8.usd}`);
  // a style example: one more input picture (1,120 tok) and the style prefix's text, at $1.50 / 1M
  const cfg = G.genDepthConfig(nb3(), CITY);
  const st = R.sceneDepthEstimate(nb3({ styleRef: "a/style_depth.webp" }), CITY, "now");
  const dText = C.textTokens(G.genPrompt(nb3(), { style: true, cfg }).length) - C.textTokens(G.genPrompt(nb3(), { cfg }).length);
  near(st.usd - now.usd, (1120 + dText) * 1.5 / 1e6, 1e-12);
  // browser free; Runware: its own price, no batch
  assert.deepEqual([R.sceneDepthEstimate(normalizeDepth({}), CITY).paid, R.sceneDepthEstimate(normalizeDepth({}), CITY).usd], [false, 0]);
  const rw = R.sceneDepthEstimate(normalizeDepth({ engine: "runware" }), CITY);
  assert.equal(rw.paid, true); assert.equal(rw.canBatch, false);
});

await test("depthPriceInfo (readiness board, pipeline): the engine's real request, auto tier for the source given", () => {
  const p = depthPriceInfo(nb3());
  const cfg = G.genDepthConfig(nb3(), PORTRAIT);
  assert.equal(cfg.imageSize, "1K");
  near(p.low, estimateInfo(cfg, 1, "sync", { promptChars: G.genPrompt(nb3(), { cfg }).length }).display, 1e-12);
  assert.ok(depthPriceInfo(nb3(), CITY).low > p.low * 2, "a scene map's 4K map costs more than a portrait's 1K");
  assert.equal(depthPriceInfo(normalizeDepth({})).paid, false);
});

// ---------- the real request bodies ----------
const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const B64 = Buffer.from([...PNG, ...PNG]).toString("base64");
const picture = new Blob([PNG], { type: "image/png" });
const realFetch = globalThis.fetch;
function mockFetch(respond) {
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    let body = init.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url: String(url), init, body });
    const [status, json] = respond(String(url), init, calls.length);
    return new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
  };
  return calls;
}

await test("Now: the depth run's call = Interactions, 16:9 at 4K, thinking minimal, opaque, source + prompt with the frame line", async () => {
  const d = nb3();
  const calls = mockFetch(() => [200, { id: "ix", status: "completed", steps: [{ type: "model_output", content: [{ type: "image", data: B64, mime_type: "image/png" }] }], usage: {} }]);
  const seen = {};
  try {
    const pic = { w: 16, h: 9, rgba: new Uint8ClampedArray(16 * 9 * 4).map((_, i) => (i % 4 === 3 ? 255 : (Math.floor(i / 4) % 16) * 16)) };
    const r = await G.runGenerativeDepth({ depth: d, name: "city", img: { w: 64, h: 36, blob: picture } }, {
      estimate: (cfg, n, o) => { seen.est = { cfg, n, o }; return { display: 0.12, source: "table", n: 0 }; },
      confirm: async (est) => { seen.confirm = est; return true; },
      execute: async (args) => {
        seen.args = args;
        const c = args.cfg;
        const out = await providers.generate({ provider: c.provider, apiKey: KEY, model: c.model, prompt: args.prompt, refs: args.extraRefs, width: c.width, height: c.height, quality: c.quality, transparent: !!c.transparent, opaque: !!c.opaque, imageSize: c.imageSize, thinkingLevel: c.thinkingLevel });
        return { candidates: [{ blob: out.blob, cost: 0.12 }], cost: 0.12 };
      },
      decode: async () => pic
    });
    assert.equal(r.D.length, 64 * 36, "read back at the source size");
    assert.deepEqual(r.returned, { w: 16, h: 9 });
  } finally { globalThis.fetch = realFetch; }
  assert.equal(seen.est.n, 1);
  assert.equal(seen.est.o.promptChars, seen.args.prompt.length, "the estimate prices the prompt that is sent");
  assert.deepEqual([seen.confirm.imageSize, seen.confirm.thinkingLevel, seen.confirm.autoSize], ["1K", "minimal", true], "64x36 source: 1K");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/interactions");
  const b = calls[0].body;
  assert.equal(b.model, NB3);
  assert.deepEqual(b.input.map((p) => p.type), ["image", "text"]);
  assert.ok(b.input[1].text.endsWith(GEN_GEMINI_FRAME));
  assert.deepEqual(b.response_format, { type: "image", aspect_ratio: "16:9", image_size: "1K", background: "opaque" });
  assert.equal(calls[0].init.headers["Api-Revision"], undefined, "the grey route sends no revision header (v7: only PNG perception requests do)");
  assert.deepEqual(b.generation_config, { thinking_level: "minimal" });
  assert.equal(JSON.stringify(b).includes(KEY), false, "the key goes in a header only");
});

await test("Batch: the scene line (4K, 5440x3060, minimal, opaque, frame) and the real batchGenerateContent JSONL", async () => {
  const d = nb3();
  const { cfg, line } = B.genBatchLine(d, CITY, { id: "sd-abc", apply: "aiimg.scene-depth", caller: "sceneDepth", name: "Miasto", saveTo: { dir: "ai-image-gen/_candidates/depth", name: "map-webp-x.abc" } });
  assert.deepEqual([cfg.imageSize, line.imageSize, line.thinkingLevel, line.width, line.height, line.opaque, line.transparent], ["4K", "4K", "minimal", 5440, 3060, true, false]);
  assert.ok(line.prompt.endsWith(GEN_GEMINI_FRAME));
  assert.equal(providers.supportsBatchFor("gemini", NB3), true);
  near(C.estimateBatchCost("gemini", NB3, [{ ...line, refs: [1], promptChars: line.prompt.length }]), R.sceneDepthEstimate(d, CITY, "batch").usd, 1e-12);
  // submit reads the source at the Now run's size (maxSide): the same tier in both modes
  const loads = [];
  let sent = null;
  await B.submitGenerativeDepthBatch({ depth: d, apply: "aiimg.scene-depth", maxSide: 4096, items: [{ id: "sd-abc", path: "worlds/x/city.webp", saveTo: { dir: "d", name: "n" } }] }, {
    loadImage: async (p, o) => { loads.push(o); return { w: 4096, h: 2304, blob: picture }; },
    prepareRefs: async (blobs) => ({ blobs }), supportsBatchFor: providers.supportsBatchFor, hasHandler: () => true,
    submitBatch: async (o) => { sent = o; return { id: "rec" }; }
  });
  assert.deepEqual(loads, [{ maxSide: 4096 }]);
  assert.deepEqual([sent.provider, sent.model, sent.items[0].imageSize], ["gemini", NB3, "4K"]);
  // the JSONL line Gemini gets (File API multipart uploads: the source, then the JSONL; then batchGenerateContent)
  let jsonl = null, created = null;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes("/upload/")) {
      const text = await init.body.text();
      if (text.includes('"request"')) jsonl = text.slice(text.indexOf('{"key"'), text.lastIndexOf("}") + 1);
      return new Response(JSON.stringify({ file: { name: "files/x", uri: "https://f/x" } }), { status: 200 });
    }
    created = String(url);
    return new Response(JSON.stringify({ name: "batches/1" }), { status: 200 });
  };
  try { await submitGemini({ apiKey: KEY, model: NB3, items: sent.items }); }
  finally { globalThis.fetch = realFetch; }
  assert.ok(jsonl, "a JSONL was uploaded");
  assert.match(created, /models\/gemini-nano-banana-3:batchGenerateContent$/);
  const l = JSON.parse(jsonl.trim().split("\n")[0]);
  assert.equal(l.key, "sd-abc");
  const gc = l.request.generation_config;
  assert.equal(gc.image_config.image_size, "4K");
  assert.equal(gc.image_config.aspect_ratio, "16:9");
  assert.equal(gc.image_config.background, "OPAQUE", "generateContent spelling (providers/gemini.mjs imageConfig)");
  assert.deepEqual(gc.thinking_config, { thinking_level: "minimal" });
  assert.ok(l.request.contents[0].parts.at(-1).text.endsWith(GEN_GEMINI_FRAME));
});

// ---------- the returned picture ----------
await test("an 8-bit grey 16:9 picture (JPEG-like colour cast) reads back at the source size and keeps its relief through post", () => {
  // 5440x3060 scaled down 85x: 64x36 returned, source 48x27 (4096x2304 scaled the same): a raised block in the middle
  const iw = 64, ih = 36, w = 48, h = 27;
  const rgba = new Uint8ClampedArray(iw * ih * 4);
  for (let y = 0; y < ih; y++) for (let x = 0; x < iw; x++) {
    const v = x > 20 && x < 44 && y > 10 && y < 26 ? 220 : 60 + Math.round(y * 0.5);
    rgba.set([v + 3, v, v - 2, 255], (y * iw + x) * 4);
  }
  const D = imageToDepth(rgba, iw, ih, w, h);
  assert.equal(D.length, w * h);
  const at = (x, y) => D[y * w + x];
  assert.ok(at(24, 13) > 0.8 && at(3, 3) < 0.35, `${at(24, 13)} ${at(3, 3)}`);
  const guide = new Float32Array(w * h).map((_, i) => D[i]);
  const p = postProcess(D, { w, h, guide, post: { ...depthDefaults().post, check: true, level: true }, modelSize: Math.min(iw, ih) });
  assert.equal(p.flat, false);
  assert.ok(p.depth[13 * w + 24] > p.depth[3 * w + 3]);
});

// ---------- the scene map's run window ----------
await test("run window choice: image model -> its own fields only; browser / Runware -> no model; Batch only for the image model", () => {
  assert.deepEqual(R.runChoiceOf({ engine: "generative", model: `gemini|${NB3}`, quality: "low", size: "auto", thinking: "minimal", run: "batch" }),
    { engine: "generative", gen: { provider: "gemini", model: NB3, imageSize: "auto", thinkingLevel: "minimal" }, mode: "batch" });
  assert.deepEqual(R.runChoiceOf({ engine: "generative", model: "openai|gpt-image-2.5-sunburst", quality: "medium", size: "4K", thinking: "high" }),
    { engine: "generative", gen: { provider: "openai", model: "gpt-image-2.5-sunburst", quality: "medium" }, mode: "now" });
  assert.deepEqual(R.runChoiceOf({ engine: "browser", model: `gemini|${NB3}`, run: "batch" }), { engine: "browser", gen: null, mode: "now" });
  assert.deepEqual(R.runChoiceOf({ engine: "runware" }), { engine: "runware", gen: null, mode: "now" });
  assert.deepEqual(R.runChoiceOf({ engine: "nope" }), { engine: "", gen: null, mode: "now" });
  // the choice over the Scene map type's settings: NB3 4K for the city, the type's prompt
  const d = normalizeDepth(withRunChoice({ engine: "browser", gen: { prompt: "type prompt" } }, { ...R.runChoiceOf({ engine: "generative", model: `gemini|${NB3}`, size: "auto", thinking: "minimal" }), mask: false }));
  const c = G.genDepthConfig(d, CITY);
  assert.deepEqual([d.engine, d.mask.enabled, c.model, c.imageSize, d.gen.prompt], ["generative", false, NB3, "4K", "type prompt"]);
  assert.deepEqual(R.readSize({ width: 8192, height: 4608 }, 4096), CITY);
  assert.deepEqual(R.readSize({ width: 1000, height: 500 }, 4096), { width: 1000, height: 500 });
});

await test("wiring: scene button opens the run window; sceneDepth passes the choice; batch handler + api v5; Depth tab offers auto + thinking", () => {
  const btn = read("scripts/scene/scene-buttons.mjs");
  assert.match(btn, /chooseAndRunSceneDepth\(s\)/);
  assert.match(btn, /\(normalsOnly \? SM\.sceneNormals : SM\.sceneDepth\)\(\{\s*scene, levelId, engine, gen, signal/);
  const sm = read("scripts/scene/scene-map.mjs");
  assert.match(sm, /apply: SCENE_DEPTH_APPLY_ID[^\n]*maxSide: MAP_DEPTH_MAX_SIDE/);
  assert.match(sm, /recover: \{ candidatePath: path/);
  assert.match(sm, /return \{ park: "changed" \}/);
  const entry = read("scripts/depth/entry.mjs");
  assert.match(entry, /registerBatchApply\(SCENE_DEPTH_APPLY_ID/);
  assert.match(entry, /version: 6,/);
  assert.match(entry, /withRunChoice\(depth \?\? /);
  assert.match(entry, /m\.confirmPaid\(est\)/);
  const tpl = read("templates/config.hbs");
  assert.match(tpl, /name="depth\.gen\.thinkingLevel"/);
  const cd = read("scripts/config-depth.mjs");
  assert.match(cd, /depthSizeChoices\(provider, cfg\?\.model/);
  assert.match(cd, /thinkingOptions\(provider, cfg\?\.model, cfg\?\.thinkingLevel, L\)/);
  assert.match(read("scripts/config-app.mjs"), /"depth\.gen\.thinkingLevel"/);
  assert.match(read("scripts/generate-flow.mjs"), /\(subject \|\| sheet \|\| cfg\.opaque\) && !cfg\.transparent/);
  const app = read("scripts/depth/depth-app.mjs");
  assert.match(app, /export async function confirmPaid/);
  for (const lang of ["en", "pl"]) {
    const j = JSON.parse(read(`lang/${lang}.json`));
    for (const k of ["AIIMG.Depth.GenSizeAuto", "AIIMG.Depth.GenSizeAutoTier", "AIIMG.Depth.GenSizeHint", "AIIMG.Depth.GenThinkingHint", "AIIMG.Depth.GenTierLine",
      "AIIMG.DepthRun.PaidTier", "AIIMG.DepthRun.TierAuto", "AIIMG.DepthRun.TierFixed", "AIIMG.DepthRun.PaidBatch",
      "AIIMG.SceneDepthRun.Intro", "AIIMG.SceneDepthRun.Engine", "AIIMG.SceneDepthRun.Run", "AIIMG.SceneDepthRun.Free", "AIIMG.SceneDepthRun.Price",
      "AIIMG.SceneMap.DepthBatchSent", "AIIMG.SceneMap.DepthBatchDone", "AIIMG.Thinking.minimal", "AIIMG.Config.Thinking"]) assert.ok(j[k], `${lang} ${k}`);
  }
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
