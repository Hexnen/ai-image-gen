// node dev/test-gpu-queue.mjs — 2026-12-03 (owner: "opcja 1, i to samo dla wszystkich modeli"): the paced WebGPU queue of
// ONNX Runtime's device (scripts/ml/gpu-queue.mjs). A mock GPU executes queue operations in the order they REACH it and
// keeps a log, so the tests check: at most one command buffer queued, the order of every operation exactly as ORT called
// them, writeBuffer bytes taken at call time (ORT reuses its heap), mapAsync / destroy behind the held work, and that
// every engine paces its device.
import assert from "node:assert/strict";
import fs from "node:fs";

// a GPUBuffer class for the realm (the module patches its prototype once)
class Buf { constructor(n, dev) { this.n = n; this.dev = dev; } async mapAsync() { this.dev.log.push(`map ${this.n}`); } destroy() { this.dev.log.push(`destroy ${this.n}`); } }
globalThis.GPUBuffer = Buf;
const { queuePump, writeBytes, paceDevice, pacedIdle } = await import("../scripts/ml/gpu-queue.mjs");

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n${e.stack ?? e}`); }
}
const src = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A GPU whose queue runs work asynchronously: a submit is "in flight" until the test's clock finishes it. */
function mockDevice() {
  const log = [], inflight = [];
  const dev = { log, inflight, maxInflight: 0, mem: new Map() };
  dev.queue = {
    submit(cbs) { for (const c of cbs) { inflight.push(c); log.push(`submit ${c}`); } dev.maxInflight = Math.max(dev.maxInflight, inflight.length); },
    writeBuffer(b, off, data) { const u = writeBytes(data); dev.mem.set(`${b.n}@${off}`, [...u]); log.push(`write ${b.n} ${[...u].join(",")}`); },
    onSubmittedWorkDone() { return new Promise((r) => setTimeout(() => { inflight.splice(0); r(); }, 2)); }
  };
  dev.destroy = () => log.push("device destroy");
  dev.lost = new Promise(() => {});
  return dev;
}

await test("writeBytes: the bytes a writeBuffer call means, copied (ArrayBuffer offsets in bytes, views in elements)", () => {
  const f = new Float32Array([1, 2, 3, 4]);
  const a = writeBytes(f, 1, 2);
  assert.deepEqual(a, new Uint8Array(f.buffer, 4, 8));
  f[1] = 99;
  assert.notDeepEqual(a, new Uint8Array(f.buffer, 4, 8), "a copy, not a view");
  const ab = new Uint8Array([9, 8, 7, 6, 5]).buffer;
  assert.deepEqual(writeBytes(ab, 2), new Uint8Array([7, 6, 5]));
  assert.deepEqual(writeBytes(new Uint8Array([1, 2, 3]).subarray(1)), new Uint8Array([2, 3]), "a view at an offset");
  assert.deepEqual(writeBytes(new DataView(new Uint8Array([4, 5, 6]).buffer), 1, 1), new Uint8Array([5]));
});

await test("queuePump: one submit in flight, every op in call order, idle() after the last one (pure)", async () => {
  const order = [];
  let inflight = 0, max = 0;
  const p = queuePump({
    submitNow: (c) => { inflight++; max = Math.max(max, inflight); order.push(`s${c}`); },
    doneNow: () => new Promise((r) => setTimeout(() => { inflight = 0; r(); }, 1))
  });
  p.hold(() => order.push("w0"));            // nothing held: runs now
  assert.deepEqual(order, ["w0"]);
  p.submit(1); p.hold(() => order.push("w1")); p.submit(2); p.submit(3); p.hold(() => order.push("w2"));
  assert.ok(p.busy());
  await p.idle();
  assert.deepEqual(order, ["w0", "s1", "w1", "s2", "s3", "w2"]);
  assert.equal(max, 1, "never two command buffers queued");
  assert.equal(p.stats.submits, 3);
  assert.equal(p.busy(), false);
  await p.idle();   // idle again: resolves at once
});

await test("queuePump: `inflight` command buffers at most; ops that arrive while the last ones finish still run (no stall)", async () => {
  for (const inflight of [1, 2, 3]) {
    const order = [];
    let live = 0, max = 0;
    const p = queuePump({ inflight,
      submitNow: (c) => { live++; max = Math.max(max, live); order.push(`s${c}`); },
      doneNow: () => new Promise((r) => setTimeout(() => { live = Math.max(0, live - 1); r(); }, 3)) });
    p.submit(1); p.submit(2); p.submit(3);
    await new Promise((r) => setTimeout(r, 1));   // the pump waits for the GPU now
    p.hold(() => order.push("late"));             // a call that lands during that wait
    p.submit(4);
    await Promise.race([p.idle(), new Promise((_, j) => setTimeout(() => j(new Error(`stalled with inflight ${inflight}`)), 500))]);
    assert.deepEqual(order, ["s1", "s2", "s3", "late", "s4"], `inflight ${inflight}`);
    assert.ok(max <= inflight, `at most ${inflight} on the GPU (saw ${max})`);
    assert.equal(p.busy(), false);
  }
});

await test("paceDevice: ORT's calls in order, at most one command buffer queued, heap views copied at call time", async () => {
  const dev = mockDevice();
  const pump = paceDevice(dev, { inflight: 1 });
  assert.ok(pump);
  assert.equal(paceDevice(dev), pump, "idempotent per device");
  const heap = new Uint8Array([1, 2, 3, 4]);   // ORT's WASM heap: reused right after the call
  const b = new Buf("A", dev);
  dev.queue.writeBuffer(b, 0, heap.subarray(0, 4));   // nothing held: straight through
  dev.queue.submit(["c1"]);
  dev.queue.submit(["c2"]);
  heap.set([5, 6, 7, 8]);
  dev.queue.writeBuffer(b, 0, heap.subarray(0, 4));   // held behind c2: must carry 5,6,7,8 even if the heap changes again
  heap.set([0, 0, 0, 0]);
  dev.queue.submit(["c3"]);
  const mapped = b.mapAsync(1);                       // waits behind c3
  b.destroy();                                        // held too
  dev.destroy();                                      // the device goes last
  assert.equal(dev.maxInflight, 1);
  await mapped;
  await pacedIdle();
  assert.equal(dev.log.length, 8, dev.log.join(" | "));
  // exact order: everything before the map in call order, the map once the held work is done
  const i = (s) => dev.log.indexOf(s);
  assert.ok(i("write A 1,2,3,4") < i("submit c1") && i("submit c1") < i("submit c2") && i("submit c2") < i("write A 5,6,7,8") && i("write A 5,6,7,8") < i("submit c3"));
  assert.ok(i("submit c3") < i("map A"), "mapAsync reaches the GPU only after the held submit");
  assert.ok(i("submit c3") < i("destroy A") && i("destroy A") < i("device destroy"), "destroys keep their place behind the held work");
  assert.equal(dev.maxInflight, 1, "never two command buffers queued");
});

await test("paceDevice: onSubmittedWorkDone waits for the held submits; nothing held = unchanged behaviour", async () => {
  const dev = mockDevice();
  paceDevice(dev);
  dev.queue.submit(["x1"]); dev.queue.submit(["x2"]);
  await dev.queue.onSubmittedWorkDone();
  assert.deepEqual(dev.log, ["submit x1", "submit x2"]);
  assert.equal(dev.inflight.length, 0);
  const b = new Buf("B", dev);
  await b.mapAsync(1);
  b.destroy();
  assert.deepEqual(dev.log.slice(2), ["map B", "destroy B"], "idle: straight through");
  assert.equal(paceDevice(null), null);
  assert.equal(paceDevice({ queue: { submit() {}, writeBuffer() {} } }), null, "no onSubmittedWorkDone: left alone");
  await tick();
});

await test("source: every local engine paces ORT's device through the one shared queue (no copies)", () => {
  const toon = src("scripts/cutout/toonout-run.mjs"), inf = src("scripts/depth/infer.mjs"), stp = src("scripts/upscale/steppe-run.mjs");
  for (const [n, t] of [["toonout", toon], ["depth", inf], ["steppe", stp]]) {
    assert.match(t, /import \{ paceDevice \} from "\.\.\/ml\/gpu-queue\.mjs"/, `${n} imports the shared pacer`);
    assert.match(t, /paceDevice\(/, `${n} paces its device`);
    assert.doesNotMatch(t, /onSubmittedWorkDone/, `${n}: no own pacing copy`);
  }
  assert.match(toon, /const device = await gpu\.watch\(T\);\n\s*paceDevice\(device\);/, "every ToonOut segment's (new) device");
  assert.match(inf, /await paceOrt\(T\);\n\s*const t0 = performance\.now\(\);\n\s*const out = await pipe\(/, "depth: before the pipeline runs");
  const code = src("scripts/ml/gpu-queue.mjs").split("\n").filter((l) => !/^\s*(\/\/|\*|\/\*\*)/.test(l)).join("\n");
  assert.doesNotMatch(code, /\bfoundry\.|\bgame\.|\bui\.|document\./, "no Foundry, no DOM (runs in the model worker)");
});

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
