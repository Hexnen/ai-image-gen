// Map variants (scripts/variant/): presets, prompts ({type} by the scene's mode, {description} = the GM's text), one request vs
// tiles, the 1× upscale plan (whole picture, no gain check, job state), the common colour shift of a variant (fitAffine,
// mapMeans, lock to it), normalised grey for the shift search, the level's record (original, variants, an earlier map), file
// names, and the wiring (types, toolbar, scene button, lang keys, worker / flow options).
// Run from the module folder: node dev/test-variant.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import * as V from "../scripts/variant/variant-core.mjs";
import {
  planUpscale, normalizeUpscaleOptions, newJobState, sameJob, newAffineAcc, accAffine, fitAffine, mapMeans, normalizeGray,
  cellMeans, lockColours, estimateShift, toGray, VARIANT_SCALE, upscaleJobIdsOf
} from "../scripts/upscale/upscale-core.mjs";
import { fillPromptTemplate } from "../scripts/config-ui-model.mjs";
import { MODULE_ID } from "../scripts/constants.mjs";

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const near = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);

test("presets and type keys", () => {
  assert.deepEqual([...V.VARIANT_PRESETS], ["night", "dusk", "winter", "ruined", "overgrown", "flooded", "burned", "restyle", "custom"]);
  assert.equal(V.variantTypeKey("night"), `${MODULE_ID}.variant-night`);
  assert.equal(V.variantTypeKey("nope"), `${MODULE_ID}.variant-custom`);
  assert.equal(V.presetOfType(`${MODULE_ID}.variant-winter`), "winter");
  assert.equal(V.presetOfType(`${MODULE_ID}.scene-totm`), "");
  // a registered type key must match image-types KEY_RE
  for (const p of V.VARIANT_PRESETS) assert.match(V.variantTypeKey(p), /^[a-z0-9][a-z0-9_-]{0,63}\.[A-Za-z0-9_-]{1,64}$/);
});

test("prompts: every default keeps the framing, names {type}, takes {description}", () => {
  for (const p of V.VARIANT_PRESETS) {
    const t = V.variantPrompt(p);
    assert.ok(t.includes("{type}"), p);
    assert.ok(t.includes("{description}"), p);
    assert.match(t, /same place/);
    assert.match(t, /Do not zoom, crop, rotate or shift the framing/);
    assert.match(t, /No grid lines/);
  }
  const map = fillPromptTemplate(V.variantPrompt("night"), { type: V.typeWording("map"), description: "" });
  assert.match(map, /larger top-down battle map/);
  assert.ok(!map.includes("{"), map);
  assert.ok(!/\s{2}/.test(map), "no double spaces when the GM wrote nothing");
  const totm = fillPromptTemplate(V.variantPrompt("night"), { type: V.typeWording("totm"), description: "a blood moon" });
  assert.match(totm, /eye-level illustration of a place/);
  assert.ok(!/battle map/.test(totm));
  assert.match(totm, /a blood moon/);
  assert.equal(V.typeWording("whatever"), V.TYPE_WORDING.map);
  const custom = fillPromptTemplate(V.variantPrompt("custom"), { type: "x", description: "the river is frozen" });
  assert.match(custom, /Change the same place as follows: the river is frozen\./);
});

test("the GM's text: custom always, restyle unless the type has style pictures", () => {
  assert.equal(V.needsHint("custom"), true);
  assert.equal(V.needsHint("custom", 2), true);
  assert.equal(V.needsHint("restyle"), true);
  assert.equal(V.needsHint("restyle", 1), false);
  assert.equal(V.needsHint("night"), false);
});

test("one request or tiles", () => {
  assert.equal(V.chooseWhole({ w: 2000, h: 1400, reqW: 2448, reqH: 1712 }), true);
  assert.equal(V.chooseWhole({ w: 3000, h: 2100, reqW: 2448, reqH: 1712 }), true);   // ≤ 1.25 × 2448
  assert.equal(V.chooseWhole({ w: 3100, h: 2100, reqW: 2448, reqH: 1712 }), false);
  assert.equal(V.chooseWhole({ w: 9000, h: 9000, reqW: 2048, reqH: 2048, split: "whole" }), true);
  assert.equal(V.chooseWhole({ w: 500, h: 500, reqW: 2048, reqH: 2048, split: "tiles" }), false);
  assert.equal(V.chooseWhole({}), false);
});

test("aspect size: same pixel budget, multiples of 16", () => {
  const s = V.aspectSize(2048, 1.5);
  assert.equal(s.width % 16, 0); assert.equal(s.height % 16, 0);
  near(s.width / s.height, 1.5, 0.02);
  near((s.width * s.height) / (2048 * 2048), 1, 0.02);
  assert.deepEqual(V.aspectSize(1024, 1), { width: 1024, height: 1024 });
});

test("run options: 1×, own size, no lock to the original, context only for tiles", () => {
  const o = V.variantOpts({ hint: "rain", context: true, whole: false });
  assert.equal(o.scale, VARIANT_SCALE); assert.equal(o.lock, false); assert.equal(o.align, true); assert.equal(o.context, true); assert.equal(o.hint, "rain");
  assert.equal(V.variantOpts({ context: true, whole: true }).context, false);
  // the upscale's option normaliser keeps 1× (the Upscale window never offers it)
  assert.equal(normalizeUpscaleOptions(o).scale, 1);
  assert.equal(normalizeUpscaleOptions({ scale: 5 }).scale, 2);
  assert.equal(normalizeUpscaleOptions(o).maxEdge, 16383);
  assert.equal(V.VARIANT_STITCH.stretch, true);
  assert.equal(V.VARIANT_STITCH.lockGlobal, true);
});

test("plan at 1×: tiles of the request's side, the picture's own size, no gain refusal", () => {
  const p = planUpscale({ srcW: 4096, srcH: 4096, R: 2048, opts: V.variantOpts({ whole: false }) });
  assert.equal(p.ok, true);
  assert.equal(p.out.width, 4096); assert.equal(p.out.height, 4096);
  assert.equal(p.T, 2048);
  assert.equal(p.tiles.length, 9);
  assert.equal(p.whole, false);
  // an upscale at 2× of a map already at the limit is still refused (the 1× skip is for variants only)
  assert.equal(planUpscale({ srcW: 8000, srcH: 8000, R: 2048, opts: { scale: 2, maxEdge: 8192 } }).ok, false);
});

test("plan of one whole-picture request: one tile = the whole picture, its proportions", () => {
  const p = planUpscale({ srcW: 2100, srcH: 1400, R: 2048, opts: V.variantOpts({ whole: true }), whole: true });
  assert.equal(p.tiles.length, 1);
  const t = p.tiles[0];
  assert.deepEqual([t.x, t.y, t.w, t.h, t.ox, t.oy, t.ow, t.oh], [0, 0, 2100, 1400, 0, 0, 2100, 1400]);
  assert.equal(p.O, 0);
  assert.equal(p.whole, true);
});

test("job state: kind / variant kept, whole recorded, a tiles job is not the whole job", () => {
  const plan = planUpscale({ srcW: 2100, srcH: 1400, R: 2048, opts: V.variantOpts({ whole: true }), whole: true });
  const cfg = { provider: "openai", model: "m", quality: "medium", imageSize: "" };
  const opts = V.variantOpts({ whole: true });
  const st = newJobState({ jobId: "abcdefabcdef", src: "maps/a.webp", plan, cfg, opts, dir: "ai-image-gen/upscale/Scene-x/abcdefabcdef", prompt: "p",
    extra: { kind: V.VARIANT_KIND, variant: { preset: "night", hint: "", apply: "show" } } });
  assert.equal(st.kind, "variant"); assert.equal(st.variant.preset, "night"); assert.equal(st.whole, true);
  assert.equal(sameJob(st, { src: "maps/a.webp", plan, cfg, opts, prompt: "p" }), true);
  const tiles = planUpscale({ srcW: 2100, srcH: 1400, R: 2048, opts });
  assert.equal(sameJob(st, { src: "maps/a.webp", plan: tiles, cfg, opts, prompt: "p" }), false);
  // the variant job's folder is under upscale/: the upscale clean-up counts it as a live job (never sweeps its tiles)
  assert.deepEqual(upscaleJobIdsOf({ [V.VARIANT_JOB_FLAG]: st }), ["abcdefabcdef"]);
});

test("common colour shift: the fitted line recovers a darkening, mapped means follow it", () => {
  const src = new Float32Array(48), res = new Float32Array(48);
  for (let i = 0; i < 48; i++) { src[i] = 20 + i * 4; const k = i % 3; res[i] = [0.4, 0.45, 0.7][k] * src[i] + [5, 8, 20][k]; }
  const fit = fitAffine(accAffine(newAffineAcc(), src, res));
  near(fit.a[0], 0.4, 1e-6); near(fit.b[2], 20, 1e-6);
  const m = mapMeans(src, fit);
  for (let i = 0; i < 48; i++) near(m[i], res[i], 1e-3);
  // a flat channel (no spread) keeps a = 1 and takes the mean difference
  const f2 = fitAffine(accAffine(newAffineAcc(), new Float32Array([50, 50, 50, 50, 50, 50]), new Float32Array([30, 30, 30, 30, 30, 30])));
  assert.deepEqual(f2.a, [1, 1, 1]); near(f2.b[0], -20);
});

test("lock to the common shift: two tiles of one variant that disagree in tone are brought together", () => {
  const W = 64, H = 64, g = 4;
  const orig = new Uint8ClampedArray(W * H * 4).fill(160);
  const tileA = new Uint8ClampedArray(W * H * 4), tileB = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < tileA.length; i += 4) { tileA[i] = tileA[i + 1] = tileA[i + 2] = 50; tileB[i] = tileB[i + 1] = tileB[i + 2] = 90; tileA[i + 3] = tileB[i + 3] = 255; }
  for (let i = 3; i < orig.length; i += 4) orig[i] = 255;
  const sm = cellMeans(orig, W, H, g, g);
  const acc = newAffineAcc();
  accAffine(acc, sm, cellMeans(tileA, W, H, g, g));
  accAffine(acc, sm, cellMeans(tileB, W, H, g, g));
  const fit = fitAffine(acc);
  const target = mapMeans(sm, fit);
  lockColours(tileA, W, H, target, g, g, 48);
  lockColours(tileB, W, H, target, g, g, 48);
  assert.equal(tileA[0], tileB[0]);
  assert.equal(tileA[0], 70);            // the variant's own mean tone, not the original's 160
});

test("normalised grey finds the frame shift of a darkened copy", () => {
  const W = 96, H = 96;
  const a = new Uint8ClampedArray(W * H * 4), b = new Uint8ClampedArray(W * H * 4);
  const val = (x, y) => (((x >> 3) + (y >> 3)) % 2 ? 220 : 40) + ((x * 7 + y * 13) % 17);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4, v = val(x, y), w = val(Math.min(W - 1, Math.max(0, x - 3)), y);
    a[i] = a[i + 1] = a[i + 2] = v; a[i + 3] = 255;
    b[i] = b[i + 1] = b[i + 2] = Math.round(w * 0.3 + 5); b[i + 3] = 255;   // night: darker, flatter, moved 3 px right
  }
  const s = estimateShift(normalizeGray(toGray(a, W, H)), normalizeGray(toGray(b, W, H)), W, H, 6);
  assert.equal(s.used, true); assert.equal(s.dx, 3); assert.equal(s.dy, 0);
  const g = normalizeGray(new Float32Array([0, 10, 20, 30]));
  near(g.reduce((x, y) => x + y, 0) / 4, 128, 1e-4);
});

test("record: a new record, the source of the next variant, an earlier map kept", () => {
  const n1 = V.withVariant(null, { id: "a", preset: "night", path: "v/map-night.webp", from: "maps/map.webp", at: 5 });
  assert.equal(n1.base, "maps/map.webp");
  assert.equal(V.entryOf(n1, "maps/map.webp"), "base");
  assert.equal(V.entryOf(n1, "v/map-night.webp"), "a");
  assert.equal(V.entryOf(n1, "x.webp"), "");
  // a level showing a variant makes the next one from the base
  assert.equal(V.sourceFor(n1, "v/map-night.webp"), "maps/map.webp");
  assert.equal(V.sourceFor(n1, "maps/map.webp"), "maps/map.webp");
  // another tool set a new picture (e.g. an upscale): the next variant is made from it, the old base stays as an earlier map
  assert.equal(V.sourceFor(n1, "up/map-x2.webp"), "up/map-x2.webp");
  const n2 = V.withVariant(n1, { id: "b", preset: "winter", path: "v/map-x2-winter.webp", from: "up/map-x2.webp", at: 9 });
  assert.equal(n2.base, "up/map-x2.webp");
  assert.deepEqual(n2.items.map((i) => i.preset), ["night", "original", "winter"]);
  assert.equal(V.entryOf(n2, "maps/map.webp").startsWith("o"), true);
  assert.deepEqual(V.entriesOf(n2).map((e) => e.id)[0], "base");
  // the same file twice is replaced, the base never lists itself
  const n3 = V.withVariant(n2, { id: "c", preset: "winter", path: "v/map-x2-winter.webp", from: "up/map-x2.webp" });
  assert.equal(n3.items.filter((i) => i.path === "v/map-x2-winter.webp").length, 1);
  assert.equal(V.withoutVariant(n3, "a").items.some((i) => i.id === "a"), false);
  assert.equal(V.withoutVariant(null, "a"), null);
  assert.deepEqual(V.entriesOf(null), []);
  assert.equal(V.recordOf({ flags: { [MODULE_ID]: { [V.VARIANTS_FLAG]: { L1: n1 } } } }, "L1"), n1);
});

test("file names and labels", () => {
  assert.equal(V.variantName("ai-image-gen/scenes/Old Mill.webp", "night"), "Old-Mill-night");
  assert.equal(V.variantName("x/old-mill-night-ab12cd.webp", "winter"), "old-mill-winter");
  assert.equal(V.variantName("", "nope"), "map-custom");
  assert.equal(V.hintExcerpt("  a   b  "), "a b");
  assert.equal(V.hintExcerpt("x".repeat(60)).length, 48);
});

test("wiring: types, api, toolbar, scene button, flow / worker options, lang keys", () => {
  const read = (p) => fs.readFileSync(p, "utf8");
  const mod = read("scripts/module.mjs"), entry = read("scripts/variant/variant-entry.mjs"), btn = read("scripts/scene/scene-buttons.mjs");
  assert.match(mod, /registerVariants\(api\)/);
  assert.match(mod, /add\("variants", "AIIMG\.Controls\.Variants"/);
  assert.match(entry, /registerImageType\(\{\s*key: variantTypeKey\(preset\)/);
  assert.match(btn, /id: "variants"/);
  const flow = read("scripts/upscale/upscale-flow.mjs"), worker = read("scripts/upscale/upscale-worker.mjs");
  assert.match(flow, /typeof t\?\.request === "function"/);
  assert.match(flow, /upscaleTestHooks\.execute \?\? executeGeneration/);
  assert.match(worker, /!opts\.stretch && Math\.abs/);
  assert.match(worker, /opts\.lockGlobal && plan\.tiles\.length > 1/);
  // every AIIMG.* key the window, template, entry and buttons use exists in both languages
  const en = JSON.parse(read("lang/en.json")), pl = JSON.parse(read("lang/pl.json"));
  const src = [read("scripts/variant/variant-app.mjs"), read("templates/variant-dialog.hbs"), entry, read("scripts/variant/variant-flow.mjs"), flow, btn, mod].join("\n");
  const keys = new Set([...src.matchAll(/"(AIIMG\.(?:Variant|Controls\.Variants)[A-Za-z.]*)"/g)].map((m) => m[1]).filter((k) => !k.endsWith(".")));
  for (const p of V.VARIANT_PRESETS) { keys.add(`AIIMG.Variant.Type.${p}`); keys.add(`AIIMG.Variant.Preset.${p}`); }
  for (const s of V.SPLITS) keys.add(`AIIMG.Variant.Split.${s}`);
  for (const k of keys) { assert.ok(k in en, `en: ${k}`); assert.ok(k in pl, `pl: ${k}`); }
  assert.ok(keys.size > 40);
  // Foundry nests dotted keys: "AIIMG.Variant.X" and "AIIMG.Variant.X.y" cannot both exist (the leaf would hide the branch)
  for (const lang of [en, pl]) {
    const ours = Object.keys(lang).filter((k) => k.startsWith("AIIMG.Variant."));
    for (const k of ours) assert.ok(!ours.some((o) => o.startsWith(`${k}.`)), `key ${k} is also a branch`);
  }
});

const T = await import("../scripts/image-types.mjs");
test("variant types hide the Upscale and Depth tabs (they do nothing for a variant); other types keep them", () => {
  const saved = { foundry: globalThis.foundry, game: globalThis.game };
  globalThis.foundry = { utils: { deepClone: (x) => structuredClone(x) } };
  globalThis.game = { system: { id: "invincible" }, i18n: undefined };
  try {
    T.registerImageType({ key: V.variantTypeKey("night"), label: "n", group: "g", hideTabs: ["upscale", "depth"] });
    T.registerImageType({ key: `${MODULE_ID}.other`, label: "o", group: "g" });
    assert.deepEqual([...T.hiddenTabsOf(V.variantTypeKey("night"))], ["upscale", "depth"]);
    assert.equal(T.hiddenTabsOf(`${MODULE_ID}.other`).size, 0);
    assert.equal(T.hiddenTabsOf("invincible.Actor.character").size, 0);
  } finally { Object.assign(globalThis, saved); }
  assert.match(fs.readFileSync(new URL("../scripts/variant/variant-entry.mjs", import.meta.url), "utf8"), /hideTabs: \["upscale", "depth"\]/);
  const app = fs.readFileSync(new URL("../scripts/config-app.mjs", import.meta.url), "utf8");
  assert.match(app, /const hiddenTabs = hiddenTabsOf\(this\.selectedKey\)/);
  assert.match(app, /hiddenTabs\.has\(this\.activeTab\)\) this\.activeTab = "image"/);
  assert.match(app, /TABS\.filter\(\(t\) => \(!PORTRAIT_TABS\.has\(t\.id\) \|\| crOn\) && !hiddenTabs\.has\(t\.id\)\)/);
});

console.log(`${passed} variant tests passed`);
