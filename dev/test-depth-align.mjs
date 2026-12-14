// 2026-11-29: alignment check + registration of generative depth maps (scripts/depth/align.mjs, run.mjs alignGenerative).
// Pure Node with synthetic figures and stubbed Foundry I/O: NO paid call (mock provider), NO key, NO network.
// Covers: the exact distance transform, Otsu, IoU / boundary distance, a shifted / scaled / bent map aligned within the
// limits, an aligned map left untouched, a map of another figure measured and WARNED (never rejected), the edge-only
// check, tiny images, the reference-map pick, and runDepth: generative map aligned against the browser map of the same
// image (sidecar + notes), a hopeless map still saved and applied with a warning, the browser engine untouched.
// Run from the module folder: node dev/test-depth-align.mjs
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
const { depthPathsFor } = await import("../scripts/depth/post.mjs");
const { runDepth, referenceMapPath, alignGenerative } = await import("../scripts/depth/run.mjs");
const { normalizeDepth } = await import("../scripts/depth-settings.mjs");

// ---------------------------------------------------------------- synthetic figure
/** Depth of a simple figure (head, torso, two arms, legs) on a dark background; `t` moves/scales/bends it. */
function figure(w, h, { dx = 0, dy = 0, s = 1, bend = 0, armOut = 0 } = {}) {
  const D = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let u = (x + 0.5) / w, v = (y + 0.5) / h;
    u = (u - 0.5 - dx) / s + 0.5 + bend * Math.sin(v * Math.PI * 2); v = (v - 0.5 - dy) / s + 0.5;
    let d = 0.08 + 0.1 * v;                                                    // background
    const torso = ((u - 0.5) / 0.17) ** 2 + ((v - 0.52) / 0.22) ** 2 < 1;
    const head = ((u - 0.5) / 0.08) ** 2 + ((v - 0.2) / 0.07) ** 2 < 1;
    const armL = Math.abs(u - (0.27 - armOut)) < 0.05 && v > 0.33 && v < 0.75;
    const armR = Math.abs(u - (0.73 + armOut)) < 0.05 && v > 0.33 && v < 0.75;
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

// ---------------------------------------------------------------- primitives
await test("edt = brute-force Euclidean distance; empty set = Infinity", () => {
  const w = 17, h = 11, B = new Uint8Array(w * h);
  for (const [x, y] of [[2, 3], [15, 9], [8, 0]]) B[y * w + x] = 1;
  const D = AL.edt(B, w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const want = Math.min(Math.hypot(x - 2, y - 3), Math.hypot(x - 15, y - 9), Math.hypot(x - 8, y));
    assert.ok(Math.abs(D[y * w + x] - want) < 1e-4, `${x},${y}: ${D[y * w + x]} vs ${want}`);
  }
  assert.equal(AL.edt(new Uint8Array(6), 3, 2)[0], Infinity);
});

await test("otsu splits a two-level map; iou / boundaryDistance of a mask with itself and a shifted copy", () => {
  const { M, t } = AL.depthFigure(REF);
  assert.ok(t > 0.15 && t < 0.6, `threshold ${t}`);
  assert.equal(AL.iou(M, M), 1);
  assert.deepEqual(AL.boundaryDistance(M, M, W, H), { mean: 0, p95: 0 });
  const S = AL.depthFigure(figure(W, H, { dx: 4 / W })).M;
  const bd = AL.boundaryDistance(M, S, W, H);
  assert.ok(bd.mean > 1 && bd.mean <= 4.01, `mean ${bd.mean}`);
  assert.ok(AL.iou(M, S) < 0.95);
});

// ---------------------------------------------------------------- alignDepth
await test("an aligned map is left untouched (status ok, same array)", () => {
  const D = figure(W, H);
  const r = AL.alignDepth(D, W, H, { ref: { depth: REF } });
  assert.equal(r.status, "ok");
  assert.equal(r.warped, false);
  assert.equal(r.D, D);
});

for (const [name, t] of [["shifted 5%", { dx: 0.05, dy: -0.02 }], ["scaled 1.1", { s: 1.1, dx: 0.01 }], ["bent", { bend: 0.02 }], ["arms out", { armOut: 0.03 }]]) {
  await test(`a ${name} map is aligned onto the picture's figure (depth reference and mask reference)`, () => {
    const D = figure(W, H, t);
    const mask = AL.depthFigure(REF).M;
    for (const ref of [{ depth: REF }, { mask }]) {
      const r = AL.alignDepth(D, W, H, { ref });
      assert.equal(r.status, "aligned", `${name} ${Object.keys(ref)[0]}: ${AL.alignSummary(r)}`);
      assert.ok(r.warped && r.D !== D);
      assert.ok(r.after.iou > r.before.iou && r.after.iou >= AL.ALIGN_LIMITS.goodIoU, AL.alignSummary(r));
      assert.ok(r.after.edge <= AL.ALIGN_LIMITS.goodEdge);
      assert.ok(r.field.fold <= AL.ALIGN_LIMITS.maxFold);
      // 2026-12-09: r.warp replays the same warp on another layer of the picture (NB3's normals): exactly the map's own result
      assert.deepEqual(Array.from(AL.warpFull(D, W, H, ...r.warp.args)), Array.from(r.D));
      // the warp moves values, it never invents new ones
      let lo = Infinity, hi = -Infinity; for (const v of r.D) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
      assert.ok(lo >= 0.08 - 1e-6 && hi <= 0.8 + 1e-6);
    }
  });
}

await test("a map of ANOTHER figure is warned about, never rejected: D returned, numbers given", () => {
  // a wide blob with no head / arms where the reference has a figure
  const other = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) other[y * W + x] = (((x / W - 0.3) / 0.25) ** 2 + ((y / H - 0.75) / 0.2) ** 2 < 1) ? 0.9 : 0.1;
  const r = AL.alignDepth(other, W, H, { ref: { depth: REF } });
  assert.equal(r.status, "warn", AL.alignSummary(r));
  assert.ok(r.D instanceof Float32Array && r.D.length === W * H);
  assert.ok(r.before.iou < AL.ALIGN_LIMITS.goodIoU);
  assert.match(AL.alignSummary(r), /IoU 0\.\d{3}, edge \d+\.\d px/);
});

await test("a top-down MAP with no figure in common with the reference is left untouched (the \"pokoj\" case)", () => {
  const blocks = (w, h, at) => { const D = new Float32Array(w * h).fill(0.1); for (const [x0, y0, x1, y1] of at) for (let y = Math.round(y0 * h); y < y1 * h; y++) for (let x = Math.round(x0 * w); x < x1 * w; x++) D[y * w + x] = 0.9; return D; };
  const gen = blocks(W, H, [[0.05, 0.05, 0.4, 0.3], [0.6, 0.05, 0.95, 0.25], [0.05, 0.75, 0.3, 0.95]]);
  const ref = blocks(W, H, [[0.3, 0.35, 0.75, 0.7]]);
  const r = AL.alignDepth(gen, W, H, { ref: { depth: ref } });
  assert.equal(r.D, gen);
  assert.equal(r.warped, false); assert.equal(r.status, "warn"); assert.equal(r.reason, "noCommonFigure"); assert.equal(r.after, null);
});

await test("a warp is refused when it stretches / shifts too far or moves the outlines further off (pokoj's recorded numbers)", () => {
  const id = { kx: 1, ky: 1, dx: 0, dy: 0 };
  const before = { iou: 0.262, edge: 0.0882 }, after = { iou: 0.563, edge: 0.1055 };
  assert.equal(AL.acceptWarp(before, after, { kx: 1.1525, ky: 0.805, dx: 0.0025, dy: -0.1225 }), "implausible");
  assert.equal(AL.acceptWarp(before, after, id), "worseEdges");
  assert.equal(AL.acceptWarp(before, { iou: 0.27, edge: 0.0882 * 1.2 }, id), "noGain");
  assert.equal(AL.acceptWarp({ iou: 0.939, edge: 0.013 }, { iou: 0.985, edge: 0.007 }, { kx: 0.979, ky: 0.978, dx: -0.007, dy: -0.007 }), null);
});

await test("a map scaled far beyond a re-draw is not stretched onto the reference", () => {
  const D = figure(W, H, { s: 1.35 });
  const r = AL.alignDepth(D, W, H, { ref: { depth: REF } });
  assert.equal(r.warped, false, AL.alignSummary(r)); assert.equal(r.D, D); assert.equal(r.status, "warn");
});

await test("no reference: edge check only (warns on a gross shift, never warps); tiny or flat picture = unchecked", () => {
  const L = REF; // the 'picture' is the figure itself: its edges are the silhouette
  const ok = AL.alignDepth(figure(W, H), W, H, { L });
  assert.equal(ok.status, "ok"); assert.equal(ok.reason, "edgesOnly"); assert.equal(ok.warped, false);
  const off = AL.alignDepth(figure(W, H, { dx: 0.2 }), W, H, { L });   // gross only: the edge check is weak (notes)
  assert.equal(off.status, "warn"); assert.equal(off.warped, false);
  assert.equal(AL.alignDepth(figure(20, 30), 20, 30, { ref: { depth: figure(20, 30) } }).status, "unchecked");
  assert.equal(AL.alignDepth(figure(W, H), W, H, {}).status, "unchecked");
});

// ---------------------------------------------------------------- run.mjs
await test("referenceMapPath: newest local-engine map of THIS image; generative maps and other images ignored", () => {
  const key = "worlds/x/hero.webp";
  const p = (engine, t) => depthPathsFor(key, { engine, run: t.toString(36) }).depth;
  const other = depthPathsFor("worlds/x/villain.webp", { engine: "browser", run: (9e12).toString(36) }).depth;
  const listed = new Set([p("browser", 1000), p("browser", 5000), p("generative", 9000), other, p("browser", 3000).replace("_depth.png", "_depth.json")]);
  assert.equal(referenceMapPath(key, listed), p("browser", 5000));
  assert.equal(referenceMapPath(key, new Set([p("generative", 1)])), null);
});

/** runDepth with a mock provider: `cand` = the depth picture the "image model" returns; `refMap` = browser map on disk. */
function harness({ cand, refMap = null, key = "worlds/x/hero.webp" }) {
  const uploads = new Map(), remembered = [];
  const blobs = new Map();
  const mk = (D, w, h) => { const b = new Blob([new Uint8Array([blobs.size])], { type: "image/png" }); blobs.set(b, { rgba: toRGBA(D), w, h }); return b; };
  const srcBlob = mk(REF, W, H), candBlob = mk(cand, W, H);
  const refPath = refMap ? depthPathsFor(key, { engine: "browser", run: (1000).toString(36) }).depth : null;
  const refBlob = refMap ? mk(refMap, W, H) : null;
  let paid = 0;
  const deps = {
    io: {
      ensureDir: async () => {},
      list: async () => new Set(refPath ? [refPath] : []),
      upload: async (dir, file) => { uploads.set(`${dir}/${file.name}`, new Uint8Array(await file.arrayBuffer())); return { path: `${dir}/${file.name}` }; },
      sleep: async () => {}
    },
    index: { keyOf: (p) => p, remember: async (k, info) => { remembered.push({ k, info }); return true; } },
    loadImage: async (p) => {
      if (p === key) return { ...blobs.get(srcBlob), blob: srcBlob };
      if (p === refPath) return { blob: refBlob };
      throw new Error(`unexpected load ${p}`);
    },
    decode: async (b) => blobs.get(b),
    engine: { probeWebGPU: async () => ({ ok: false }), isCached: async () => true, estimateDepth: async () => { throw new Error("no local model in this test"); }, figureMask: async () => ({ A: null }) },
    genDeps: {
      estimate: () => ({ display: 0.0067, source: "table", n: 0 }),
      execute: async () => { paid++; return { candidates: [{ blob: candBlob, cost: 0 }], cost: 0 }; }
    },
    now: () => 1_800_000_000_000
  };
  return { deps, uploads, remembered, key, get paid() { return paid; } };
}
const genDepth = () => normalizeDepth({ engine: "generative", gen: { align: true } });
const meta = (h, r) => JSON.parse(new TextDecoder().decode(h.uploads.get(r.metaPath)));

await test("runDepth: a shifted generative map is aligned against the browser map of the same image (mock provider)", async () => {
  const h = harness({ cand: figure(W, H, { dx: 0.05, s: 1.06 }), refMap: REF });
  const r = await runDepth({ path: h.key, depth: genDepth(), ui: { confirmPaid: async () => true }, deps: h.deps });
  assert.equal(h.paid, 1);
  assert.ok(r.notes.includes("aligned"), r.notes.join());
  assert.equal(r.align.status, "aligned");
  assert.equal(r.align.reference, "map");
  assert.ok(r.align.after.iou >= AL.ALIGN_LIMITS.goodIoU, r.align.summary);
  assert.ok(r.timings.alignMs >= 0);
  const m = meta(h, r);
  assert.equal(m.align.status, "aligned");
  assert.equal(m.align.referencePath, depthPathsFor(h.key, { engine: "browser", run: (1000).toString(36) }).depth);
  assert.equal(h.remembered.length, 1, "the aligned map is applied");
});

await test("runDepth: a map that cannot be aligned is STILL saved and applied, with a warning carrying the numbers", async () => {
  warned.length = 0;
  const blob = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) blob[y * W + x] = (((x / W - 0.3) / 0.25) ** 2 + ((y / H - 0.75) / 0.2) ** 2 < 1) ? 0.9 : 0.1;
  const h = harness({ cand: blob, refMap: REF });
  const r = await runDepth({ path: h.key, depth: genDepth(), ui: { confirmPaid: async () => true }, deps: h.deps });
  assert.ok(r.notes.includes("alignWarn"), r.notes.join());
  assert.ok(r.depthPath && h.uploads.has(r.depthPath), "saved");
  assert.equal(h.remembered[0]?.info.depth, r.depthPath, "applied (no fallback to another map)");
  assert.equal(meta(h, r).align.status, "warn");
  assert.match(r.align.summary, /IoU/);
  assert.equal(warned.length, 1, "a visible warning");
  assert.equal(warned[0].o?.permanent, true);
});

await test("runDepth: no reference on disk and no local model = edge check on the picture (notes say so); nothing thrown", async () => {
  const h = harness({ cand: figure(W, H) });
  const r = await runDepth({ path: h.key, depth: genDepth(), ui: { confirmPaid: async () => true }, deps: h.deps });
  assert.equal(r.align.reference, "none");
  assert.equal(r.align.reason, "edgesOnly");
  assert.ok(r.notes.includes("alignOk"));
});

await test("alignGenerative: a cached local model is used as the reference when nothing else exists; a figure mask wins over everything", async () => {
  const img = { rgba: toRGBA(REF), w: W, h: H };
  const D = figure(W, H, { dx: 0.04 });
  let runs = 0;
  const E = { isCached: async () => true, estimateDepth: async (plan) => { runs++; assert.deepEqual(plan.fallbacks, []); return { D: REF }; } };
  const plan = { primary: { repo: "r", dtype: "fp16", label: "Local", task: "depth-estimation" } };
  const io = { list: async () => new Set() };
  const a = await alignGenerative({ D, img, key: "worlds/x/hero.webp", mask: null, plan, E, io, load: null, decode: null });
  assert.equal(a.info.reference, "local"); assert.equal(runs, 1); assert.equal(a.note, "aligned");
  const b = await alignGenerative({ D, img, key: "worlds/x/hero.webp", mask: AL.depthFigure(REF).M, plan, E, io, load: null, decode: null });
  assert.equal(b.info.reference, "mask"); assert.equal(runs, 1, "no model run with a mask");
  // not cached: no download for a check, falls to the edge check
  const c = await alignGenerative({ D, img, key: "worlds/x/hero.webp", mask: null, plan, E: { ...E, isCached: async () => false }, io, load: null, decode: null });
  assert.equal(c.info.reference, "none"); assert.equal(runs, 1);
});

await test("runDepth: a generative map is NOT aligned unless the tick says so (default off)", async () => {
  assert.equal(normalizeDepth({ engine: "generative" }).gen.align, false);
  const h = harness({ cand: figure(W, H, { dx: 0.05, s: 1.06 }), refMap: REF });
  const r = await runDepth({ path: h.key, depth: normalizeDepth({ engine: "generative" }), ui: { confirmPaid: async () => true }, deps: h.deps });
  assert.equal(r.align, undefined);
  assert.ok(!r.notes.some((n) => n.startsWith("align")), r.notes.join());
});

await test("runDepth: the browser engine is never aligned", async () => {
  const h = harness({ cand: REF });
  h.deps.engine = { ...h.deps.engine, probeWebGPU: async () => ({ ok: false }), estimateDepth: async () => ({ D: REF, step: { label: "Small", resolution: 518 }, errors: [] }) };
  const d = normalizeDepth({ engine: "browser", model: "da2-small" });
  const r = await runDepth({ path: h.key, depth: d, ui: { confirmPaid: async () => true }, deps: h.deps });
  assert.equal(r.align, undefined);
  assert.ok(!r.notes.some((n) => n.startsWith("align")));
});

console.log(`\n${passed} passed`);
