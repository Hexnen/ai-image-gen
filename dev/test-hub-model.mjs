// UX phase 2 (F21, F5, F26): pure helpers of the hub (scripts/hub-model.mjs) and of the type editor's copy / apply to
// group / starter templates (scripts/config-ui-model.mjs). Node, no Foundry, no network.
// Run from the module folder: node dev/test-hub-model.mjs
import assert from "node:assert/strict";
import {
  HUB_TABS, groupHubSettings, hubGroupOf, cleanTab, budgetView, limitTarget, tierOverridesFromForm, startSteps
} from "../scripts/hub-model.mjs";
import {
  CONFIG_PARTS, PART_IDS, DEFAULT_PARTS, applyParts, diffParts, siblingTypes, STARTERS, startersFor, applyStarter, diffSnippets
} from "../scripts/config-ui-model.mjs";
import { normalizeTierOverrides, tierChoice } from "../scripts/tiers.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

// every world setting the module registered with config:true before phase 2 (settings.mjs, build, parallax)
const MOVED = ["enhance.model", "enhance.effort", "limit.daily", "limit.monthly", "limit.perRequest", "limit.batchSize",
  "build.model", "build.effort", "build.cacheTtl", "build.maxCostPerMessage", "build.maxRequests", "build.maxToolCalls",
  "optimizeImages", "portraitParallax", "portraitFxBreath", "portraitFxBreathStrength", "tokenParallax", "tokenParallaxDrive",
  "tokenParallaxStrength", "tokenFxDust", "est.imageInPrice", "est.imageOutPrice", "est.outputTokens", "tileFadeSeconds"];

await test("every moved setting has a home: limits in Budżet, the rest in an Advanced group", () => {
  const groups = groupHubSettings(MOVED);
  const inGroups = groups.flatMap((g) => g.keys);
  for (const k of MOVED) {
    if (k.startsWith("limit.")) assert.equal(hubGroupOf(k), null, k);
    else assert.ok(inGroups.includes(k), `${k} not shown`);
  }
  assert.equal(inGroups.length, MOVED.filter((k) => !k.startsWith("limit.")).length);
  assert.deepEqual(groups.map((g) => g.id), ["files", "portrait", "token", "enhance", "build", "estimates"]);
  assert.equal(hubGroupOf("somethingNew"), "files");
});

await test("cleanTab / limitTarget", () => {
  assert.deepEqual([...HUB_TABS], ["start", "budget", "types", "advanced"]);
  assert.equal(cleanTab("budget"), "budget");
  assert.equal(cleanTab("nope"), "start");
  assert.deepEqual(limitTarget("monthly"), { tab: "budget", field: "limit.monthly", extra: false });
  assert.deepEqual(limitTarget("daily"), { tab: "budget", field: "limit.daily", extra: true });
  assert.deepEqual(limitTarget("perRequest"), { tab: "budget", field: "limit.perRequest", extra: true });
  assert.deepEqual(limitTarget(undefined), { tab: "budget", field: "limit.monthly", extra: false });
});

await test("budgetView: no cap, ok, warn at 80%, over; pending counts", () => {
  assert.equal(budgetView({ spent: 3, cap: 0 }).state, "none");
  assert.equal(budgetView({ spent: 3, cap: 0 }).remaining, null);
  assert.deepEqual(budgetView({ spent: 10, committed: 0, cap: 50 }), { cap: 50, spent: 10, committed: 0, remaining: 40, pct: 20, state: "ok" });
  assert.equal(budgetView({ spent: 35, committed: 5, cap: 50 }).state, "warn");
  const o = budgetView({ spent: 45, committed: 10, cap: 50 });
  assert.equal(o.state, "over");
  assert.equal(o.remaining, 0);
  assert.equal(o.pct, 100);
});

await test("tier form fields -> stored overrides (empty = default)", () => {
  const data = {
    "tier.portrait.best.model": "gemini|gemini-3-pro-image", "tier.portrait.best.quality": "",
    "tier.item.draft.model": "", "tier.item.draft.quality": "medium",
    "tier.token.good.model": "", "tier.token.good.quality": "",
    "moinens-ai-gen.limit.monthly": 50, "apiKey.openai": "x"
  };
  const o = tierOverridesFromForm(data);
  assert.deepEqual(o, { portrait: { best: { provider: "gemini", model: "gemini-3-pro-image" } }, item: { draft: { quality: "medium" } } });
  assert.deepEqual(normalizeTierOverrides(o), o);
  assert.equal(tierChoice("portrait", "best", { base: { provider: "openai" }, overrides: o }).model, "gemini-3-pro-image");
});

await test("start steps", () => {
  assert.deepEqual(startSteps({ keys: 0, monthlyCap: 0, configured: 0 }).map((s) => s.done), [false, false, false, false]);
  assert.deepEqual(startSteps({ keys: 2, monthlyCap: 50, configured: 1 }).map((s) => s.done), [true, true, true, false]);
});

const cfgA = {
  provider: "openai", model: "gpt-image-2.6-flare", quality: "medium", imageSize: "1K", thinkingLevel: "", transparent: false,
  width: 1024, height: 1536, promptTemplate: "A: {description}", refs: ["r/a.webp"], refPurpose: "style", refMaxEdge: 1024, refPurposes: [],
  defaultMode: "fast", defaultCount: 1, outMaxEdge: 1024, outFormat: "webp", outQuality: 0.85, depth: { enabled: false, gen: { prompt: "x" } }
};
const cfgB = { ...cfgA, model: "gpt-image-2.5-flare", quality: "low", promptTemplate: "B style {description}", refs: ["r/b1.webp", "r/b2.webp"],
  width: 512, height: 512, outMaxEdge: 256, depth: { enabled: true, gen: { prompt: "y" } } };

await test("parts cover every saved field exactly once", () => {
  const all = PART_IDS.flatMap((p) => CONFIG_PARTS[p]);
  assert.equal(new Set(all).size, all.length);
  for (const f of Object.keys(cfgA)) assert.ok(all.includes(f), `${f} has no part`);
  assert.deepEqual([...DEFAULT_PARTS], ["model", "prompt", "refs"]);
});

await test("applyParts copies only the chosen parts, deep-copied", () => {
  const out = applyParts(cfgA, cfgB, ["model", "prompt"]);
  assert.equal(out.model, "gpt-image-2.5-flare");
  assert.equal(out.quality, "low");
  assert.equal(out.promptTemplate, "B style {description}");
  assert.deepEqual(out.refs, ["r/a.webp"]);
  assert.equal(out.width, 1024);
  assert.equal(out.outMaxEdge, 1024);
  const d = applyParts(cfgA, cfgB, ["depth", "refs"]);
  assert.deepEqual(d.depth, cfgB.depth);
  assert.notEqual(d.depth, cfgB.depth);
  assert.notEqual(d.refs, cfgB.refs);
  assert.equal(applyParts(cfgA, cfgB, ["size"]).custom, false);
  assert.deepEqual(applyParts(cfgA, cfgB, ["bogus"]), cfgA);
});

await test("diffParts lists only changed fields of chosen parts", () => {
  const after = applyParts(cfgA, cfgB, ["model", "refs", "output"]);
  const d = diffParts(cfgA, after, ["model", "refs", "output"]);
  assert.deepEqual(d.map((c) => c.field), ["model", "quality", "refs", "outMaxEdge"]);
  assert.deepEqual(d[2], { part: "refs", field: "refs", before: ["r/a.webp"], after: ["r/b1.webp", "r/b2.webp"] });
  assert.deepEqual(diffParts(cfgA, applyParts(cfgA, cfgA, PART_IDS), PART_IDS), []);
  assert.deepEqual(diffParts(cfgA, { ...cfgA, depth: { gen: { prompt: "x" }, enabled: false } }, ["depth"]), [], "key order does not count");
});

await test("siblingTypes: same group and same kind, self excluded", () => {
  const types = [
    { key: "inv.Actor.npc", group: "Actor" }, { key: "inv.Actor.npc.token", group: "Actor", token: true },
    { key: "inv.Actor.hero", group: "Actor" }, { key: "inv.Actor.hero.token", group: "Actor", token: true },
    { key: "inv.Item.power", group: "Item" }, { key: "inv.Item.gear", group: "Item" }, { key: "core.Macro", group: "Macro" }
  ];
  assert.deepEqual(siblingTypes(types, "inv.Actor.npc").map((t) => t.key), ["inv.Actor.hero"]);
  assert.deepEqual(siblingTypes(types, "inv.Actor.npc.token").map((t) => t.key), ["inv.Actor.hero.token"]);
  assert.deepEqual(siblingTypes(types, "inv.Item.gear").map((t) => t.key), ["inv.Item.power"]);
  assert.deepEqual(siblingTypes(types, "core.Macro"), []);
  assert.deepEqual(siblingTypes(types, "missing"), []);
});

await test("starters: one per document kind, recommended first, apply keeps model/refs/depth", () => {
  assert.deepEqual(STARTERS.map((s) => s.id), ["portrait", "token", "item", "macro"]);
  for (const s of STARTERS) {
    assert.ok(s.fields.promptTemplate.includes("{description}"), `${s.id} keeps the description`);
    assert.ok(s.fields.width >= 1024 && s.fields.height >= 1024, `${s.id} generates at a size every model takes`);
  }
  assert.equal(startersFor("item")[0].id, "item");
  assert.equal(startersFor("item")[0].recommended, true);
  assert.equal(startersFor("token")[0].id, "token");
  assert.deepEqual(startersFor("portrait").filter((s) => s.recommended).map((s) => s.id), ["portrait", "token"]);
  assert.equal(startersFor("other").some((s) => s.recommended), false);
  const d = applyStarter(cfgA, "item");
  assert.equal(d.outMaxEdge, 256);
  assert.equal(d.transparent, true);
  assert.equal(d.model, cfgA.model);
  assert.deepEqual(d.refs, cfgA.refs);
  assert.deepEqual(d.depth, cfgA.depth);
  assert.deepEqual(applyStarter(cfgA, "nope"), cfgA);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
