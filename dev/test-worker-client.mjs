// node dev/test-worker-client.mjs — cleanup AIG-11: the shared Worker client (scripts/img/worker-client.mjs) with a fake Worker:
// ids, envelopes, progress, crash (sticky / not), guard, idle end, release-when-idle, warm state.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { workerClient } from "../scripts/img/worker-client.mjs";

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); }
  catch (e) { process.exitCode = 1; console.error(`FAIL - ${name}\n`, e); }
}
const tick = () => new Promise((r) => setTimeout(r, 0));

const made = [];
class FakeWorker {
  constructor(url, opts) { this.url = String(url); this.opts = opts; this.posted = []; this.terminated = false; made.push(this); if (FakeWorker.fail) throw new Error("ctor"); }
  postMessage(msg, transfer) { this.posted.push({ msg, transfer }); }
  terminate() { this.terminated = true; }
  reply(data) { this.onmessage?.({ data }); }
  crash(message = "boom") { const ev = { message, prevented: false, preventDefault() { this.prevented = true; } }; this.onerror?.(ev); return ev; }
}
globalThis.Worker = FakeWorker;
const URL0 = new URL("./x-worker.mjs", import.meta.url);

await test("call posts {id, ...msg} with the transfer list; the default envelope resolves r / rejects error", async () => {
  made.length = 0;
  const c = workerClient(URL0, { name: "n1" });
  assert.equal(c.state(), "none");
  const p1 = c.call({ a: 1 }, [new ArrayBuffer(4)]);
  const w = made[0];
  assert.deepEqual(w.opts, { type: "module", name: "n1" });
  assert.equal(c.state(), "starting");
  assert.deepEqual(Object.keys(w.posted[0].msg), ["id", "a"]);
  assert.equal(w.posted[0].transfer.length, 1);
  const p2 = c.call({ b: 2 });
  assert.equal(w.posted[1].transfer, undefined, "no transfer list: postMessage(msg)");
  assert.equal(c.pending(), 2);
  w.reply({ id: 99, ok: true, r: "stray" });   // an unknown id: ignored, but the worker counts as ready
  assert.equal(c.state(), "ready");
  w.reply({ id: w.posted[1].msg.id, ok: false, error: "bad" });
  w.reply({ id: w.posted[0].msg.id, ok: true, r: 42 });
  assert.equal(await p1, 42);
  await assert.rejects(p2, /bad/);
  assert.equal(c.pending(), 0);
  assert.equal(made.length, 1, "one worker for both calls");
  const c2 = workerClient(URL0);
  c2.worker();
  assert.deepEqual(made[1].opts, { type: "module" }, "no name option when none given");
});

await test("custom answer: progress keeps the job, a custom error shape; not sticky: a crash rejects all, next call starts a new worker", async () => {
  made.length = 0;
  const c = workerClient(URL0, {
    guard: false, sticky: false,
    answer: (d) => (d.progress ? { progress: d.progress } : d.ok ? { ok: true, value: d.r } : { ok: false, error: Object.assign(new Error(d.error), { tile: d.tile }) }),
    onCrash: (ev) => new Error(ev?.message || "failed")
  });
  const seen = [];
  const p = c.call({ op: "run" }, null, { onProgress: (x) => seen.push(x) });
  const w = made[0], id = w.posted[0].msg.id;
  w.reply({ id, progress: 0.5 });
  assert.deepEqual(seen, [0.5]);
  assert.equal(c.pending(), 1);
  w.reply({ id, ok: false, error: "tile failed", tile: 3 });
  const e = await p.catch((x) => x);
  assert.equal(e.message, "tile failed"); assert.equal(e.tile, 3);
  const q1 = c.call({ op: "a" }), q2 = c.call({ op: "b" });
  w.crash("dead");
  await assert.rejects(q1, /dead/); await assert.rejects(q2, /dead/);
  assert.equal(w.terminated, true);
  assert.equal(c.state(), "none");
  c.call({ op: "again" });
  assert.equal(made.length, 2, "a fresh worker");
});

await test("sticky crash breaks the client (worker() null after); guard: constructor error -> broken + onCreateError; no Worker -> null, state none", async () => {
  made.length = 0;
  const c = workerClient(URL0, { sticky: true, onCrash: (ev) => { ev.preventDefault(); return Object.assign(new Error("worker failed"), { workerFailed: true }); } });
  const p = c.call({});
  const ev = made[0].crash();
  const e = await p.catch((x) => x);
  assert.equal(e.workerFailed, true); assert.equal(ev.prevented, true);
  assert.equal(c.state(), "broken"); assert.equal(c.worker(), null); assert.equal(c.alive(), false);
  await assert.rejects(c.call({}), (x) => x.noWorker === true);
  FakeWorker.fail = true;
  let told = null;
  const g = workerClient(URL0, { onCreateError: (x) => { told = x; } });
  assert.equal(g.worker(), null); assert.equal(g.state(), "broken"); assert.equal(told?.message, "ctor");
  const ng = workerClient(URL0, { guard: false });
  await assert.rejects(ng.call({}), /ctor/, "unguarded: the constructor's error fails the call");
  FakeWorker.fail = false;
  const saved = globalThis.Worker; delete globalThis.Worker;
  const none = workerClient(URL0);
  assert.equal(none.worker(), null); assert.equal(none.state(), "none");
  globalThis.Worker = saved;
});

await test("idle end after the last answer; a call clears the timer; release waits for pending jobs and a call cancels it", async () => {
  made.length = 0;
  const c = workerClient(URL0, { idleMs: 20 });
  const p = c.call({});
  const w = made[0];
  w.reply({ id: w.posted[0].msg.id, ok: true, r: 1 });
  await p;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(w.terminated, true); assert.equal(c.state(), "none"); assert.equal(c.alive(), false);
  // release
  const r = workerClient(URL0);
  const a = r.call({ n: 1 }), w2 = made[1];
  r.release();
  assert.equal(w2.terminated, false, "pending: release waits");
  w2.reply({ id: w2.posted[0].msg.id, ok: true, r: 1 }); await a;
  assert.equal(w2.terminated, true, "ended once the last job answered");
  const b = r.call({ n: 2 }), w3 = made[2];
  r.release();
  const b2 = r.call({ n: 3 });   // in use again: the release wish is dropped
  w3.reply({ id: w3.posted[0].msg.id, ok: true, r: 2 }); w3.reply({ id: w3.posted[1].msg.id, ok: true, r: 3 });
  await b; await b2; await tick();
  assert.equal(w3.terminated, false);
  r.release();
  assert.equal(w3.terminated, true, "idle: ended at once");
});

await test("wiring: the three clients use it, the worker URLs and names as before", () => {
  const read = (f) => readFileSync(new URL(`../scripts/${f}`, import.meta.url), "utf8");
  const src = read("img/worker-client.mjs");
  assert.match(src, /new Worker\(url, opts\)/);
  assert.doesNotMatch(src.replace(/\/\/.*$/gm, ""), /\b(game|foundry|canvas|ui|PIXI)\./, "no Foundry: map-parallax vendors it");
  assert.match(read("parallax/parallax-load.mjs"), /workerClient\(new URL\("\.\/parallax-worker\.mjs", import\.meta\.url\), \{\s*name: "aiimg-depth"/);
  assert.match(read("parallax/token-depth.mjs"), /workerClient\(new URL\("\.\/token-depth-worker\.mjs", import\.meta\.url\)/);
  assert.match(read("upscale/upscale-flow.mjs"), /workerClient\(new URL\("\.\/upscale-worker\.mjs", import\.meta\.url\), \{\s*name: "aiimg-upscale"/);
  for (const f of ["parallax/parallax-load.mjs", "parallax/token-depth.mjs", "upscale/upscale-flow.mjs"]) assert.doesNotMatch(read(f), /new Worker\(/, f);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
