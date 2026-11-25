// UX phase 2 (decision 4): quality tiers per job kind (scripts/tiers.mjs). Node, no Foundry, no network.
// Run from the module folder: node dev/test-tiers.mjs
import assert from "node:assert/strict";
import {
  tierChoice, tierTable, kindOfTypeKey, normalizeTierOverrides, KINDS, TIERS, PROVIDER_TIERS, TIER_KINDS, tierQualityField, tierPriceOrder
} from "../scripts/tiers.mjs";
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

await test("p2fix R-1: an override is per provider and never switches the type's provider", () => {
  const overrides = {
    gemini: { portrait: { draft: { model: "gemini-3.1-flash-image", imageSize: "0.5K" } } },
    openai: { portrait: { draft: { quality: "medium" }, best: { model: "gemini-3-pro-image" } } }, // a Gemini model under OpenAI: dropped
    openrouter: { item: { good: { model: "openai/gpt-image-2.5-flare", quality: "high" } } }       // OpenRouter takes no quality
  };
  // an OpenAI type never gets the Gemini override (no Gemini key needed, no surprise)
  const o = tierChoice("portrait", "draft", { base: { provider: "openai" }, overrides });
  assert.deepEqual(o, { provider: "openai", model: "gpt-image-2.5-flare", quality: "medium", source: "override" });
  assert.equal(tierChoice("portrait", "best", { base: { provider: "openai" }, overrides }).model, "gpt-image-2.6-sunburst");
  // a Gemini type gets its own provider's override, with the image size fitted to the model
  const g = tierChoice("portrait", "draft", { base: { provider: "gemini" }, overrides });
  assert.equal(g.provider, "gemini");
  assert.equal(g.model, "gemini-3.1-flash-image");
  assert.equal(g.imageSize, "0.5K");
  assert.equal(g.source, "override");
  const r = tierChoice("item", "good", { base: { provider: "openrouter" }, overrides });
  assert.equal(r.model, "openai/gpt-image-2.5-flare");
  assert.deepEqual(normalizeTierOverrides(overrides), {
    gemini: { portrait: { draft: { model: "gemini-3.1-flash-image", imageSize: "0.5K" } } },
    openai: { portrait: { draft: { quality: "medium" } } },
    openrouter: { item: { good: { model: "openai/gpt-image-2.5-flare" } } }
  });
  assert.deepEqual(normalizeTierOverrides(null), {});
});

await test("p2fix R-1: the phase-2 stored shape {kind: {tier: {provider, model}}} is read under each entry's provider", () => {
  const old = {
    portrait: { draft: { provider: "gemini", model: "gemini-3.1-flash-lite-image", quality: "low" }, best: { quality: "max" } },
    depth: { good: { provider: "openai", model: "gpt-image-2.5-flare" } }, // no tiers for depth any more
    token: { good: { provider: "openai", model: "does-not-exist", quality: "weird" } }
  };
  assert.deepEqual(normalizeTierOverrides(old), {
    gemini: { portrait: { draft: { model: "gemini-3.1-flash-lite-image" } } },
    openai: { portrait: { best: { quality: "max" } } }
  });
  // the old Gemini Draft no longer reaches an OpenAI portrait (it needed a Gemini key: review R-1)
  assert.equal(tierChoice("portrait", "draft", { base: { provider: "openai" }, overrides: old }).provider, "openai");
});

await test("p2fix R-5: only the kinds the generate window runs have tiers", () => {
  assert.deepEqual([...TIER_KINDS], ["portrait", "token", "item", "macro"]);
  for (const k of ["tile", "depth", "other"]) {
    const ov = { openai: { [k]: { draft: { quality: "max" } } } };
    assert.deepEqual(normalizeTierOverrides(ov), {});
  }
});

await test("p2fix R-1: quality words per provider", () => {
  assert.deepEqual(tierQualityField("openai"), { field: "quality", options: ["low", "medium", "high", "xhigh", "max"] });
  assert.equal(tierQualityField("gemini").field, "imageSize");
  assert.ok(tierQualityField("gemini").options.includes("2K"));
  assert.deepEqual(tierQualityField("openrouter"), { field: null, options: [] });
});

await test("p2fix R-1/R-13: tierPriceOrder flags a Draft not cheaper / a Best not dearer than Good", () => {
  assert.deepEqual(tierPriceOrder({ draft: 0.007, good: 0.043, best: 0.053 }), { draftNotCheaper: false, bestNotDearer: false, same: {} });
  assert.deepEqual(tierPriceOrder({ draft: 0.034, good: 0.014, best: 0.053 }), { draftNotCheaper: true, bestNotDearer: false, same: {} });
  assert.deepEqual(tierPriceOrder({ draft: 0.08, good: 0.08, best: 0.25 }), { draftNotCheaper: true, bestNotDearer: false, same: { draft: true } });
  assert.deepEqual(tierPriceOrder({ draft: 0.01, good: 0.05, best: 0.05 }), { draftNotCheaper: false, bestNotDearer: true, same: { best: true } });
  // Gemini 1K: Nano Banana 2 Lite vs 2.1 differ by 0.6% - shown as the same price, so flagged
  assert.deepEqual(tierPriceOrder({ draft: 0.0336375, good: 0.033825, best: 0.1347 }), { draftNotCheaper: true, bestNotDearer: false, same: { draft: true } });
});

await test("reads the world setting lazily when no override is passed", () => {
  const saved = globalThis.game;
  globalThis.game = { settings: { get: (ns, key) => (ns === "moinens-ai-gen" && key === "tiers" ? { openai: { item: { draft: { quality: "high" } } } } : undefined) } };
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

await test("tierTable has every tier kind and tier", () => {
  const t = tierTable({ provider: "openrouter", overrides: {} });
  assert.deepEqual(Object.keys(t), [...TIER_KINDS]);
  for (const k of TIER_KINDS) assert.deepEqual(Object.keys(t[k]), [...TIERS]);
  for (const k of TIER_KINDS) for (const x of TIERS) assert.equal(t[k][x].provider, "openrouter");
  assert.ok(KINDS.includes("depth")); // still a kind of type key, just without tiers
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
