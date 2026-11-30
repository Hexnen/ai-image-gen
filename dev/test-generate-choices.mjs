// UX phase 2 (F14, F15, I-9): the generate dialog's choices (scripts/generate-choices.mjs) and its source contracts.
// Node, no Foundry, no network. Run from the module folder: node dev/test-generate-choices.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  choiceOverrides, sameChoice, matchTier, initialChoices, tierOverrides, rememberDescription, initialDescription,
  templateUsesName, runButton, DIALOG_TIERS, MAX_REMEMBERED, tierPriceNotes
} from "../scripts/generate-choices.mjs";
import { tierChoice } from "../scripts/tiers.mjs";
import { modelHasBatch } from "../scripts/providers/models.mjs";

const src = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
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

await test("initialChoices (p2fix R-6): remembered tier wins; else the type's own settings; count: remembered > type > last", () => {
  const ch = choicesFor(typeCfg);
  assert.deepEqual(initialChoices({ cfg: typeCfg, choices: ch, batchFor }), { tier: "type", mode: "fast", count: 1, custom: {}, fellBack: "" });
  // even a type whose settings equal a tier starts on its own settings (later type edits then reach the dialog)
  assert.equal(initialChoices({ cfg: typeCfg, choices: ch, batchFor }).tier, "type");
  assert.equal(initialChoices({ saved: { tier: "best" }, cfg: typeCfg, choices: ch, batchFor }).tier, "best");
  assert.equal(initialChoices({ saved: { tier: "type" }, cfg: typeCfg, choices: ch, batchFor }).tier, "type");
  assert.equal(initialChoices({ saved: { tier: "nonsense" }, cfg: typeCfg, choices: ch, batchFor }).tier, "type");
  // phase-2 memory: "custom" with nothing chosen meant the type's settings
  assert.equal(initialChoices({ saved: { tier: "custom", custom: {} }, cfg: typeCfg, choices: ch, batchFor }).tier, "type");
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
  assert.deepEqual(tierOverrides("type", ch, { model: "ignored" }), {});
  assert.deepEqual(tierOverrides("custom", ch, {}), {});
  assert.deepEqual(tierOverrides("custom", ch, { model: "x", provider: "openai" }), { provider: "openai", model: "x" });
  assert.deepEqual(DIALOG_TIERS, ["type", "draft", "good", "best", "custom"]);
});

await test("initialChoices (p2fix R-1): a remembered choice that cannot run does not become the silent start", () => {
  const ch = choicesFor(typeCfg);
  const usable = (c) => c.provider !== "gemini"; // this browser has no Gemini key
  const saved = { tier: "custom", custom: { provider: "gemini", model: "gemini-3-pro-image", imageSize: "2K" } };
  const s = initialChoices({ saved, cfg: typeCfg, choices: ch, batchFor, usable });
  assert.equal(s.tier, "type");
  assert.equal(s.fellBack, "custom");
  assert.deepEqual(s.custom, {});
  // when the type's own settings cannot run either, the remembered choice stays (the block line then says why)
  const g = { ...typeCfg, provider: "gemini", model: "gemini-3.1-flash-image" };
  assert.equal(initialChoices({ saved, cfg: g, choices: choicesFor(g), batchFor, usable }).tier, "custom");
  // a usable remembered tier is kept
  assert.equal(initialChoices({ saved: { tier: "draft" }, cfg: typeCfg, choices: ch, batchFor, usable }).fellBack, "");
});

await test("tierPriceNotes (p2fix R-13): same / dearer Draft and same / cheaper Best are named", () => {
  assert.deepEqual(tierPriceNotes({ draft: 0.08, good: 0.08, best: 0.25 }), { draft: "same", best: "" });
  assert.deepEqual(tierPriceNotes({ draft: 0.034, good: 0.014, best: 0.053 }), { draft: "dearer", best: "" });
  assert.deepEqual(tierPriceNotes({ draft: 0.007, good: 0.05, best: 0.05 }), { draft: "", best: "same" });
  assert.deepEqual(tierPriceNotes({ draft: 0.007, good: 0.05, best: 0.02 }), { draft: "", best: "cheaper" });
  assert.deepEqual(tierPriceNotes({ draft: 0.007, good: 0, best: 0.02 }), { draft: "", best: "" });
  assert.deepEqual(tierPriceNotes({ draft: 0.0336375, good: 0.033825, best: 0.1347 }), { draft: "same", best: "" });
});

await test("OpenRouter (R-13): Draft and Good are the same estimate, and the dialog says so", () => {
  const or = { provider: "openrouter", model: "google/gemini-nano-banana-2.1" };
  const c = choicesFor(or);
  assert.equal(c.draft.provider, "openrouter");
  assert.equal(c.good.model, "google/gemini-nano-banana-2.1");
  const d = src("scripts/generate-dialog.mjs");
  assert.match(d, /tierPriceNotes\(tierCost\)/);
  const en = JSON.parse(src("lang/en.json"));
  const pl = JSON.parse(src("lang/pl.json"));
  for (const k of ["AIIMG.GenUi.PriceNote.draft.same", "AIIMG.GenUi.PriceNote.best.same", "AIIMG.GenUi.Tier.type", "AIIMG.GenUi.FellBack"]) {
    assert.ok(en[k] && pl[k], k);
  }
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
await test("dialog: one price source (estimateTotalInfo) for tiers, timings and the button; one run button", () => {
  const d = src("scripts/generate-dialog.mjs");
  assert.match(d, /estimateTotalInfo\(this\.doc, \{ count: this\.count, extraRefs: extraCount, mode: m, cfg, typeKey \}\)/);
  const imports = d.slice(0, d.indexOf("const { ApplicationV2"));
  assert.doesNotMatch(imports, /\bestimate(Info|Fast|SyncCost|BatchCost|Test)\b/, "no second price path in the dialog");
  assert.match(d, /readiness\(this\.doc, typeKey, ov\)/, "key/batch/refs checks follow the tier's model");
  // p2fix R-4/R-7: "Again" / "Generate more" is priced by the same estimate, for the count it really sends
  assert.match(d, /regenerateInfo: \(\) => \(\{ count, cost: estimateTotalInfo\(this\.doc, \{ count, extraRefs: refs\.length \+ \(subjectRef \? 1 : 0\) \+ \(sheetRef \? 1 : 0\), mode: "fast", cfg: runCfg, typeKey \}\)\.cost \}\)/);
  // p2fix R-2: the blocking limit goes to "Open limits"
  assert.match(d, /openLimitSettings\(which \|\| undefined\)/);
  assert.match(d, /act\.dataset\.which = b\.info\.which/);
  assert.match(src("scripts/describe-error.mjs"), /limitWhich: e\?\.info\?\.which/);   // C7: describeError moved out of the dialog
  // p2fix R-15: Ctrl+Enter runs the main button; the enhance shortcut is off in this window
  assert.match(d, /shortcut: false/);
  // p2fix R-12: no `document` property (other modules decorate any window that has one)
  assert.doesNotMatch(d, /this\.document\b/);
  assert.doesNotMatch(src("scripts/pick-app.mjs"), /this\.document\b/);
  // bughunt r3: the picker's pre-measure keeps alpha for a transparent candidate (no black JPEG saved as pre-optimized)
  assert.match(src("scripts/pick-app.mjs"), /c\.transparent \|\| this\.meta\?\.transparent \? \{ \.\.\.opts, alpha: true \}/);
  // bughunt r3: the booked spend lives in user flags too: open dialogs follow it
  assert.match(d, /Hooks\.on\("updateUser"/);
  // p2fix R-8: settings changes re-render open dialogs
  // C6: through the module's one settings watcher (world AND client: no scope option on this call)
  assert.match(d, /watchSettings\(\(k\) => k\.startsWith\(`\$\{MODULE_ID\}\.`\), \(\) => refreshSoon\(\)\);/);
  const ss = src("scripts/sync/settings.mjs");
  assert.match(ss, /Hooks\.on\("updateSetting"/);
  assert.match(ss, /Hooks\.on\("createSetting"/);
  assert.match(ss, /Hooks\.on\("clientSettingChanged"/);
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
await test("sheet entry (2026-11-29, B5 2026-11-30): one portrait menu + ONE header-menu entry (Generate, decision 17); no visible picture / v1 header entries; title-bar icon only without a portrait", () => {
  const s = src("scripts/sheet-button.mjs");
  assert.ok(!/getDocumentSheetHeaderButtons|aiimg-header-gen/.test(s));
  assert.equal((s.match(/action: "aiimg[A-Za-z]+"/g) ?? []).join(), 'action: "aiimgGenerate"', "the header menu gets the Generate entry only");
  assert.match(s, /getHeaderControlsApplicationV2[\s\S]{0,600}canGenerate\(doc\)[\s\S]{0,300}GenerateDialog\.open\(doc\)/);
  assert.match(s, /createMenuButton\(doc, canGenerate, "portrait"\)/);
  assert.match(s, /if \(!anchor \|\| !host\) \{ headerFallback\(root, doc\); return; \}/);
  const m = src("scripts/portrait-menu-core.mjs");
  assert.match(m, /generate: !!canGenerate/, "Generate image stays behind canGenerate");
});
await test("lang: every AIIMG.GenUi key exists in en and pl", () => {
  const en = JSON.parse(src("lang/en.json"));
  const pl = JSON.parse(src("lang/pl.json"));
  const used = new Set([...`${src("scripts/generate-dialog.mjs")}${src("scripts/generate-choices.mjs")}${src("templates/generate.hbs")}${src("scripts/sheet-button.mjs")}`.matchAll(/AIIMG\.GenUi\.[A-Za-z.]+[A-Za-z]/g)].map((m) => m[0]));
  const dyn = ["Tier.draft", "Tier.good", "Tier.best", "Tier.custom", "Mode.fast", "Mode.batch", "DescFrom.remembered", "DescFrom.name",
    "Versions.one", "Versions.few", "Versions.many", "Versions.other", "BatchOff.model", "BatchOff.provider", "ModeTip.fast", "ModeTip.batch",
    "TierTip.default", "TierTip.override", "TierTip.customMore", "TierTip.type", "Tier.type",
    "PriceNote.draft.same", "PriceNote.draft.dearer", "PriceNote.best.same", "PriceNote.best.cheaper"].map((k) => `AIIMG.GenUi.${k}`);
  for (const k of [...used, ...dyn]) {
    if (/\.(Tier|Mode|DescFrom|Versions|BatchOff|ModeTip|TierTip|Run|PriceNote\.draft|PriceNote\.best)$/.test(k)) continue; // a prefix built at runtime
    assert.ok(en[k], `en ${k}`);
    assert.ok(pl[k], `pl ${k}`);
  }
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
