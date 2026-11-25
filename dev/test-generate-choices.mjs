// UX phase 2 (F14, F15, I-9): the generate dialog's choices (scripts/generate-choices.mjs) and its source contracts.
// Node, no Foundry, no network. Run from the module folder: node dev/test-generate-choices.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  choiceOverrides, sameChoice, matchTier, initialChoices, tierOverrides, rememberDescription, initialDescription,
  templateUsesName, runButton, DIALOG_TIERS, MAX_REMEMBERED
} from "../scripts/generate-choices.mjs";
import { tierChoice } from "../scripts/tiers.mjs";
import { modelHasBatch } from "../scripts/providers/models.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const typeCfg = { provider: "openai", model: "gpt-image-2.6-flare", quality: "medium", width: 1024, height: 1024, defaultMode: "fast" };
const choicesFor = (base) => Object.fromEntries(["draft", "good", "best"].map((t) => [t, tierChoice("portrait", t, { base, overrides: {} })]));
const batchFor = (p, m) => p !== "openrouter" && modelHasBatch(p, m);

await test("choiceOverrides keeps only tier fields, drops source and empties", () => {
  assert.deepEqual(choiceOverrides({ provider: "openai", model: "m", quality: "low", source: "default", imageSize: "", width: 5 }), { provider: "openai", model: "m", quality: "low" });
  assert.deepEqual(choiceOverrides(null), {});
});

await test("sameChoice: OpenAI compares quality, Gemini compares image size, provider/model always", () => {
  assert.ok(sameChoice(typeCfg, { provider: "openai", model: "gpt-image-2.6-flare", quality: "medium" }));
  assert.ok(!sameChoice(typeCfg, { provider: "openai", model: "gpt-image-2.6-flare", quality: "high" }));
  assert.ok(!sameChoice(typeCfg, { provider: "gemini", model: "gpt-image-2.6-flare", quality: "medium" }));
  const g = { provider: "gemini", model: "gemini-3-pro-image", quality: "medium", imageSize: "2K" };
  assert.ok(sameChoice(g, { provider: "gemini", model: "gemini-3-pro-image", quality: "high", imageSize: "2K" }));
  assert.ok(!sameChoice(g, { provider: "gemini", model: "gemini-3-pro-image", imageSize: "1K" }));
});

await test("matchTier: the default type is Dobra; draft/best settings found; anything else is Własne", () => {
  const ch = choicesFor(typeCfg);
  assert.equal(matchTier(typeCfg, ch), "good");
  assert.equal(matchTier({ ...typeCfg, model: "gpt-image-2.5-flare", quality: "low" }, choicesFor({ ...typeCfg, model: "gpt-image-2.5-flare", quality: "low" })), "draft");
  assert.equal(matchTier({ ...typeCfg, quality: "xhigh" }, ch), "custom");
});

await test("initialChoices: remembered tier wins; else the matching tier; count: remembered > type > last", () => {
  const ch = choicesFor(typeCfg);
  assert.deepEqual(initialChoices({ cfg: typeCfg, choices: ch, batchFor }), { tier: "good", mode: "fast", count: 1, custom: {} });
  assert.equal(initialChoices({ saved: { tier: "best" }, cfg: typeCfg, choices: ch, batchFor }).tier, "best");
  assert.equal(initialChoices({ saved: { tier: "nonsense" }, cfg: typeCfg, choices: ch, batchFor }).tier, "good");
  assert.equal(initialChoices({ cfg: typeCfg, choices: ch, typeCount: 3, lastCount: 5 }).count, 3);
  assert.equal(initialChoices({ cfg: typeCfg, choices: ch, typeCount: null, lastCount: 5 }).count, 5);
  assert.equal(initialChoices({ saved: { count: 99 }, cfg: typeCfg, choices: ch, maxCount: 8 }).count, 8);
});

await test("initialChoices: batch only kept when the starting model has a Batch API", () => {
  const ch = choicesFor(typeCfg);
  // Dobra = 2.6 Flare: no Batch API -> starts on Teraz even when Batch was used last time
  assert.equal(initialChoices({ saved: { tier: "good", mode: "batch" }, cfg: typeCfg, choices: ch, batchFor }).mode, "fast");
  // Szkic = 2.5 Flare low: has Batch
  assert.equal(initialChoices({ saved: { tier: "draft", mode: "batch" }, cfg: typeCfg, choices: ch, batchFor }).mode, "batch");
  // the type's own default mode when nothing is remembered
  const c25 = { ...typeCfg, model: "gpt-image-2.5-flare", defaultMode: "batch" };
  assert.equal(initialChoices({ cfg: c25, choices: choicesFor(c25), batchFor }).mode, "batch");
});

await test("initialChoices: a remembered custom model comes back only with the custom tier", () => {
  const ch = choicesFor(typeCfg);
  const saved = { tier: "custom", custom: { provider: "gemini", model: "gemini-3-pro-image", imageSize: "2K", source: "x" } };
  assert.deepEqual(initialChoices({ saved, cfg: typeCfg, choices: ch, batchFor }).custom, { provider: "gemini", model: "gemini-3-pro-image", imageSize: "2K" });
  assert.deepEqual(initialChoices({ saved: { ...saved, tier: "good" }, cfg: typeCfg, choices: ch, batchFor }).custom, {});
});

await test("tierOverrides: tier choice, custom fields, or nothing (= the type's own settings)", () => {
  const ch = choicesFor(typeCfg);
  assert.deepEqual(tierOverrides("draft", ch), { provider: "openai", model: "gpt-image-2.5-flare", quality: "low" });
  assert.deepEqual(tierOverrides("custom", ch, {}), {});
  assert.deepEqual(tierOverrides("custom", ch, { model: "x", provider: "openai" }), { provider: "openai", model: "x" });
  assert.deepEqual(DIALOG_TIERS, ["draft", "good", "best", "custom"]);
});

await test("descriptions: remembered per document, empty forgets, oldest dropped past the cap", () => {
  let m = rememberDescription({}, "Actor.a", "  goblin archer  ", { now: 1 });
  assert.deepEqual(m, { "Actor.a": { t: "goblin archer", at: 1 } });
  m = rememberDescription(m, "Actor.a", "   ", { now: 2 });
  assert.deepEqual(m, {});
  let big = {};
  for (let i = 0; i < 5; i++) big = rememberDescription(big, `u${i}`, `d${i}`, { now: i, max: 3 });
  assert.deepEqual(Object.keys(big).sort(), ["u2", "u3", "u4"]);
  assert.equal(MAX_REMEMBERED, 300);
  assert.deepEqual(rememberDescription(null, "", "x"), {});
});

await test("initialDescription: remembered > name; empty when the template adds the name itself", () => {
  assert.equal(initialDescription({ remembered: { t: "old text" }, name: "Goblin", template: "{description}" }), "old text");
  assert.equal(initialDescription({ remembered: undefined, name: "Goblin", template: "{description}" }), "Goblin");
  assert.equal(initialDescription({ name: "Goblin", template: "{name}, {description}" }), "");
  assert.ok(templateUsesName("Portrait of {name}"));
  assert.ok(!templateUsesName("{description}"));
});

await test("runButton: label and consequence per timing and version count", () => {
  assert.deepEqual(runButton("fast", 1), { icon: "fa-bolt", labelKey: "AIIMG.GenUi.Run.fast", outcomeKey: "AIIMG.GenUi.Run.fastPreview" });
  assert.equal(runButton("fast", 3).outcomeKey, "AIIMG.GenUi.Run.fastPick");
  assert.equal(runButton("batch", 1).outcomeKey, "AIIMG.GenUi.Run.batchApply");
  assert.equal(runButton("batch", 2).outcomeKey, "AIIMG.GenUi.Run.batchPick");
});

// ---------- source contracts ----------
const src = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
await test("dialog: one price source (estimateTotalInfo) for tiers, timings and the button; one run button", () => {
  const d = src("scripts/generate-dialog.mjs");
  assert.match(d, /estimateTotalInfo\(this\.document, \{ count: this\.count, extraRefs: this\.extraRefs\.length, mode: m, cfg, typeKey \}\)/);
  const imports = d.slice(0, d.indexOf("const { ApplicationV2"));
  assert.doesNotMatch(imports, /\bestimate(Info|Fast|SyncCost|BatchCost|Test)\b/, "no second price path in the dialog");
  assert.match(d, /readiness\(this\.document, typeKey, ov\)/, "key/batch/refs checks follow the tier's model");
  const t = src("templates/generate.hbs");
  assert.equal((t.match(/data-action="run"/g) ?? []).length, 1);
  assert.doesNotMatch(t, /runFast|runBatch/);
  assert.match(t, /<details class="aiimg-more"/);
});
await test("flow: describe() and the dialog build the run's config with the same effectiveConfig", () => {
  const f = src("scripts/generate-flow.mjs");
  assert.match(f, /export function effectiveConfig\(key, overrides\)/);
  assert.match(f, /const cfg = effectiveConfig\(key, overrides\);\n  const prompt = buildPrompt/);
  assert.match(f, /export function readiness\(document, typeKey, overrides\)/);
});
await test("sheet header entry: AppV2 menu + visible button, v1 header button, all behind canGenerate", () => {
  const s = src("scripts/sheet-button.mjs");
  assert.match(s, /Hooks\.on\("getHeaderControlsApplicationV2", headerControls\)/);
  assert.match(s, /Hooks\.on\("renderApplicationV2", headerButton\)/);
  assert.match(s, /Hooks\.on\("getDocumentSheetHeaderButtons", headerButtonsV1\)/);
  assert.equal((s.match(/!canGenerate\(doc\)\) return;/g) ?? []).length >= 3, true);
});
await test("lang: every AIIMG.GenUi key exists in en and pl", () => {
  const en = JSON.parse(src("lang/en.json"));
  const pl = JSON.parse(src("lang/pl.json"));
  const used = new Set([...`${src("scripts/generate-dialog.mjs")}${src("scripts/generate-choices.mjs")}${src("templates/generate.hbs")}${src("scripts/sheet-button.mjs")}`.matchAll(/AIIMG\.GenUi\.[A-Za-z.]+[A-Za-z]/g)].map((m) => m[0]));
  const dyn = ["Tier.draft", "Tier.good", "Tier.best", "Tier.custom", "Mode.fast", "Mode.batch", "DescFrom.remembered", "DescFrom.name",
    "Versions.one", "Versions.few", "Versions.many", "Versions.other", "BatchOff.model", "BatchOff.provider", "ModeTip.fast", "ModeTip.batch",
    "TierTip.default", "TierTip.override", "TierTip.customMore", "TierTip.customType"].map((k) => `AIIMG.GenUi.${k}`);
  for (const k of [...used, ...dyn]) {
    if (/\.(Tier|Mode|DescFrom|Versions|BatchOff|ModeTip|TierTip|Run)$/.test(k)) continue; // a prefix built at runtime
    assert.ok(en[k], `en ${k}`);
    assert.ok(pl[k], `pl ${k}`);
  }
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
