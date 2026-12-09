// 2026-12-09 (owner: "why do we drop normals when we have them"): every NEW depth version made from an existing map keeps that
// map's NB3 surface normals, with exactly the depth's geometry, recorded in its sidecar (Map Parallax: api.depthMaps.normalsOf).
// Paths: "Align to picture" (dev/test-depth-realign.mjs), a token's crop of the portrait map (pipeline-run -> saveDerivedDepth),
// the composite with a background (background-flow -> saveDerivedDepth), the upscale's relink (the same file: nothing to copy).
// Node only, stubbed I/O: NO network, NO key, NO paid call, NO download.
// Run: node dev/test-depth-normals-carry.mjs
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const F = class {};
globalThis.foundry ??= {};
foundry.data ??= { fields: { NumberField: F, StringField: F, ObjectField: F, BooleanField: F, DataField: F } };
foundry.utils ??= { escapeHTML: (s) => s, getRoute: (p) => `/${p}` };
globalThis.game ??= { settings: { get: () => undefined }, user: { isGM: true }, i18n: { localize: (k) => k, format: (k) => k, has: () => false }, modules: new Map() };
globalThis.ui = { notifications: { warn: () => {}, info: () => {} } };

const N3 = await import("../scripts/depth/nb3.mjs");
const RUN = await import("../scripts/depth/run.mjs");
const POST = await import("../scripts/depth/post.mjs");
const P = await import("../scripts/pipeline/pipeline-core.mjs");
const BG = await import("../scripts/background/background-core.mjs");
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const { readPng } = await import("./png-node.mjs");
const tmp = mkdtempSync(path.join(os.tmpdir(), "aigen-normals-carry-"));
/** An uploaded 8-bit PNG -> RGB bytes (3 per px), through png-node's reader. */
const pngRGB = (bytes) => {
  const f = path.join(tmp, `n${Math.random().toString(36).slice(2)}.png`);
  writeFileSync(f, bytes);
  const { px } = readPng(f);
  return Uint8Array.from({ length: (px.length / 4) * 3 }, (_, i) => px[(i / 3 | 0) * 4 + (i % 3)]);
};

const SW = 40, SH = 30;                       // the source (portrait) map
const SRC_IMG = "worlds/x/hero.webp";
const SRC = POST.depthPathsFor(SRC_IMG, { engine: "generative", run: "r1" });
/** Source normals: the left half faces right (+x), a band at the top faces up (+y), the rest the camera; RGBA. */
const srcNormals = () => {
  const o = new Uint8ClampedArray(SW * SH * 4);
  for (let y = 0; y < SH; y++) for (let x = 0; x < SW; x++) o.set(x < SW / 2 ? [51, 128, 230, 255] : y < 6 ? [128, 204, 230, 255] : [128, 128, 255, 255], (y * SW + x) * 4);
  return o;
};

/** A stubbed world with the source map (sidecar with or without normals) for saveDerivedDepth. */
function world({ normals = true, broken = false } = {}) {
  const uploads = new Map(), loads = [], reads = [], remembered = [];
  const blobs = new Map();
  const nBlob = new Blob([new Uint8Array([1])]);
  blobs.set(nBlob, { rgba: srcNormals(), w: SW, h: SH });
  const side = { v: 2, source: SRC_IMG, depth: SRC.depth, engine: "generative", size: [SW, SH], ...(normals ? { normals: { path: SRC.normals, encoding: "nb3", decode: "x", size: [SW, SH] } } : {}) };
  const deps = {
    io: {
      ensureDir: async () => {}, sleep: async () => {}, list: async () => new Set(),
      upload: async (dir, file) => { const p = `${dir}/${file.name}`; uploads.set(p, new Uint8Array(await file.arrayBuffer())); return { path: p }; }
    },
    index: { keyOf: (p) => p, lookup: async () => null, remember: async (k, info) => { remembered.push({ k, info }); return true; } },
    readJson: async (p) => { reads.push(p); if (p === SRC.meta) return structuredClone(side); throw new Error(`404 ${p}`); },
    loadImage: async (p) => { loads.push(p); if (p === SRC.normals && !broken) return { blob: nBlob }; throw new Error(`unexpected load ${p}`); },
    decode: async (b) => blobs.get(b),
    now: () => 1_800_000_000_000
  };
  const sidecar = (r) => JSON.parse(new TextDecoder().decode(uploads.get(r.metaPath)));
  return { deps, uploads, loads, reads, remembered, sidecar };
}

await test("nb3 normalsPng: `out` = the warp's output size (a crop), each component gets its index; a wrong size throws", async () => {
  const seen = [];
  const crop = (F, w, h, c) => { seen.push([w, h, c]); return P.cropMap(F, w, h, { x: 0, y: 0, s: 20 }, 10); };
  const r = await N3.normalsPng(srcNormals(), SW, SH, SW, SH, undefined, { warp: crop, out: [10, 10] });
  assert.deepEqual(seen, [[SW, SH, 0], [SW, SH, 1], [SW, SH, 2]]);
  const dv = new DataView(r.bytes.buffer, r.bytes.byteOffset);
  assert.deepEqual([dv.getUint32(16), dv.getUint32(20), r.bytes[24], r.bytes[25]], [10, 10, 8, 2]);
  await assert.rejects(N3.normalsPng(srcNormals(), SW, SH, SW, SH, undefined, { warp: crop }), /not 40 x 30/);
  // without a warp `out` is ignored (the generation path is unchanged)
  const plain = await N3.normalsPng(srcNormals(), SW, SH, SW, SH, undefined, { out: [10, 10] });
  assert.deepEqual([new DataView(plain.bytes.buffer, plain.bytes.byteOffset).getUint32(16)], [SW]);
});

await test("token crop (pipeline): the token's map gets the same crop of the portrait map's normals, own name, recorded", async () => {
  const w = world();
  const cut = { x: 4, y: 2, s: 24 }, n = 16;
  const D = P.cropMap(new Float32Array(SW * SH).fill(0.5), SW, SH, cut, n);
  const fn = (F, fw, fh) => P.cropMap(F, fw, fh, cut, n);
  const r = await RUN.saveDerivedDepth({ path: "worlds/x/hero-token.webp", D, w: n, h: n, from: SRC.depth, crop: cut, normals: { w: SW, h: SH, fn }, deps: w.deps });
  const nPath = r.depthPath.replace(/_depth\.png$/, "_normals.png");
  assert.equal(r.normalsPath, nPath);
  const m = w.sidecar(r);
  assert.deepEqual([m.engine, m.from, m.normals.path, m.normals.encoding, m.normals.size, m.normals.from], ["crop", SRC.depth, nPath, "nb3", [n, n], SRC.normals]);
  assert.equal(m.normals.warped, undefined);
  const want = await N3.normalsPng(srcNormals(), SW, SH, SW, SH, undefined, { warp: fn, out: [n, n] });
  assert.deepEqual(Array.from(w.uploads.get(nPath)), Array.from(want.bytes), "byte for byte the crop of the source normals");
  // the crop keeps directions (no flip, no rotation): the token's left columns lie in the portrait's left half -> facing right
  const px = pngRGB(w.uploads.get(nPath));
  assert.ok(1 - (2 * px[(8 * n + 1) * 3]) / 255 > 0.5, "token px (1, 8) faces right");
  assert.ok(Math.abs(1 - (2 * px[(8 * n + 14) * 3]) / 255) < 0.05 && (2 * px[(8 * n + 14) * 3 + 2]) / 255 - 1 > 0.95, "token px (14, 8) faces the camera");
  assert.deepEqual(w.remembered.map((x) => x.info.depth), [r.depthPath]);
});

await test("composite: depth formula unchanged; weights 0 where the figure is behind the plane; normals blended onto (0,0,1)", async () => {
  const w = 24, h = 18, n = w * h;
  const D = new Float32Array(n), A = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; D[i] = x < 12 ? 0.8 : 0.1; A[i] = x > 3 && x < 20 && y > 3 && y < 14 ? 1 : 0; }
  const bgDepth = 0.3;
  // the formula before the refactor, kept here as the reference
  const Wt0 = BG.featherWeight(A, w, h, BG.featherPx(w, h));
  const old = Float32Array.from(D, (d, i) => bgDepth + (Math.max(bgDepth, Math.min(1, Math.max(0, d))) - bgDepth) * Wt0[i]);
  assert.deepEqual(Array.from(BG.compositeDepth(D, A, w, h, { bgDepth })), Array.from(old));
  const { Wt, p } = BG.compositeWeights(D, A, w, h, { bgDepth });
  assert.equal(p, bgDepth);
  for (let i = 0; i < n; i++) if (D[i] <= bgDepth) assert.equal(Wt[i], 0);
  assert.ok(Wt.some((v) => v > 0.99));
  const F0 = new Float32Array(n).fill(0.6), F2 = new Float32Array(n).fill(0.8);
  const x = BG.compositeNormal(F0, Wt, 0), z = BG.compositeNormal(F2, Wt, 2);
  for (let i = 0; i < n; i++) {
    if (Wt[i] === 0) { assert.equal(x[i], 0); assert.equal(z[i], 1); }
    if (Wt[i] === 1) { assert.ok(Math.abs(x[i] - 0.6) < 1e-6 && Math.abs(z[i] - 0.8) < 1e-6); }
  }
});

await test("composite (background flow): the composite's map gets the figure map's normals blended like the depth, recorded", async () => {
  const wd = world();
  const D = new Float32Array(SW * SH).fill(0.7), A = new Float32Array(SW * SH);
  for (let y = 5; y < 25; y++) for (let x = 5; x < 35; x++) A[y * SW + x] = 1;
  const Dc = BG.compositeDepth(D, A, SW, SH, { bgDepth: 0 });
  const { Wt } = BG.compositeWeights(D, A, SW, SH, { bgDepth: 0 });
  const fn = (F, _w, _h, c) => BG.compositeNormal(F, Wt, c);
  const r = await RUN.saveDerivedDepth({ path: "worlds/x/hero-composite.webp", D: Dc, w: SW, h: SH, from: SRC.depth, engine: "composite", normals: { w: SW, h: SH, fn }, deps: wd.deps });
  const m = wd.sidecar(r);
  assert.deepEqual([m.engine, m.normals.from, m.normals.size], ["composite", SRC.normals, [SW, SH]]);
  const want = await N3.normalsPng(srcNormals(), SW, SH, SW, SH, undefined, { warp: fn, out: [SW, SH] });
  assert.deepEqual(Array.from(wd.uploads.get(r.normalsPath)), Array.from(want.bytes));
  // the background (weight 0) faces the camera; the figure's middle keeps its own normal (left half: facing right)
  const px = pngRGB(wd.uploads.get(r.normalsPath));
  const at = (x, y) => { const i = (y * SW + x) * 3; return [1 - (2 * px[i]) / 255, (2 * px[i + 1]) / 255 - 1, (2 * px[i + 2]) / 255 - 1]; };
  assert.ok(at(1, 1)[2] > 0.98 && Math.abs(at(1, 1)[0]) < 0.02, `background ${at(1, 1)}`);
  assert.ok(at(12, 15)[0] > 0.5, `figure ${at(12, 15)}`);
});

await test("no `normals` given, or a source without normals: nothing read, no normals (as before); unreadable file: map saved without", async () => {
  const D = new Float32Array(16).fill(0.5);
  const a = world();
  const r1 = await RUN.saveDerivedDepth({ path: "worlds/x/t1.webp", D, w: 4, h: 4, from: SRC.depth, deps: a.deps });
  assert.deepEqual([a.reads.length, a.loads.length, "normals" in a.sidecar(r1), r1.normalsPath], [0, 0, false, undefined]);
  const b = world({ normals: false });
  const fn = (F, fw, fh) => P.cropMap(F, fw, fh, { x: 0, y: 0, s: 4 }, 4);
  const r2 = await RUN.saveDerivedDepth({ path: "worlds/x/t2.webp", D, w: 4, h: 4, from: SRC.depth, normals: { w: SW, h: SH, fn }, deps: b.deps });
  assert.deepEqual([b.loads.length, "normals" in b.sidecar(r2), [...b.uploads.keys()].some((p) => p.endsWith("_normals.png"))], [0, false, false]);
  const c = world({ broken: true });
  const r3 = await RUN.saveDerivedDepth({ path: "worlds/x/t3.webp", D, w: 4, h: 4, from: SRC.depth, normals: { w: SW, h: SH, fn }, deps: c.deps });
  assert.ok(r3.depthPath && r3.normalsError && !("normals" in c.sidecar(r3)));
});

await test("upscale relink: the upscaled picture points at the SAME map file, so normalsOf finds the same normals (nothing to copy)", async () => {
  const { relinkDepth } = await import("../scripts/scene/scene-map.mjs");
  const db = new Map([["maps/a.webp", { depth: SRC.depth, format: "png16", mask: null, sidecar: true, rev: 5 }]]);
  const index = { keyOf: (p) => p, lookup: async (k) => db.get(k) ?? null, remember: async (k, info) => { db.set(k, info); return true; } };
  assert.equal(await relinkDepth("maps/a.webp", "maps/a-up.webp", { index }), true);
  const wd = world();
  const a = await RUN.normalsOfMap(db.get("maps/a.webp").depth, { readJson: wd.deps.readJson });
  const b = await RUN.normalsOfMap(db.get("maps/a-up.webp").depth, { readJson: wd.deps.readJson });
  assert.deepEqual(b, a);
  assert.equal(b.path, SRC.normals);
});

await test("wiring: pipeline crop and background composite pass the depth's own geometry to saveDerivedDepth", () => {
  assert.match(read("scripts/pipeline/pipeline-run.mjs"), /saveDerivedDepth\(\{ path, D, w: n, h: n, from: M\.from, crop: rect, normals: \{ w: M\.w, h: M\.h, fn: \(F, fw, fh\) => cropMap\(F, fw, fh, cut, n\) \} \}\)/);
  assert.match(read("scripts/pipeline/pipeline-run.mjs"), /const D = cropMap\(M\.D, M\.w, M\.h, cut, n\);/);
  const bg = read("scripts/background/background-flow.mjs");
  assert.match(bg, /compositeWeights\(fd\.D, Am, Dw, Dh, \{ bgDepth: bg\.depth \}\)/);
  assert.match(bg, /engine: "composite", normals: \{ w: Dw, h: Dh, fn: \(F, _w, _h, c\) => compositeNormal\(F, Wt, c\) \}/);
});

rmSync(tmp, { recursive: true, force: true });
console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
