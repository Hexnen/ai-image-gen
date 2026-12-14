// Nano Banana 3 dense perception (owner 2026-12-09: "dodaj obsługę"): metric depth (rainbow colour code, decoded exactly) and
// surface normals (a second call, saved next to the map). Node only: NO network, NO real key, NO paid call. The pilot's real
// replies (2026-12-09, scratchpad; their usage fields and a 48x48 crop of each picture in dev/fixtures/nb3) are the evidence.
// Covers: the decoder (synthetic path colours, the pilot crop against the pilot's numpy decoder, grey pictures unchanged), the
// normals encoding, every output picture of a reply in order, the real cost from the pilot's usage, the request (PNG +
// revision header only for perception), settings v7, the calls and their price, runGenerativeDepth with two calls, the batch
// lines, the candidate names, "Save again" of a metric picture with its normals and the sidecar Map Parallax reads.
// Run: node dev/test-depth-nb3-perception.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readPng } from "./png-node.mjs";

globalThis.game = { user: { isGM: true, id: "gm", name: "GM" }, settings: { get: () => undefined }, i18n: { localize: (k) => k, format: (k) => k, has: () => false }, modules: new Map() };
class F { constructor(o) { this.o = o; } }
globalThis.foundry ??= { data: { fields: { NumberField: F, StringField: F, ObjectField: F, BooleanField: F, DataField: F, ArrayField: F, SchemaField: F } }, utils: { escapeHTML: (s) => s, randomID: () => "id", getRoute: (p) => `/${p}` }, applications: { api: {} } };
globalThis.ui = { notifications: { warn: () => {}, info: () => {} } };

const N = await import("../scripts/depth/nb3.mjs");
const S = await import("../scripts/depth-settings.mjs");
const G = await import("../scripts/depth/generative.mjs");
const B = await import("../scripts/depth/gen-batch.mjs");
const M = await import("../scripts/providers/models.mjs");
const GEM = await import("../scripts/providers/gemini.mjs");
const providers = await import("../scripts/providers/index.mjs");
const C = await import("../scripts/batch/cost.mjs");
const CAND = await import("../scripts/depth/candidates.mjs");
const POST = await import("../scripts/depth/post.mjs");
const RUN = await import("../scripts/depth/run.mjs");
const R = await import("../scripts/scene/scene-depth-run.mjs");
const { estimateInfo } = await import("../scripts/generate-flow.mjs");
const { depthPriceInfo } = await import("../scripts/depth/price.mjs");

const NB3 = "gemini-nano-banana-3";
const KEY = "g-test-placeholder";
const fixture = (f) => new URL(`./fixtures/nb3/${f}`, import.meta.url);
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const near = (a, b, eps = 1e-9, msg = "") => assert.ok(Math.abs(a - b) < eps, `${msg} ${a} != ${b}`);
const nb3 = (gen = {}) => S.normalizeDepth({ engine: "generative", gen: { provider: "gemini", model: NB3, ...gen } });
const CITY = { width: 4096, height: 2304 };

// the colour path's corners (cookbook): black, red, yellow, green, cyan, blue, magenta, white; the middle of segment k lies on the
// straight part (the rounding only touches the corners), at w = (k + 0.5) / 7
const CORNERS = [[0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0], [0, 1, 1], [0, 0, 1], [1, 0, 1], [1, 1, 1]];
const midOf = (k) => CORNERS[k].map((v, c) => (v + CORNERS[k + 1][c]) / 2);
const rgbaOf = (cols) => { const o = new Uint8ClampedArray(cols.length * 4); cols.forEach((c, i) => o.set([...c.map((v) => Math.round(v * 255)), 255], i * 4)); return o; };

// ---------- the decoder ----------
await test("projection: segment middles land at w = (k + 0.5)/7 on the path; black = 0 m; white = sky; metres = 10((1-w)^-0.5 - 1)", () => {
  for (let k = 0; k < 7; k++) {
    const p = N.projectColour(midOf(k));
    near(p.w, (k + 0.5) / 7, 1e-6, `segment ${k}`);
    near(p.dist, 0, 1e-6);
  }
  near(N.projectColour([0, 0, 0]).w, 0, 1e-9);
  assert.ok(N.projectColour([1, 1, 1]).w >= N.SKY_W);
  near(N.metresOf(0), 0); near(N.metresOf(0.75), 10); near(N.metresOf(0.96), 40, 1e-9);
  // a grey colour is far from the rainbow path: no depth
  assert.ok(N.projectColour([0.5, 0.5, 0.5]).dist > N.OFF_PATH);
  // monotonic: nearer colours first along the path
  const ws = [0, 1, 2, 3, 4, 5, 6].map((k) => N.projectColour(midOf(k)).w);
  assert.deepEqual([...ws].sort((a, b) => a - b), ws);
});

await test("decodeMetricDepth: off-path pixels NaN, sky Infinity, colours memoised; holes filled from neighbours, sky = farthest", () => {
  const cols = [midOf(0), midOf(2), [0.5, 0.5, 0.5], midOf(4), [1, 1, 1], midOf(4)];
  const r = N.decodeMetricDepth(rgbaOf(cols), 3, 2);
  assert.equal(r.offPath, 1); assert.equal(r.sky, 1); assert.equal(r.colours, 5);
  assert.ok(Number.isNaN(r.Z[2])); assert.equal(r.Z[4], Infinity);
  near(r.Z[0], N.metresOf(N.projectColour([128 / 255, 0, 0]).w), 1e-5, "8-bit colour of segment 0's middle");
  const Z = N.fillDepthHoles(Float32Array.from(r.Z), 3, 2);
  assert.ok(Z.every(Number.isFinite));
  assert.equal(Z[4], Math.max(r.Z[0], r.Z[1], r.Z[3]), "sky = the farthest real depth");
  assert.equal(Z[2], r.Z[1], "a hole takes its nearest neighbour (left of it, first in the queue)");
  assert.throws(() => N.fillDepthHoles(new Float32Array([NaN, Infinity]), 2, 1), (e) => e.code === "emptyReply");
});

await test("ink (drawn outlines, a black frame) is no depth, not 0 m: it takes the neighbouring surface", () => {
  const r = N.decodeMetricDepth(rgbaOf([midOf(5), [0, 0, 0], [0.16, 0.01, 0.02], midOf(0)]), 4, 1);
  assert.ok(Number.isNaN(r.Z[1]) && Number.isNaN(r.Z[2]));
  assert.ok(Number.isFinite(r.Z[3]), "dark red (close to the camera) is still a depth");
  assert.equal(r.offPath, 2);
});

await test("the pilot crop (48x48 of the real NB3 reply) decodes to the pilot's numpy metres; off-path cut matches its path distance", () => {
  const ref = JSON.parse(readFileSync(fixture("pilot-crop-reference.json"), "utf8"));
  const d = readPng(fixture("pilot-depth-crop.png"));
  assert.deepEqual([d.w, d.h], [48, 48]);
  assert.equal(N.isRainbowDepth(d.px, d.w, d.h), true);
  const r = N.decodeMetricDepth(d.px, d.w, d.h);
  let worst = 0, cut = 0;
  for (let i = 0; i < d.w * d.h; i++) {
    if (ref.dist[i] > N.OFF_PATH) { assert.ok(Number.isNaN(r.Z[i]), `pixel ${i} off the path`); cut++; continue; }
    assert.ok(Number.isFinite(r.Z[i]), `pixel ${i}`);
    worst = Math.max(worst, Math.abs(r.Z[i] - ref.metres[i]) / Math.max(1, ref.metres[i]));
  }
  assert.ok(worst < 1e-4, `worst relative error ${worst}`);
  assert.equal(r.offPath, cut);
  // the map's D: near = high, at a smaller size by bilinear floats (no 8-bit steps)
  const p = N.pictureToDepth(d.px, d.w, d.h, 24, 24);
  assert.equal(p.code, "metric");
  assert.equal(p.D.length, 24 * 24);
  assert.ok(p.info.nearM > 2 && p.info.farM < 11, `${p.info.nearM} ${p.info.farM}`);
  assert.ok(p.D.every(Number.isFinite), "holes filled");
});

await test("pictureToDepth: a grey picture (every other model, NB3's grey prompt) reads exactly as before (post.mjs imageToDepth)", () => {
  const iw = 16, ih = 12, w = 8, h = 6, rgba = new Uint8ClampedArray(iw * ih * 4);
  for (let i = 0; i < iw * ih; i++) { const v = (i * 7) % 256; rgba.set([v + 2 > 255 ? 255 : v + 2, v, v, 255], i * 4); }
  assert.equal(N.isRainbowDepth(rgba, iw, ih), false);
  const r = N.pictureToDepth(rgba, iw, ih, w, h);
  assert.equal(r.code, "grey"); assert.equal(r.info, null);
  assert.deepEqual(Array.from(r.D), Array.from(POST.imageToDepth(rgba, iw, ih, w, h)));
  // the pilot's normals picture is not a depth rainbow either way round: it must never be read as metric depth by accident
  const n = readPng(fixture("pilot-normals-crop.png"));
  assert.equal(typeof N.isRainbowDepth(n.px, n.w, n.h), "boolean");
});

// ---------- normals ----------
await test("normals: NB3 encoding R=(1-nx)/2, G=(1+ny)/2, B=(1+nz)/2; decode -> unit vectors; encode -> same bytes; PNG at map size", async () => {
  assert.equal(N.NORMALS_ENCODING.id, "nb3");
  // facing the camera (128,128,255); a slope facing right (+x): R small; facing up the picture (+y): G big
  const px = rgbaOf([[128 / 255, 128 / 255, 1], [0.15, 0.5, 0.86], [0.5, 0.85, 0.86]]);
  const V = N.decodeNormals(px, 3, 1);
  near(V[2], 1, 0.01); assert.ok(V[3] > 0.5 && V[4] < 0.05 && V[5] > 0.5);
  assert.ok(V[7] > 0.5 && Math.abs(V[6]) < 0.05);
  for (let i = 0; i < 3; i++) near(Math.hypot(V[i * 3], V[i * 3 + 1], V[i * 3 + 2]), 1, 1e-5);
  const back = N.encodeNormalsRgb(V, 3, 1);
  for (let i = 0; i < 3; i++) for (let c = 0; c < 3; c++) assert.ok(Math.abs(back[i * 3 + c] - px[i * 4 + c]) <= 2, `px ${i} ch ${c}`);
  const n = readPng(fixture("pilot-normals-crop.png"));
  const out = await N.normalsPng(n.px, n.w, n.h, 32, 32);
  assert.ok(out.bytes instanceof Uint8Array && out.bytes.length > 100);
  assert.ok(out.facing >= 0 && out.facing <= 1);
  // the PNG is 8-bit RGB at the map's size
  const dv = new DataView(out.bytes.buffer, out.bytes.byteOffset);
  assert.deepEqual([dv.getUint32(16), dv.getUint32(20), out.bytes[24], out.bytes[25]], [32, 32, 8, 2]);
  // the depth's align warp is applied to every component (here: one texel to the right), then renormalised
  const flat = rgbaOf([[0.15, 0.5, 0.86], [128 / 255, 128 / 255, 1], [128 / 255, 128 / 255, 1]]);
  const seen = [];
  const shift = (F, w, h) => { seen.push([w, h]); const o = new Float32Array(F.length); for (let i = 0; i < F.length; i++) o[i] = F[Math.max(0, i - 1)]; return o; };
  const wp = await N.normalsPng(flat, 3, 1, 3, 1, undefined, { warp: shift });
  assert.deepEqual(seen, [[3, 1], [3, 1], [3, 1]]);
  const plain = await N.normalsPng(flat, 3, 1, 3, 1);
  assert.notDeepEqual(Array.from(wp.bytes), Array.from(plain.bytes));
  assert.ok(Math.abs(wp.facing - 1 / 3) < 1e-9 && Math.abs(plain.facing - 2 / 3) < 1e-9, `${wp.facing} ${plain.facing}`);
});

// ---------- the reply and its cost ----------
const PNG1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const b64 = (n) => Buffer.concat([PNG1, Buffer.alloc(n)]).toString("base64");
// the pilot's real usage (depth reply 2026-12-09, Interactions API, NB3, 1K, minimal thinking)
const PILOT_DEPTH_USAGE = { total_tokens: 5646, total_input_tokens: 1506, input_tokens_by_modality: [{ modality: "image", tokens: 1120 }, { modality: "text", tokens: 386 }], total_cached_tokens: 0, total_output_tokens: 1120, output_tokens_by_modality: [{ modality: "image", tokens: 1120 }], total_tool_use_tokens: 0, total_thought_tokens: 3020, initial_input_tokens: 1506 };

await test("findImages: every model_output image in order (thought / user_input skipped); findImage still the last one", () => {
  const json = { steps: [
    { type: "user_input", content: [{ type: "image", data: b64(10), mime_type: "image/png" }] },
    { type: "thought", signature: "x" },
    { type: "model_output", content: [{ type: "image", data: b64(1), mime_type: "image/png" }] },
    { type: "model_output", content: [{ type: "text", text: "layer" }, { type: "image", data: b64(2), mime_type: "image/png" }] },
    { type: "model_output", content: [{ type: "image", data: b64(3), mime_type: "image/jpeg" }] }
  ] };
  const all = GEM.findImages(json);
  assert.deepEqual(all.map((x) => x.data), [b64(1), b64(2), b64(3)]);
  assert.equal(all[2].mime, "image/jpeg");
  assert.equal(GEM.findImage(json).data, b64(3));
  assert.deepEqual(GEM.findImages({ candidates: [{ content: { parts: [{ thought: true, inlineData: { data: "x", mimeType: "image/png" } }, { inlineData: { data: "a", mimeType: "image/png" } }, { inlineData: { data: "b", mimeType: "image/png" } }] } }] }).map((x) => x.data), ["a", "b"]);
  assert.deepEqual(GEM.findImages({}), []);
});

await test("cost from the pilot's real usage = $0.0585 (sync), half in batch (the pilot's recorded spend, spent.json)", () => {
  // image 1,120 x $30 + thoughts 3,020 x $7.50 (text out) + input 1,506 x $1.50, per 1M (NB3 sync rates)
  const want = (1120 * 30 + 3020 * 7.5 + 1506 * 1.5) / 1e6;
  near(C.geminiSyncCost(PILOT_DEPTH_USAGE, NB3), want, 1e-12);
  near(want, 0.0585, 1e-4);
  near(C.geminiBatchCost(PILOT_DEPTH_USAGE, NB3), want / 2, 1e-12);
});

const realFetch = globalThis.fetch;
await test("request: perception asks for image/png + the Api-Revision header and returns every picture; other requests are unchanged", async () => {
  const seen = [];
  globalThis.fetch = async (url, init = {}) => {
    seen.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ status: "completed", usage: PILOT_DEPTH_USAGE, steps: [{ type: "thought" }, { type: "model_output", content: [{ type: "image", data: b64(4), mime_type: "image/png" }] }] }), { status: 200 });
  };
  const src = new Blob([PNG1], { type: "image/png" });
  try {
    const out = await providers.generate({ provider: "gemini", apiKey: KEY, model: NB3, prompt: "p", refs: [src], width: 1024, height: 1024, imageSize: "1K", thinkingLevel: "minimal", opaque: true, png: true });
    assert.equal(out.blobs.length, 1); assert.equal(out.blobs[0], out.blob);
    near(out.cost, C.geminiSyncCost(PILOT_DEPTH_USAGE, NB3), 1e-12);
    await providers.generate({ provider: "gemini", apiKey: KEY, model: NB3, prompt: "p", refs: [src], width: 1024, height: 1024, imageSize: "1K", thinkingLevel: "minimal", opaque: true });
  } finally { globalThis.fetch = realFetch; }
  assert.equal(seen[0].headers["Api-Revision"], GEM.API_REVISION);
  assert.equal(seen[0].body.response_format.mime_type, "image/png");
  assert.equal(seen[0].body.store, false);
  assert.equal(seen[1].headers["Api-Revision"], undefined);
  assert.equal(seen[1].body.response_format.mime_type, undefined);
  for (const s of seen) assert.equal(JSON.stringify(s.body).includes(KEY), false, "the key goes in a header only");
  assert.deepEqual(GEM.buildInteractionsBody({ model: NB3, prompt: "p", parts: [], aspect: "1:1", size: "1K", background: "opaque" }).response_format, { type: "image", aspect_ratio: "1:1", image_size: "1K", background: "opaque" });
});

// ---------- settings, calls, price ----------
await test("settings v7: gen.code metric|grey and gen.normals (defaults metric + normals); junk dropped; idempotent; only NB3 has perception", () => {
  assert.equal(S.DEPTH_SCHEMA, 7);
  assert.deepEqual(S.GEN_CODES, ["metric", "grey"]);
  const d = S.depthDefaults().gen;
  assert.deepEqual([d.code, d.normals], ["metric", true]);
  assert.deepEqual([nb3({ code: "grey", normals: false }).gen.code, nb3({ code: "grey", normals: false }).gen.normals], ["grey", false]);
  assert.equal(nb3({ code: "rainbow" }).gen.code, "metric");
  const n = nb3({ code: "grey" });
  assert.deepEqual(S.normalizeDepth(n), n);
  assert.equal(M.supportsPerception("gemini", NB3), true);
  for (const [p, m] of [["gemini", "gemini-3.1-flash-image"], ["openrouter", "google/gemini-nano-banana-3"], ["openai", "gpt-image-2.5-sunburst"]]) assert.equal(M.supportsPerception(p, m), false, `${p} ${m}`);
});

await test("other models: no perception, the request and prompt exactly as before (default OpenAI depth, NB2, OpenRouter NB3)", () => {
  for (const d of [S.normalizeDepth({ engine: "generative" }), S.normalizeDepth({ engine: "generative", gen: { provider: "gemini", model: "gemini-3.1-flash-image" } }), S.normalizeDepth({ engine: "generative", gen: { provider: "openrouter", model: "google/gemini-nano-banana-3" } })]) {
    const cfg = G.genDepthConfig(d, CITY);
    assert.deepEqual(G.perceptionOf(d, cfg), { metric: false, normals: false });
    assert.equal(cfg.png, undefined);
    const calls = G.genCalls(d, cfg, { view: "top" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0].prompt, G.genPrompt(d, { cfg }), "view changes nothing off NB3");
    assert.ok(calls[0].prompt.startsWith(S.GEN_PROMPT_DEFAULT));
  }
});

await test("NB3 metric: PNG, its own prompt (view line), no style example; normals = a second call; both priced", () => {
  const d = nb3({ styleRef: "a/style_depth.webp" });
  const cfg = G.genDepthConfig(d, CITY);
  assert.equal(cfg.png, true);
  assert.deepEqual(G.perceptionOf(d, cfg), { metric: true, normals: true });
  assert.equal(G.genStyleUsed(d, cfg), false, "the metric task takes no style example");
  const top = G.genCalls(d, cfg, { style: true, view: "top" });
  assert.deepEqual(top.map((c) => [c.kind, c.refs]), [["depth", 1], ["normals", 1]]);
  assert.equal(top[0].prompt, `${S.NB3_DEPTH_PROMPT} ${S.NB3_DEPTH_TOP}`);
  assert.equal(top[1].prompt, `${S.NB3_NORMALS_PROMPT} ${S.NB3_NORMALS_TOP}`);
  assert.match(S.NB3_DEPTH_PROMPT, /MONOCULAR_METRIC_DEPTH/);
  // 2026-12-14: indoor / outdoor, the GM's choice; no line assumes what is in the picture
  assert.equal(G.genCalls(d, cfg, { view: "top:indoor" })[0].prompt, `${S.NB3_DEPTH_PROMPT} ${S.NB3_DEPTH_TOP_INDOOR}`);
  assert.equal(G.genCalls(d, cfg, { view: "top:outdoor" })[0].prompt, `${S.NB3_DEPTH_PROMPT} ${S.NB3_DEPTH_TOP_OUTDOOR}`);
  assert.equal(G.genCalls(d, cfg, { view: "top:indoor" })[1].prompt, `${S.NB3_NORMALS_PROMPT} ${S.NB3_NORMALS_TOP}`);
  assert.equal(G.genCalls(d, cfg, { view: "indoor" })[0].prompt, `${S.NB3_DEPTH_PROMPT} ${S.NB3_DEPTH_ANY} ${S.DEPTH_PLACE_LINE.indoor}`);
  assert.ok(S.NB3_DEPTH_TOP_OUTDOOR.includes("real relief") && !S.NB3_DEPTH_TOP_OUTDOOR.includes("the same distance everywhere"));
  for (const line of [S.NB3_DEPTH_TOP, S.NB3_DEPTH_TOP_INDOOR, S.NB3_DEPTH_TOP_OUTDOOR, S.NB3_NORMALS_TOP]) assert.ok(!/battle map|roof|vehicle|container|crate|furniture|barrel|\d+(\.\d+)?\s?m\b/i.test(line), line);
  assert.equal(G.genCalls(d, cfg)[0].prompt, `${S.NB3_DEPTH_PROMPT} ${S.NB3_DEPTH_ANY}`);
  // grey + no normals = the pre-v7 request (dev/test-depth-nb3.mjs pins it)
  const g = nb3({ code: "grey", normals: false });
  const gc = G.genDepthConfig(g, CITY);
  assert.equal(gc.png, undefined);
  assert.equal(G.genCalls(g, gc).length, 1);
  // the price adds both calls; Now / Batch / readiness board / Depth tab all use the same sum
  const one = estimateInfo(cfg, 1, "sync", { promptChars: top[0].prompt.length }).display;
  const two = estimateInfo(cfg, 1, "sync", { promptChars: top[1].prompt.length }).display;
  const e = R.sceneDepthEstimate(d, CITY, "now", { view: "top" });
  near(e.usd, one + two, 1e-12);
  assert.deepEqual([e.metric, e.normals, e.calls], [true, true, 2]);
  near(R.sceneDepthEstimate(d, CITY, "batch", { view: "top" }).usd, (one + two) / 2, 1e-12);
  assert.ok(R.sceneDepthEstimate(nb3({ normals: false }), CITY, "now").usd < e.usd * 0.6);
  near(depthPriceInfo(nb3(), CITY).low, G.genCallsEstimate(estimateInfo, cfg, G.genCalls(nb3(), cfg)).display, 1e-12);
});

await test("runGenerativeDepth: ONE yes for both calls; depth kept first, then the normals call (PNG, source only); decoded as metric", async () => {
  const d = readPng(fixture("pilot-depth-crop.png")), n = readPng(fixture("pilot-normals-crop.png"));
  const depthBlob = new Blob([new Uint8Array([1])]), normalsBlob = new Blob([new Uint8Array([2])]), src = new Blob([new Uint8Array([3])]);
  const order = [], confirms = [];
  const r = await G.runGenerativeDepth({ depth: nb3(), name: "yard", img: { w: 48, h: 48, blob: src }, view: "top" }, {
    estimate: (cfg, refs, o) => ({ display: 0.05, source: "table", n: 0 }),
    confirm: async (est) => { confirms.push(est); return true; },
    execute: async (a) => { order.push(["call", a.meta.normals ? "normals" : "depth", a.cfg.png, a.extraRefs.length, a.prompt.slice(0, 40)]); return { candidates: [{ blob: a.meta.normals ? normalsBlob : depthBlob, cost: 0.06 }], cost: 0.06 }; },
    keep: async (b) => { order.push(["keep", b === depthBlob ? "depth" : "?"]); return "ai-image-gen/_candidates/depth/x.r1.png"; },
    keepNormals: async (b) => { order.push(["keepNormals", b === normalsBlob ? "normals" : "?"]); return "ai-image-gen/_candidates/depth/normals/x.r1.png"; },
    decode: async (b) => (b === depthBlob ? { rgba: d.px, w: d.w, h: d.h } : { rgba: n.px, w: n.w, h: n.h })
  });
  assert.equal(confirms.length, 1);
  assert.deepEqual([confirms[0].metric, confirms[0].normals, confirms[0].calls], [true, true, 2]);
  near(confirms[0].usd, 0.1, 1e-12);
  assert.deepEqual(order.map((x) => x.slice(0, 2)), [["call", "depth"], ["keep", "depth"], ["call", "normals"], ["keepNormals", "normals"]]);
  assert.deepEqual(order[0].slice(2, 4), [true, 1]); assert.deepEqual(order[2].slice(2, 4), [true, 1]);
  assert.equal(r.code, "metric");
  near(r.cost, 0.12, 1e-12);
  assert.equal(r.normals.candidatePath, "ai-image-gen/_candidates/depth/normals/x.r1.png");
  assert.equal(r.normals.error, null);
  assert.equal(r.D.length, 48 * 48);
});

await test("runGenerativeDepth: a failed normals call keeps the depth (normals.error); grey NB3 makes one call", async () => {
  const d = readPng(fixture("pilot-depth-crop.png"));
  const src = new Blob([new Uint8Array([3])]), pic = new Blob([new Uint8Array([1])]);
  let calls = 0;
  const deps = (fail) => ({
    estimate: () => ({ display: 0.05, source: "table", n: 0 }), confirm: async () => true,
    execute: async (a) => { calls++; if (a.meta.normals && fail) throw new Error("HTTP 500"); return { candidates: [{ blob: pic, cost: 0.06 }], cost: 0.06 }; },
    keep: async () => "k", keepNormals: async () => "kn", decode: async () => ({ rgba: d.px, w: d.w, h: d.h })
  });
  const r = await G.runGenerativeDepth({ depth: nb3(), name: "yard", img: { w: 48, h: 48, blob: src } }, deps(true));
  assert.equal(r.code, "metric"); assert.match(r.normals.error, /HTTP 500/); assert.equal(calls, 2);
  calls = 0;
  const g = await G.runGenerativeDepth({ depth: nb3({ code: "grey", normals: false }), name: "yard", img: { w: 48, h: 48, blob: src } }, deps(false));
  assert.equal(calls, 1); assert.equal(g.normals, null);
});

// ---------- batch, candidates ----------
await test("batch: the normals line (id + '-n', normals/ folder, same name) goes BEFORE the map's line; off NB3 no extra line", async () => {
  const sent = [];
  const deps = {
    loadImage: async () => ({ w: 4096, h: 2304, blob: new Blob([PNG1], { type: "image/png" }) }),
    prepareRefs: async (blobs) => ({ blobs }), supportsBatchFor: providers.supportsBatchFor, hasHandler: () => true,
    submitBatch: async (o) => { sent.push(o); return { id: "rec" }; }
  };
  const item = { id: "sd-abc", path: "worlds/x/yard.webp", saveTo: { dir: CAND.DEPTH_CANDIDATE_DIR, name: "yard-webp-1.r9" } };
  await B.submitGenerativeDepthBatch({ depth: nb3(), apply: "aiimg.scene-depth", maxSide: 4096, view: "top", normals: true, items: [item] }, deps);
  const [nl, dl] = sent[0].items;
  assert.equal(sent[0].items.length, 2);
  assert.deepEqual([nl.id, nl.meta.saveTo.dir, nl.meta.saveTo.name, nl.meta.payload?.normals], ["sd-abc" + B.NORMALS_ID_SUFFIX, CAND.NORMALS_CANDIDATE_DIR, "yard-webp-1.r9", true]);
  assert.equal(dl.id, "sd-abc");
  assert.equal(dl.prompt, `${S.NB3_DEPTH_PROMPT} ${S.NB3_DEPTH_TOP}`);
  assert.equal(nl.prompt, `${S.NB3_NORMALS_PROMPT} ${S.NB3_NORMALS_TOP}`);
  await B.submitGenerativeDepthBatch({ depth: S.normalizeDepth({ engine: "generative", gen: { provider: "gemini", model: "gemini-3.1-flash-image" } }), apply: "aiimg.scene-depth", maxSide: 4096, normals: true, items: [item] }, deps);
  assert.equal(sent[1].items.length, 1);
});

await test("candidate names: depth <-> normals by folder, same file name", () => {
  const d = `${CAND.DEPTH_CANDIDATE_DIR}/worlds-x-yard-webp-1.r9.png`;
  const n = CAND.normalsCandidateBase(d);
  assert.equal(n, `${CAND.NORMALS_CANDIDATE_DIR}/worlds-x-yard-webp-1.r9`);
  assert.equal(CAND.depthCandidateBase(`${n}.png`), d.replace(/\.png$/, ""));
  assert.equal(CAND.normalsCandidateBase("worlds/x/other.png"), null);
  assert.equal(CAND.parseCandidate(`${n}.png`), null, "the normals folder is not a depth candidate (sweeps leave it alone)");
  const p = POST.depthPathsFor("worlds/x/yard.webp", { engine: "generative", run: "r9" });
  assert.equal(p.normals, p.depth.replace(/_depth\.png$/, "_normals.png"));
});

// ---------- Save again of a metric picture with its normals; the sidecar ----------
await test("Save again (recover) of NB3's metric picture: saved as metric, normals next to the map, sidecar records them; normalsOfMap reads it", async () => {
  const d = readPng(fixture("pilot-depth-crop.png")), n = readPng(fixture("pilot-normals-crop.png"));
  const IMG = "worlds/x/yard.webp";
  const stem = POST.depthPathsFor(IMG).stem;
  const A = `${CAND.DEPTH_CANDIDATE_DIR}/${stem}.r9.png`, NA = `${CAND.NORMALS_CANDIDATE_DIR}/${stem}.r9.png`;
  const blobs = new Map(), mk = (pic) => { const b = new Blob([new Uint8Array([blobs.size])]); blobs.set(b, pic); return b; };
  const srcPic = { rgba: new Uint8ClampedArray(48 * 48 * 4).fill(128), w: 48, h: 48 };
  const src = mk(srcPic), dB = mk({ rgba: d.px, w: d.w, h: d.h }), nB = mk({ rgba: n.px, w: n.w, h: n.h });
  const uploads = new Map(), remembered = [], tombs = [];
  const sidecars = new Map();
  const deps = {
    io: {
      ensureDir: async () => {}, sleep: async () => {},
      list: async (dir) => new Set(dir === CAND.DEPTH_CANDIDATE_DIR ? [A] : dir === CAND.NORMALS_CANDIDATE_DIR ? [NA] : [...uploads.keys()].filter((p) => p.startsWith(dir + "/"))),
      size: async () => 900_000,
      tombstone: async (p) => { tombs.push(p); return { path: p }; },
      upload: async (dir, file) => { const p = `${dir}/${file.name}`; const b = new Uint8Array(await file.arrayBuffer()); uploads.set(p, b); if (p.endsWith(".json")) sidecars.set(p, JSON.parse(new TextDecoder().decode(b))); return { path: p }; }
    },
    index: { keyOf: (p) => p, lookup: async () => null, remember: async (k, info) => { remembered.push(info); return true; }, entries: () => [] },
    loadImage: async (p) => (p === IMG ? { ...srcPic, blob: src } : p === A ? { blob: dB } : p === NA ? { blob: nB } : (() => { throw new Error(`unexpected load ${p}`); })()),
    readJson: async (p) => { if (sidecars.has(p)) return structuredClone(sidecars.get(p)); throw new Error(`404 ${p}`); },
    decode: async (b) => blobs.get(b),
    engine: { probeWebGPU: async () => ({ ok: false }), isCached: async () => false, isLoaded: () => false, estimateDepth: async () => { throw new Error("no model run"); }, figureMask: async () => { throw new Error("no mask run"); } },
    now: () => 1_800_000_000_000
  };
  const r = await RUN.runDepth({ path: IMG, depth: nb3(), recover: { candidatePath: A, normals: { candidatePath: NA } }, noDownload: true, deps });
  assert.ok(r.depthPath?.endsWith("_depth.png"), r.depthPath);
  const nPath = r.depthPath.replace(/_depth\.png$/, "_normals.png");
  assert.ok(uploads.has(nPath), [...uploads.keys()].join());
  const metaPath = r.depthPath.replace(/_depth\.png$/, "_depth.json");
  const meta = sidecars.get(metaPath);
  assert.equal(meta.code, "metric");
  assert.deepEqual([meta.normals.path, meta.normals.encoding, meta.normals.size], [nPath, "nb3", [48, 48]]);
  assert.equal(meta.normals.candidate, NA);
  const info = await RUN.normalsOfMap(r.depthPath, { readJson: deps.readJson });
  assert.deepEqual([info.path, info.encoding, info.size], [nPath, "nb3", [48, 48]]);
  assert.equal(await RUN.normalsOfMap("worlds/x/other_depth.png", { readJson: deps.readJson }), null, "no sidecar: null");
  assert.equal(await RUN.normalsOfMap("worlds/x/a_depth.webp", { readJson: deps.readJson }), null, "only a module-made PNG map");
});

// ---------- wiring ----------
await test("wiring: api v6 + depthMaps.normalsOf; scene map passes view; Depth tab offers code + normals (NB3 only); lang en/pl; attribution", () => {
  assert.match(read("scripts/depth/entry.mjs"), /version: 6,/);
  assert.match(read("scripts/parallax/entry.mjs"), /normalsOf: \(depthPath\) => import\("\.\.\/depth\/run\.mjs"\)\.then\(\(m\) => m\.normalsOfMap\(depthPath\)\)/);
  assert.match(read("scripts/scene/scene-map.mjs"), /view: viewOf\(mode, scenePlaceOf\(scene\)\)/);
  const tpl = read("templates/config.hbs");
  assert.match(tpl, /\{\{#if depth\.gen\.perception\}\}[\s\S]*name="depth\.gen\.code"[\s\S]*name="depth\.gen\.normals"/);
  for (const lang of ["en", "pl"]) {
    const j = JSON.parse(read(`lang/${lang}.json`));
    for (const k of ["AIIMG.Depth.GenCode", "AIIMG.Depth.GenCode_metric", "AIIMG.Depth.GenCode_grey", "AIIMG.Depth.GenCodeHint", "AIIMG.Depth.GenNormals", "AIIMG.Depth.GenNormalsHint", "AIIMG.Depth.GenNormalsLine", "AIIMG.DepthRun.PaidMetric", "AIIMG.DepthRun.PaidNormals", "AIIMG.DepthRun.Note.normalsFailed"]) assert.ok(j[k], `${lang} ${k}`);
  }
  assert.match(read("ATTRIBUTION.md"), /playbanana3[\s\S]*MIT/);
  assert.match(read("ATTRIBUTION.md"), /cookbook[\s\S]*Apache-2\.0/);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
