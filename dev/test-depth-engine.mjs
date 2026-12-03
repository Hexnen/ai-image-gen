// Browser depth engine (scripts/depth/engine.mjs) with a fake transformers.js over the REAL moinen-assets library (fake
// fetch, fake Cache Storage): pipeline reuse / release (bughunts), and downloads audit steps 3 + 4: the runtime comes from
// its hash-checked asset, model files from Hugging Face only at the pinned commit and only after the GM's yes, a reload
// reads the cache with no request, URLs outside the manifest are refused, old transformers-cache entries are taken over
// only when their sha256 matches the pin and are removed either way. Pure Node, no network, no model.
// Run from the module folder: node dev/test-depth-engine.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";

globalThis.window = { location: { href: "http://localhost:30000/" } };
globalThis.foundry = { utils: { getRoute: (p) => `/${p}` } };
globalThis.__sizes = []; globalThis.__loads = 0;
const E = await import("../scripts/depth/engine.mjs");
const { createPage } = await import("../scripts/shared/assets/index.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const bytes = (n, seed) => { const o = new Uint8Array(n); let x = seed >>> 0; for (let i = 0; i < n; i++) { x = (x * 1664525 + 1013904223) >>> 0; o[i] = x >>> 24; } return o; };
const enc = (s) => new TextEncoder().encode(s);

// ---- a fake transformers.js: reads its files through env.fetch exactly as the library does ----
const fetched = [];   // what the fake library asked env.fetch for
function fakeLib() {
  const env = { backends: { onnx: { wasm: {} } }, fetch: async () => { throw new Error("the library's own fetch must never run"); } };
  const get = async (repo, rev, name) => {
    const url = `${env.remoteHost}${repo}/resolve/${rev}/${name}`;
    fetched.push(url);
    const r = await env.fetch(url);
    if (!r.ok) throw Object.assign(new Error(`${url}: ${r.status}`), { status: r.status });
    return new Uint8Array(await r.arrayBuffer());
  };
  async function pipeline(task, repo, { dtype, revision }) {
    globalThis.__loads++;
    await get(repo, revision, "config.json");
    await get(repo, revision, "preprocessor_config.json");
    globalThis.__lastModel = await get(repo, revision, `onnx/${dtype === "fp32" ? "model" : `model_${dtype}`}.onnx`);
    const optional = await env.fetch(`${env.remoteHost}${repo}/resolve/${revision}/generation_config.json`);   // not in the manifest
    globalThis.__optional = optional.status;
    const ip = { size: { height: 518, width: 518 } };
    const fn = async (img) => { if (fn.gone) throw new Error("session disposed"); globalThis.__sizes.push({ ...ip.size }); await globalThis.__gate?.(); if (fn.gone) throw new Error("session disposed"); return { predicted_depth: { dims: [1, img.h, img.w], data: new Float32Array(img.w * img.h) } }; };
    fn.processor = { image_processor: ip }; fn.dispose = async () => { fn.gone = true; globalThis.__disposed = (globalThis.__disposed ?? 0) + 1; };
    return fn;
  }
  class RawImage { constructor(d, w, h, c) { Object.assign(this, { d, w, h, c }); } }
  return { env, pipeline, RawImage };
}

// ---- a module manifest (same shape as assets.json) over fake bytes ----
const REV_S = "4472b7362082ad9968fee890ca0f1e5aca36b93d", REV_B = "de15b22ba131738a16dff04aab8bdf8dc32e3ac1";
const RT = new Map([["transformers.min.js", enc("export default 1;")], ["ort-wasm-simd-threaded.asyncify.mjs", enc("export default 2;")], ["ort-wasm-simd-threaded.asyncify.wasm", bytes(5000, 3)]]);
const SMALL = new Map([["config.json", enc('{"model_type":"depth_anything"}')], ["preprocessor_config.json", enc("{}")], ["onnx/model.onnx", bytes(40000, 5)]]);
const MASK = new Map([["config.json", enc('{"model_type":"swin"}')], ["preprocessor_config.json", enc("{ }")], ["onnx/model.onnx", bytes(30000, 6)]]);
const fileList = (m) => [...m].map(([name, b]) => ({ name, bytes: b.length, sha256: sha(b) }));
const MAN = { schema: 1, module: "moinens-ai-gen", assets: [
  { id: "transformers-runtime", version: "t", kind: "runtime", source: { type: "server", path: "modules/moinens-ai-gen/vendor/transformers" }, files: fileList(RT) },
  { id: "da2-small-fp32", version: "t", kind: "browser-model", source: { type: "url", url: "https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/{revision}/{name}", revision: REV_S }, files: fileList(SMALL) },
  { id: "birefnet-lite-fp32", version: "t", kind: "browser-model", source: { type: "url", url: "https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/{revision}/{name}", revision: REV_B }, files: fileList(MASK) }
] };
const HOSTED = new Map([
  ["/modules/moinens-ai-gen/assets.json", enc(JSON.stringify(MAN))],
  ...[...RT].map(([n, b]) => [`/modules/moinens-ai-gen/vendor/transformers/${n}`, b]),
  ...[...SMALL].map(([n, b]) => [`https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/${REV_S}/${n}`, b]),
  ...[...MASK].map(([n, b]) => [`https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/${REV_B}/${n}`, b])
]);
const net = [];
const netFetch = async (url, init = {}) => {
  const u = String(url).split("?")[0];
  net.push({ url: String(url), method: init.method ?? "GET" });
  const b = HOSTED.get(u);
  if (!b) return new Response(null, { status: 404 });
  return init.method === "HEAD" ? new Response(null, { status: 200 }) : new Response(b.slice(), { status: 200 });
};
function cachesDouble() {
  const boxes = new Map();
  const box = (n) => { if (!boxes.has(n)) boxes.set(n, new Map()); const m = boxes.get(n); return {
    match: async (u) => (m.has(String(u)) ? new Response(m.get(String(u)).slice()) : undefined),
    put: async (u, r) => { m.set(String(u), new Uint8Array(await r.arrayBuffer())); },
    delete: async (u) => m.delete(String(u?.url ?? u)), keys: async () => [...m.keys()].map((url) => ({ url })) }; };
  return { boxes, has: async (n) => boxes.has(n), open: async (n) => box(n), delete: async (n) => boxes.delete(n) };
}
const assetCaches = cachesDouble();
const legacy = cachesDouble();
const page = createPage({ fetch: netFetch, caches: assetCaches, locks: null, route: (p) => `/${p}`, isGM: () => true, log: () => {} });
let imported = null;
E._setDeps({
  assets: () => page.module("moinens-ai-gen"),
  importRuntime: async (files) => { imported = files; return { T: fakeLib(), mjs: "blob:fake-ort-factory" }; },
  legacyCaches: () => legacy,
  log: () => {}
});
const netGets = (re = null) => net.filter((x) => x.method === "GET" && (!re || re.test(x.url))).length;

const img = { rgba: new Uint8ClampedArray(4 * 4 * 4), w: 4, h: 4 };
const step = (resolution) => ({ key: "da2-small", repo: "onnx-community/depth-anything-v2-small", device: "wasm", dtype: "fp32", label: "Small", resolution });
const mstep = { key: "birefnet-lite", repo: "onnx-community/BiRefNet_lite-ONNX", device: "wasm", dtype: "fp32", label: "Mask" };
const yes = () => true;

await test("step 3: no download without the GM's yes; with it the files come from HF at the PINNED commit, checked", async () => {
  assert.equal(await E.isCached(step().repo, "fp32"), false);
  await assert.rejects(E.estimateDepth({ primary: step(518), fallbacks: [] }, img), (e) => e.code === "needsDownload");
  assert.equal(netGets(/huggingface/), 0, "nothing from HF before the yes");
  const r = await E.estimateDepth({ primary: step(518), fallbacks: [] }, img, { allowDownload: yes });
  assert.equal(r.reused, false);
  const hf = net.filter((x) => x.url.startsWith("https://huggingface.co/"));
  assert.equal(hf.length, 3);
  assert.ok(hf.every((x) => x.url.includes(`/resolve/${REV_S}/`)), "pinned commit, never main");
  assert.ok(Buffer.from(globalThis.__lastModel).equals(Buffer.from(SMALL.get("onnx/model.onnx"))), "the library got the checked bytes");
  assert.equal(globalThis.__optional, 404, "a file outside assets.json is refused");
  assert.ok(!net.some((x) => x.url.includes("generation_config")), "... without any request");
  assert.equal(await E.isCached(step().repo, "fp32"), true);
});

await test("step 4: the runtime is the hash-checked asset; library caches off; WASM handed over as bytes", async () => {
  const T = await E.loadLib();
  assert.ok(imported && Buffer.from(imported.get("ort-wasm-simd-threaded.asyncify.wasm")).equals(Buffer.from(RT.get("ort-wasm-simd-threaded.asyncify.wasm"))));
  assert.equal(T.env.useBrowserCache, false);
  assert.equal(T.env.useWasmCache, false);
  assert.equal(T.env.remoteHost, "https://huggingface.co/");
  assert.equal(T.env.backends.onnx.wasm.wasmBinary.byteLength, 5000);
  assert.deepEqual(T.env.backends.onnx.wasm.wasmPaths, { mjs: "blob:fake-ort-factory" });
  assert.ok(net.some((x) => x.url.startsWith("/modules/moinens-ai-gen/vendor/transformers/ort-wasm-simd-threaded.asyncify.wasm?v=")), "content-addressed server URL");
});

await test("a reload (new page memory, same browser cache) reads the model with 0 network requests", async () => {
  await E.releaseAll();
  const n = net.length;
  const r = await E.estimateDepth({ primary: step(518), fallbacks: [] }, img);   // no allowDownload needed: cached
  assert.equal(r.reused, false);
  assert.equal(net.length, n, "no request at all");
  await E.releaseAll();
});

await test("bugfix: 770 then 518 on the same (reused) pipeline runs at 518 again", async () => {
  globalThis.__sizes = [];
  const loads0 = globalThis.__loads;
  await E.estimateDepth({ primary: step(770), fallbacks: [] }, img);
  const r = await E.estimateDepth({ primary: step(518), fallbacks: [] }, img);
  assert.equal(r.reused, true);
  assert.equal(globalThis.__loads, loads0 + 1);
  assert.deepEqual(globalThis.__sizes, [{ height: 770, width: 770 }, { height: 518, width: 518 }]);
  await E.estimateDepth({ primary: step(770), fallbacks: [] }, img);
  assert.deepEqual(globalThis.__sizes.at(-1), { height: 770, width: 770 });
  await E.releaseAll();
});

await test("bughunt r3: releaseIdle frees nothing while another run is inferring; frees once idle", async () => {
  const loads0 = globalThis.__loads;
  await E.estimateDepth({ primary: step(518), fallbacks: [] }, img);   // loaded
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
  assert.equal(again.reused, true, "still loaded: no second load");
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

await test("old transformers-cache: an entry equal to the pin is taken over (no network, no question) and removed", async () => {
  // the mask model sits only in the OLD cache, under the unpinned resolve/main URLs; plus our old runtime entry
  const old = await legacy.open(E.LEGACY_CACHE);
  for (const [n, b] of MASK) await old.put(`https://huggingface.co/onnx-community/BiRefNet_lite-ONNX/resolve/main/${n}`, new Response(b));
  await old.put("http://localhost:30000/ai-image-gen/_models/toonout/toonout.onnx", new Response(bytes(10, 1)));   // D4: left alone
  assert.equal(await E.isCached(mstep.repo, "fp32"), true, "counts as present: no download question");
  const n = netGets();
  globalThis.__disposed = 0;
  const m = await E.figureMask(mstep, img);   // no allowDownload
  assert.ok(m.error?.includes("unexpected mask output"), "it ran (this fake's output is not a mask)");
  assert.equal(netGets(), n, "nothing fetched");
  assert.equal(page.stats.adopted, [...MASK.values()].reduce((s, b) => s + b.length, 0));
  const left = (await old.keys()).map((k) => k.url);
  assert.deepEqual(left, ["http://localhost:30000/ai-image-gen/_models/toonout/toonout.onnx"], "taken-over entries removed, the rest untouched");
  assert.equal(await E.isCached(mstep.repo, "fp32"), true, "now in the moinen-assets cache");
});

await test("old transformers-cache: an entry that differs from the pin is never used, removed; the cache goes when empty", async () => {
  const c = cachesDouble();
  E._setDeps({ legacyCaches: () => c });
  const page2 = createPage({ fetch: netFetch, caches: cachesDouble(), locks: null, route: (p) => `/${p}`, isGM: () => true, log: () => {} });
  E._setDeps({ assets: () => page2.module("moinens-ai-gen") });
  await E.releaseAll();
  const old = await c.open(E.LEGACY_CACHE);
  for (const [n, b] of SMALL) { const x = b.slice(); if (n.endsWith(".onnx")) x[9] ^= 1; await old.put(`https://huggingface.co/onnx-community/depth-anything-v2-small/resolve/main/${n}`, new Response(x)); }
  await assert.rejects(E.estimateDepth({ primary: step(518), fallbacks: [] }, img), (e) => e.code === "needsDownload");
  assert.equal(page2.stats.adopted, SMALL.get("config.json").length + SMALL.get("preprocessor_config.json").length, "the two equal files were taken over");
  assert.equal(await c.has(E.LEGACY_CACHE), false, "every old entry handled -> the old cache is gone");
  const before = netGets(/huggingface/);
  await E.estimateDepth({ primary: step(518), fallbacks: [] }, img, { allowDownload: yes });
  assert.equal(netGets(/huggingface/) - before, 1, "only the model file came from HF");
  E._setDeps({ assets: () => page.module("moinens-ai-gen"), legacyCaches: () => legacy });
  await E.releaseAll();
});

// 2026-12-03: since the page's model slot (gpu-hold.mjs modelSlot) two mask runs can no longer infer side by side: B starts
// only after A has finished (and A's failed pipe was dropped). The pipe's user count of bughunt r4 stays as a second guard.
await test("bughunt r4 + model slot: two figure masks started together run one after another; B never runs on a disposed session", async () => {
  await E.releaseAll();
  let finish;
  const gate = new Promise((r) => { finish = r; });
  let calls = 0, aDone = false, bAfterA = null;
  globalThis.__gate = () => { if (++calls === 2) { bAfterA = aDone; return gate; } return null; };   // run B's inference waits
  const A = E.figureMask(mstep, img).then((r) => { aDone = true; return r; });
  const B = E.figureMask(mstep, img);
  const ra = await A;   // A finishes first (its result shape is not a mask in this fake: error, dropPipe)
  await new Promise((r) => setTimeout(r, 0));
  finish();
  const rb = await B;
  globalThis.__gate = null;
  assert.equal(bAfterA, true, "B's inference started only after A had finished (one model run at a time)");
  assert.doesNotMatch(String(rb.error ?? ""), /disposed/, "B never ran on a disposed session");
  assert.ok(ra);
  await E.releaseAll();
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
