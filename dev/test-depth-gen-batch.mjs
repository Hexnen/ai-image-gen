// Generative depth through the Batch API (scripts/depth/gen-batch.mjs) + the v3 -> v4 default change (GPT Image 2.5
// Sunburst low, user decision 2026-11-24). Node only, stubbed fetch: NO real call, NO real key (the placeholder below only
// reaches the stub). Covers: settings migration, the batch line (same request as the sync engine), refs order / purposes /
// one upload per style example, refusals (no handler, model without Batch API, unreadable style), and the real OpenAI
// batch JSONL built from it. Run from the module folder: node dev/test-depth-gen-batch.mjs
import assert from "node:assert/strict";

globalThis.game = { user: { isGM: true, id: "gm" }, settings: { get: () => undefined }, i18n: { localize: (k) => k, format: (k) => k, has: () => false }, modules: new Map() };
class F { constructor(o) { this.o = o; } }
globalThis.foundry ??= { data: { fields: { NumberField: F, StringField: F, ObjectField: F, BooleanField: F, DataField: F, ArrayField: F, SchemaField: F } }, utils: { escapeHTML: (s) => s } };

const S = await import("../scripts/depth-settings.mjs");
const G = await import("../scripts/depth/generative.mjs");
const B = await import("../scripts/depth/gen-batch.mjs");
const providers = await import("../scripts/providers/index.mjs");
const { submitOpenAI } = await import("../scripts/batch/openai.mjs");
const { estimateBatchCost } = await import("../scripts/batch/cost.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const { normalizeDepth, depthDefaults, DEPTH_SCHEMA, GEN_PROMPT_DEFAULT, GEN_STYLE_PREFIX } = S;

// ---------- defaults + migration ----------
await test("default generative model is GPT Image 2.5 Sunburst at low (schema v4), and it has the Batch API", () => {
  assert.ok(DEPTH_SCHEMA >= 4, "v5 (2026-12-06) only adds type depth defaults");
  const g = depthDefaults().gen;
  assert.deepEqual([g.provider, g.model, g.quality], ["openai", "gpt-image-2.5-sunburst", "low"]);
  assert.equal(providers.supportsBatchFor("openai", g.model), true);
  assert.equal(providers.supportsBatchFor("openai", "gpt-image-2.6-sunburst"), false);
});

await test("v3 -> v4: only the untouched v3 default (2.6 Sunburst + low + default prompt) moves to 2.5 Sunburst", () => {
  const v3 = { v: 3, engine: "generative", gen: { provider: "openai", model: "gpt-image-2.6-sunburst", quality: "low", prompt: GEN_PROMPT_DEFAULT, styleRef: "a/b_depth.webp" } };
  const n = normalizeDepth(v3);
  assert.equal(n.v, DEPTH_SCHEMA);
  assert.deepEqual([n.gen.model, n.gen.quality, n.gen.styleRef, n.gen.prompt], ["gpt-image-2.5-sunburst", "low", "a/b_depth.webp", GEN_PROMPT_DEFAULT]);
  assert.deepEqual(normalizeDepth(n), n, "idempotent");
  // anything the GM changed stays
  const keep = (gen) => normalizeDepth({ v: 3, gen: { provider: "openai", prompt: GEN_PROMPT_DEFAULT, ...gen } }).gen;
  assert.deepEqual([keep({ model: "gpt-image-2.6-sunburst", quality: "medium" }).model, keep({ model: "gpt-image-2.6-sunburst", quality: "medium" }).quality], ["gpt-image-2.6-sunburst", "medium"]);
  assert.equal(keep({ model: "gpt-image-2.6-flare", quality: "low" }).model, "gpt-image-2.6-flare");
  assert.equal(normalizeDepth({ v: 3, gen: { provider: "openai", model: "gpt-image-2.6-sunburst", quality: "low", prompt: "my prompt" } }).gen.model, "gpt-image-2.6-sunburst");
  // a v4 save with 2.6 Sunburst is a choice made after the change: kept
  assert.equal(normalizeDepth({ v: 4, gen: { provider: "openai", model: "gpt-image-2.6-sunburst", quality: "low", prompt: GEN_PROMPT_DEFAULT } }).gen.model, "gpt-image-2.6-sunburst");
  // the sync engine still runs 2.6 when chosen
  assert.equal(G.genDepthConfig(normalizeDepth({ v: 4, gen: { model: "gpt-image-2.6-sunburst" } }), { width: 941, height: 1672 }).model, "gpt-image-2.6-sunburst");
});

// ---------- the batch line ----------
const depth = normalizeDepth({ engine: "generative", mask: { enabled: false } });

await test("batch line = the sync engine's request: Rudy 941×1672 -> 720×1280, 2.5 Sunburst low, style prefix, handler meta", () => {
  const { cfg, line } = B.genBatchLine(depth, { width: 941, height: 1672 }, {
    id: "dpt-sad-ab12", style: true, typeKey: "th.expression", apply: "th.expr", caller: "th", name: "sad",
    saveTo: { dir: "th/sets/x", name: "sad.r1_key.q_gendepth" }, payload: { kind: "depth", key: "sad" }
  });
  assert.deepEqual([cfg.provider, cfg.model, cfg.quality, cfg.width, cfg.height], ["openai", "gpt-image-2.5-sunburst", "low", 720, 1280]);
  assert.deepEqual([line.width, line.height, line.quality, line.transparent], [720, 1280, "low", false]);
  assert.equal(line.prompt, G.genPrompt(depth, { style: true }));
  assert.ok(line.prompt.startsWith(GEN_STYLE_PREFIX) && line.prompt.endsWith(GEN_PROMPT_DEFAULT));
  assert.deepEqual(line.meta.saveTo, { dir: "th/sets/x", name: "sad.r1_key.q_gendepth" });
  assert.deepEqual([line.meta.apply, line.meta.typeKey, line.meta.caller, line.meta.payload.key], ["th.expr", "th.expression", "th", "sad"]);
  assert.equal(B.genBatchLine(depth, { width: 1024, height: 1024 }, { id: "a" }).line.prompt, GEN_PROMPT_DEFAULT, "no style -> no prefix");
  assert.deepEqual(B.genBatchPurposes(true), [G.GEN_REF_PURPOSE, G.GEN_STYLE_PURPOSE]);
  for (const bad of ["", "a b", "x".repeat(65), "a.b", null]) assert.throws(() => B.genBatchLine(depth, { width: 8, height: 8 }, { id: bad }), /bad item id/);
});

await test("batch estimate (table) for one map is half the sync one and above the measured $0.0067", () => {
  const item = [{ quality: "low", width: 720, height: 1280, refs: [1, 1] }];
  const batch = estimateBatchCost("openai", "gpt-image-2.5-sunburst", item);
  assert.ok(batch >= 0.0067 && batch < 0.0236, `batch table ${batch}`);
});

// ---------- submit (stubbed deps) ----------
const blob = (tag, type = "image/png") => new Blob([new Uint8Array([tag])], { type });
function fakeDeps({ batch = true, handler = true, failStyle = false } = {}) {
  const seen = { prepared: [], submitted: null, loads: [] };
  const files = { "sets/x/sad.r1_key.png": { w: 941, h: 1672, blob: blob(1) }, "sets/x/laugh.r2_key.png": { w: 941, h: 1672, blob: blob(2) }, "p/rudy_depth.webp": { w: 941, h: 1672, blob: blob(3, "image/webp") } };
  return {
    seen,
    deps: {
      loadImage: async (p) => { seen.loads.push(p); if (failStyle && p.endsWith("_depth.webp")) throw new Error("HTTP 404"); if (!files[p]) throw new Error("HTTP 404"); return files[p]; },
      prepareRefs: async (blobs, cfg, purposes) => { seen.prepared.push({ blobs, purposes, model: cfg.model }); return { blobs: blobs.map((b) => new Blob([b], { type: "image/webp" })), tokens: null }; },
      supportsBatchFor: (p, m) => batch && providers.supportsBatchFor(p, m),
      submitBatch: async (o) => { seen.submitted = o; return { id: "rec1", status: "pending" }; },
      hasHandler: (id) => handler && id === "th.expr"
    }
  };
}
const items = [
  { id: "dpt-sad-1", path: "sets/x/sad.r1_key.png", style: "p/rudy_depth.webp", saveTo: { dir: "sets/x", name: "sad.r1_key.a_gendepth" }, payload: { kind: "depth", key: "sad" } },
  { id: "dpt-laugh-2", path: "sets/x/laugh.r2_key.png", style: "p/rudy_depth.webp", saveTo: { dir: "sets/x", name: "laugh.r2_key.b_gendepth" }, payload: { kind: "depth", key: "laugh" } }
];

await test("submit: one batch, refs [source, style] per line, the style example loaded + converted once (one shared Blob)", async () => {
  const { deps, seen } = fakeDeps();
  const rec = await B.submitGenerativeDepthBatch({ depth, apply: "th.expr", items, typeKey: "th.expression", caller: "th" }, deps);
  assert.equal(rec.id, "rec1");
  const o = seen.submitted;
  assert.deepEqual([o.provider, o.model, o.items.length], ["openai", "gpt-image-2.5-sunburst", 2]);
  const [a, b] = o.items;
  assert.equal(a.refs.length, 2); assert.equal(b.refs.length, 2);
  assert.equal(a.refs[1], b.refs[1], "same style Blob identity -> uploaded once");
  assert.notEqual(a.refs[0], b.refs[0]);
  assert.equal(seen.loads.filter((p) => p === "p/rudy_depth.webp").length, 1);
  assert.deepEqual(seen.prepared.map((p) => p.purposes[0]), [G.GEN_REF_PURPOSE, G.GEN_STYLE_PURPOSE, G.GEN_REF_PURPOSE]);
  assert.deepEqual([a.width, a.height, a.quality], [720, 1280, "low"]);
  assert.equal(a.meta.styleRef, "p/rudy_depth.webp");
  assert.deepEqual(a.meta.payload, { kind: "depth", key: "sad" });
  assert.ok(a.prompt.startsWith(GEN_STYLE_PREFIX));
});

await test("submit refuses before anything is sent: no handler, a model without the Batch API, unreadable style / source, duplicate ids", async () => {
  const run = async (opts, d = depth, list = items) => { const f = fakeDeps(opts); let err = null; try { await B.submitGenerativeDepthBatch({ depth: d, apply: "th.expr", items: list }, f.deps); } catch (e) { err = e; } return { err, sent: f.seen.submitted }; };
  let r = await run({ handler: false }); assert.equal(r.err?.code, "noHandler"); assert.equal(r.sent, null);
  r = await run({}, normalizeDepth({ v: 4, gen: { model: "gpt-image-2.6-sunburst" } })); assert.equal(r.err?.code, "noBatch"); assert.equal(r.sent, null);
  r = await run({ failStyle: true }); assert.equal(r.err?.code, "styleRef"); assert.equal(r.sent, null);
  r = await run({}, depth, [{ ...items[0], path: "missing.png" }]); assert.equal(r.err?.code, "source"); assert.equal(r.sent, null);
  r = await run({}, depth, [items[0], items[0]]); assert.match(r.err?.message ?? "", /unique/); assert.equal(r.sent, null);
  r = await run({}, depth, []); assert.match(r.err?.message ?? "", /no items/);
  // no style given and none in the settings: one reference, no prefix
  const f = fakeDeps();
  await B.submitGenerativeDepthBatch({ depth, apply: "th.expr", items: [{ ...items[0], style: "" }] }, f.deps);
  assert.equal(f.seen.submitted.items[0].refs.length, 1);
  assert.equal(f.seen.submitted.items[0].prompt, GEN_PROMPT_DEFAULT);
});

// ---------- the real OpenAI batch request built from the lines ----------
await test("OpenAI batch JSONL: /v1/images/edits, two file ids per line, style uploaded once, 720x1280 low png, gpt-image-2.5-sunburst", async () => {
  const { deps, seen } = fakeDeps();
  await B.submitGenerativeDepthBatch({ depth, apply: "th.expr", items }, deps);
  const calls = [];
  let fileN = 0, jsonl = null;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    calls.push(String(url));
    if (String(url).endsWith("/files")) {
      const purpose = init.body.get("purpose");
      if (purpose === "batch") jsonl = await init.body.get("file").text();
      return new Response(JSON.stringify({ id: `file-${fileN++}` }), { status: 200 });
    }
    if (String(url).endsWith("/batches")) return new Response(JSON.stringify({ id: "batch_x" }), { status: 200 });
    return new Response("{}", { status: 404 });
  };
  try {
    const r = await submitOpenAI({ apiKey: "sk-test-placeholder", model: seen.submitted.model, items: seen.submitted.items });
    assert.equal(r.endpoint, "/v1/images/edits");
  } finally { globalThis.fetch = realFetch; }
  assert.equal(calls.filter((u) => u.endsWith("/files")).length, 4, "2 sources + 1 style + 1 jsonl");
  const lines = jsonl.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  for (const l of lines) {
    assert.equal(l.url, "/v1/images/edits");
    assert.deepEqual([l.body.model, l.body.size, l.body.quality, l.body.output_format, l.body.n], ["gpt-image-2.5-sunburst", "720x1280", "low", "png", 1]);
    assert.equal(l.body.images.length, 2);
    assert.equal(l.body.background, undefined);
  }
  assert.equal(lines[0].body.images[1].file_id, lines[1].body.images[1].file_id, "same style file id");
  assert.notEqual(lines[0].body.images[0].file_id, lines[1].body.images[0].file_id);
});

console.log(`${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
