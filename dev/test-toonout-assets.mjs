// ToonOut on the shared moinen-assets loader (downloads audit step 2): assets.json, the real export on disk (when present),
// and the ToonOut path itself against a small fake model on a fake server (page memory, cache, corrupted entry, two tabs,
// missing / mismatching files, players never use a remote source). No network, no Foundry.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const MOD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA = path.resolve(MOD, "../..");
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { process.exitCode = 1; console.log(`FAIL ${name}\n     ${String(e?.stack ?? e).split("\n").slice(0, 6).join("\n     ")}`); }
}
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const src = (f) => fs.readFileSync(path.join(MOD, f), "utf8");

const L = await import("../scripts/shared/assets/index.mjs");
const realManifest = JSON.parse(src("assets.json"));

await test("assets.json: valid, one browser-model 'toonout' from its HF repo at the pinned commit (D6), weights chunked <= 95 MB", () => {
  assert.deepEqual(L.manifestProblems(realManifest), []);
  const a = realManifest.assets.find((x) => x.id === "toonout");
  assert.equal(a.kind, "browser-model");
  assert.deepEqual({ type: a.source.type, url: a.source.url, revision: a.source.revision },
    { type: "url", url: "https://huggingface.co/moinen/toonout-onnx/resolve/{revision}/{name}", revision: "1de63fb1c345937e373d7f40d4f6812032356bc5" });
  const w = a.files.find((f) => f.name === "toonout.weights.bin");
  assert.ok(w.chunks.length >= 5 && w.chunks.every((c) => c.bytes <= L.CHUNK_MAX));
  assert.ok(!a.files.some((f) => f.name === "toonout.onnx"), "the unused whole-graph export is not part of the asset");
  assert.equal(a.files.filter((f) => /^toonout\.s\d+\.onnx$/.test(f.name)).length, 151);
});

const exportDir = path.join(DATA, "ai-image-gen/_models/toonout");
await test("the export on this disk matches assets.json (segments manifest names every asset file; sizes agree)", async () => {
  if ( !fs.existsSync(path.join(exportDir, "toonout.segments.json")) ) { console.log("     (no export on this disk: skipped)"); return; }
  const a = realManifest.assets.find((x) => x.id === "toonout");
  const seg = JSON.parse(fs.readFileSync(path.join(exportDir, "toonout.segments.json"), "utf8"));
  const names = new Set(a.files.map((f) => f.name));
  assert.ok(names.has(seg.weights.file));
  for ( const s of seg.segments ) { assert.ok(names.has(s.file), s.file); assert.equal(a.files.find((f) => f.name === s.file).bytes, s.bytes, s.file); }
  assert.equal(a.files.find((f) => f.name === seg.weights.file).bytes, seg.weights.bytes);
  const cli = await import("../../../dev-shared/moinen-assets/assets.mjs");
  assert.deepEqual(await cli.checkFolder(a, exportDir), []);
});

// ---- a small fake ToonOut on a fake server ----
function bytes(n, seed) { const o = new Uint8Array(n); let x = seed >>> 0; for ( let i = 0; i < n; i++ ) { x = (x * 1664525 + 1013904223) >>> 0; o[i] = x >>> 24; } return o; }
const W = bytes(2_500_000, 7);
const seg = { input: "input_image", output: "output_image", weights: { file: "toonout.weights.bin", bytes: W.length, tensors: { w0: ["float16", [4], 0, 8] } },
  segments: [{ file: "toonout.s00.onnx", bytes: 300, inputs: ["input_image"], weights: ["w0"], outputs: ["output_image"] }], lastUse: {} };
const FILES = new Map([["toonout.segments.json", new TextEncoder().encode(JSON.stringify(seg))], ["toonout.weights.bin", W], ["toonout.s00.onnx", bytes(300, 9)]]);
const CH = 1 << 20;
const fakeAsset = {
  id: "toonout", version: "test", kind: "browser-model", licence: "MIT", source: { type: "server", path: "ai-image-gen/_models/toonout" },
  files: [...FILES].map(([name, b]) => {
    const e = { name, bytes: b.length, sha256: sha(b) };
    if ( b.length > CH ) { e.chunks = []; for ( let o = 0; o < b.length; o += CH ) { const c = b.subarray(o, Math.min(o + CH, b.length)); e.chunks.push({ bytes: c.length, sha256: sha(c) }); } }
    return e;
  })
};
function server(files) {
  const log = [];
  const fetch = async (url, init = {}) => {
    log.push({ url: String(url), method: init.method ?? "GET" });
    const b = files.get(String(url).split("?")[0]);   // a server source carries ?v=<sha prefix>
    if ( !b ) return new Response(null, { status: 404 });
    if ( init.method === "HEAD" ) return new Response(null, { status: 200 });
    return new Response(b.slice(), { status: 200 });
  };
  return { fetch, log, gets: () => log.filter((x) => x.method === "GET").length };
}
const served = new Map([...FILES].map(([n, b]) => [`/ai-image-gen/_models/toonout/${n}`, b]));
function cachesDouble() {
  const m = new Map();
  return { m, async open() { return { match: async (u) => (m.has(u) ? new Response(m.get(u).slice()) : undefined), put: async (u, r) => { m.set(u, new Uint8Array(await r.arrayBuffer())); }, delete: async (u) => m.delete(u), keys: async () => [...m.keys()].map((url) => ({ url })) }; } };
}
/** Mount a fresh page singleton (as index.mjs would build it in Foundry) with this module's handle on the fake asset. */
function mount({ files = served, gm = true, caches = cachesDouble(), locks = null } = {}) {
  const srv = server(files);
  const P = L.createPage({ fetch: srv.fetch, caches, locks, route: (p) => `/${p}`, isGM: () => gm, persist: async () => true, log: () => {}, loader: { sleep: async () => {}, retryMs: [1] } });
  P.module("moinens-ai-gen", { manifest: { schema: 1, module: "moinens-ai-gen", assets: [fakeAsset] } });
  globalThis.MoinenAssets.page = P;
  return { P, srv, caches };
}
globalThis.foundry = { utils: { getRoute: (p) => `/${p}` } };
const T = await import("../scripts/cutout/toonout.mjs");
const C = await import("../scripts/cutout/cutout-core.mjs");

await test("ToonOut: first run reads the server export, verified; the second needs no request (page memory)", async () => {
  const { P, srv } = mount();
  const stages = [];
  const r = await T.loadToonoutModel({ onStage: (s) => stages.push(s) });
  assert.equal(r.man.weights.file, "toonout.weights.bin");
  assert.deepEqual(Buffer.from(r.files.get("toonout.weights.bin")), Buffer.from(W));
  assert.equal(srv.gets(), 3);
  assert.deepEqual(stages, ["cache", "download"]);
  await T.loadToonoutModel();
  assert.equal(srv.gets(), 3, "no second download (B1)");
  assert.equal(P.stats.memory, 2_500_300 + FILES.get("toonout.segments.json").length);
});

await test("ToonOut: after the page memory goes (reload), the browser cache serves it: no request", async () => {
  const caches = cachesDouble();
  const a = mount({ caches });
  await T.loadToonoutModel();
  const b = mount({ caches });            // a reload: new page, same browser cache
  const st = [];
  await T.loadToonoutModel({ onStage: (s) => st.push(s) });
  assert.equal(b.srv.gets(), 0);
  assert.equal(b.P.stats.cache, a.P.stats.server);
  assert.deepEqual(st, ["cache"]);
});

await test("ToonOut: a corrupted cache chunk is rejected and fetched again; a cut weights file on the server is badModel", async () => {
  const caches = cachesDouble();
  mount({ caches });
  await T.loadToonoutModel();
  const k = [...caches.m.keys()][1];
  caches.m.get(k)[5] ^= 0xff;
  const b = mount({ caches });
  const r = await T.loadToonoutModel();
  assert.deepEqual(Buffer.from(r.files.get("toonout.weights.bin")), Buffer.from(W));
  assert.equal(b.P.stats.rejected, 1);
  assert.equal(b.srv.gets(), 1);
  const cut = new Map(served); cut.set("/ai-image-gen/_models/toonout/toonout.weights.bin", W.slice(0, 1000));
  mount({ files: cut });
  await assert.rejects(T.loadToonoutModel(), (e) => e.code === "size");   // toonoutMask maps size/hash to badModel
  assert.match(src("scripts/cutout/toonout.mjs"), /e\?\.code === "hash" \|\| e\?\.code === "size"\) e\.code = "badModel"/);
});

await test("ToonOut: two tabs of one browser -> one download (Web Lock per asset)", async () => {
  const caches = cachesDouble(), locks = L.pageLocks();
  const srv = server(served);
  const mk = () => { const P = L.createPage({ fetch: srv.fetch, caches, locks, route: (p) => `/${p}`, isGM: () => true, log: () => {}, loader: { sleep: async () => {} } }); return P.module("moinens-ai-gen", { manifest: { schema: 1, assets: [fakeAsset] } }); };
  const [m1, m2] = await Promise.all([mk().load("toonout"), mk().load("toonout")]);
  assert.equal(m1.get("toonout.weights.bin").length, m2.get("toonout.weights.bin").length);
  assert.equal(srv.gets(), 3);
});

await test("ToonOut: availability (B12 no body), a missing export, a segment manifest naming a file outside assets.json", async () => {
  const { srv } = mount();
  assert.deepEqual((await T.toonoutAvailable()).ok, true);
  assert.equal(srv.gets(), 0);
  assert.ok(srv.log.every((x) => x.method === "HEAD"));
  mount({ files: new Map() });
  assert.equal((await T.toonoutAvailable()).ok, false);
  assert.equal(await T.toonoutProblem(), "noWebGPU");           // node has no WebGPU: checked first
  const bad = { ...seg, segments: [{ ...seg.segments[0], file: "toonout.s99.onnx" }] };
  const f2 = new Map(FILES); f2.set("toonout.segments.json", new TextEncoder().encode(JSON.stringify(bad)));
  const a2 = { ...fakeAsset, files: fakeAsset.files.map((f) => (f.name === "toonout.segments.json" ? { ...f, bytes: f2.get(f.name).length, sha256: sha(f2.get(f.name)) } : f)) };
  const srv2 = server(new Map([...f2].map(([n, b]) => [`/ai-image-gen/_models/toonout/${n}`, b])));
  const P = L.createPage({ fetch: srv2.fetch, caches: cachesDouble(), locks: null, route: (p) => `/${p}`, isGM: () => true, log: () => {} });
  P.module("moinens-ai-gen", { manifest: { schema: 1, assets: [a2] } });
  globalThis.MoinenAssets.page = P;
  await assert.rejects(T.loadToonoutModel(), (e) => e.code === "badModel" && /s99/.test(e.message));
  // 2026-12-03 no hitches: the worker path loads the bytes only (parse: false) and the model worker parses + checks the
  // manifest itself (cutout-core toonoutManifest, the same check: a 32 ms page task before)
  const raw = await T.loadToonoutModel({ parse: false });
  assert.equal(raw.man, null);
  assert.throws(() => C.toonoutManifest(raw.files), (e) => e.code === "badModel" && /s99/.test(e.message));
  const run = src("scripts/cutout/toonout-run.mjs");
  assert.match(run, /m\.man \?\?= m\.data\?\.man \?\? toonoutManifest\(m\.files\)/);
});

await test("ToonOut on an HF source: a manifest change only; a player never downloads, the GM is asked", async () => {
  const hf = { ...fakeAsset, source: { type: "url", url: "https://huggingface.co/owner/toonout/resolve/{revision}/{name}", revision: "0123abcd0123abcd0123abcd0123abcd0123abcd" } };
  const files = new Map([...FILES].map(([n, b]) => [`https://huggingface.co/owner/toonout/resolve/0123abcd0123abcd0123abcd0123abcd0123abcd/${n}`, b]));
  for ( const gm of [false, true] ) {
    const srv = server(files);
    const P = L.createPage({ fetch: srv.fetch, caches: cachesDouble(), locks: null, route: (p) => `/${p}`, isGM: () => gm, log: () => {} });
    const h = P.module("moinens-ai-gen", { manifest: { schema: 1, assets: [hf] } });
    if ( !gm ) { await assert.rejects(h.load("toonout", { allowSource: true, confirmSource: async () => true }), (e) => e.code === "needsDownload"); assert.equal(srv.gets(), 0); }
    else { let asked = 0; await h.load("toonout", { allowSource: true, confirmSource: async () => { asked++; return true; } }); assert.equal(asked, 1); assert.equal(P.stats.remote, 2_500_300 + FILES.get("toonout.segments.json").length); }
  }
});

await test("wiring: toonout.mjs uses the loader + the page's model slot (which takes the cross-tab GPU lock); no own fetch of the model; cutout maps the new codes", () => {
  const t = src("scripts/cutout/toonout.mjs");
  assert.match(t, /from "\.\.\/shared\/assets\/index\.mjs"/);
  assert.match(t, /modelSlot\(\)\.run\("toonout"/);
  assert.match(src("scripts/gpu-hold.mjs"), /withGpu\(fn, o\)/, "the slot takes the cross-tab lock");
  assert.doesNotMatch(t, /(^|[^.\w])fetch\(/m);   // only the library's fetch hook inside segmentSession (env.fetch / prev.fetch)
  assert.doesNotMatch(t, /no-store/);
  assert.match(src("scripts/cutout/cutout-flow.mjs"), /"badModel", "needsDownload"/);
  for ( const l of ["en", "pl"] ) {
    const j = JSON.parse(src(`lang/${l}.json`));
    for ( const k of ["Stage.cache", "Stage.wait", "Stage.waitGpu", "Stage.waitModel", "Problem.badModel", "Problem.needsDownload"] ) assert.ok(j[`AIIMG.Cutout.${k}`], `${l} ${k}`);
  }
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
