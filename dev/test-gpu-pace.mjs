// node dev/test-gpu-pace.mjs — 2026-12-02 (owner: ToonOut chokes the PC / Foundry): the calm pacing of local GPU jobs
// (scripts/gpu-hold.mjs paceRestMs / gpuPacer) and that ToonOut takes a breath after every segment.
import assert from "node:assert/strict";
import fs from "node:fs";
import { paceRestMs, gpuPacer, GPU_DUTY, GPU_REST_MAX_MS, holdGpu, gpuHeld } from "../scripts/gpu-hold.mjs";

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n${e.stack ?? e}`); }
}
const src = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

await test("paceRestMs: the rest keeps the job at its duty share, capped; nothing for no work or full duty", () => {
  assert.ok(GPU_DUTY > 0 && GPU_DUTY < 1);
  assert.equal(paceRestMs(60, { duty: 0.6 }), 40, "60 ms of work at 60 % -> 40 ms rest");
  assert.equal(paceRestMs(100, { duty: 0.5 }), 100);
  assert.equal(paceRestMs(10_000, { duty: 0.5 }), GPU_REST_MAX_MS, "one slow piece never parks the job for long");
  assert.equal(paceRestMs(10_000, { duty: 0.5, maxMs: 1000 }), 1000);
  for (const bad of [0, -5, NaN, undefined]) assert.equal(paceRestMs(bad), 0);
  assert.equal(paceRestMs(50, { duty: 1 }), 0, "duty 1 = no pacing");
  assert.equal(paceRestMs(50, { duty: 0 }), 0, "a bad duty never stalls");
  const w = 37;
  assert.ok(Math.abs(w / (w + paceRestMs(w)) - GPU_DUTY) < 0.02, "the default keeps the GPU share near GPU_DUTY");
});

await test("gpuPacer: waits at least the rest after a piece, adds the rests up (no frames in node: the timer fallback)", async () => {
  const pace = gpuPacer({ duty: 0.5, maxMs: 80 });
  const t0 = performance.now();
  while (performance.now() - t0 < 40) { /* a 40 ms piece of work */ }
  const t1 = performance.now();
  await pace();
  const rested = performance.now() - t1;
  assert.ok(rested >= 38, `rested ${rested} ms`);
  assert.ok(pace.restedMs >= 38 && pace.restedMs < 200, `restedMs ${pace.restedMs}`);
  const r0 = pace.restedMs;
  await pace();   // (almost) no work since: only the frame wait
  assert.ok(pace.restedMs - r0 < 80);
});

await test("gpu hold still counts holds (unchanged)", () => {
  const a = holdGpu(), b = holdGpu();
  assert.equal(gpuHeld(), true); a(); a(); assert.equal(gpuHeld(), true); b(); assert.equal(gpuHeld(), false);
});

await test("ToonOut paces after every segment, after its session is released", () => {
  const t = src("scripts/cutout/toonout-run.mjs");
  assert.match(t, /import \{ gpuPacer \} from "\.\.\/gpu-hold\.mjs"/);
  assert.match(t, /await releaseSession\(done1\);[\s\S]{0,200}await pace\(\);\n    \}/, "the breath comes after the release, inside the segment loop");
});

await test("ToonOut runs in the model worker (ended when idle, model moved there), the page only without one", async () => {
  // 2026-12-03: the ToonOut worker became the module's one model worker (ml/model-worker.mjs + ml/model-host.mjs)
  const t = src("scripts/cutout/toonout.mjs"), w = src("scripts/ml/model-worker.mjs"), h = src("scripts/ml/model-host.mjs");
  assert.match(t, /modelHost\("toonout", \{ keepMs: TOONOUT_KEEP_MS \}\)/);
  assert.match(h, /workerClient\(new URL\(`\.\/model-worker\.mjs\?engine=\$\{engine\}`, import\.meta\.url\), \{[\s\S]*?idleMs: keepMs/);
  assert.match(t, /loadToonoutModel\(\{ onProgress, onStage, signal, noDownload, keepMs: 0, parse: false \}\)/, "no page copy of the model next to the worker's");
  assert.match(h, /op: "model"[^\n]*buffersOf\(files\)/, "the model's bytes are moved, not copied");
  assert.match(t, /else \{\n\s*r = await runToonoutChain\(T,/, "the page fallback runs the same chain");
  assert.match(w, /import \* as toonout from "\.\.\/cutout\/toonout-run\.mjs"/);
  assert.match(src("scripts/cutout/toonout-run.mjs"), /export async function work\(ctx, task, a, io\)[\s\S]*?runToonoutChain\(ctx\.T,/);
  assert.match(w, /op === "abort"/);
  // the engines and the worker never touch Foundry
  for (const f of ["cutout/toonout-run.mjs", "ml/model-worker.mjs", "ml/gpu-device.mjs", "depth/runtime.mjs", "depth/infer.mjs"]) assert.doesNotMatch(src(`scripts/${f}`), /\bfoundry\.|\bgame\.|\bui\./, f);
  const { freePlan, freeAfter } = await import("../scripts/cutout/cutout-core.mjs");
  const man = { output: "o", segments: [{}, {}, {}], lastUse: { a: 0, b: 2, c: 0, o: 2, d: 1 } };
  const plan = freePlan(man);
  for (let i = 0; i < 3; i++) assert.deepEqual((plan.get(i) ?? []).sort(), freeAfter(man, i).sort());
  assert.deepEqual(plan.get(0).sort(), ["a", "c"]); assert.deepEqual(plan.get(2), ["b"], "the output is never freed");
});

await test("frameBreather: waits for a frame only once the budget is used up (2026-12-03 slice loops); model-host send uses it", async () => {
  const G = await import("../scripts/gpu-hold.mjs");
  let frames = 0, t = 0;
  const realNow = performance.now;
  performance.now = () => t;
  try {
    const breathe = G.frameBreather(8, async () => { frames++; });
    await breathe(); assert.equal(frames, 0);
    t = 5; await breathe(); assert.equal(frames, 0);
    t = 9; await breathe(); assert.equal(frames, 1);
    t = 12; await breathe(); assert.equal(frames, 1, "budget counted from the frame");
    t = 30; await breathe(); assert.equal(frames, 2);
  } finally { performance.now = realNow; }
  assert.match(fs.readFileSync(new URL("../scripts/ml/model-host.mjs", import.meta.url), "utf8"), /await breathe\(\);[^\n]*\n\s*signal\?\.throwIfAborted\?\.\(\);\n\s*const part = a\.slice/);
});

console.log(`\n${passed} passed${failed ? `, ${failed} FAILED` : ""}`);
if (failed) process.exit(1);
