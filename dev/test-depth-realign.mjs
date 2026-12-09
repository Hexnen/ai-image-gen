// 2026-11-29: "Align to picture" for an EXISTING generative depth map (scripts/depth/run.mjs realignDepth /
// activeGenerativeMap / candidateFor). Pure Node, stubbed Foundry I/O: NO paid call (no generation code is even
// reachable: no genDeps), NO key, NO network, NO download (the engine stub fails on any model run).
// Covers: which maps count as generative, source = kept paid picture vs the saved 16-bit map, a NEW map version (the
// original name is never written), applied through the index, sidecar `realign`, a map already lined up / without a
// reference / not improvable = nothing written (warning when still off), a map already warped at generation is not
// re-warped from its raw picture, errors for no map / not generative; 2026-12-09: the map's NB3 normals go with the new
// version (the same warp, byte for byte the generation path), a broken normals file leaves them out, no normals = unchanged.
// Run from the module folder: node dev/test-depth-realign.mjs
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
const warned = [];
globalThis.ui = { notifications: { warn: (m, o) => warned.push({ m, o }) } };

const AL = await import("../scripts/depth/align.mjs");
const { depthPathsFor, encodeDepthPng16 } = await import("../scripts/depth/post.mjs");
const RUN = await import("../scripts/depth/run.mjs");
const { realignDepth, activeGenerativeMap, candidateFor, DEPTH_CANDIDATE_DIR } = RUN;
const { normalizeDepth } = await import("../scripts/depth-settings.mjs");
const PC = await import("../scripts/parallax/parallax-core.mjs");

/** Same synthetic figure as test-depth-align.mjs. */
function figure(w, h, { dx = 0, dy = 0, s = 1 } = {}) {
  const D = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let u = (x + 0.5) / w, v = (y + 0.5) / h;
    u = (u - 0.5 - dx) / s + 0.5; v = (v - 0.5 - dy) / s + 0.5;
    let d = 0.08 + 0.1 * v;
    const torso = ((u - 0.5) / 0.17) ** 2 + ((v - 0.52) / 0.22) ** 2 < 1;
    const head = ((u - 0.5) / 0.08) ** 2 + ((v - 0.2) / 0.07) ** 2 < 1;
    const armL = Math.abs(u - 0.27) < 0.05 && v > 0.33 && v < 0.75;
    const armR = Math.abs(u - 0.73) < 0.05 && v > 0.33 && v < 0.75;
    const legs = (Math.abs(u - 0.43) < 0.06 || Math.abs(u - 0.57) < 0.06) && v > 0.65 && v < 0.97;
    if (torso || legs) d = 0.6 + 0.15 * (1 - Math.abs(u - 0.5) * 4);
    if (armL || armR) d = 0.75;
    if (head) d = 0.8;
    D[y * w + x] = d;
  }
  return D;
}
const toRGBA = (D) => { const o = new Uint8ClampedArray(D.length * 4); for (let i = 0; i < D.length; i++) { const v = Math.round(D[i] * 255); o.set([v, v, v, 255], i * 4); } return o; };
const W = 120, H = 180;
const REF = figure(W, H);
const KEY = "worlds/x/hero.webp";
const run = (engine, t) => depthPathsFor(KEY, { engine, run: t.toString(36) });
const GEN = run("generative", 2000), BRO = run("browser", 1000);
const CAND = `${DEPTH_CANDIDATE_DIR}/${depthPathsFor(KEY).stem}.${(2000).toString(36)}.png`;

/**
 * Stubbed world: the picture, an optional browser map (reference), the active generative map (saved 16-bit file +
 * sidecar), an optional kept candidate picture.
 */
async function world({ saved, cand = null, refMap = REF, meta = {}, activeEngine = "generative", normals = null } = {}) {
  const uploads = new Map(), remembered = [], blobs = new Map(), loads = [];
  const mk = (D) => { const b = new Blob([new Uint8Array([blobs.size])], { type: "image/png" }); blobs.set(b, { rgba: toRGBA(D), w: W, h: H }); return b; };
  const srcBlob = mk(REF), candBlob = cand ? mk(cand) : null, refBlob = refMap ? mk(refMap) : null;
  // 2026-12-09: the map's NB3 normals (an RGBA picture at the map's size, recorded in its sidecar); "broken" = unreadable file
  let normalsBlob = null;
  if (normals && normals !== "broken") { normalsBlob = new Blob([new Uint8Array([blobs.size])], { type: "image/png" }); blobs.set(normalsBlob, { rgba: normals, w: W, h: H }); }
  if (normals) meta = { ...meta, normals: { path: GEN.normals, encoding: "nb3", decode: "x", size: [W, H], generated: [W, H], facing: 0.5, candidate: null } };
  const active = activeEngine === "generative" ? GEN : BRO;
  const files = new Map([[GEN.depth, await encodeDepthPng16(saved, W, H)]]);
  const sidecars = new Map([[GEN.meta, { v: 2, source: KEY, depth: GEN.depth, run: GEN.run, engine: "generative", model: "GPT Image (openai)", dtype: "low", encoding: { format: "png16", mask: null }, generated: [W, H], candidate: cand ? CAND : null, post: { normalize: true, lowPct: 1, highPct: 99, flyingPixels: true, guided: true, edgeSnap: 1, dilatePx: 3, smoothPx: 3, gamma: 0.8 }, ...meta }],
    [BRO.meta, { v: 2, source: KEY, depth: BRO.depth, engine: "browser", encoding: { format: "png16" } }]]);
  const dirFiles = new Set([GEN.depth, GEN.meta, ...(refMap ? [BRO.depth, BRO.meta] : [])]);
  const deps = {
    io: {
      ensureDir: async () => {},
      list: async (dir) => (dir === DEPTH_CANDIDATE_DIR ? new Set(cand ? [CAND] : []) : new Set(dirFiles)),
      upload: async (dir, file) => {
        const p = `${dir}/${file.name}`;
        if (files.has(p) || sidecars.has(p)) throw new Error(`overwrote ${p}`);
        uploads.set(p, new Uint8Array(await file.arrayBuffer()));
        return { path: p };
      },
      sleep: async () => {}
    },
    index: {
      keyOf: (p) => p,
      lookup: async (k) => (k === KEY ? { depth: active.depth, format: "png16", sidecar: true } : null),
      remember: async (k, info) => { remembered.push({ k, info }); return true; }
    },
    loadImage: async (p) => {
      loads.push(p);
      if (p === KEY) return { ...blobs.get(srcBlob), blob: srcBlob };
      if (p === CAND && candBlob) return { blob: candBlob };
      if (p === BRO.depth && refBlob) return { blob: refBlob };
      if (p === GEN.normals && normalsBlob) return { blob: normalsBlob };
      throw new Error(`unexpected load ${p}`);
    },
    loadBytes: async (p) => { loads.push(p); if (files.has(p)) return files.get(p); throw new Error(`unexpected bytes ${p}`); },
    readJson: async (p) => { if (sidecars.has(p)) return structuredClone(sidecars.get(p)); throw new Error(`404 ${p}`); },
    decode: async (b) => blobs.get(b),
    engine: {
      probeWebGPU: async () => ({ ok: false }), isCached: async () => false, isLoaded: () => false,
      estimateDepth: async () => { throw new Error("no model run in a realign test"); }, figureMask: async () => { throw new Error("no mask run"); }
    },
    now: () => 1_800_000_000_000
  };
  return { deps, uploads, remembered, loads };
}
const depth = normalizeDepth({ engine: "generative" });
const sidecarOf = (w, r) => JSON.parse(new TextDecoder().decode(w.uploads.get(r.metaPath)));
const decodeUpload = async (w, p) => PC.depthFromPng(await PC.decodePng(w.uploads.get(p)), { hint: "png16" }).D;

await test("activeGenerativeMap: generative active map found (sidecar engine), browser map = null, explicit depthPath", async () => {
  const w = await world({ saved: REF });
  const m = await activeGenerativeMap(KEY, { index: w.deps.index, readJson: w.deps.readJson });
  assert.equal(m.depthPath, GEN.depth);
  assert.equal(m.metaPath, GEN.meta);
  assert.equal(m.meta.engine, "generative");
  const b = await world({ saved: REF, activeEngine: "browser" });
  assert.equal(await activeGenerativeMap(KEY, { index: b.deps.index, readJson: b.deps.readJson }), null);
  assert.equal((await activeGenerativeMap(KEY, { index: b.deps.index, readJson: b.deps.readJson, depthPath: GEN.depth })).depthPath, GEN.depth);
  // no sidecar readable: the W6-R name still says generative
  const n = await activeGenerativeMap(KEY, { index: w.deps.index, readJson: async () => { throw new Error("404"); } });
  assert.equal(n.depthPath, GEN.depth); assert.equal(n.meta, null);
});

await test("candidateFor: sidecar candidate when listed, else found by run name, else null", () => {
  const map = { run: GEN.run, meta: { candidate: CAND } };
  assert.equal(candidateFor(KEY, map, new Set([CAND])), CAND);
  assert.equal(candidateFor(KEY, { run: GEN.run, meta: {} }, new Set([CAND])), CAND);
  assert.equal(candidateFor(KEY, map, new Set()), null);
  assert.equal(candidateFor(KEY, { run: `${GEN.run}-2`, meta: null }, new Set([CAND])), CAND, "a -2 run keeps the picture of its run");
});

await test("from the kept paid picture: aligned to the browser map, NEW version saved + applied, original untouched", async () => {
  warned.length = 0;
  const cand = figure(W, H, { dx: 0.05, s: 1.06 });
  const w = await world({ saved: cand, cand });
  // 2026-12-09: the new version is announced like any saved map, with the version it replaces (Map Parallax follows it)
  const hooks = [], prevHooks = globalThis.Hooks;
  globalThis.Hooks = { callAll: (name, data) => hooks.push([name, data]) };
  let r;
  try { r = await realignDepth({ path: KEY, depth, deps: w.deps }); } finally { globalThis.Hooks = prevHooks; }
  assert.deepEqual(hooks.filter((h) => h[0] === "moinensAiGen.depthSaved").map((h) => h[1]), [{ key: KEY, depth: r.depthPath, format: r.format, of: GEN.depth }]);
  assert.equal(r.realign.from, "candidate");
  assert.equal(r.realign.saved, true);
  assert.equal(r.realign.of, GEN.depth);
  assert.equal(r.align.reference, "map");
  assert.equal(r.align.status, "aligned", r.align.summary);
  assert.ok(r.align.after.iou > r.align.before.iou);
  assert.ok(r.notes.includes("realignCandidate") && r.notes.includes("aligned"), r.notes.join());
  assert.notEqual(r.depthPath, GEN.depth);
  assert.ok(r.depthPath.startsWith(depthPathsFor(KEY).prefix + "generative-"), r.depthPath);
  assert.ok(!w.uploads.has(GEN.depth) && !w.uploads.has(GEN.meta), "original never written");
  assert.deepEqual(w.remembered.map((x) => x.info.depth), [r.depthPath], "the new version is the active map");
  const m = sidecarOf(w, r);
  assert.equal(m.engine, "generative");
  assert.deepEqual(m.realign.of, GEN.depth);
  assert.equal(m.realign.from, "candidate");
  assert.equal(m.align.status, "aligned");
  assert.equal(m.candidate, CAND);
  assert.equal(r.cost, 0);
  assert.equal(warned.length, 0);
  assert.ok(!w.loads.includes(GEN.depth), "the saved map is not needed when the picture is kept");
});

await test("from the saved 16-bit map (picture gone): warped values only (no second post-processing), saved as a new version", async () => {
  const saved = figure(W, H, { dx: -0.04, dy: 0.02, s: 0.95 });
  const w = await world({ saved });
  const r = await realignDepth({ path: KEY, depth, deps: w.deps });
  assert.equal(r.realign.from, "map");
  assert.ok(w.loads.includes(GEN.depth));
  assert.ok(r.notes.includes("realignMap"), r.notes.join());
  assert.equal(r.realign.saved, true, r.align.summary);
  assert.ok(r.align.after.iou >= AL.ALIGN_LIMITS.goodIoU, r.align.summary);
  assert.equal(r.postSteps, undefined, "no post-processing of an already processed map");
  const out = await decodeUpload(w, r.depthPath);
  let lo = 1, hi = 0;
  for (const v of out) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
  // the warp only moves values (bilinear): the range stays the saved map's (0.08..0.8), no normalisation / gamma
  assert.ok(lo >= 0.075 && hi <= 0.805, `range ${lo}..${hi}`);
  assert.equal(sidecarOf(w, r).realign.from, "map");
});

await test("a map that already lines up: nothing written, active map stays (note realignSame)", async () => {
  const w = await world({ saved: REF });
  const r = await realignDepth({ path: KEY, depth, deps: w.deps });
  assert.equal(r.realign.saved, false);
  assert.ok(r.notes.includes("realignSame"), r.notes.join());
  assert.equal(r.depthPath, undefined);
  assert.equal(w.uploads.size, 0);
  assert.equal(w.remembered.length, 0);
});

await test("no reference map and no cached local model: edge check only, nothing written, note says how to get one", async () => {
  const w = await world({ saved: figure(W, H, { dx: 0.05 }), refMap: null });
  const r = await realignDepth({ path: KEY, depth, deps: w.deps });
  assert.equal(r.align.reference, "none");
  assert.ok(r.notes.includes("realignNoRef"), r.notes.join());
  assert.equal(w.uploads.size, 0);
});

await test("a map of another figure: never thrown away silently; saved with a warning, or (no gain) kept with a warning", async () => {
  warned.length = 0;
  const blob = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) blob[y * W + x] = (((x / W - 0.3) / 0.25) ** 2 + ((y / H - 0.75) / 0.2) ** 2 < 1) ? 0.9 : 0.1;
  const w = await world({ saved: blob });
  const r = await realignDepth({ path: KEY, depth, deps: w.deps });
  assert.equal(r.align.status, "warn", r.align.summary);
  assert.equal(warned.length, 1, "visible warning");
  assert.equal(warned[0].o?.permanent, true);
  if (r.realign.saved) assert.ok(r.notes.includes("alignWarn") && w.remembered.length === 1);
  else assert.ok(r.notes.includes("realignNoGain") && w.remembered.length === 0);
});

await test("a map already warped at generation: the saved map is the source (the raw picture would only repeat the warp)", async () => {
  const cand = figure(W, H, { dx: 0.05 });
  const w = await world({ saved: REF, cand, meta: { align: { status: "aligned", warped: true, summary: "x" } } });
  const r = await realignDepth({ path: KEY, depth, deps: w.deps });
  assert.equal(r.realign.from, "map");
  assert.equal(r.realign.previous, "aligned");
  assert.ok(!w.loads.includes(CAND));
  assert.equal(r.realign.saved, false);
});

await test("errors: no generative map / an explicit browser map; no paid code path exists (no genDeps given)", async () => {
  const b = await world({ saved: REF, activeEngine: "browser" });
  await assert.rejects(realignDepth({ path: KEY, depth, deps: b.deps }), (e) => e.code === "realignNoMap");
  await assert.rejects(realignDepth({ path: KEY, depthPath: BRO.depth, depth, deps: b.deps }), (e) => e.code === "realignNotGenerative");
});

// ---------- 2026-12-09: the map's NB3 normals go with the new version (owner: "why do we drop normals when we have them") ----------
const N3 = await import("../scripts/depth/nb3.mjs");
const { readPng } = await import("./png-node.mjs");
const { writeFileSync, mkdtempSync, rmSync } = await import("node:fs");
const os = await import("node:os"), pathMod = await import("node:path");
const tmp = mkdtempSync(pathMod.join(os.tmpdir(), "aigen-realign-normals-"));
/** Normals tied to a map's figure: tilted right-facing (nx 0.6, nz 0.8) where the map is near (> 0.5), facing the camera elsewhere. */
const normalsOn = (D) => { const o = new Uint8ClampedArray(D.length * 4); for (let i = 0; i < D.length; i++) o.set(D[i] > 0.5 ? [51, 128, 230, 255] : [128, 128, 255, 255], i * 4); return o; };
const readUpload = (w, p) => { const f = pathMod.join(tmp, `n${Math.random().toString(36).slice(2)}.png`); writeFileSync(f, w.uploads.get(p)); return readPng(f); };
/** Tilted-normals mask of a decoded normals PNG (nx > 0.3), the figure mask of a depth map (> 0.5), their IoU. */
const tilted = (px) => { const M = new Uint8Array(px.length / 4); for (let i = 0; i < M.length; i++) M[i] = 1 - (2 * px[i * 4]) / 255 > 0.3 ? 1 : 0; return M; };
const fig = (D) => Uint8Array.from(D, (v) => (v > 0.5 ? 1 : 0));
const iouOf = (a, b) => { let i = 0, u = 0; for (let k = 0; k < a.length; k++) { i += a[k] & b[k]; u += a[k] | b[k]; } return u ? i / u : 1; };

for (const from of ["map", "candidate"]) {
  await test(`normals carried (${from}): the new version's normals get exactly the depth's warp, own name, recorded; old file untouched`, async () => {
    const off = figure(W, H, { dx: -0.04, dy: 0.02, s: 0.95 });
    const w = await world({ saved: off, cand: from === "candidate" ? off : null, normals: normalsOn(off) });
    // the real align module, with the warp it chose kept for the check below
    let chosen = null;
    w.deps.align = { ...AL, alignDepth: (...a) => (chosen = AL.alignDepth(...a)) };
    const r = await realignDepth({ path: KEY, depth, deps: w.deps });
    assert.equal(r.realign.from, from);
    assert.equal(r.realign.saved, true, r.align.summary);
    const m = sidecarOf(w, r);
    const nPath = r.depthPath.replace(/_depth\.png$/, "_normals.png");
    assert.equal(r.normalsPath, nPath);
    assert.deepEqual([m.normals.path, m.normals.encoding, m.normals.size, m.normals.from, m.normals.warped], [nPath, "nb3", [W, H], GEN.normals, true]);
    assert.equal((await RUN.normalsOfMap(r.depthPath, { readJson: async (p) => { if (p === r.metaPath) return m; throw new Error("404"); } })).path, nPath, "Map Parallax's api.depthMaps.normalsOf finds them");
    assert.ok(!r.notes.includes("normalsFailed"), r.notes.join());
    assert.ok(w.uploads.has(nPath) && !w.uploads.has(GEN.normals), "new normals file; the old one is never written");
    assert.ok(w.loads.includes(GEN.normals));
    // byte for byte the generation-time path (nb3 normalsPng + align warpFull) with the warp the depth got
    assert.ok(chosen?.warp, "a warp was used");
    const want = await N3.normalsPng(normalsOn(off), W, H, W, H, undefined, { warp: (F, fw, fh) => AL.warpFull(F, fw, fh, ...chosen.warp.args) });
    assert.deepEqual(Array.from(w.uploads.get(nPath)), Array.from(want.bytes));
    const n = readUpload(w, nPath);
    assert.deepEqual([n.w, n.h], [W, H]);
    for (let i = 0; i < n.px.length; i += 4 * 97) {
      const x = 1 - (2 * n.px[i]) / 255, y = (2 * n.px[i + 1]) / 255 - 1, z = (2 * n.px[i + 2]) / 255 - 1;
      assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 0.02, `|n| ${Math.hypot(x, y, z)}`);
    }
    // the normals moved WITH the depth: their tilted figure sits on the new map's figure, not on the old one
    const T = tilted(n.px), onNew = iouOf(T, fig(r.depth)), onOld = iouOf(T, fig(off));
    assert.ok(onNew > 0.9 && onNew > onOld + 0.03, `IoU new ${onNew.toFixed(3)} old ${onOld.toFixed(3)}`);
  });
}

await test("normals file unreadable: the new version is saved WITHOUT normals (never the stale old record), note normalsFailed", async () => {
  const w = await world({ saved: figure(W, H, { dx: -0.04, dy: 0.02, s: 0.95 }), normals: "broken" });
  const r = await realignDepth({ path: KEY, depth, deps: w.deps });
  assert.equal(r.realign.saved, true);
  assert.ok(r.notes.includes("normalsFailed") && r.normalsError, r.notes.join());
  assert.equal(sidecarOf(w, r).normals, undefined);
  assert.equal(r.normalsPath, undefined);
});

await test("a map without normals: realign unchanged (no normals file read or written, no normals in the sidecar)", async () => {
  const w = await world({ saved: figure(W, H, { dx: -0.04, dy: 0.02, s: 0.95 }) });
  const r = await realignDepth({ path: KEY, depth, deps: w.deps });
  assert.equal(r.realign.saved, true);
  assert.ok(!w.loads.some((p) => /_normals\.png$/.test(p)));
  assert.ok(![...w.uploads.keys()].some((p) => /_normals\.png$/.test(p)));
  assert.ok(!("normals" in sidecarOf(w, r)));
  assert.ok(!r.notes.includes("normalsFailed"));
});
rmSync(tmp, { recursive: true, force: true });

console.log(`\n${passed} passed`);
