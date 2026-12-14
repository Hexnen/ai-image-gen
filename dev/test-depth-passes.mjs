// 2026-12-14: depth and surface normals are two generations of a run window, each on its own or both (depth/passes.mjs).
// What each tick costs, which questions the GM gets, the paid calls a run really makes, a normals-only batch, and the batch
// rows telling the two apart. Node only, stubbed deps: NO network, NO key, NO paid call. Run: node dev/test-depth-passes.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

globalThis.game = { user: { isGM: true, id: "gm", name: "GM" }, settings: { get: () => undefined }, i18n: { localize: (k) => k, format: (k, d) => `${k} ${JSON.stringify(d)}`, has: () => true }, modules: new Map() };
class F { constructor(o) { this.o = o; } }
globalThis.foundry ??= { data: { fields: { NumberField: F, StringField: F, ObjectField: F, BooleanField: F, DataField: F, ArrayField: F, SchemaField: F } }, utils: { escapeHTML: (s) => s, randomID: () => "id" }, applications: { api: {} } };

const S = await import("../scripts/depth-settings.mjs");
const G = await import("../scripts/depth/generative.mjs");
const P = await import("../scripts/depth/passes.mjs");
const B = await import("../scripts/depth/gen-batch.mjs");
const providers = await import("../scripts/providers/index.mjs");
const O = await import("../scripts/batch/outcome.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);

const NB3 = "gemini-nano-banana-3";
const nb3 = (gen = {}) => S.normalizeDepth({ engine: "generative", gen: { provider: "gemini", model: NB3, ...gen } });
const openai = () => S.normalizeDepth({ engine: "generative" });
const browser = () => S.normalizeDepth({ engine: "browser" });
const CITY = { width: 4096, height: 2304 };
const plan = (o) => P.planPasses({ src: CITY, view: "top", ...o });

await test("NB3, both ticked: one run, one question for two calls; the tabs' prices add up to it", () => {
  const p = plan({ depth: nb3(), depthOn: true, normalsOn: true });
  assert.equal(p.together, true);
  assert.equal(p.asks.length, 1);
  assert.deepEqual([p.asks[0].calls, p.asks[0].normals, p.calls], [2, true, 2]);
  near(p.usd, p.depth.usd + p.normals.usd);
  near(p.asks[0].parts[0].usd + p.asks[0].parts[1].usd, p.usd);
  // what the engine will ask with: the same number
  near(P.sceneDepthEstimate(nb3(), CITY, "now", { view: "top" }).usd, p.usd);
});

await test("NB3, only the depth / only the normals: one call each, priced alone", () => {
  const d = plan({ depth: nb3(), depthOn: true, normalsOn: false });
  assert.deepEqual([d.together, d.asks.length, d.calls, d.normals, !!d.asks[0].normals], [false, 1, 1, null, false]);
  const n = plan({ depth: nb3(), depthOn: false, normalsOn: true });
  assert.deepEqual([n.together, n.asks.length, n.calls, n.depth, n.asks[0].normalsOnly], [false, 1, 1, null, true]);
  near(d.usd + n.usd, plan({ depth: nb3(), normalsOn: true }).usd);
  const none = plan({ depth: nb3(), depthOn: false, normalsOn: false });
  assert.deepEqual([none.calls, none.usd, none.paid, none.canBatch], [0, 0, false, false]);
});

await test("normals alone are priced and read at the size of the map they go to, never the original's", () => {
  const big = { width: 7680, height: 4320 }, target = { ok: true, size: [4096, 2304] };
  assert.deepEqual(P.normalsSource(big, target, false), CITY);
  assert.deepEqual(P.normalsSource(big, target, true), big);
  assert.deepEqual(P.normalsSource(CITY, { ok: false }, false), CITY);
  const own = plan({ depth: nb3(), src: big, depthOn: false, normalsOn: true, normalsSrc: P.normalsSource(big, target, false) });
  near(own.usd, plan({ depth: nb3(), depthOn: false, normalsOn: true }).usd);
});

await test("another depth model or the browser + normals: two runs, a question per paid one; normals always NB3", () => {
  const o = plan({ depth: openai(), normalsOn: true });
  assert.deepEqual([o.together, o.asks.length, o.calls], [false, 2, 2]);
  assert.equal(o.normals.model, NB3);
  const b = plan({ depth: browser(), normalsOn: true });
  assert.deepEqual([b.depth.paid, b.asks.length, b.calls, b.asks[0].normalsOnly, b.canBatch], [false, 1, 1, true, true]);
  near(b.usd, b.normals.usd);
  assert.equal(plan({ depth: browser() }).canBatch, false, "the browser alone has nothing to batch");
  // the normals' own tier and thinking
  const big = plan({ depth: browser(), depthOn: false, normalsOn: true, normalsGen: { model: NB3, imageSize: "1K", thinkingLevel: "high" } });
  assert.equal(big.normals.imageSize, "1K");
  assert.equal(big.normals.thinkingLevel, "high");
});

await test("the start: normals ticked only when the depth model draws them and its setting is on", () => {
  assert.equal(P.normalsByDefault(nb3(), CITY), true);
  assert.equal(P.normalsByDefault(nb3({ normals: false }), CITY), false);
  assert.equal(P.normalsByDefault(openai(), CITY), false);
  assert.equal(P.normalsByDefault(browser(), CITY), false);
});

await test("a run's choice carries the normals tick (false too) to the settings it runs with", () => {
  assert.equal(S.withRunChoice(nb3(), { gen: { normals: false } }).gen.normals, false);
  assert.equal(S.withRunChoice(nb3({ normals: false }), { gen: { normals: true } }).gen.normals, true);
  const d = S.normalizeDepth(S.withRunChoice(nb3(), { gen: { normals: false } }));
  assert.equal(G.genCalls(d, G.genDepthConfig(d, CITY)).length, 1, "depth only = one call");
});

await test("the tabs' texts: cost, total with the number of calls, the map normals go to", () => {
  const usd = (v) => `$${v.toFixed(2)}`;
  assert.equal(P.passCostText(null, usd), "AIIMG.Pass.Off");
  assert.equal(P.passCostText({ paid: false }, usd), "AIIMG.SceneDepthRun.Free");
  assert.equal(P.passBadge(null, usd), "");
  assert.match(P.passSummary(plan({ depth: nb3(), normalsOn: true }), usd), /"calls":2/);
  assert.equal(P.passSummary(plan({ depth: nb3(), depthOn: false }), usd), "AIIMG.Pass.Nothing");
  assert.deepEqual(P.normalsTargetText({ ok: false, why: "noMap" }), { text: "AIIMG.Pass.Normals.No.noMap", blocked: true });
  assert.equal(P.normalsTargetText({ ok: false, why: "noMap" }, { depthOn: true }).blocked, false);
  assert.match(P.normalsTargetText({ ok: true, depthPath: "a/b_depth.png" }).text, /ToActive.*b_depth\.png/);
  assert.match(P.normalsTargetText({ ok: true, depthPath: "a/b_depth.png", hasNormals: true }).text, /Replace/);
  for (const lang of ["pl", "en"]) {
    const t = JSON.parse(readFileSync(new URL(`../lang/${lang}.json`, import.meta.url), "utf8"));
    for (const k of ["noMap", "noSidecar", "warp"]) assert.ok(t[`AIIMG.Pass.Normals.No.${k}`], `${lang} ${k}`);
    for (const k of ["normalsNoMap", "normalsNoSidecar", "normalsWarp", "normalsModel", "normalsSave"]) assert.ok(t[`AIIMG.DepthRun.Err.${k}`], `${lang} ${k}`);
  }
});

const item = { id: "sd-1", path: "m.webp", name: "Room", saveTo: { dir: "ai-image-gen/_candidates/depth", name: "m.1" }, payload: { kind: "depth", sceneUuid: "Scene.x", src: "m.webp" } };
const batch = async (o) => {
  let sent = null;
  await B.submitGenerativeDepthBatch({ apply: "aiimg.scene-depth", maxSide: 4096, view: "top", items: [item], ...o }, {
    loadImage: async () => ({ w: 4096, h: 2304, blob: new Blob(["x"]) }), prepareRefs: async (blobs) => ({ blobs }),
    supportsBatchFor: providers.supportsBatchFor, hasHandler: () => true, submitBatch: async (x) => (sent = x)
  });
  return sent.items;
};

await test("batch: depth only = one line; normals only = one normals line; rows share the scene's name and differ by kind", async () => {
  const d = await batch({ depth: nb3({ normals: false }), normals: true });
  assert.deepEqual(d.map((i) => i.id), ["sd-1"]);
  const n = await batch({ depth: nb3(), normalsOnly: true, items: [{ ...item, payload: { ...item.payload, depthPath: "a/m_depth.png" } }] });
  assert.deepEqual(n.map((i) => [i.id, i.meta.payload.normals, i.meta.payload.depthPath, i.meta.payload.kind]), [["sd-1-n", true, "a/m_depth.png", "normals"]]);
  const both = await batch({ depth: nb3(), normals: true });
  const h = { kindLabel: (kind) => kind };
  assert.deepEqual(O.groupItems(both, h).map((g) => [g.name, g.kind, g.count]), [["Room", "normals", 1], ["Room", "depth", 1]]);
  // records sent before 2026-12-14 (no payload.kind, the suffix in the name)
  const old = [
    { id: "a-n", meta: { name: "Room (normals)", description: "normal map", typeKey: "scene", payload: { normals: true } } },
    { id: "a", meta: { name: "Room", description: "depth map", typeKey: "scene", payload: { src: "m.webp" } } }
  ];
  assert.deepEqual(O.groupItems(old, h).map((g) => [g.name, g.kind]), [["Room", "normals"], ["Room", "depth"]]);
});

await test("batch: normals only needs a model that draws them", async () => {
  await assert.rejects(batch({ depth: S.normalizeDepth({ engine: "generative", gen: { provider: "gemini", model: "gemini-3.1-flash-image" } }), normalsOnly: true }), (e) => e.code === "normalsModel");
});

console.log(`\n${passed} passed`);
