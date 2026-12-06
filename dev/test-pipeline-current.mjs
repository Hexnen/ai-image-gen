// "Uruchom potok na obecnym portrecie" (dev/ux-character-flow.md §14): the pure decision logic of
// scripts/pipeline/current-core.mjs (which source / prep a run on the actor's existing portrait uses, what is reused)
// + the portrait menu's disabled entry. No Foundry, no network. Run from the module folder: node dev/test-pipeline-current.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import {
  currentSource, currentPlan, borderKey, portraitProblem, knownPrep, keyOfModel, sameBackground, sourceNoteKey, tokenUpToDate
} from "../scripts/pipeline/current-core.mjs";
import { planSteps, chainPrice, TOKEN_RECIPE } from "../scripts/pipeline/pipeline-core.mjs";
import { menuEntries } from "../scripts/portrait-menu-core.mjs";

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n${e.stack ?? e}`); }
}
const src = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

const O = "ai-image-gen/invincible/outcome.webp";
const C = "ai-image-gen/invincible/outcome_cutout-abc.png";
const P = "ai-image-gen/invincible/outcome_composite-xyz.webp";
const P0 = "ai-image-gen/invincible/outcome_composite-old.webp";
const BG = { src: "textures/city.webp", fit: "cover", scale: 1, x: 0, y: 0, dim: 0.2, depth: 0 };
const figure = { original: O, cutout: C, depth: "", at: 1 };
const composite = { path: P, depth: "x_depth.png", at: 2, history: [P0] };
const all = { on: true };
const sw = { cutout: true, depth: true, background: true, token: true, bust: true };
const env = (o = {}) => ({ isActor: true, thActive: true, cutoutMethod: "toonout", cutoutProblem: "", cutoutPrice: 0, depthEngine: "browser", depthReady: true, depthPrice: 0, bgTexture: true, ...o });
const by = (plan, id) => plan.find((s) => s.id === id);

await test("portraitProblem: missing / default icon / svg / video vs a real picture", () => {
  assert.equal(portraitProblem(""), "noPortrait");
  assert.equal(portraitProblem(null), "noPortrait");
  assert.equal(portraitProblem("icons/svg/mystery-man.svg"), "noPortrait");
  assert.equal(portraitProblem("worlds/x/hero.svg"), "noPortrait");
  assert.equal(portraitProblem("worlds/x/hero.webm"), "video");
  assert.equal(portraitProblem("worlds/x/hero.webp?v=2"), "");
  assert.equal(currentSource({ img: "icons/svg/mystery-man.svg" }).ok, false);
  assert.equal(currentSource({ img: "icons/svg/mystery-man.svg" }).reason, "noPortrait");
});

await test("composite portrait: the stored figure is reused, the composite is never cut", () => {
  const c = currentSource({ img: P, figure, composite, recordBg: BG, typeBg: BG });
  assert.equal(c.ok, true);
  assert.equal(c.kind, "composite");
  assert.equal(c.src, O, "depth / cut belong to the original, not the composite");
  assert.deepEqual([c.figure.original, c.figure.cutout], [O, C]);
  assert.equal(c.keyed, false);
  assert.equal(c.keepComposite, true, "same background: no new identical composite");
  assert.equal(c.needsSniff, false);
});
await test("composite: another background now (or light only differs) -> new composite / kept", () => {
  assert.equal(currentSource({ img: P, figure, composite, recordBg: BG, typeBg: { ...BG, dim: 0.5 } }).keepComposite, false);
  assert.equal(currentSource({ img: P, figure, composite, recordBg: BG, typeBg: { ...BG, light: "neon" } }).keepComposite, true);
  assert.equal(currentSource({ img: P, figure, composite, recordBg: null, typeBg: BG }).keepComposite, false);
});
await test("older composite of the same figure: figure reused, composite re-made", () => {
  const c = currentSource({ img: P0, figure, composite, recordBg: BG, typeBg: BG });
  assert.equal(c.kind, "composite");
  assert.equal(c.keepComposite, false);
});
await test("composite of a key-colour original: keyed (the key never comes back as the portrait)", () => {
  const c = currentSource({ img: P, figure, composite, prep: { src: O, kind: "key", key: "magenta" }, recordBg: { src: "" }, typeBg: { src: "" } });
  assert.equal(c.kind, "composite");
  assert.equal(c.keyed, true);
  assert.deepEqual(c.prep, { kind: "key", key: "magenta" });
  assert.equal(c.keepComposite, true, "a clear composite with still no texture stays");
  // known from the cutout record alone (no prep record: older runs)
  const d = currentSource({ img: P, figure, composite, cutout: { path: C, src: O, method: "chroma", model: "chroma-green+repair" } });
  assert.deepEqual(d.prep, { kind: "key", key: "green" });
});
await test("the portrait is the figure's original: reused", () => {
  const c = currentSource({ img: O, figure, composite });
  assert.equal(c.kind, "original");
  assert.equal(c.src, O);
  assert.equal(c.keepComposite, false);
});
await test("a stale figure (another picture now) is ignored", () => {
  const c = currentSource({ img: "worlds/x/new.webp", figure, composite });
  assert.equal(c.figure, null);
  assert.equal(c.needsSniff, true);
  assert.equal(c.kind, "plain");
});
await test("a cutout of exactly this picture (manual cut) is reused", () => {
  const c = currentSource({ img: "worlds/x/a.webp?x=1", cutout: { path: "worlds/x/a_cutout-1.png", src: "worlds/x/a.webp", method: "toonout" } });
  assert.equal(c.kind, "cutout");
  assert.equal(c.figure.cutout, "worlds/x/a_cutout-1.png");
  assert.equal(c.keyed, false);
});
await test("the portrait IS a cut figure (its cutout file): own figure, not keyed", () => {
  const c = currentSource({ img: "worlds/x/a_cutout-1.png", cutout: { path: "worlds/x/a_cutout-1.png", src: "worlds/x/a.webp" } });
  assert.equal(c.kind, "figure");
  assert.equal(c.figure.original, "worlds/x/a_cutout-1.png");
  assert.equal(c.keyed, false);
  const h = currentSource({ img: "worlds/x/a_cutout-0.png", cutout: { path: "worlds/x/a_cutout-1.png", src: "worlds/x/a.webp", history: ["worlds/x/a_cutout-0.png"] } });
  assert.equal(h.kind, "figure");
});
await test("a key-colour picture known from the prep record (cut failed before): chroma with its key", () => {
  const c = currentSource({ img: "worlds/x/k.webp", prep: { src: "worlds/x/k.webp", kind: "key", key: "magenta" } });
  assert.equal(c.kind, "key");
  assert.deepEqual(c.prep, { kind: "key", key: "magenta" });
  assert.equal(c.keyed, true);
  assert.equal(c.figure, null);
  // a prep record of another picture says nothing
  assert.equal(currentSource({ img: "worlds/x/z.webp", prep: { src: "worlds/x/k.webp", kind: "key", key: "cyan" } }).needsSniff, true);
});
await test("no records: the pixels decide (own alpha / flat key border / plain -> ToonOut)", () => {
  const base = { img: "worlds/x/p.webp" };
  assert.equal(currentSource(base).needsSniff, true);
  const a = currentSource({ ...base, sniff: { alpha: true, key: "" } });
  assert.deepEqual([a.kind, a.prep?.kind, a.keyed], ["alpha", "alpha", true]);
  const k = currentSource({ ...base, sniff: { alpha: false, key: "green" } });
  assert.deepEqual([k.kind, k.prep?.key, k.keyed], ["key", "green", true]);
  const p = currentSource({ ...base, sniff: { alpha: false, key: "" } });
  assert.deepEqual([p.kind, p.prep, p.keyed, p.needsSniff], ["plain", null, false, false]);
});
await test("knownPrep / keyOfModel", () => {
  assert.equal(keyOfModel("chroma-cyan"), "cyan");
  assert.equal(keyOfModel("chroma-magenta+repair"), "magenta");
  assert.equal(keyOfModel("toonout"), "");
  assert.deepEqual(knownPrep("a.png", { cutout: { src: "a.png", method: "alpha" } }), { kind: "alpha", key: "" });
  assert.equal(knownPrep("a.png", { cutout: { src: "a.png", method: "toonout" } }), null);
  assert.deepEqual(knownPrep("a.png", { prep: { src: "a.png", kind: "key", key: "bogus" } }), { kind: "key", key: "cyan" });
});

function img(w, h, fill, inner = null) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = (y * w + x) * 4;
    const c = inner && x > 8 && x < w - 8 && y > 8 && y < h - 8 ? inner : fill;
    px[o] = c[0]; px[o + 1] = c[1]; px[o + 2] = c[2]; px[o + 3] = 255;
  }
  return px;
}
await test("borderKey: a flat key around the figure is found; a painted border is not", () => {
  assert.equal(borderKey(img(64, 96, [10, 250, 245], [200, 120, 90]), 64, 96), "cyan");
  assert.equal(borderKey(img(64, 96, [250, 5, 250], [20, 20, 20]), 64, 96), "magenta");
  assert.equal(borderKey(img(64, 96, [0, 255, 0]), 64, 96), "green");
  assert.equal(borderKey(img(64, 96, [120, 140, 160], [255, 0, 255]), 64, 96), "", "a key colour INSIDE does not count");
  // a partly keyed border (a sky gradient touching cyan) is below the share
  const px = img(64, 96, [0, 255, 255]);
  for (let i = 0; i < 64 * 40 * 4; i += 4) { px[i] = 90; px[i + 1] = 120; px[i + 2] = 200; }
  assert.equal(borderKey(px, 64, 96), "");
  // a figure reaching the bottom edge and the lower sides (a usual portrait) still counts as keyed
  const fig = img(64, 96, [1, 252, 254]);
  for (let y = 50; y < 96; y++) for (let x = 0; x < 64; x++) { const o = (y * 64 + x) * 4; fig[o] = 40; fig[o + 1] = 30; fig[o + 2] = 25; }
  assert.equal(borderKey(fig, 64, 96), "cyan");
  // transparent pixels do not vote
  const t = img(32, 32, [0, 255, 255]);
  for (let i = 3; i < t.length; i += 4) t[i] = 0;
  assert.equal(borderKey(t, 32, 32), "");
});

await test("currentPlan: a reused figure runs free even when ToonOut cannot (noModel), and the bust follows", () => {
  const cur = currentSource({ img: P, figure, composite, recordBg: BG, typeBg: { ...BG, dim: 0.6 } });
  const fresh = planSteps(sw, env({ cutoutProblem: "noModel", hasFigure: true }));
  assert.equal(by(fresh, "cutout").on, false);
  assert.equal(by(fresh, "bust").reason, "needsCutout");
  const p = currentPlan(fresh, cur);
  assert.deepEqual([by(p, "cutout").on, by(p, "cutout").mode, by(p, "cutout").paid, by(p, "cutout").reason], [true, "reuse", false, ""]);
  assert.equal(by(p, "bust").on, true);
  assert.equal(by(p, "background").on, true);
  assert.notEqual(by(p, "background").mode, "keep");
  assert.equal(chainPrice(p).total, 0);
});
await test("currentPlan: a paid OpenAI cut is never repeated for a figure that exists", () => {
  const cur = currentSource({ img: O, figure, composite });
  const p = currentPlan(planSteps(sw, env({ cutoutMethod: "openai", cutoutPrice: 0.04, hasFigure: true })), cur);
  assert.deepEqual([by(p, "cutout").paid, by(p, "cutout").price], [false, 0]);
});
await test("currentPlan: an existing depth map is reused (free; a generative engine is not paid again; no download needed)", () => {
  const cur = currentSource({ img: "worlds/x/p.webp", sniff: { alpha: false, key: "" } });
  const gen = currentPlan(planSteps(sw, env({ depthEngine: "generative", depthPrice: 0.019 })), cur, { depth: true });
  assert.deepEqual([by(gen, "depth").on, by(gen, "depth").mode, by(gen, "depth").paid, by(gen, "depth").price], [true, "reuse", false, 0]);
  const dl = currentPlan(planSteps(sw, env({ depthReady: false })), cur, { depth: true });
  assert.deepEqual([by(dl, "depth").on, by(dl, "depth").reason], [true, ""]);
  // no map: as planned (paid stays paid, needs the GM's approval)
  const none = currentPlan(planSteps(sw, env({ depthEngine: "generative", depthPrice: 0.019 })), cur, {});
  assert.deepEqual([by(none, "depth").paid, by(none, "depth").price, by(none, "depth").mode], [true, 0.019, undefined]);
  // the switch off stays off
  const off = currentPlan(planSteps({ ...sw, depth: false }, env()), cur, { depth: true });
  assert.equal(by(off, "depth").on, false);
});
await test("currentPlan: plain picture -> ToonOut cut as usual (free) / OpenAI method stays paid; switches respected", () => {
  const cur = currentSource({ img: "worlds/x/p.webp", sniff: { alpha: false, key: "" } });
  const t = currentPlan(planSteps(sw, env()), cur);
  assert.deepEqual([by(t, "cutout").on, by(t, "cutout").mode, by(t, "cutout").paid], [true, undefined, false]);
  const o = currentPlan(planSteps(sw, env({ cutoutMethod: "openai", cutoutPrice: 0.04 })), cur);
  assert.deepEqual([by(o, "cutout").paid, chainPrice(o).total], [true, 0.04]);
  const off = currentPlan(planSteps({ ...sw, cutout: false }, env({ hasFigure: true })), currentSource({ img: P, figure, composite }));
  assert.equal(by(off, "cutout").on, false, "the Potok switch wins over reuse");
  assert.equal(by(off, "background").on, true, "the background still gets the stored figure (like a re-composite)");
});
await test("currentPlan: background 'keep' when the portrait is the current composite with the same background", () => {
  const cur = currentSource({ img: P, figure, composite, recordBg: BG, typeBg: BG });
  const p = currentPlan(planSteps(sw, env({ hasFigure: true })), cur);
  assert.equal(by(p, "background").mode, "keep");
  // background switched off / no texture: nothing to keep
  const q = currentPlan(planSteps({ ...sw, background: false }, env({ hasFigure: true })), cur);
  assert.equal(by(q, "background").on, false);
});

await test("tokenUpToDate: only the same portrait AND the same token", () => {
  const last = { portrait: P, token: "t/outcome-token.webp", recipe: TOKEN_RECIPE, at: 1 };
  assert.equal(tokenUpToDate(last, { portrait: P, token: "t/outcome-token.webp" }), true);
  // 2026-12-06: a token of an older recipe (512 px, Tokenizer's washed frame; none recorded = 1) is re-made, free
  assert.equal(tokenUpToDate({ ...last, recipe: undefined }, { portrait: P, token: "t/outcome-token.webp" }), false);
  assert.equal(tokenUpToDate({ ...last, recipe: TOKEN_RECIPE - 1 }, { portrait: P, token: "t/outcome-token.webp" }), false);
  assert.equal(tokenUpToDate(last, { portrait: `${P}?v=1`, token: "t/outcome-token.webp" }), true);
  assert.equal(tokenUpToDate(last, { portrait: P0, token: "t/outcome-token.webp" }), false);
  assert.equal(tokenUpToDate(last, { portrait: P, token: "t/other.webp" }), false);
  assert.equal(tokenUpToDate(null, { portrait: P, token: "x" }), false);
});
await test("sameBackground ignores light", () => {
  assert.equal(sameBackground(BG, { ...BG, light: "rain" }), true);
  assert.equal(sameBackground(BG, { ...BG, src: "textures/other.webp" }), false);
  assert.equal(sameBackground(null, { src: "" }), true);
});

await test("portrait menu: a registered entry can be disabled with a reason (passed through), others unchanged", () => {
  const l = menuEntries({ isGM: true, extra: [{ id: "pipelineCurrent", order: 17, label: "AIIMG.Pipe.Cur.Menu", disabled: "AIIMG.Pipe.Cur.Why.noPortrait" }, { id: "y", order: 18, disabled: "" }] });
  assert.equal(l[0].disabled, "AIIMG.Pipe.Cur.Why.noPortrait");
  assert.equal("disabled" in l[1], false);
});

await test("lang: source notes, reasons and the menu label exist in en and pl", () => {
  const kinds = ["composite", "original", "cutout", "figure", "key", "alpha", "plain"];
  const keys = [
    ...kinds.map((k) => sourceNoteKey({ ok: true, kind: k })),
    "AIIMG.Pipe.Cur.Menu", "AIIMG.Pipe.Cur.Why.noPortrait", "AIIMG.Pipe.Cur.Why.video", "AIIMG.Pipe.Cur.plainPaid",
    "AIIMG.Pipe.Why.upToDate", "AIIMG.Pipe.Note.reuseCut", "AIIMG.Pipe.Note.reuseDepth", "AIIMG.Pipe.Note.bgKeep"
  ];
  for (const lang of ["en", "pl"]) {
    const j = JSON.parse(src(`lang/${lang}.json`));
    for (const k of keys) assert.ok(j[k], `${lang}: ${k}`);
    assert.ok(j["AIIMG.Pipe.Cur.key"].includes("{key}"), `${lang}: Cur.key has {key}`);
  }
});
await test("source: the menu entry is registered GM-only with a disabled reason; the runner never cuts a composite", () => {
  const e = src("scripts/pipeline/entry.mjs");
  assert.match(e, /id: "pipelineCurrent"/);
  assert.match(e, /disabled: \(doc\) =>/);
  assert.match(e, /function currentVisible\(doc\) \{\s*if \(!game\.user\?\.isGM/);
  const r = src("scripts/pipeline/pipeline-run.mjs");
  assert.match(r, /s\.mode === "reuse" && run\.cur\?\.figure/);
  assert.match(r, /const src = run\.srcImg \|\| doc\.img;/, "depth runs on the figure's original");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
