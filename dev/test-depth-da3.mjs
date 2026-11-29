// Depth Anything 3 Mono-Large in the browser: plan (no silent swap, own file names, square sizes), fp16 conversion,
// pre-processing into the square input, the way back to an image-sized disparity map (orientation / NaN sentinel),
// and the "no silent swap" question order in runDepth. Pure Node, synthetic arrays, no network.
// Run from the module folder: node dev/test-depth-da3.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DA3_SIZES, snapDa3Size, toHalf, fromHalf, da3Input, da3Output, toDisparity } from "../scripts/depth/da3.mjs";
import { planBrowserRun, fileUrl } from "../scripts/depth/plan.mjs";
import { normalizeDepth, modelByKey } from "../scripts/depth-settings.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const near = (a, b, eps, msg = "") => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} vs ${b}`);
const GPU = { ok: true, f16: true, maxStorageBuffers: 16 };

await test("plan: DA3 runs as itself (task da3, own file at the repo root, chosen square size), no swap", () => {
  for (const [dtype, mb] of [["q4f16", 352], ["fp16", 688]]) {
    const p = planBrowserRun(normalizeDepth({ model: "da3-mono-large-onnx", precision: dtype, resolution: 728 }), GPU);
    assert.equal(p.error, undefined);
    assert.equal(p.swap, undefined);
    assert.deepEqual([p.primary.key, p.primary.task, p.primary.device, p.primary.dtype, p.primary.sizeMB, p.primary.resolution, p.primary.output],
      ["da3-mono-large-onnx", "da3", "webgpu", dtype, mb, 728, "disparity"]);
    assert.equal(fileUrl(p.primary.repo, p.primary.dtype, p.primary.file),
      `https://huggingface.co/Jens-Duttke/Depth-Anything-3-MONO-ONNX/resolve/main/da-v3-mono-large_${dtype}_opset21_optimized.onnx`);
    assert.deepEqual(p.fallbacks.map((s) => `${s.key}/${s.device}/${s.task}`), ["da2-small/webgpu/depth-estimation", "da2-small/wasm/depth-estimation"]);
  }
  // V2 steps keep the onnx-community layout
  const v2 = planBrowserRun(normalizeDepth({ model: "da2-large" }), GPU);
  assert.deepEqual([v2.primary.task, v2.primary.file], ["depth-estimation", null]);
  assert.equal(fileUrl(v2.primary.repo, "fp16", v2.primary.file), "https://huggingface.co/onnx-community/depth-anything-v2-large/resolve/main/onnx/model_fp16.onnx");
});

await test("plan: a model that cannot run is never swapped silently", () => {
  // no WebGPU: DA3 -> V2 Small only with `swap` set (run asks first); without fallback a clear error
  const a = planBrowserRun(normalizeDepth({ model: "da3-mono-large-onnx" }), { ok: false });
  assert.deepEqual(a.swap, { from: "Depth Anything 3 Mono-Large (ONNX)", to: "Depth Anything V2 Small", reason: "noWebGPU" });
  assert.equal(a.primary.key, "da2-small");
  assert.equal(planBrowserRun(normalizeDepth({ model: "da3-mono-large-onnx", fallback: false }), { ok: false }).error, "largeNeedsWebGPU");
  // no shader-f16: DA3 has no fp32 file -> swap (asked) or error, never a silent fp32 / other model
  const b = planBrowserRun(normalizeDepth({ model: "da3-mono-large-onnx" }), { ok: true, f16: false });
  assert.deepEqual([b.primary.key, b.swap.reason], ["da2-small", "noShaderF16"]);
  assert.equal(planBrowserRun(normalizeDepth({ model: "da3-mono-large-onnx", fallback: false }), { ok: true, f16: false }).error, "needsShaderF16");
  // the old silent swap is gone from the source
  assert.ok(!/da3NotBuilt/.test(readFileSync(new URL("../scripts/depth/plan.mjs", import.meta.url), "utf8")));
});

await test("square sizes: only 252/364/518/728/1036 (others give NaN), nearest snap", () => {
  assert.deepEqual([...DA3_SIZES], [252, 364, 518, 728, 1036]);
  assert.deepEqual([100, 252, 300, 400, 518, 600, 700, 728, 900, 2000, "x"].map(snapDa3Size), [252, 252, 252, 364, 518, 518, 728, 728, 1036, 1036, 518]);
  assert.deepEqual(modelByKey("da3-mono-large-onnx").resolutions.map((r) => r.px), [...DA3_SIZES]);
  // normalizeDepth drops a size the model does not have (600 -> default 518)
  assert.equal(normalizeDepth({ model: "da3-mono-large-onnx", resolution: 600 }).resolution, 518);
});

await test("fp16 conversion round-trips and rounds to nearest", () => {
  for (const v of [0, 1, -1, 0.5, 2.5, 5, 65504, 1e-4, -3.140625, 6.1035e-5]) near(fromHalf(toHalf(v)), v, Math.abs(v) * 1e-3 + 1e-7, `v=${v}`);
  assert.equal(toHalf(1), 0x3c00); assert.equal(toHalf(-2), 0xc000); assert.equal(toHalf(1e9), 0x7c00);
  assert.ok(Number.isNaN(fromHalf(toHalf(NaN)))); assert.equal(fromHalf(0x7c00), Infinity);
  assert.equal(fromHalf(0x0001), 2 ** -24);
});

await test("input: ImageNet-normalised NCHW float16 at S×S, stretched from any aspect", () => {
  const w = 6, h = 3, rgba = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) rgba.set([255, 128, 0, 255], i * 4);
  const S = 4, x = da3Input(rgba, w, h, S);
  assert.equal(x.length, 3 * S * S);
  near(fromHalf(x[0]), (1 - 0.485) / 0.229, 0.01, "R");
  near(fromHalf(x[S * S]), (128 / 255 - 0.456) / 0.224, 0.01, "G");
  near(fromHalf(x[2 * S * S + 5]), (0 - 0.406) / 0.225, 0.01, "B");
  // a left-right gradient stays left-right after the stretch
  const g = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) g.set([xx * 50, 0, 0, 255], (y * w + xx) * 4);
  const gx = da3Input(g, w, h, S);
  assert.ok(fromHalf(gx[0]) < fromHalf(gx[S - 1]));
});

await test("output: disparity (near = high) back at the image size; NaN sentinel and wrong sizes throw", () => {
  // 4×4 fp16 output: bright square in the middle (near) on a dark background
  const S = 4, out = new Uint16Array(S * S);
  for (let i = 0; i < S * S; i++) { const x = i % S, y = (i / S) | 0; out[i] = toHalf(x > 0 && x < 3 && y > 0 && y < 3 ? 4 : 0.5); }
  const D = da3Output(out, [1, 1, S, S], 8, 12);
  assert.equal(D.length, 96);
  assert.ok(D[6 * 8 + 4] > D[0], "centre (near) brighter than the corner (far): orientation kept, no inversion for a disparity export");
  near(D[0], 0.5, 1e-3);
  // float32 / Float16Array-like data works too
  const D2 = da3Output(Float32Array.from(out, fromHalf), [1, 1, S, S], 4, 4);
  near(D2[5], 4, 1e-3);
  assert.throws(() => da3Output(new Uint16Array([toHalf(NaN)]), [1, 1, 1, 1], 4, 4), /NaN sentinel|wrong input size/);
  assert.throws(() => da3Output(new Uint16Array(16).fill(toHalf(NaN)), [1, 1, 4, 4], 4, 4), /NaN sentinel/);
  // a stray NaN pixel becomes the far value, not a hole
  const one = Uint16Array.from(out); one[5] = toHalf(NaN);
  assert.ok(Number.isFinite(da3Output(one, [1, 1, S, S], 4, 4).reduce((a, b) => a + b, 0)));
});

await test("inversion: a depth output (larger = farther) becomes disparity (larger = nearer); disparity is untouched", () => {
  const depth = Float32Array.from([1, 2, 10]);
  const d = toDisparity(depth, "depth");
  assert.ok(d[0] > d[1] && d[1] > d[2], "nearest has the largest disparity");
  assert.ok([...d].every(Number.isFinite));
  assert.equal(toDisparity(depth, "disparity"), depth);
  const S = 2, out = Uint16Array.from([1, 1, 10, 10], toHalf);   // top row near (small depth)
  const D = da3Output(out, [1, 1, S, S], 2, 2, { output: "depth" });
  assert.ok(D[0] > D[3]);
});

await test("runDepth: a swap is asked BEFORE any download; without the question it stops with modelSwapDeclined", async () => {
  globalThis.game = { user: { isGM: true } };
  const order = [];
  const engine = {
    probeWebGPU: async () => ({ ok: false }),
    isCached: async () => { order.push("isCached"); return false; },
    isLoaded: () => false,
    estimateDepth: async () => { order.push("estimate"); throw Object.assign(new Error("stop here"), { code: "stopHere" }); },
    figureMask: async () => ({ A: null })
  };
  const { runDepth } = await import("../scripts/depth/run.mjs");
  const base = { path: "worlds/x/a.png", depth: normalizeDepth({ model: "da3-mono-large-onnx" }), deps: { engine, loadImage: async () => ({ rgba: new Uint8ClampedArray(16), w: 2, h: 2 }), index: { keyOf: (p) => p } } };
  await assert.rejects(runDepth({ ...base, ui: {} }), (e) => e.code === "modelSwapDeclined");
  assert.deepEqual(order, [], "nothing checked or downloaded");
  await assert.rejects(runDepth({ ...base, ui: { confirmSwap: async (s) => { order.push(`swap:${s.reason}`); return false; } } }), (e) => e.code === "modelSwapDeclined");
  assert.deepEqual(order, ["swap:noWebGPU"]);
  order.length = 0;
  await assert.rejects(runDepth({ ...base, ui: { confirmSwap: async () => { order.push("swap"); return true; }, confirmDownload: async (items) => { order.push(`dl:${items.map((i) => i.key)}`); return true; } } }), (e) => e.code === "stopHere");
  assert.deepEqual(order, ["swap", "isCached", "dl:da2-small", "estimate"]);
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
