// node dev/test-cutout.mjs — cutout (scripts/cutout/): the pure parts (settings, sizes, mask clean-up, edge colour, PNG
// round trip with straight alpha, file target, Talking Heads art change), the portrait-menu entry, and source checks
// (the OpenAI path only through executeGeneration, no own fetch to OpenAI; a transparent-capable model only).
import assert from "node:assert/strict";
import fs from "node:fs";
import zlib from "node:zlib";
import {
  normalizeCutoutSettings, transparentModels, openaiSize, toonoutInput, resizeMap, dropSpecks, decontaminate, composeCutout,
  alphaOf, clearShare, maskProblem, cutoutTarget, talkingHeadsArt, DEFAULT_CUTOUT_PROMPT, CUTOUT_METHODS,
  segmentProblem, segmentBytes, freeAfter, progressParts, realLoss
} from "../scripts/cutout/cutout-core.mjs";
import { encodePng } from "../scripts/depth/post.mjs";
import { menuEntries, BUILTIN } from "../scripts/portrait-menu-core.mjs";
import { MODELS } from "../scripts/providers/models.mjs";

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n${e.stack ?? e}`); }
}
const src = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const ids = (l) => l.map((e) => e.id);

await test("settings: defaults (ToonOut, low, keep pixels, Talking Heads on, menu on, default prompt)", () => {
  const s = normalizeCutoutSettings(undefined, ["m1", "m2"]);
  assert.deepEqual(s, { enabled: true, method: "toonout", model: "m1", quality: "low", keepPixels: true, talkingHeads: true, prompt: DEFAULT_CUTOUT_PROMPT });
});
await test("settings: bad values fall back to base, then defaults; unknown model -> first transparent one", () => {
  const s = normalizeCutoutSettings({ method: "x", model: "zzz", quality: "max", enabled: false, prompt: "  " }, ["m1", "m2"], { method: "openai", quality: "high" });
  assert.equal(s.method, "openai"); assert.equal(s.model, "m1"); assert.equal(s.quality, "high"); assert.equal(s.enabled, false);
  assert.equal(s.prompt, DEFAULT_CUTOUT_PROMPT);
  assert.deepEqual(CUTOUT_METHODS, ["toonout", "openai"]);
  assert.equal(normalizeCutoutSettings({}, ["gpt-image-2.6-flare", "gpt-image-2.5-flare"]).model, "gpt-image-2.5-flare", "verified 2.5 preferred");
});
await test("models: only catalog entries with transparent: true (never gpt-image-2)", () => {
  const t = transparentModels(MODELS.openai);
  assert.ok(t.length > 0);
  for (const id of t) assert.equal(MODELS.openai.find((m) => m.id === id).transparent, true);
  assert.ok(!t.includes("gpt-image-2"));
  assert.deepEqual(transparentModels([{ id: "a", transparent: true }, { id: "b" }, { id: "c", transparent: false }]), ["a"]);
});
await test("openaiSize: aspect -> the closest of the three sizes", () => {
  assert.deepEqual(openaiSize(1024, 1024), { width: 1024, height: 1024 });
  assert.deepEqual(openaiSize(941, 1672), { width: 1024, height: 1536 });
  assert.deepEqual(openaiSize(1920, 1080), { width: 1536, height: 1024 });
});
await test("toonoutInput: ImageNet normalisation, CHW", () => {
  const rgba = new Uint8ClampedArray(4 * 4); rgba.set([255, 0, 128, 255], 0);
  const x = toonoutInput(rgba, 2);
  assert.ok(Math.abs(x[0] - (1 - 0.485) / 0.229) < 1e-5);
  assert.ok(Math.abs(x[4] - (0 - 0.456) / 0.224) < 1e-5);
  assert.ok(Math.abs(x[8] - (128 / 255 - 0.406) / 0.225) < 1e-5);
});
await test("resizeMap: identity, constant stays constant, edges kept", () => {
  const a = Float32Array.from([0, 1, 0, 1]);
  assert.deepEqual([...resizeMap(a, 2, 2, 2, 2)], [0, 1, 0, 1]);
  const c = resizeMap(new Float32Array(16).fill(0.5), 4, 4, 9, 7);
  assert.ok(c.every((v) => Math.abs(v - 0.5) < 1e-6));
  const up = resizeMap(Float32Array.from([0, 1]), 2, 1, 8, 1);
  assert.equal(up[0], 0); assert.equal(up[7], 1);
});
await test("dropSpecks: a 2 px island goes, the figure stays", () => {
  const w = 100, h = 100, A = new Float32Array(w * h);
  for (let y = 20; y < 80; y++) for (let x = 20; x < 80; x++) A[y * w + x] = 1;
  A[5 * w + 5] = 0.9; A[5 * w + 6] = 0.9;
  const out = dropSpecks(A, w, h, { frac: 0.001 });
  assert.equal(out[5 * w + 5], 0); assert.equal(out[50 * w + 50], 1);
  assert.equal(A[5 * w + 5], Math.fround(0.9), "input untouched");
});
await test("decontaminate: opaque pixels exact, a soft edge loses the background colour", () => {
  // figure red (1,0,0) on the left, background green on the right, a soft column between
  const w = 40, h = 8, N = w * h, rgb = new Float32Array(N * 3), A = new Float32Array(N);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, a = x < 18 ? 1 : x === 18 ? 0.5 : 0;
    A[i] = a;
    rgb[i * 3] = a; rgb[i * 3 + 1] = 1 - a; rgb[i * 3 + 2] = 0;   // the observed mix
  }
  const F = decontaminate(rgb, A, w, h, [6, 2]);
  const i0 = 3 * w + 5, ie = 3 * w + 18;
  assert.deepEqual([F[i0 * 3], F[i0 * 3 + 1]], [1, 0], "opaque exact");
  assert.ok(F[ie * 3 + 1] < 0.25 && F[ie * 3] > 0.75, `edge pixel is mostly red now: ${F[ie * 3].toFixed(2)},${F[ie * 3 + 1].toFixed(2)}`);
});
await test("composeCutout: alpha from the mask, RGB of opaque pixels unchanged", () => {
  const w = 30, h = 30, N = w * h, rgba = new Uint8ClampedArray(N * 4), A = new Float32Array(N);
  for (let i = 0; i < N; i++) { rgba.set([10, 200, 30, 255], i * 4); A[i] = (i % w) < 15 ? 1 : 0; }
  const out = composeCutout(rgba, A, w, h);
  assert.deepEqual([...out.slice(0, 4)], [10, 200, 30, 255]);
  assert.equal(out[(w - 1) * 4 + 3], 0);
  assert.ok(Math.abs(clearShare(alphaOf(out, N)) - 0.5) < 1e-9);
});
await test("maskProblem: no transparency / empty / ok", () => {
  assert.equal(maskProblem(new Float32Array(100).fill(1)), "noTransparency");
  assert.equal(maskProblem(new Float32Array(100)), "empty");
  const a = new Float32Array(100); a.fill(1, 0, 60);
  assert.equal(maskProblem(a), "");
});
await test("PNG: RGBA straight alpha round trip keeps the RGB of a = 0 pixels", async () => {
  const raw = Uint8Array.from([255, 0, 0, 255, 0, 200, 0, 0, 1, 2, 3, 128, 9, 9, 9, 0]);
  const deflate = async (b) => new Uint8Array(zlib.deflateSync(b));
  const png = await encodePng({ width: 2, height: 2, colorType: 6, bitDepth: 8, raw }, deflate);
  // decode: find IDAT, inflate, undo the Paeth filter
  let o = 8, idat = [];
  while (o < png.length) {
    const len = new DataView(png.buffer, png.byteOffset + o).getUint32(0);
    const type = String.fromCharCode(...png.slice(o + 4, o + 8));
    if (type === "IDAT") idat.push(png.slice(o + 8, o + 8 + len));
    o += 12 + len;
  }
  const f = zlib.inflateSync(Buffer.concat(idat.map((x) => Buffer.from(x))));
  const stride = 8, out = new Uint8Array(16);
  const paeth = (a, b, c) => { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let y = 0; y < 2; y++) for (let x = 0; x < stride; x++) {
    const a = x >= 4 ? out[y * stride + x - 4] : 0, b = y ? out[(y - 1) * stride + x] : 0, c = x >= 4 && y ? out[(y - 1) * stride + x - 4] : 0;
    out[y * stride + x] = (f[y * (stride + 1) + 1 + x] + paeth(a, b, c)) & 0xff;
  }
  assert.deepEqual([...out], [...raw]);
});
await test("cutoutTarget: next to a portrait in ai-image-gen, else ai-image-gen/_cutout; safe stem", () => {
  assert.deepEqual(cutoutTarget("ai-image-gen/invincible/actor-superhero/atom-eve-mx2.webp", "t1"), { dir: "ai-image-gen/invincible/actor-superhero", name: "atom-eve-mx2_cutout-t1" });
  assert.deepEqual(cutoutTarget("modules/invincible-core/assets/actors/atom eve.webp", "t2"), { dir: "ai-image-gen/_cutout", name: "atom-eve_cutout-t2" });
  assert.deepEqual(cutoutTarget("ai-image-gen/_charref/x/y.webp", "t3").dir, "ai-image-gen/_cutout");
  assert.deepEqual(cutoutTarget("worlds/w/portraits/Białowłosa%20x.png?123", "t4").name, "Bialowlosa-x_cutout-t4");
});
await test("Talking Heads art: none -> v1 {base, cutout, depth}; v1 keeps bust fields", () => {
  assert.deepEqual(talkingHeadsArt(undefined, { portrait: "p.webp", cutout: "c.png", depth: "d.png" }).set, { base: "p.webp", cutout: "c.png", depth: "d.png" });
  const r = talkingHeadsArt({ base: "p.webp", cutout: "old.png", depth: "d0.png", heightMul: 1.2, flip: true }, { portrait: "p.webp", cutout: "c.png", depth: "d.png" }).set;
  assert.deepEqual(r, { base: "p.webp", cutout: "c.png", depth: "d.png", heightMul: 1.2, flip: true });
  // a new portrait without a map: the old portrait's map would not line up
  const r2 = talkingHeadsArt({ base: "old.webp", depth: "d0.png" }, { portrait: "p.webp", cutout: "c.png", depth: "" }).set;
  assert.equal(r2.depth, undefined);
});
await test("Talking Heads art: v2 default replaced only when it shows this portrait / an earlier cutout", () => {
  const v2 = (img, origin) => ({ v: 2, sets: { base: { id: "base", default: "neutral", order: ["neutral", "smile"], items: { neutral: { img, depth: "d0", origin }, smile: { img: "s.png", depth: "sd", origin: "gen" } } } } });
  const ok = talkingHeadsArt(v2("p.webp", "anchor"), { portrait: "p.webp", cutout: "c.png", depth: "d.png" }).set;
  assert.equal(ok.sets.base.items.neutral.img, "c.png"); assert.equal(ok.sets.base.items.neutral.depth, "d.png");
  assert.equal(ok.sets.base.items.smile.img, "s.png");
  assert.equal(talkingHeadsArt(v2("old-cut.png", "upload"), { portrait: "p.webp", cutout: "c.png", previous: ["old-cut.png"] }).set.sets.base.items.neutral.img, "c.png");
  assert.equal(talkingHeadsArt(v2("gen-anchor.png", "anchor"), { portrait: "p.webp", cutout: "c.png" }).skip, "expressions");
  assert.equal(talkingHeadsArt(v2("p.webp", "gen"), { portrait: "p.webp", cutout: "c.png" }).skip, "expressions");
  assert.equal(talkingHeadsArt({ v: 2, sets: {} }, { portrait: "p", cutout: "c" }).skip, "noDefault");
});
await test("portrait menu: cutout after Karta postaci, before Upscale; GM only; off without the switch", () => {
  assert.ok(BUILTIN.some((e) => e.id === "cutout" && e.icon.includes("scissors")));
  assert.deepEqual(ids(menuEntries({ isGM: true, canGenerate: true, charRef: true, cutout: true, upscale: true, realImage: true, isActor: true })), ["generate", "charref", "cutout", "upscale", "depth"]);
  assert.deepEqual(ids(menuEntries({ isGM: false, cutout: true })), []);
  assert.deepEqual(ids(menuEntries({ isGM: true, cutout: false, realImage: true })), []);
});
await test("source: the OpenAI method goes through executeGeneration (limits, log, cost), never its own fetch", () => {
  const flow = src("scripts/cutout/cutout-flow.mjs");
  assert.match(flow, /executeGeneration\(\{/);
  assert.doesNotMatch(flow, /api\.openai\.com|fetch\([^)]*openai/);
  assert.match(flow, /transparent: true/);
  const t = src("scripts/cutout/toonout.mjs");
  assert.doesNotMatch(t, /huggingface|https?:\/\//, "ToonOut never goes to the internet");
  assert.match(t, /local_files_only: true/);
});
await test("source: tab Wycinanie right after Karta postaci, en + pl strings complete", () => {
  const app = src("scripts/config-app.mjs");
  assert.match(app, /id: "charref"[^\n]*\n[^\n]*\n\s*\{ id: "cutout"/);
  const en = JSON.parse(src("lang/en.json")), pl = JSON.parse(src("lang/pl.json"));
  const keys = Object.keys(en).filter((k) => k.startsWith("AIIMG.Cutout.") || k === "AIIMG.Tabs.Cutout" || k === "AIIMG.PortraitMenu.Cutout");
  assert.ok(keys.length > 40);
  for (const k of keys) assert.ok(pl[k], `pl missing ${k}`);
  assert.equal(pl["AIIMG.Tabs.Cutout"], "Wycinanie");
  const used = new Set([...src("templates/cutout.hbs").matchAll(/"(AIIMG\.Cutout\.[\w.]+)"/g)].map((m) => m[1]));
  for (const k of used) assert.ok(en[k] && pl[k], `missing ${k}`);
});

await test("segments: manifest check, bytes, tensors freed after their last use", () => {
  const man = {
    input: "img", output: "mask",
    weights: { file: "t.weights.bin", bytes: 1000, tensors: { w1: ["float16", [2, 2], 0, 8], w2: ["float32", [4], 64, 16] } },
    segments: [
      { file: "t.s00.onnx", bytes: 10, inputs: ["img"], weights: ["w1"], outputs: ["a", "b"] },
      { file: "t.s01.onnx", bytes: 20, inputs: ["a"], weights: [], outputs: ["c"] },
      { file: "t.s02.onnx", bytes: 30, inputs: ["img", "b", "c"], weights: ["w2"], outputs: ["mask"] }
    ],
    lastUse: { img: 2, a: 1, b: 2, c: 2, mask: 3 }
  };
  assert.equal(segmentProblem(man), "");
  assert.equal(segmentBytes(man), 1060);
  assert.deepEqual(freeAfter(man, 1), ["a"]);
  assert.deepEqual(freeAfter(man, 2).sort(), ["b", "c", "img"]);
  assert.deepEqual(freeAfter(man, 3), [], "the output is never freed");
  assert.match(segmentProblem({ ...man, segments: [man.segments[1]] }), /input a/);
  assert.match(segmentProblem({ ...man, segments: [{ ...man.segments[0], weights: ["nope"] }] }), /weight nope/);
  assert.match(segmentProblem({ ...man, segments: [{ ...man.segments[0], file: "../x.onnx" }] }), /bad file/);
  assert.notEqual(segmentProblem(null), "");
});
await test("progress: a percentage only with a known total (owner: 100% from the start)", () => {
  assert.deepEqual(progressParts({ loaded: 166 * 2 ** 20, total: 451 * 2 ** 20, unit: "bytes" }), { pct: 36, mb: 166, totalMb: 451 });
  assert.deepEqual(progressParts({ loaded: 5 * 2 ** 20, total: 0, unit: "bytes" }), { mb: 5 }, "unknown total: MB only, no %");
  assert.deepEqual(progressParts({ loaded: 12, total: 23, unit: "steps" }), { pct: 52, step: 12, steps: 23 });
  assert.equal(progressParts(null), null);
  const t = src("scripts/cutout/toonout.mjs");
  assert.doesNotMatch(t, /progress_callback/, "the library's progress (loaded == total without Content-Length) is not used");
  // 2026-12-01 (moinen-assets): the download total comes from assets.json, through the shared loader's onProgress
  assert.match(t, /A\(\)\.load\(TOONOUT_ASSET, \{\s*onProgress,/, "the download total comes from the manifest");
});
await test("errors: shown as plain text escaped once by the template; a lost GPU device needs a reload", () => {
  const app = src("scripts/cutout/cutout-app.mjs");
  assert.doesNotMatch(app, /safeMessage/, "safeMessage escapes HTML and {{error}} escapes again (&#x27; on screen)");
  assert.match(src("templates/cutout.hbs"), /\{\{error\}\}/);
  const t = src("scripts/cutout/toonout.mjs");
  assert.match(t, /deviceDead = true/);
  assert.match(t, /model\?\.dispose/);
});
await test("device loss (D26): ORT's own destroy after our release is not a loss; anything else is", () => {
  assert.equal(realLoss("destroyed", true), false, "planned: ORT destroys the device when its last session is released");
  assert.equal(realLoss("destroyed", false), true, "destroyed while our session still runs on it");
  assert.equal(realLoss("unknown", true), true, "OOM / driver reset after release");
  assert.equal(realLoss("unknown", false), true);
  assert.equal(realLoss(undefined, false), true);
  const t = src("scripts/cutout/toonout.mjs");
  assert.match(t, /released\.add\(s\.device\);\s*await s\.model\?\.dispose/, "the device is marked released before dispose (ORT destroys it inside)");
  assert.match(t, /realLoss\(info\?\.reason, released\.has\(dev\)\)/);
  assert.equal((t.match(/if \(deviceDead\) throw gpuLostError\(\)/g) ?? []).length, 2, "checked at the start and before each segment");
  assert.match(t, /if \(deviceDead \|\| await isLost\(session\.device\)\) \{ deviceDead = true; throw gpuLostError\(\); \}[\s\S]*?releaseSession\(done1\)/,
    "after each segment: a device already lost before our release is a real loss");
  const en = JSON.parse(src("lang/en.json")), pl = JSON.parse(src("lang/pl.json"));
  for (const k of ["gpuLost", "runtimeBroken", "reload", "noModel"]) assert.ok(en[`AIIMG.Cutout.Problem.${k}`] && pl[`AIIMG.Cutout.Problem.${k}`], k);
});

console.log(`\n${passed} passed${failed ? `, ${failed} FAILED` : ""}`);
if (failed) process.exit(1);
