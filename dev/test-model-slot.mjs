// node dev/test-model-slot.mjs — 2026-12-03 (owner: "upewnij się można mieć na raz tylko jeden model odpalony. Żeby przy
// kilku operacjach na raz się nie wywalało"): the page's one model slot (scripts/gpu-hold.mjs modelQueue / modelSlot) with
// fake engines, the real model host over a fake Worker, and the wiring of every local engine (ToonOut, depth + mask + post,
// Steppe) through it:
//   - runs started together are serialised: at most one at a time, in FIFO order
//   - cancel while waiting (out of the line, AbortError) and while running (the engine stops, the slot frees)
//   - a failing run frees the slot; the next one starts
//   - a nested step passes {within: slot}: no deadlock; another engine inside it releases the first one
//   - the last engine's memory is released BEFORE the next engine loads: never two engines resident
//   - the cross-tab lock is taken inside the page slot; waiting reasons "model" / "tab"; the parallax hold only while running
import assert from "node:assert/strict";
import fs from "node:fs";
import { modelQueue, modelSlot, WAIT, gpuHeld, MODEL_SWAP_SETTLE_MS } from "../scripts/gpu-hold.mjs";
import { modelHost } from "../scripts/ml/model-host.mjs";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n`, e); }
}
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const src = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const aborted = () => Object.assign(new Error("Cancelled."), { name: "AbortError" });

/**
 * Fake engines over one queue: each run loads its engine's model (resident set), works `ms`, checks its signal every ms;
 * the queue's releaser of an engine empties its resident model. Records the peak number of runs and of resident models.
 */
function rig({ crossTab = null } = {}) {
  let holds = 0;
  const q = modelQueue({ crossTab, hold: () => { holds++; return () => { holds--; }; } });
  const st = { running: 0, peakRunning: 0, resident: new Set(), peakResident: 0, order: [], events: [] };
  for (const e of ["toonout", "depth", "steppe"]) q.engine(e, () => { st.events.push(`release ${e}`); st.resident.delete(e); });
  const job = (engine, name, { ms = 5, fail = false, signal = null, onWait = null, hold } = {}) => q.run(engine, async (slot) => {
    st.running++; st.peakRunning = Math.max(st.peakRunning, st.running);
    st.order.push(name);
    st.events.push(`load ${engine}`);
    st.resident.add(engine); st.peakResident = Math.max(st.peakResident, st.resident.size);
    try {
      for (let i = 0; i < ms; i++) { if (signal?.aborted) throw aborted(); await tick(1); }
      if (fail) throw new Error(`${name} failed`);
      return { name, slot };
    } finally { st.running--; }
  }, { signal, onWait, hold });
  return { q, st, job, holds: () => holds };
}

await test("concurrent starts are serialised: at most one run at a time, FIFO order, across engines", async () => {
  const { st, job } = rig();
  const names = ["toonout#1", "depth#1", "steppe#1", "depth#2", "depth#3", "toonout#2"];
  const out = await Promise.all(names.map((n) => job(n.split("#")[0], n, { ms: 4 })));
  assert.equal(st.peakRunning, 1, "max concurrency 1");
  assert.deepEqual(st.order, names, "FIFO");
  assert.deepEqual(out.map((o) => o.name), names);
});

await test("the previous engine is released before the next one loads: never two engines resident", async () => {
  const { q, st, job } = rig();
  await Promise.all([job("toonout", "a"), job("depth", "b"), job("depth", "c"), job("steppe", "d"), job("toonout", "e")]);
  assert.equal(st.peakResident, 1, "one engine resident at any time");
  assert.deepEqual(st.events, [
    "load toonout", "release toonout", "load depth", "load depth", "release depth", "load steppe", "release steppe", "load toonout"
  ], "same engine twice in a row: kept; another engine: the last one's releasers ran first");
  assert.equal(q.resident(), "toonout");
  const tr = q.trace();
  assert.ok(tr.some((x) => x.ev === "released" && x.engine === "steppe"));
  await q.releaseResident();
  assert.equal(q.resident(), null);
  assert.equal(st.resident.size, 0, "releaseResident frees the last engine too");
});

await test("engine swap waits settleMs after the release before the next engine loads (an ended worker's memory goes back); same engine: no wait", async () => {
  const q = modelQueue({ hold: () => () => {}, settleMs: 40 });
  let releasedAt = 0;
  q.engine("toonout", () => { releasedAt = Date.now(); });
  await q.run("toonout", async () => {});
  let t = Date.now();
  await q.run("toonout", async () => {});
  assert.ok(Date.now() - t < 30, "same engine: no settle wait");
  await q.run("depth", async () => { assert.ok(Date.now() - releasedAt >= 38, `loaded ${Date.now() - releasedAt} ms after the release`); });
  assert.equal(MODEL_SWAP_SETTLE_MS > 0, true, "the page's queue waits too");
});

await test("cancel while waiting: out of the line with AbortError, the others keep their order", async () => {
  const { st, job } = rig();
  const ac = new AbortController();
  const waits = [];
  const a = job("toonout", "a", { ms: 10 });
  const b = job("depth", "b", { signal: ac.signal, onWait: (k) => waits.push(k) });
  const c = job("steppe", "c");
  await tick(2);
  ac.abort();
  await assert.rejects(b, (e) => e.name === "AbortError");
  await Promise.all([a, c]);
  assert.deepEqual(st.order, ["a", "c"], "b never ran");
  assert.deepEqual(waits, [WAIT.model], "b was told once that another model holds the slot");
  assert.ok(!st.events.includes("load depth"), "b's model never loaded");
  // a signal aborted before the call never queues
  const pre = new AbortController(); pre.abort();
  await assert.rejects(job("depth", "x", { signal: pre.signal }), (e) => e.name === "AbortError");
});

await test("cancel while running: the engine stops at its next check and the slot frees for the next run", async () => {
  const { q, st, job } = rig();
  const ac = new AbortController();
  const a = job("toonout", "a", { ms: 500, signal: ac.signal });
  const b = job("depth", "b", { ms: 2 });
  await tick(5);
  assert.equal(q.running(), "toonout");
  ac.abort();
  await assert.rejects(a, (e) => e.name === "AbortError");
  await b;
  assert.deepEqual(st.order, ["a", "b"]);
  assert.equal(q.busy(), false);
});

await test("an error frees the slot: the next run starts, the queue keeps working", async () => {
  const { q, st, job } = rig();
  const a = job("depth", "a", { fail: true });
  const b = job("toonout", "b");
  const c = job("depth", "c", { fail: true });
  const d = job("steppe", "d");
  await assert.rejects(a, /a failed/);
  await assert.rejects(c, /c failed/);
  await Promise.all([b, d]);
  assert.deepEqual(st.order, ["a", "b", "c", "d"]);
  assert.equal(st.peakRunning, 1);
  assert.equal(q.busy(), false);
  assert.equal(q.waiting(), 0);
});

await test("nested steps: {within: slot} runs inside the running slot (no deadlock); another engine inside releases the first", async () => {
  const { q, st, job } = rig();
  const later = job("steppe", "later");   // queued behind nothing yet; finishes first
  await later;
  const outer = q.run("toonout", async (slot) => {
    st.resident.add("toonout");
    const inner = await Promise.race([
      q.run("depth", async () => { st.resident.add("depth"); st.peakResident = Math.max(st.peakResident, st.resident.size); return "inner done"; }, { within: slot }),
      tick(500).then(() => "deadlock")
    ]);
    return inner;
  });
  const queued = job("toonout", "queued");   // waits for the outer slot, not for the inner step
  assert.equal(await outer, "inner done");
  await queued;
  assert.equal(st.peakResident, 1, "toonout was released before the nested depth step loaded");
  assert.ok(st.events.indexOf("release toonout") >= 0);
  // a released slot is not reused: a call `within` it after the end takes its own turn
  let kept;
  await q.run("depth", async (slot) => { kept = slot; });
  assert.equal(kept.live, false);
  assert.equal(await q.run("depth", async () => "own turn", { within: kept }), "own turn");
});

await test("acquire / release: a slot held across calls (Steppe open .. close); release is idempotent", async () => {
  const { q, st, job } = rig();
  const slot = await q.acquire("steppe");
  let other = false;
  const b = job("depth", "b").then(() => { other = true; });
  await tick(10);
  assert.equal(other, false, "the held slot keeps the next run waiting");
  slot.release(); slot.release();
  await b;
  assert.equal(other, true);
  assert.equal(q.busy(), false);
  assert.equal(st.peakRunning, 1);
});

await test("cross-tab lock: taken inside the page slot; its wait says 'tab'; aborting that wait frees the page slot", async () => {
  // a fake Web Lock held by "another tab" until freeTab()
  let tabHeld = true, freeTab, tabWaiters = [];
  const crossTab = (fn, { signal, onWait }) => new Promise((resolve, reject) => {
    const go = () => Promise.resolve(fn()).then(resolve, reject);
    if (!tabHeld) return go();
    onWait?.();
    tabWaiters.push(go);
    signal?.addEventListener("abort", () => { tabWaiters = tabWaiters.filter((g) => g !== go); reject(aborted()); }, { once: true });
  });
  freeTab = () => { tabHeld = false; for (const g of tabWaiters.splice(0)) g(); };
  const { q, st, job } = rig({ crossTab });
  const ac = new AbortController();
  const waits = [];
  const a = job("depth", "a", { signal: ac.signal, onWait: (k) => waits.push(k) });
  await tick(5);
  assert.deepEqual(waits, [WAIT.tab]);
  assert.equal(st.order.length, 0, "nothing runs while another tab holds the GPU");
  ac.abort();
  await assert.rejects(a, (e) => e.name === "AbortError");
  assert.equal(q.busy(), false, "the page slot is free again");
  const b = job("toonout", "b");
  await tick(5);
  freeTab();
  await b;
  assert.deepEqual(st.order, ["b"]);
});

await test("parallax hold: held while a run runs, not while waiting; hold:false for CPU jobs", async () => {
  const { holds, job } = rig();
  const seen = [];
  const a = job("depth", "a", { ms: 5 });
  await tick(1); seen.push(holds());
  await a; seen.push(holds());
  const p = job("depth", "post", { ms: 3, hold: false });
  await tick(1); seen.push(holds());
  await p;
  assert.deepEqual(seen, [1, 0, 0]);
});

await test("the page's modelSlot(): one queue; real holdGpu (the parallax hook) while running", async () => {
  assert.equal(modelSlot(), modelSlot());
  const s = await modelSlot().acquire("test-engine", { hold: true });
  assert.equal(gpuHeld(), true);
  s.release();
  assert.equal(gpuHeld(), false);
});

// ---- the real model host (fake Worker) under the slot: two engines' workers are never alive together ----
const made = [];
class FakeWorker {
  constructor(url) { this.url = String(url); this.models = []; this.lib = false; this.terminated = false; made.push(this); }
  postMessage(msg) {
    const reply = (d, ms = 0) => setTimeout(() => { if (!this.terminated) this.onmessage?.({ data: { id: msg.id, ...d } }); }, ms);
    if (msg.op === "has") return reply({ ok: true, r: { lib: this.lib, models: [...this.models] } });
    if (msg.op === "lib") { this.lib = true; return reply({ ok: true, r: true }); }
    if (msg.op === "model") { this.models = [msg.key]; return reply({ ok: true, r: true }); }
    if (msg.op === "abort") return reply({ ok: true, r: true });
    if (msg.op === "run") return reply({ ok: true, r: { task: msg.task } }, 3);
  }
  terminate() { this.terminated = true; }
}
globalThis.Worker = FakeWorker;

await test("model hosts under the page slot: started together, the workers of two engines are never alive at once", async () => {
  made.length = 0;
  const runtime = async () => new Map([["transformers.min.js", new Uint8Array(1)]]);
  const hosts = { toonout: modelHost("toonout", { keepMs: 200, runtime }), depth: modelHost("depth", { keepMs: 200, runtime }) };
  let peak = 0;
  const alive = () => made.filter((w) => !w.terminated).length;
  const run = (engine, task) => modelSlot().run(engine, async () => {
    const h = hosts[engine];
    await h.feed({ key: `${engine}-model`, load: async () => ({ files: new Map([["m.onnx", new Uint8Array(4)]]) }) });
    peak = Math.max(peak, alive());
    const r = await h.run(task, {});
    peak = Math.max(peak, alive());
    return r;
  });
  const out = await Promise.all([run("toonout", "mask"), run("depth", "depth"), run("depth", "mask"), run("toonout", "mask"), run("depth", "post")]);
  assert.deepEqual(out.map((o) => o.task), ["mask", "depth", "mask", "mask", "post"]);
  assert.equal(peak, 1, "one model worker alive at any time");
  assert.equal(made.length, 4, "toonout, depth (kept for its 2nd run), toonout, depth");
  for (const h of Object.values(hosts)) h.stop();
});

// ---- every local model engine goes through the slot (wiring) ----
await test("wiring: ToonOut, depth (step, mask, post) and Steppe take the page's model slot; no engine keeps its own queue", () => {
  const toon = src("scripts/cutout/toonout.mjs"), eng = src("scripts/depth/engine.mjs"), stp = src("scripts/upscale/steppe-web.mjs");
  const host = src("scripts/ml/model-host.mjs"), up = src("scripts/upscale/upscale-flow.mjs"), run = src("scripts/depth/run.mjs");
  assert.match(toon, /modelSlot\(\)\.run\("toonout"/);
  assert.match(toon, /modelSlot\(\)\.engine\("toonout"/);
  assert.match(eng, /modelSlot\(\)\.run\("depth"/);
  assert.match(eng, /modelSlot\(\)\.engine\("depth"/);
  for (const f of ["depthStepAnywhere", "figureMaskRun", "postDepth"]) assert.match(eng.slice(eng.indexOf(f)), /inSlot\(/, `${f} runs in the slot`);
  assert.match(stp, /modelSlot\(\)\.acquire\("steppe"/);
  assert.match(stp, /finally \{ slot\.release\(\); \}/, "close() frees the slot after the sessions");
  assert.match(stp, /modelSlot\(\)\.engine\("steppe"/);
  assert.match(host, /modelSlot\(\)\.engine\(engine, \(\) => client\.release\(\)\)/);
  assert.doesNotMatch(host, /hosts/, "no second registry of engines");
  for (const [n, t] of [["toonout", toon], ["steppe", stp]]) assert.doesNotMatch(t, /let busy\b/, `${n}: no own one-run-at-a-time queue`);
  assert.doesNotMatch(up, /withGpu\(/, "upscale: the slot (inside openSteppe) takes the cross-tab lock");
  assert.match(run, /status\("waitModel"\)/);
  for (const l of ["en", "pl"]) {
    const j = JSON.parse(src(`lang/${l}.json`));
    for (const k of ["Cutout.Stage.waitModel", "Steppe.Stage.waitModel", "DepthRun.S.waitModel", "Pipe.DepthStage.waitModel"]) assert.ok(j[`AIIMG.${k}`], `${l} ${k}`);
  }
});

console.log(`\n${passed} passed${failed ? `, ${failed} FAILED` : ""}`);
if (failed) process.exitCode = 1;
