// Browser depth engine (scripts/depth/engine.mjs) with a fake transformers.js: a reused pipeline gets the processing
// resolution of THIS run (bughunt: 770 stuck after a 518 run). Pure Node, no network, no model.
// Run from the module folder: node dev/test-depth-engine.mjs
import assert from "node:assert/strict";
import { register } from "node:module";

const FAKE = `
export const env = { backends: { onnx: { wasm: {} } } };
export class RawImage { constructor(d, w, h, c) { Object.assign(this, { d, w, h, c }); } }
export async function pipeline() {
  globalThis.__loads++;
  const ip = { size: { height: 518, width: 518 } };
  const fn = async (img) => { if (fn.gone) throw new Error("session disposed"); globalThis.__sizes.push({ ...ip.size }); await globalThis.__gate?.(); if (fn.gone) throw new Error("session disposed"); return { predicted_depth: { dims: [1, img.h, img.w], data: new Float32Array(img.w * img.h) } }; };
  fn.processor = { image_processor: ip }; fn.dispose = async () => { fn.gone = true; globalThis.__disposed = (globalThis.__disposed ?? 0) + 1; };
  return fn;
}`;
const hook = `
const FAKE = ${JSON.stringify(FAKE)};
export async function resolve(spec, ctx, next) {
  if (spec.includes("transformers.min.js")) return { url: "data:text/javascript," + encodeURIComponent(FAKE), shortCircuit: true };
  return next(spec, ctx);
}`;
register(`data:text/javascript,${encodeURIComponent(hook)}`, import.meta.url);
globalThis.window = { location: { href: "http://localhost:30000/" } };
globalThis.foundry = { utils: { getRoute: (p) => `/${p}` } };
globalThis.__sizes = []; globalThis.__loads = 0;
const E = await import("../scripts/depth/engine.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const img = { rgba: new Uint8ClampedArray(4 * 4 * 4), w: 4, h: 4 };
const step = (resolution) => ({ key: "k", repo: "fake/depth", device: "wasm", dtype: "fp32", label: "Fake", resolution });

await test("bugfix: 770 then 518 on the same (reused) pipeline runs at 518 again", async () => {
  await E.estimateDepth({ primary: step(770), fallbacks: [] }, img);
  const r = await E.estimateDepth({ primary: step(518), fallbacks: [] }, img);
  assert.equal(r.reused, true);
  assert.equal(globalThis.__loads, 1);
  assert.deepEqual(globalThis.__sizes, [{ height: 770, width: 770 }, { height: 518, width: 518 }]);
  await E.estimateDepth({ primary: step(770), fallbacks: [] }, img);
  assert.deepEqual(globalThis.__sizes.at(-1), { height: 770, width: 770 });
  await E.releaseAll();
});

await test("bughunt r3: releaseIdle frees nothing while another run is inferring; frees once idle", async () => {
  const loads0 = globalThis.__loads;
  await E.estimateDepth({ primary: step(518), fallbacks: [] }, img);   // loaded
  // a run whose inference is still going (the window closes meanwhile)
  let finish;
  const gate = new Promise((r) => { finish = r; });
  globalThis.__gate = () => gate;
  const running = E.estimateDepth({ primary: step(518), fallbacks: [] }, img);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(E.modelsInUse(), true);
  assert.equal(await E.releaseIdle(), false, "a model in use is not disposed");
  finish(); await running;
  globalThis.__gate = null;
  assert.equal(E.modelsInUse(), false);
  const again = await E.estimateDepth({ primary: step(518), fallbacks: [] }, img);
  assert.equal(again.reused, true, "still loaded: no second download");
  assert.equal(globalThis.__loads, loads0 + 1);
  assert.equal(await E.releaseIdle(), true);
  assert.equal((await E.estimateDepth({ primary: step(518), fallbacks: [] }, img)).reused, false, "freed when idle");
  await E.releaseAll();
});

await test("bughunt r4: two runs starting at once on a cold model share ONE load (no second, never-disposed session)", async () => {
  await E.releaseAll();
  const loads0 = globalThis.__loads;
  const [a, b] = await Promise.all([E.estimateDepth({ primary: step(518), fallbacks: [] }, img), E.estimateDepth({ primary: step(518), fallbacks: [] }, img)]);
  assert.equal(globalThis.__loads, loads0 + 1, "one load");
  assert.equal([a.reused, b.reused].filter(Boolean).length, 1, "the second run reuses the first one's load");
  await E.releaseAll();
});

await test("bughunt r4: the figure mask is not disposed while another run still infers with it; the last user drops it", async () => {
  await E.releaseAll();
  const mstep = { key: "m", repo: "fake/mask", device: "wasm", dtype: "fp32", label: "Mask" };
  globalThis.__disposed = 0;
  let finish;
  const gate = new Promise((r) => { finish = r; });
  let calls = 0;
  globalThis.__gate = () => (++calls === 2 ? gate : null);   // run B's inference waits
  const A = E.figureMask(mstep, img);
  const B = E.figureMask(mstep, img);
  const ra = await A;   // A finishes first (its result shape is not a mask in this fake: error, dropPipe)
  assert.equal(globalThis.__disposed, 0, "not disposed while B is inferring");
  finish();
  const rb = await B;
  globalThis.__gate = null;
  assert.doesNotMatch(String(rb.error ?? ""), /disposed/, "B never ran on a disposed session");
  assert.equal(globalThis.__disposed, 1, "the last user dropped it");
  assert.ok(ra);
  await E.releaseAll();
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
