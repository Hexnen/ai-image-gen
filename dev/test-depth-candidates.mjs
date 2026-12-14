// D235-D238 (owner, 2026-12-01): kept paid depth pictures in ai-image-gen/_candidates/depth are emptied (tombstones) once
// nothing can use them: a saved map's sidecar names the picture AND the image's active map is not an unwarped generative
// version made from it. "Align to picture" and "Save again" skip an emptied picture (HEAD size <= 1024 B, or a 1x1
// picture) and fall back to the saved map instead of "The stored picture could not be read." / a flat 1x1 map.
// Pure Node, stubbed Foundry I/O: no paid call, no key, no network, no download.
// Run from the module folder: node dev/test-depth-candidates.mjs
import assert from "node:assert/strict";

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

const { depthPathsFor, encodeDepthPng16 } = await import("../scripts/depth/post.mjs");
const RUN = await import("../scripts/depth/run.mjs");
const C = await import("../scripts/depth/candidates.mjs").catch(() => ({}));
const { normalizeDepth } = await import("../scripts/depth-settings.mjs");
const UP = await import("../scripts/upscale/upscale-core.mjs");

const DIR = "ai-image-gen/_candidates/depth";
const W = 120, H = 180;
function figure(w, h, { dx = 0, dy = 0, s = 1 } = {}) {
  const D = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let u = (x + 0.5) / w, v = (y + 0.5) / h;
    u = (u - 0.5 - dx) / s + 0.5; v = (v - 0.5 - dy) / s + 0.5;
    let d = 0.08 + 0.1 * v;
    const torso = ((u - 0.5) / 0.17) ** 2 + ((v - 0.52) / 0.22) ** 2 < 1;
    const head = ((u - 0.5) / 0.08) ** 2 + ((v - 0.2) / 0.07) ** 2 < 1;
    if (torso) d = 0.6 + 0.15 * (1 - Math.abs(u - 0.5) * 4);
    if (head) d = 0.8;
    D[y * w + x] = d;
  }
  return D;
}
const toRGBA = (D, w = W) => { const o = new Uint8ClampedArray(D.length * 4); for (let i = 0; i < D.length; i++) { const v = Math.round(D[i] * 255); o.set([v, v, v, 255], i * 4); } return o; };
const REF = figure(W, H);
const KEY = "worlds/x/hero.webp", KEY2 = "worlds/x/villain.webp";
const gen = (key, t) => depthPathsFor(key, { engine: "generative", run: t.toString(36) });
const candOf = (key, t, ext = "png") => `${DIR}/${depthPathsFor(key).stem}.${t.toString(36)}.${ext}`;
const BRO = depthPathsFor(KEY, { engine: "browser", run: (1000).toString(36) });

/**
 * Stub world. `maps` = [{key, t, warped?, candidate?: bool|string, saved?: Float32Array}] generative versions with sidecars;
 * `cands` = [{path, size, pic?}] files in the candidate folder; `active` = key -> depth path of the active map.
 */
async function world({ maps = [], cands = [], active = {}, browserMap = true } = {}) {
  const files = new Map(), sidecars = new Map(), sizes = new Map(), blobs = new Map();
  const uploads = new Map(), remembered = [], tombs = [], loads = [];
  const mk = (rgba, w, h) => { const b = new Blob([new Uint8Array([blobs.size])], { type: "image/png" }); blobs.set(b, { rgba, w, h }); return b; };
  const srcBlob = mk(toRGBA(REF), W, H), refBlob = mk(toRGBA(REF), W, H);
  for (const m of maps) {
    const p = gen(m.key, m.t);
    files.set(p.depth, await encodeDepthPng16(m.saved ?? REF, W, H));
    sidecars.set(p.meta, { v: 2, source: m.key, depth: p.depth, run: p.run, engine: "generative", encoding: { format: "png16", mask: null }, generated: [W, H],
      candidate: m.candidate === false ? null : typeof m.candidate === "string" ? m.candidate : candOf(m.key, m.t), post: { normalize: false, flyingPixels: false, guided: false, edgeSnap: 0, smoothPx: 0, gamma: 1 },
      ...(m.warped ? { align: { status: "aligned", warped: true } } : { align: { status: "ok", warped: false } }), model: "GPT Image (openai)" });
  }
  const candBlobs = new Map();
  for (const c of cands) { sizes.set(c.path, c.size); candBlobs.set(c.path, c.pic === "tomb" ? mk(new Uint8ClampedArray(4), 1, 1) : mk(toRGBA(c.pic ?? figure(W, H, { dx: 0.05, s: 1.06 })), W, H)); }
  const dirOf = (p) => p.slice(0, p.lastIndexOf("/"));
  const deps = {
    io: {
      ensureDir: async () => {},
      list: async (dir) => {
        if (dir === DIR) return new Set([...sizes.keys()]);
        const out = new Set([...files.keys(), ...sidecars.keys(), ...uploads.keys()].filter((p) => dirOf(p) === dir));
        if (browserMap && dir === dirOf(BRO.depth)) { out.add(BRO.depth); }
        return out;
      },
      size: async (p) => (sizes.has(p) ? sizes.get(p) : null),
      tombstone: async (p) => { tombs.push(p); sizes.set(p, 68); candBlobs.set(p, mk(new Uint8ClampedArray(4), 1, 1)); return { path: p }; },
      upload: async (dir, file) => {
        const p = `${dir}/${file.name}`;
        if (files.has(p) || sidecars.has(p)) throw new Error(`overwrote ${p}`);
        const b = new Uint8Array(await file.arrayBuffer());
        uploads.set(p, b);
        if (p.endsWith("_depth.json")) sidecars.set(p, JSON.parse(new TextDecoder().decode(b)));
        if (p.endsWith("_depth.png")) files.set(p, b);
        return { path: p };
      },
      sleep: async () => {}
    },
    index: {
      keyOf: (p) => p,
      lookup: async (k) => (active[k] ? { depth: active[k], format: "png16", sidecar: true } : null),
      remember: async (k, info) => { remembered.push({ k, info }); active[k] = info.depth; return true; },
      entries: () => Object.keys(active).map((k) => ({ image: k, depth: active[k] }))
    },
    loadImage: async (p) => {
      loads.push(p);
      if (p === KEY || p === KEY2) return { ...blobs.get(srcBlob), blob: srcBlob };
      if (candBlobs.has(p)) return { blob: candBlobs.get(p) };
      if (p === BRO.depth) return { blob: refBlob };
      throw new Error(`unexpected load ${p}`);
    },
    loadBytes: async (p) => { loads.push(p); if (files.has(p)) return files.get(p); throw new Error(`unexpected bytes ${p}`); },
    readJson: async (p) => { if (sidecars.has(p)) return structuredClone(sidecars.get(p)); throw new Error(`404 ${p}`); },
    decode: async (b) => blobs.get(b),
    engine: {
      probeWebGPU: async () => ({ ok: false }), isCached: async () => false, isLoaded: () => false,
      estimateDepth: async () => { throw new Error("no model run"); }, figureMask: async () => { throw new Error("no mask run"); }
    },
    now: () => 1_800_000_000_000
  };
  return { deps, uploads, remembered, tombs, loads, active, sizes };
}
const depth = normalizeDepth({ engine: "generative", gen: { align: true } });
const BIG = 900_000;

// ---------- the rule (pure) ----------
await test("parseCandidate: only <stem>.<run>.<ext> directly in _candidates/depth", () => {
  assert.equal(typeof C.parseCandidate, "function", "candidates.mjs exists");
  const p = C.parseCandidate(candOf(KEY, 2000));
  assert.deepEqual([p.stem, p.run, p.rev, p.ext], [depthPathsFor(KEY).stem, (2000).toString(36), 2000, "png"]);
  assert.equal(C.parseCandidate(`${DIR}/sub/${depthPathsFor(KEY).stem}.abc.png`), null);
  assert.equal(C.parseCandidate(`ai-image-gen/_candidates/batch1/x.abc.png`), null, "batch candidates are not ours");
  assert.equal(C.parseCandidate(`modules/moinens-talking-heads/raw/x.abc.png`), null, "a Talking Heads raw picture is never touched");
  assert.equal(C.CANDIDATE_TOMB_MAX_BYTES, UP.TOMB_MAX_BYTES, "same tombstone size as the upscale tiles");
});

await test("candidateDecision: keep a failed run's picture, the active unwarped version's picture, unknown images; empty the rest", () => {
  const cand = candOf(KEY, 2000), g = gen(KEY, 2000);
  const side = { candidate: cand };
  const activeUnwarped = { run: g.run, meta: { candidate: cand, align: { warped: false } } };
  const activeWarped = { run: g.run, meta: { candidate: cand, align: { warped: true } } };
  const D = (o) => C.candidateDecision({ cand, key: KEY, size: BIG, ...o });
  assert.deepEqual(D({ active: activeUnwarped, sidecars: [side] }), { clear: false, why: "active-unwarped" });
  assert.deepEqual(D({ active: { run: g.run, meta: null }, sidecars: [side] }), { clear: false, why: "active-unwarped" }, "no sidecar: the run name decides, as in realign");
  assert.deepEqual(D({ active: activeWarped, sidecars: [side] }), { clear: true, why: "used" });
  assert.deepEqual(D({ active: null, sidecars: [side] }), { clear: true, why: "used" }, "active map not generative (a browser run replaced it)");
  assert.deepEqual(D({ active: { run: gen(KEY, 3000).run, meta: { candidate: candOf(KEY, 3000) } }, sidecars: [side] }), { clear: true, why: "used" }, "a newer paid run is active");
  assert.deepEqual(D({ active: null, sidecars: [] }), { clear: false, why: "no-saved-map" }, "a failed paid run: Save again must still work");
  assert.deepEqual(D({ active: null, sidecars: [{ candidate: candOf(KEY, 9) }] }), { clear: false, why: "no-saved-map" });
  assert.deepEqual(D({ key: null, sidecars: [side] }), { clear: false, why: "no-image" });
  assert.deepEqual(D({ key: KEY2, sidecars: [side] }), { clear: false, why: "no-image" }, "stem must be the image's");
  assert.deepEqual(D({ size: 68, sidecars: [side] }), { clear: false, why: "already-empty" });
});

// ---------- the sweep ----------
await test("sweep: empties used pictures only (warped active / replaced), keeps the active unwarped, failed-run and foreign ones", async () => {
  assert.equal(typeof RUN.sweepDepthCandidates, "function");
  const A = candOf(KEY, 2000), B = candOf(KEY2, 3000), Cf = candOf(KEY, 4000), U = `${DIR}/someone-else-png-0000000000.${(5000).toString(36)}.png`, T = candOf(KEY2, 1500);
  const w = await world({
    maps: [{ key: KEY, t: 2000, warped: true }, { key: KEY2, t: 3000 }, { key: KEY2, t: 1500 }],
    cands: [{ path: A, size: BIG }, { path: B, size: BIG }, { path: Cf, size: BIG }, { path: U, size: BIG }, { path: T, size: 68 }],
    active: { [KEY]: gen(KEY, 2000).depth, [KEY2]: gen(KEY2, 3000).depth }
  });
  const r = await RUN.sweepDepthCandidates({ deps: w.deps });
  assert.deepEqual(w.tombs, [A], JSON.stringify(r.results));
  assert.equal(r.cleared, 1); assert.equal(r.bytes, BIG);
  const why = Object.fromEntries(r.results.map((x) => [x.path, x.why]));
  assert.equal(why[B], "active-unwarped");
  assert.equal(why[Cf], "no-saved-map");
  assert.equal(why[U], "no-image");
  assert.equal(why[T], "already-empty");
  // the active map of KEY2 switches to a browser map: its picture is not needed any more
  w.active[KEY2] = depthPathsFor(KEY2, { engine: "browser", run: "zz" }).depth;
  await RUN.sweepDepthCandidates({ keys: [KEY2], deps: w.deps });
  assert.deepEqual(w.tombs, [A, B]);
});

await test("sweep: not a GM = nothing; no tombstone I/O (old callers / tests) = nothing", async () => {
  const A = candOf(KEY, 2000);
  const w = await world({ maps: [{ key: KEY, t: 2000, warped: true }], cands: [{ path: A, size: BIG }], active: { [KEY]: gen(KEY, 2000).depth } });
  game.user.isGM = false;
  try { assert.equal((await RUN.sweepDepthCandidates({ deps: w.deps })).cleared, 0); } finally { game.user.isGM = true; }
  const { tombstone, ...noTomb } = w.deps.io;
  assert.equal((await RUN.sweepDepthCandidates({ deps: { ...w.deps, io: noTomb } })).cleared, 0);
  assert.deepEqual(w.tombs, []);
});

// ---------- fallbacks ----------
await test("realign: an emptied picture (HEAD <= 1024 B) is skipped: the saved map is the source, no error", async () => {
  const A = candOf(KEY, 2000);
  const w = await world({ maps: [{ key: KEY, t: 2000, saved: figure(W, H, { dx: -0.04, s: 0.95 }) }], cands: [{ path: A, size: 68, pic: "tomb" }], active: { [KEY]: gen(KEY, 2000).depth } });
  const r = await RUN.realignDepth({ path: KEY, depth, deps: w.deps });
  assert.equal(r.realign.from, "map");
  assert.ok(!w.loads.includes(A), "the tombstone is not even downloaded");
});

await test("realign: a 1x1 picture without a size from the server is treated as emptied too (no flat map from it)", async () => {
  const A = candOf(KEY, 2000);
  const w = await world({ maps: [{ key: KEY, t: 2000, saved: figure(W, H, { dx: -0.04, s: 0.95 }) }], cands: [{ path: A, size: null, pic: "tomb" }], active: { [KEY]: gen(KEY, 2000).depth } });
  const r = await RUN.realignDepth({ path: KEY, depth, deps: w.deps });
  assert.equal(r.realign.from, "map");
  assert.equal(r.candidatePath, undefined);
});

await test("realign from the kept picture -> warped version active -> the picture is emptied right after (D237)", async () => {
  const A = candOf(KEY, 2000);
  const w = await world({ maps: [{ key: KEY, t: 2000, saved: figure(W, H, { dx: 0.05, s: 1.06 }) }], cands: [{ path: A, size: BIG }], active: { [KEY]: gen(KEY, 2000).depth } });
  const r = await RUN.realignDepth({ path: KEY, depth, deps: w.deps });
  assert.equal(r.realign.from, "candidate");
  assert.equal(r.realign.saved, true, r.align?.summary);
  assert.deepEqual(w.tombs, [A]);
  assert.equal(r.candidates.cleared, 1);
});

await test("Save again (recover) with an emptied picture: the saved map made from it becomes the map again, no new file", async () => {
  const A = candOf(KEY, 2000);
  const w = await world({ maps: [{ key: KEY, t: 2000, warped: true }], cands: [{ path: A, size: 68, pic: "tomb" }], active: { [KEY]: BRO.depth } });
  const r = await RUN.runDepth({ path: KEY, depth, recover: { candidatePath: A, cost: 0.02, model: "GPT Image (openai)" }, noDownload: true, deps: w.deps });
  assert.equal(r.depthPath, gen(KEY, 2000).depth);
  assert.equal(r.recovered, true); assert.equal(r.cost, 0);
  assert.ok(r.notes.includes("recoveredSavedMap"), r.notes.join());
  assert.equal(w.uploads.size, 0, "nothing written");
  assert.deepEqual(w.remembered.map((x) => x.info.depth), [gen(KEY, 2000).depth]);
  assert.equal(r.depth.length, W * H, "preview data");
  assert.ok(!w.loads.includes(A));
});

await test("Save again with an emptied picture and no saved map from it: a clear error, not 'could not be read' / a flat map", async () => {
  const A = candOf(KEY, 2000);
  const w = await world({ cands: [{ path: A, size: null, pic: "tomb" }], active: {} });
  await assert.rejects(RUN.runDepth({ path: KEY, depth, recover: { candidatePath: A }, noDownload: true, deps: w.deps }), (e) => e.code === "candidateEmptied");
  assert.equal(w.uploads.size, 0);
});

await test("Save again with a real kept picture still saves a new map (unchanged) and keeps the picture while that map is unwarped and active", async () => {
  const A = candOf(KEY, 2000);
  const w = await world({ cands: [{ path: A, size: BIG, pic: REF }], active: {}, browserMap: false });
  const r = await RUN.runDepth({ path: KEY, depth, recover: { candidatePath: A }, noDownload: true, deps: w.deps });
  assert.ok(r.depthPath?.startsWith(depthPathsFor(KEY).prefix + "generative-"), r.depthPath);
  assert.ok(w.uploads.has(r.depthPath));
  assert.equal(r.align?.warped, false);
  assert.deepEqual(w.tombs, [], "the active unwarped map may still be aligned from its picture");
});

console.log(`test-depth-candidates: ${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
