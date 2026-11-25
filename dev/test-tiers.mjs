// UX phase 2 (decision 4): quality tiers per job kind (scripts/tiers.mjs). Node, no Foundry, no network.
// Run from the module folder: node dev/test-tiers.mjs
import assert from "node:assert/strict";
import { tierChoice, tierTable, kindOfTypeKey, normalizeTierOverrides, KINDS, TIERS, PROVIDER_TIERS } from "../scripts/tiers.mjs";
import { getModel, MODELS, openaiOutputTokens } from "../scripts/providers/models.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

await test("defaults: draft cheapest/low, good = type model/medium, best = best/high (OpenAI)", () => {
  const base = { provider: "openai", model: "gpt-image-2.6-flare", quality: "xhigh" };
  assert.deepEqual(tierChoice("portrait", "draft", { base, overrides: {} }), { provider: "openai", model: "gpt-image-2.5-flare", quality: "low", source: "default" });
  assert.deepEqual(tierChoice("portrait", "good", { base, overrides: {} }), { provider: "openai", model: "gpt-image-2.6-flare", quality: "medium", source: "default" });
  assert.deepEqual(tierChoice("portrait", "best", { base, overrides: {} }), { provider: "openai", model: "gpt-image-2.6-sunburst", quality: "high", source: "default" });
});

await test("draft is really the cheapest OpenAI choice at low, best is not cheaper than good", () => {
  const cheapest = Math.min(...MODELS.openai.map((m) => openaiOutputTokens(m.id, "low", 1024, 1024)));
  assert.equal(openaiOutputTokens(PROVIDER_TIERS.openai.draft.model, "low", 1024, 1024), cheapest);
  assert.ok(openaiOutputTokens("gpt-image-2.6-sunburst", "high", 1024, 1024) >= openaiOutputTokens("gpt-image-2.6-flare", "medium", 1024, 1024));
});

await test("provider of the type is kept; every default model exists in the catalogue", () => {
  for (const p of Object.keys(MODELS)) {
    for (const t of TIERS) {
      const c = tierChoice("item", t, { base: { provider: p }, overrides: {} });
      assert.equal(c.provider, p);
      assert.ok(getModel(p, c.model), `${p}/${t}: ${c.model}`);
    }
  }
  const g = tierChoice("item", "draft", { base: { provider: "gemini" }, overrides: {} });
  assert.equal(g.model, "gemini-3.1-flash-lite-image");
  assert.equal(g.imageSize, "1K");
  const gb = tierChoice("item", "best", { base: { provider: "gemini" }, overrides: {} });
  assert.equal(gb.model, "gemini-3-pro-image");
  assert.ok(getModel("gemini", gb.model).sizes.includes(gb.imageSize));
});

await test("unknown kind/tier/base fall back safely", () => {
  const c = tierChoice("nope", "nope", { base: { provider: "x", model: "y" }, overrides: {} });
  assert.equal(c.provider, "openai");
  assert.equal(c.model, MODELS.openai[0].id);
  assert.equal(c.quality, "medium");
  const r = tierChoice("portrait", "good", { base: { provider: "openai", model: "retired-model" }, overrides: {} });
  assert.equal(r.model, MODELS.openai[0].id);
});

await test("depth: good keeps the type's saved quality (owner's measured low)", () => {
  const base = { provider: "openai", model: "gpt-image-2.5-sunburst", quality: "low" };
  assert.deepEqual(tierChoice("depth", "good", { base, overrides: {} }), { provider: "openai", model: "gpt-image-2.5-sunburst", quality: "low", source: "default" });
  assert.equal(tierChoice("depth", "best", { base, overrides: {} }).quality, "high");
});

await test("world override wins and may switch provider; bad entries are ignored", () => {
  const overrides = {
    portrait: { best: { provider: "gemini", model: "gemini-3-pro-image", quality: "high" }, draft: { quality: "medium" } },
    token: { good: { provider: "openai", model: "does-not-exist", quality: "weird" } },
    bogus: { good: { provider: "openai", model: "gpt-image-2.5-flare" } }
  };
  const b = tierChoice("portrait", "best", { base: { provider: "openai" }, overrides });
  assert.equal(b.provider, "gemini");
  assert.equal(b.model, "gemini-3-pro-image");
  assert.equal(b.source, "override");
  const d = tierChoice("portrait", "draft", { base: { provider: "openai" }, overrides });
  assert.deepEqual(d, { provider: "openai", model: "gpt-image-2.5-flare", quality: "medium", source: "override" });
  assert.equal(tierChoice("token", "good", { base: { provider: "openai" }, overrides }).source, "default");
  assert.deepEqual(normalizeTierOverrides(overrides), {
    portrait: { best: { provider: "gemini", model: "gemini-3-pro-image", quality: "high" }, draft: { quality: "medium" } }
  });
  assert.deepEqual(normalizeTierOverrides(null), {});
});

await test("reads the world setting lazily when no override is passed", () => {
  const saved = globalThis.game;
  globalThis.game = { settings: { get: (ns, key) => (ns === "moinens-ai-gen" && key === "tiers" ? { item: { draft: { quality: "high" } } } : undefined) } };
  try {
    assert.equal(tierChoice("item", "draft", { base: { provider: "openai" } }).quality, "high");
    globalThis.game = { settings: { get: () => { throw new Error("not registered"); } } };
    assert.equal(tierChoice("item", "draft", { base: { provider: "openai" } }).quality, "low");
  } finally { globalThis.game = saved; }
});

await test("kindOfTypeKey covers every key shape", () => {
  assert.equal(kindOfTypeKey("invincible.Actor.npc"), "portrait");
  assert.equal(kindOfTypeKey("invincible.Actor.npc.token"), "token");
  assert.equal(kindOfTypeKey("invincible.Item.power"), "item");
  assert.equal(kindOfTypeKey("core.Macro"), "macro");
  assert.equal(kindOfTypeKey("moinens-ai-gen.tile"), "tile");
  assert.equal(kindOfTypeKey("moinens-talking-heads.expression"), "other");
  assert.equal(kindOfTypeKey(undefined), "other");
});

await test("tierTable has every kind and tier", () => {
  const t = tierTable({ provider: "openrouter", overrides: {} });
  assert.deepEqual(Object.keys(t), [...KINDS]);
  for (const k of KINDS) assert.deepEqual(Object.keys(t[k]), [...TIERS]);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
