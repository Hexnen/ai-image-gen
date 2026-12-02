// Steppe (local upscaler, P21: run in this browser on WebGPU; the ComfyUI engine is gone) as an Upscale engine and the
// pipeline's first step: pure rules (scripts/upscale/steppe-core.mjs: hff, passes, model tile, padding, readiness, Swin
// shift mask, torch.randn port, pixel planes), the Steppe plan of upscale-core, the job state, the pipeline step.
// The WebGPU runner (steppe-web.mjs) needs a browser: dev/upscale/steppe-browser/ (bench) and the lane check.
// Run from the module folder: node dev/test-steppe.mjs
import assert from "node:assert/strict";
const S = await import("../scripts/upscale/steppe-core.mjs");
const U = await import("../scripts/upscale/upscale-core.mjs");
const P = await import("../scripts/pipeline/pipeline-core.mjs");
const C = await import("../scripts/pipeline/current-core.mjs");

let n = 0;
const t = async (name, fn) => { await fn(); n++; };

await t("hff, passes, model tile size", () => {
  assert.equal(S.normalizeHff(undefined), 0.9);
  assert.equal(S.normalizeHff("0.456"), 0.46);
  assert.equal(S.normalizeHff(5), 1);
  assert.equal(S.normalizeHff(-3), -1);
  assert.equal(S.normalizeHff("x", 0.5), 0.5);
  assert.equal(S.passesFor(2), 1); assert.equal(S.passesFor(1.4), 1);
  assert.equal(S.passesFor(3), 2); assert.equal(S.passesFor(4), 2);
  assert.equal(S.STEPPE_EDGE, 512);
  assert.equal(S.steppeTile(2), 256); assert.equal(S.steppeTile(3), 128); assert.equal(S.steppeTile(4), 128);
  // every model tile is a multiple of 64 px (VAE ×8, Steppe window 8 on the latent)
  for (const sc of [1.5, 2, 3, 4]) assert.equal(S.steppeTile(sc) % 64, 0);
});

await t("padding to the model tile and its crop; old ComfyUI jobs keep their 16 px grid", () => {
  assert.deepEqual(S.padSize(200, 256, 256), { w: 256, h: 256 });
  assert.deepEqual(S.padSize(1, 17, 128), { w: 128, h: 128 });
  // a 200x256 plan tile padded to 256x256 comes back 512x512 at ×2: the tile is the left 400 px
  assert.deepEqual(S.padCrop(200, 256, 512, 512, 256), { sx: 0, sy: 0, sw: 400, sh: 512 });
  // ×4 of a 100x128 tile padded to 128²
  assert.deepEqual(S.padCrop(100, 128, 512, 512, 128), { sx: 0, sy: 0, sw: 400, sh: 512 });
  assert.equal(S.jobPad({ R: 512, opts: { scale: 2 } }), 256);
  assert.equal(S.jobPad({ R: 512, opts: { scale: 4 } }), 128);
  assert.equal(S.jobPad({ R: 2048, opts: { scale: 2 } }), S.LEGACY_PAD, "a ComfyUI-era job is stitched with its own grid");
  assert.equal(S.browserJob({ R: 512 }), true); assert.equal(S.browserJob({ R: 2048 }), false);
});

await t("readiness verdict", () => {
  assert.deepEqual(S.steppeVerdict({ dead: true, gpu: true, model: true }), { ok: false, reason: "reload" });
  assert.equal(S.steppeVerdict({ gpu: false }).reason, "noWebGPU");
  assert.equal(S.steppeVerdict({ gpu: true, f16: false, model: true }).reason, "noF16");
  assert.equal(S.steppeVerdict({ gpu: true, model: false }).reason, "noModel");
  assert.deepEqual(S.steppeVerdict({ gpu: true, model: true }), { ok: true, reason: "" });
});

await t("Swin shift mask = flux_transformer.shifted_window_mask", () => {
  const m = S.shiftMask(16, 16);
  assert.equal(m.length, 4 * 64 * 64);
  // window 0 (top-left, rows/cols 0..7) is one region: attends everywhere
  assert.ok(m.subarray(0, 4096).every((v) => v === 1));
  // window 3 (rows/cols 8..15) holds 4 regions (8..11 and 12..15 on both axes)
  const w3 = m.subarray(3 * 4096, 4 * 4096);
  assert.equal(w3[0 * 64 + 63], 0);
  assert.equal(w3[0 * 64 + 3], 1, "columns 8..11 = the same region");
  assert.equal(w3[0 * 64 + 4], 0, "column 12 is the next region");
  for (let a = 0; a < 64; a++) { assert.equal(w3[a * 64 + a], 1); for (let b = 0; b < 64; b++) assert.equal(w3[a * 64 + b], w3[b * 64 + a]); }
  assert.throws(() => S.shiftMask(12, 16));
});

await t("torch.randn port (CPU generator, Box-Muller in blocks of 16)", () => {
  const a = S.torchRandn(1, 32), b = S.torchRandn(1, 32);
  assert.deepEqual(a, b, "same seed, same noise");
  // torch.randn(32, generator=torch.Generator().manual_seed(1))[:4] (torch 2.x CPU)
  const want = [-1.525596, -0.750232, -0.653981, -1.609485];
  want.forEach((v, i) => assert.ok(Math.abs(a[i] - v) < 1e-5, `${i}: ${a[i]} vs ${v}`));
  const big = S.torchRandn(7, 32 * 64 * 64);
  let m = 0, v = 0;
  for (const x of big) { m += x; v += x * x; }
  m /= big.length; v = v / big.length - m * m;
  assert.ok(Math.abs(m) < 0.02 && Math.abs(v - 1) < 0.03, `mean ${m} var ${v}`);
  assert.throws(() => S.torchRandn(1, 8));
  assert.equal(S.torchRandn(2, 37).length, 37, "a tail of fewer than 16 values");
});

await t("pixel planes, half floats, segment chains", () => {
  const rgba = new Uint8ClampedArray([255, 0, 51, 255, 0, 255, 102, 128]);
  const p = S.rgbaToPlanes(rgba, 2, 1);
  assert.deepEqual([...p].map((x) => Math.round(x * 100) / 100), [1, 0, 0, 1, 0.2, 0.4]);
  assert.deepEqual([...S.planesToRgba(p, 2, 1)], [255, 0, 51, 255, 0, 255, 102, 255], "back to bytes, opaque");
  assert.equal(S.halfToFloat(0x3c00), 1); assert.equal(S.halfToFloat(0xc000), -2); assert.ok(Number.isNaN(S.halfToFloat(0x7e00)));
  const man = { input: "image", output: "latent", segments: [
    { file: "e.s00.onnx", inputs: ["image"], outputs: ["h0"] },
    { file: "e.s01.onnx", inputs: ["h0"], outputs: ["h1"] },
    { file: "e.s02.onnx", inputs: ["h1", "h0"], outputs: ["latent"] }] };
  assert.equal(S.chainProblem(man), "");
  assert.deepEqual(S.freeAfter(man, 1), [], "h0 is still needed by s02");
  assert.deepEqual(S.freeAfter(man, 2), ["h1", "h0"]);
  assert.match(S.chainProblem({ ...man, output: "x" }), /output/);
  assert.match(S.chainProblem({ ...man, segments: [{ file: "../x.onnx", inputs: [], outputs: [] }] }), /bad segment/);
});

await t("upscale-core: Steppe plan (model tiles, overlap, passes)", () => {
  const p = U.planUpscale({ srcW: 941, srcH: 1672, R: U.requestEdge(S.STEPPE), opts: { scale: 2, maxEdge: 4096 }, engine: S.STEPPE });
  assert.equal(p.engine, S.STEPPE); assert.equal(p.passes, 1); assert.equal(p.T, 256); assert.equal(p.R, 512);
  assert.equal(p.O, 32);
  assert.ok(p.tiles.every((x) => x.w <= 256 && x.h <= 256), "no plan tile is larger than the model tile");
  assert.equal(p.out.width, 1882); assert.equal(p.out.height, 3344);
  const m = U.planUpscale({ srcW: 1080, srcH: 1920, R: 512, opts: { scale: 4, maxEdge: 8192 }, engine: S.STEPPE });
  assert.equal(m.passes, 2); assert.equal(m.T, 128); assert.equal(m.O, 16); assert.equal(m.out.width, 4320);
  // a picture smaller than one model tile: one tile of its own size (padded to 256 when sent)
  const small = U.planUpscale({ srcW: 200, srcH: 150, R: 512, opts: { scale: 2, maxEdge: 4096 }, engine: S.STEPPE });
  assert.equal(small.tiles.length, 1); assert.equal(small.tiles[0].w, 200); assert.equal(small.tiles[0].h, 150);
  // a paid model's plan is unchanged (square tile clamped to the short side)
  const o = U.planUpscale({ srcW: 941, srcH: 1672, R: 2048, opts: { scale: 2, maxEdge: 4096 } });
  assert.equal(o.engine, ""); assert.equal(o.T, 941);
  // ×3: two passes on 512 px tiles, the stitcher shrinks 4× to 3×
  const s3 = U.planUpscale({ srcW: 600, srcH: 600, R: 512, opts: { scale: 3, maxEdge: 4096 }, engine: S.STEPPE });
  assert.equal(s3.passes, 2); assert.equal(s3.T, 128); assert.equal(s3.out.width, 1800);
});

await t("upscale-core: settings and job state with Steppe", () => {
  const s = U.normalizeUpscaleSettings({ provider: "steppe", hff: "0.5" });
  assert.equal(s.provider, "steppe"); assert.equal(s.hff, 0.5);
  assert.equal(U.normalizeUpscaleSettings({ provider: "bogus" }).provider, "");
  assert.equal(U.normalizeUpscaleSettings({}).hff, 0.9);
  const plan = U.planUpscale({ srcW: 941, srcH: 1672, R: 512, opts: { scale: 2, maxEdge: 4096 }, engine: S.STEPPE });
  const cfg = { provider: "steppe", model: S.STEPPE_MODEL, quality: "", imageSize: "", hff: 0.9 };
  const st = U.newJobState({ jobId: "j1", src: "a.webp", plan, cfg, opts: { scale: 2, maxEdge: 4096 }, dir: "d" });
  assert.equal(st.hff, 0.9); assert.equal(U.engineOf(st), S.STEPPE); assert.equal(S.jobPad(st), 256); assert.equal(S.browserJob(st), true);
  // a job planned by the old ComfyUI engine (R 2048) is a different job: the window starts a new one
  const old = { ...st, R: 2048, T: 1024 };
  assert.equal(U.sameJob(old, { src: "a.webp", plan, cfg, opts: { scale: 2, maxEdge: 4096 }, field: "", prompt: "" }), false);
  assert.equal(U.sameJob(st, { src: "a.webp", plan, cfg, opts: { scale: 2, maxEdge: 4096 }, field: "", prompt: "" }), true);
  assert.equal(U.sameJob(st, { src: "a.webp", plan, cfg: { ...cfg, hff: 0.5 }, opts: { scale: 2, maxEdge: 4096 }, field: "", prompt: "" }), false, "another sharpness = a new job");
  assert.equal(U.engineOf({ provider: "openai" }), "");
  // a paid job state has no hff field
  assert.equal("hff" in U.newJobState({ jobId: "j2", src: "a", plan, cfg: { provider: "openai", model: "m" }, opts: {}, dir: "d" }), false);
});

await t("pipeline: upscale step first, free, skipped with the reason", () => {
  const ALL = { upscale: true, cutout: true, depth: true, background: true, token: true, bust: true };
  const by = (x) => Object.fromEntries(x.map((s) => [s.id, s]));
  let s = by(P.planSteps(ALL, { thActive: true, depthReady: true }));
  assert.equal(s.upscale.on, true); assert.equal(s.upscale.paid, false);
  assert.equal(P.planSteps(ALL, {})[0].id, "upscale");
  s = by(P.planSteps(ALL, { upscaleProblem: "noWebGPU", thActive: true }));
  assert.equal(s.upscale.on, false); assert.equal(s.upscale.reason, "steppeNoGpu");
  assert.equal(s.cutout.on, true, "the chain goes on");
  assert.equal(by(P.planSteps(ALL, { upscaleProblem: "noModel" })).upscale.reason, "steppeModel");
  assert.equal(by(P.planSteps(ALL, { upscaleProblem: "reload" })).upscale.reason, "steppeReload");
  assert.equal(by(P.planSteps(ALL, { upscaleProblem: "download" })).upscale.reason, "steppeDownload", "the pipeline never downloads (D14)");
  assert.equal(by(P.planSteps(ALL, { upscaleProblem: "bigEnough" })).upscale.reason, "bigEnough");
  assert.equal(by(P.planSteps(ALL, { isActor: false })).upscale.reason, "notActor");
  assert.equal(by(P.planSteps({ ...ALL, upscale: false }, {})).upscale.reason, "off");
  assert.equal(P.chainPrice(P.planSteps(ALL, {})).total, 0);
  // the bust still keys on the cutout (not on the first step any more)
  s = by(P.planSteps({ ...ALL, cutout: false }, { thActive: true }));
  assert.equal(s.bust.reason, "needsCutout"); assert.equal(s.upscale.on, true);
  // a re-run that reuses the figure / depth map does not upscale
  const cur = C.currentPlan(P.planSteps(ALL, { thActive: true }), { figure: { cutout: "c.webp" } }, {});
  assert.equal(by(cur).upscale.reason, "reuse");
  assert.equal(by(C.currentPlan(P.planSteps(ALL, {}), { figure: null }, { depth: true })).upscale.reason, "reuse");
  assert.equal(by(C.currentPlan(P.planSteps(ALL, {}), { figure: null }, {})).upscale.on, true);
});

console.log(`test-steppe: ${n} passed`);
