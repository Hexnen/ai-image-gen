// node dev/test-model-worker.mjs — 2026-12-03 (owner: "Sprawdź też inne modele pod tym kątem"): the shared model worker of
// the local engines (ml/model-host.mjs page side, ml/model-worker.mjs worker side, ml/gpu-device.mjs), the depth engine's
// worker half (depth/infer.mjs) and the key cut in the cutout worker. Pure parts and the message protocols, no browser:
//   - gpu-device: real vs planned loss, the watcher
//   - model-host with a fake Worker: runtime once, a model once per key and MOVED, one engine resident, abort, fatal codes
//   - model-worker in this realm (a fake `self`): has / lib / model / run, the depth post = the page's post (same bytes)
//   - infer.postAndEncode = the inline post + encode run.mjs had before (same bytes)
//   - cutout worker op "keycut" = keyCutout / alphaCut on the page (same result)
import assert from "node:assert/strict";
import { realLoss, deviceLost, deviceWatcher, gpuLostError } from "../scripts/ml/gpu-device.mjs";
import { modelHost, modelAnswer, buffersOf, FATAL_CODES, PUT_CHUNK } from "../scripts/ml/model-host.mjs";
import { modelSlot } from "../scripts/gpu-hold.mjs";
import { postAndEncode } from "../scripts/depth/infer.mjs";
import { pieceStore } from "../scripts/ml/pieces.mjs";
import { postProcess, luminance, encodeDepthPng16, encodeDepthRG16, encodeGray8 } from "../scripts/depth/post.mjs";
import { normalizeDepth } from "../scripts/depth-settings.mjs";
import { keyCutout, alphaCut } from "../scripts/keycut/keycut-core.mjs";

let passed = 0, failed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { failed++; console.log(`FAIL ${name}\n`, e); }
}
const tick = () => new Promise((r) => setTimeout(r, 0));
const same = (a, b, msg) => assert.ok(Buffer.from(a.buffer, a.byteOffset, a.byteLength).equals(Buffer.from(b.buffer, b.byteOffset, b.byteLength)), msg);

// ---- a depth-like test picture ----
function scene(w, h, seed = 1) {
  let s = seed >>> 0;
  const rnd = () => ((s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32);
  const D = new Float32Array(w * h), rgba = new Uint8ClampedArray(w * h * 4), A = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, inFig = (x - w / 2) ** 2 / (w * w * 0.08) + (y - h / 2) ** 2 / (h * h * 0.12) < 1;
    D[i] = (inFig ? 5 + Math.sin(x / 5) + y / h : 1 + x / w) + rnd() * 0.05;
    A[i] = inFig ? 1 : 0;
    rgba.set([inFig ? 200 : 30, (x * 3) & 255, (y * 5) & 255, 255], i * 4);
  }
  return { D, rgba, A };
}

await test("gpu-device: ORT's planned destroy is not a loss, anything else is; error texts", async () => {
  assert.equal(realLoss("destroyed", true), false);
  assert.equal(realLoss("destroyed", false), true);
  assert.equal(realLoss("unknown", true), true);
  assert.ok(deviceLost(new Error("mapAsync: A valid external Instance reference no longer exists")));
  assert.ok(!deviceLost(new Error("bad input")));
  assert.equal(gpuLostError().code, "gpuLost");
});

await test("gpu-device watcher: one watch per device, planned destroy ignored, a real loss marks the realm dead", async () => {
  const dev = () => { let fire; const d = { lost: new Promise((r) => { fire = r; }) }; d.fire = fire; return d; };
  const T = { env: { backends: { onnx: { webgpu: { device: null } } } } };
  const w = deviceWatcher("t");
  assert.equal(await w.watch(T), null, "no device handle: null");
  const a = dev(); T.env.backends.onnx.webgpu.device = Promise.resolve(a);
  assert.equal(await w.watch(T), a);
  assert.equal(await w.isLost(a), false);
  w.planned(a); a.fire({ reason: "destroyed" }); await tick();
  assert.equal(w.dead(), false, "our release: planned");
  assert.equal(await w.isLost(a), true);
  const b = dev(); T.env.backends.onnx.webgpu.device = Promise.resolve(b);
  await w.watch(T); b.fire({ reason: "destroyed" }); await tick();
  assert.equal(w.dead(), true, "destroyed while still ours: a real loss");
  const w2 = deviceWatcher("t2"); w2.kill(); assert.equal(w2.dead(), true);
});

// ---- model-host with a fake Worker that speaks the model worker's protocol ----
const made = [];
class FakeWorker {
  constructor(url, opts) { this.url = String(url); this.opts = opts; this.log = []; this.lib = false; this.models = []; this.terminated = false; this.hold = null; made.push(this); }
  postMessage(msg, transfer = []) {
    this.log.push({ op: msg.op, task: msg.task, key: msg.key, transfer: transfer.length, ...(msg.op === "put" ? { name: msg.name, at: msg.at, bytes: msg.part.byteLength, moved: transfer[0] === msg.part.buffer } : {}), ...(msg.op === "run" ? { reuse: Object.keys(msg.reuse ?? {}) } : {}) });
    const reply = (d) => queueMicrotask(() => { if (!this.terminated) this.onmessage?.({ data: { id: msg.id, ...d } }); });
    if (msg.op === "has") return reply({ ok: true, r: { lib: this.lib, models: [...this.models] } });
    if (msg.op === "lib") { this.lib = true; return reply({ ok: true, r: true }); }
    if (msg.op === "model") { this.models = [msg.key]; return reply({ ok: true, r: true }); }
    this.pieces ??= pieceStore();   // what model-worker.mjs does with pieces (the same code; the real worker is tested below)
    if (msg.op === "abort") { this.aborted = true; this.pieces.drop(); return reply({ ok: true, r: true }); }
    if (msg.op === "put") { this.pieces.put(msg); return reply({ ok: true, r: true }); }
    if (msg.op === "run") {
      if (msg.task === "fail") return reply({ ok: false, error: "WebGPU device lost", code: msg.args.code });
      if (msg.task === "slow") { this.hold = () => reply({ ok: true, r: "late" }); reply({ progress: { loaded: 1, total: 2 } }); return; }
      let args;
      try { args = this.pieces.args(msg); } catch (e) { return reply({ ok: false, error: e.message, code: e.code }); }
      return reply({ ok: true, r: { echo: args } });
    }
  }
  terminate() { this.terminated = true; }
}
globalThis.Worker = FakeWorker;
const runtimeLoads = [], runtimeMaps = [];
const runtime = async () => { runtimeLoads.push(1); const m = new Map([["transformers.min.js", new Uint8Array([1, 2, 3])], ["ort.wasm", new Uint8Array(5)]]); runtimeMaps.push(m); return m; };

await test("model-host: one worker per engine (?engine=), runtime copied once, a model fed once per key and moved", async () => {
  made.length = 0; runtimeLoads.length = 0;
  const h = modelHost("toonout", { keepMs: 1000, runtime });
  const files = new Map([["a.onnx", new Uint8Array(8)], ["b.bin", new Uint8Array(16)]]);
  let loads = 0;
  const model = { key: "v1", load: async () => { loads++; return { data: { man: 1 }, files }; } };
  const r1 = await h.feed(model);
  assert.equal(made.length, 1);
  assert.match(made[0].url, /model-worker\.mjs\?engine=toonout$/);
  assert.deepEqual(made[0].opts, { type: "module", name: "aiimg-toonout" });
  assert.deepEqual(made[0].log.map((x) => x.op), ["has", "lib", "model"]);
  assert.equal(made[0].log[2].transfer, 2, "both files' buffers are moved, not copied");
  // 2026-12-03 no hitches: the runtime goes as per-file copies that are MOVED (no 27 MB clone in one page task); the page's
  // own bytes stay whole (its fallback may use them)
  assert.equal(made[0].log[1].transfer, 2);
  assert.deepEqual([...runtimeMaps[0].get("transformers.min.js")], [1, 2, 3]);
  assert.equal(r1.fed, true);
  const r2 = await h.feed(model);
  assert.equal(r2.fed, false, "the worker has it: not loaded again");
  assert.equal(loads, 1); assert.equal(runtimeLoads.length, 1);
  assert.deepEqual(await h.run("mask", { x: 1 }), { echo: { x: 1 } });
  await h.feed({ key: "v2", load: model.load });
  assert.equal(loads, 2, "another version: fed again");
  h.stop();
});

await test("model-host: one engine resident - the page's model slot going to another engine ends the other's idle worker first", async () => {
  made.length = 0;
  const a = modelHost("toonout", { keepMs: 60000, runtime }), b = modelHost("depth", { keepMs: 60000, runtime });
  await modelSlot().run("toonout", () => a.feed({ key: "t", load: async () => ({ files: new Map() }) }));
  assert.equal(a.alive(), true);
  await modelSlot().run("depth", async () => {
    assert.equal(made[0].terminated, true, "the ToonOut worker is gone with its model before depth loads");
    assert.equal(a.alive(), false);
    await b.feed({ key: "d", load: async () => ({ files: new Map() }) });
  });
  assert.equal(b.alive(), true);
  assert.equal(modelSlot().resident(), "depth");
  b.stop();
});

await test("model-host: the worker ends keepMs after its last answer", async () => {
  made.length = 0;
  const h = modelHost("depth", { keepMs: 30, runtime });
  await h.run("x", {});
  assert.equal(h.alive(), true);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(made[0].terminated, true);
  assert.equal(h.alive(), false);
});

await test("model-host: an AbortSignal sends abort; a fatal code ends the worker at once; a plain error does not", async () => {
  made.length = 0;
  const h = modelHost("depth", { keepMs: 60000, runtime });
  const ac = new AbortController();
  const seen = [];
  const p = h.run("slow", {}, [], { signal: ac.signal, onProgress: (x) => seen.push(x) });
  await tick(); await tick();
  ac.abort(); await tick();
  assert.equal(made[0].aborted, true);
  made[0].hold(); assert.equal(await p, "late");
  assert.deepEqual(seen, [{ loaded: 1, total: 2 }]);
  await assert.rejects(h.run("fail", { code: "nope" }), (e) => e.message === "WebGPU device lost" && e.code === "nope");
  assert.equal(h.alive(), true);
  for (const code of FATAL_CODES) {
    await assert.rejects(h.run("fail", { code }), (e) => e.code === code);
    assert.equal(h.alive(), false, `${code}: ended`);
  }
});

await test("model-host: run `pieces` - big arrays copied in moved slices of at most PUT_CHUNK bytes, the page keeps its own", async () => {
  made.length = 0;
  const h = modelHost("depth", { keepMs: 60000, runtime });
  const D = new Float32Array(Math.floor(PUT_CHUNK * 2.5 / 4) + 3).map((_, i) => Math.sin(i));
  const rgba = new Uint8ClampedArray(1000).map((_, i) => i);
  const r = await h.run("post", { w: 1 }, [], { pieces: { D, mask: null, rgba } });
  const puts = made[0].log.filter((x) => x.op === "put");
  assert.deepEqual(puts.map((x) => [x.name, x.at]), [["D", 0], ["D", PUT_CHUNK / 4], ["D", PUT_CHUNK / 2], ["rgba", 0]]);
  assert.ok(puts.every((x) => x.moved && x.transfer === 1 && x.bytes <= PUT_CHUNK), "every slice moved, none over PUT_CHUNK");
  same(r.echo.D, D); same(r.echo.rgba, rgba);
  assert.ok(r.echo.D instanceof Float32Array && r.echo.rgba instanceof Uint8ClampedArray, "same types");
  assert.equal(r.echo.w, 1); assert.equal("mask" in r.echo, false, "a null piece is not sent");
  assert.equal(D.length, Math.floor(PUT_CHUNK * 2.5 / 4) + 3, "the page's array is intact (copied, not moved)");
  const ac = new AbortController(); ac.abort();
  await assert.rejects(h.run("post", {}, [], { signal: ac.signal, pieces: { D } }), (e) => e.name === "AbortError");
  h.stop();
});

await test("model-host: run `keep` - the same picture goes to the worker once for its steps, again after another array / worker / a lost piece", async () => {
  made.length = 0;
  const h = modelHost("depth", { keepMs: 60000, runtime });
  const rgba = new Uint8ClampedArray(PUT_CHUNK + 100).map((_, i) => i * 7), D = new Float32Array(50).map((_, i) => i);
  const puts = () => made.at(-1).log.filter((x) => x.op === "put").map((x) => x.name);
  const runs = () => made.at(-1).log.filter((x) => x.op === "run").map((x) => x.reuse);
  const keepImg = { pieces: { rgba }, keep: ["rgba"] };
  let r = await h.run("depth", { w: 1 }, [], keepImg);
  same(r.echo.rgba, rgba);
  r = await h.run("mask", { w: 1 }, [], keepImg);
  same(r.echo.rgba, rgba, "the kept pixels = the page's");
  r = await h.run("post", {}, [], { pieces: { D, rgba } });
  same(r.echo.rgba, rgba); same(r.echo.D, D);
  assert.deepEqual(puts(), ["rgba", "rgba", "D"], "the picture sent once (two slices), then reused twice");
  assert.deepEqual(runs(), [[], ["rgba"], ["rgba"]]);
  r = await h.run("post", {}, [], { pieces: { rgba } });
  assert.deepEqual(puts().slice(3), ["rgba", "rgba"], "the post kept nothing: sent again");
  const other = Uint8ClampedArray.from(rgba);
  await h.run("depth", {}, [], keepImg);
  r = await h.run("mask", {}, [], { pieces: { rgba: other }, keep: ["rgba"] });
  same(r.echo.rgba, other);
  assert.deepEqual(puts().slice(5), ["rgba", "rgba", "rgba", "rgba"], "another array object: sent");
  // the worker lost what it kept (here: another run in between that the host did not see): told, sent again, same result
  made.at(-1).pieces.args({});
  const n = made.at(-1).log.length;
  r = await h.run("mask", {}, [], { pieces: { rgba: other }, keep: ["rgba"] });
  same(r.echo.rgba, other);
  assert.deepEqual(made.at(-1).log.slice(n).map((x) => x.op), ["run", "put", "put", "run"], "pieceGone -> put again, run again");
  // a new worker: nothing reused
  h.stop();
  r = await h.run("mask", {}, [], { pieces: { rgba: other }, keep: ["rgba"] });
  same(r.echo.rgba, other);
  assert.deepEqual(runs(), [[]], "a fresh worker gets the picture");
  h.stop();
});

await test("modelAnswer / buffersOf", () => {
  assert.deepEqual(modelAnswer({ progress: { loaded: 1 } }), { progress: { loaded: 1 } });
  assert.deepEqual(modelAnswer({ ok: true, r: 5 }), { ok: true, value: 5 });
  const e = modelAnswer({ ok: false, error: "x", code: "gpuLost", name: "AbortError" }).error;
  assert.equal(e.message, "x"); assert.equal(e.code, "gpuLost"); assert.equal(e.name, "AbortError");
  const buf = new ArrayBuffer(10);
  assert.deepEqual(buffersOf(new Map([["a", new Uint8Array(buf, 0, 4)], ["b", new Uint8Array(buf, 4, 6)], ["c", new Uint8Array(2)]])).length, 2, "one buffer once");
  assert.equal(buffersOf({ a: new Uint8Array(1) }).length, 1);
});
delete globalThis.Worker;

// ---- the depth post: worker half = what run.mjs did inline before ----
const w = 61, h = 47;
const oldInline = async ({ D, A, rgba, post, fmt, maskChannel, modelSize }) => {
  const guide = post.guided ? luminance(rgba, w, h) : null;
  const p = postProcess(D, { w, h, mask: A, guide, post, modelSize, now: () => 0 });
  const bytes = fmt === "png-rg16" ? await encodeDepthRG16(p.depth, maskChannel ? A : null, w, h) : await encodeDepthPng16(p.depth, w, h);
  const maskBytes = A && maskChannel && fmt === "png16" ? await encodeGray8(A, w, h) : null;
  return { depth: p.depth, bytes, maskBytes, flat: p.flat };
};
await test("infer.postAndEncode = run.mjs's inline post + encode (same depth, same file bytes), every format / mask / guide", async () => {
  const d = normalizeDepth({ engine: "browser" }, { webgpu: true });
  for (const fmt of ["png16", "png-rg16"]) for (const maskChannel of [false, true]) for (const guided of [true, false]) for (const withMask of [true, false]) {
    const { D, rgba, A } = scene(w, h, 3);
    const post = { ...d.post, guided };
    const a = { D, w, h, mask: withMask ? A : null, rgba, post, modelSize: 32, fmt, maskChannel };
    const want = await oldInline({ D, A: withMask ? A : null, rgba, post, fmt, maskChannel, modelSize: 32 });
    const got = await postAndEncode(a);
    const tag = `${fmt} mask:${withMask} channel:${maskChannel} guided:${guided}`;
    assert.equal(got.flat, want.flat);
    same(got.depth, want.depth, `depth ${tag}`);
    same(got.bytes, want.bytes, `bytes ${tag}`);
    assert.equal(!!got.maskBytes, !!want.maskBytes, tag);
    if (want.maskBytes) same(got.maskBytes, want.maskBytes, `mask ${tag}`);
  }
  const flat = await postAndEncode({ D: new Float32Array(w * h).fill(2), w, h, post: d.post, modelSize: 32, fmt: "png16" });
  assert.equal(flat.flat, true); assert.equal(flat.bytes, undefined);
});

// ---- the model worker itself, in this realm (a fake `self`) ----
const posted = [];
globalThis.self = { postMessage: (data, transfer) => posted.push({ data, transfer }) };
await import("../scripts/ml/model-worker.mjs?engine=depth");
const send = async (data) => { posted.length = 0; await globalThis.self.onmessage({ data }); return posted; };
await test("model-worker (engine depth): has / model / run post; the post's arrays handed back; unknown ops answered as errors", async () => {
  let [m] = await send({ id: 1, op: "has" });
  assert.deepEqual(m.data, { id: 1, ok: true, r: { lib: false, models: [] } });
  [m] = await send({ id: 2, op: "model", key: "da2@1", data: { revision: "r" }, files: { "onnx/model.onnx": new Uint8Array(4) } });
  assert.equal(m.data.ok, true);
  [m] = await send({ id: 3, op: "has" });
  assert.deepEqual(m.data.r.models, ["da2@1"], "the files are here: runnable");
  const d = normalizeDepth({ engine: "browser" }, { webgpu: true });
  const { D, rgba, A } = scene(w, h, 9);
  const args = { D, w, h, mask: A, rgba, post: d.post, modelSize: 32, fmt: "png16", maskChannel: true };
  const want = await postAndEncode({ ...args, D: Float32Array.from(D) });
  [m] = await send({ id: 4, op: "run", task: "post", args });
  assert.equal(m.data.ok, true);
  same(m.data.r.bytes, want.bytes, "the worker's file = the page's file");
  same(m.data.r.depth, want.depth);
  assert.equal(m.transfer.length, 3, "depth, bytes and mask bytes handed back, not copied");
  // the same post with its arrays sent in slices (model-host run `pieces`, engine.mjs postDepth): the same file
  const { D: pD, mask: pA, rgba: pRgba, ...rest } = args;
  for (const [name, a] of Object.entries({ D: pD, mask: pA, rgba: pRgba })) {
    const cut = Math.floor(a.length / 3);
    for (const [at, end] of [[0, cut], [cut, a.length]]) {
      [m] = await send({ id: 40, op: "put", name, length: a.length, at, part: a.slice(at, end) });
      assert.equal(m.data.ok, true);
    }
  }
  [m] = await send({ id: 41, op: "run", task: "post", args: rest });
  same(m.data.r.bytes, want.bytes, "post from slices = the page's file");
  same(m.data.r.depth, want.depth);
  [m] = await send({ id: 42, op: "put", name: "D", length: 4, at: 0, part: new Float32Array(2) });
  await send({ id: 43, op: "abort" });
  [m] = await send({ id: 44, op: "run", task: "post", args: { ...rest, D: Float32Array.from(pD) } });
  same(m.data.r.bytes, (await postAndEncode({ ...rest, D: Float32Array.from(pD) })).bytes, "an abort drops half-sent slices");
  // run `keep` / `reuse` (ml/pieces.mjs): the guide's picture kept by one run, used by the next without being sent
  await send({ id: 45, op: "put", name: "rgba", length: pRgba.length, at: 0, part: pRgba.slice() });
  [m] = await send({ id: 46, op: "run", task: "post", args: { ...rest, D: Float32Array.from(pD), mask: pA }, keep: { rgba: 7 } });
  same(m.data.r.bytes, want.bytes, "post with a kept picture");
  [m] = await send({ id: 47, op: "run", task: "post", args: { ...rest, D: Float32Array.from(pD), mask: pA }, reuse: { rgba: 7 } });
  same(m.data.r.bytes, want.bytes, "post with the reused picture = the page's file");
  [m] = await send({ id: 48, op: "run", task: "post", args: { ...rest, D: Float32Array.from(pD), mask: pA }, reuse: { rgba: 7 } });
  assert.equal(m.data.code, "pieceGone", "a run that did not keep it freed it");
  [m] = await send({ id: 5, op: "run", task: "depth", args: { key: "da2@1", step: { task: "depth-estimation", repo: "x", device: "webgpu", dtype: "fp16" }, img: {} } });
  assert.equal(m.data.ok, false); assert.equal(m.data.code, "noModel", "no runtime yet: a clear code");
  [m] = await send({ id: 6, op: "nope" });
  assert.equal(m.data.ok, false); assert.match(m.data.error, /unknown op/);
});

// ---- the cutout worker's key cut = the page's ----
await import("../scripts/cutout/cutout-worker.mjs");
await test("cutout worker op keycut = keyCutout / alphaCut on the page (same result, rgba handed back)", async () => {
  const W = 40, H = 30, px = new Uint8ClampedArray(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const x = i % W, y = (i / W) | 0, fig = (x - 20) ** 2 + (y - 15) ** 2 < 80;
    px.set(fig ? [180, 90, 60, 255] : [0, 255, 255, 255], i * 4);
  }
  for (const kind of ["chroma", "alpha"]) {
    const want = kind === "alpha" ? alphaCut(Uint8ClampedArray.from(px), W, H) : keyCutout(Uint8ClampedArray.from(px), W, H, { key: "cyan" });
    const [m] = await send({ id: 7, op: "keycut", rgba: Uint8ClampedArray.from(px).buffer, w: W, h: H, kind, key: "cyan" });
    assert.equal(m.data.ok, true, kind);
    const got = m.data.r;
    assert.equal(got.ok, want.ok, kind);
    if (want.rgba) { same(got.rgba, want.rgba, kind); assert.equal(m.transfer.length, 1); }
    assert.deepEqual({ ...got, rgba: undefined }, { ...want, rgba: undefined }, kind);
  }
});

console.log(`\n${passed} passed${failed ? `, ${failed} FAILED` : ""}`);
if (failed) process.exit(1);
