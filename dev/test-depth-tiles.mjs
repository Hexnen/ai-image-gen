// api.depth v3 (2026-12-04): the tiled depth run of big maps (scripts/depth/tiles.mjs) and the scene-map relink
// (scripts/scene/scene-map.mjs relinkDepth). Pure Node, synthetic arrays. Run: node dev/test-depth-tiles.mjs
import assert from "node:assert/strict";
import { planDepthTiles, cropRgba, tileWeights, fitTile, tileBlend, fitSide, TILE_MAX } from "../scripts/depth/tiles.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

await test("small pictures run whole, big maps get overlapping tiles that cover everything", () => {
  assert.equal(planDepthTiles(700, 700, 518), null);
  const p = planDepthTiles(2304, 4096, 518);
  assert.ok(p && p.tiles.length > 1 && p.tiles.length <= TILE_MAX);
  assert.equal(p.side, 1166, "2.25 model sides (TILE_FACTOR, 2026-12-06)");
  const cov = new Uint8Array(2304 * 4096);
  for (const t of p.tiles) { assert.ok(t.x >= 0 && t.y >= 0 && t.x + t.w <= 2304 && t.y + t.h <= 4096); for (let y = Math.ceil(t.y / 7) * 7; y < t.y + t.h; y += 7) for (let x = Math.ceil(t.x / 7) * 7; x < t.x + t.w; x += 7) cov[y * 2304 + x] = 1; }
  let miss = 0; for (let y = 0; y < 4096; y += 7) for (let x = 0; x < 2304; x += 7) if (!cov[y * 2304 + x]) miss++;
  assert.equal(miss, 0);
  // a huge picture is capped at TILE_MAX tiles (bigger tiles)
  const q = planDepthTiles(16000, 16000, 252);
  assert.ok(q.tiles.length <= TILE_MAX && q.side > 504);
  // 2026-12-06: the scene map at 770 px (MAP_DEPTH_DEFAULTS) on a 4605 x 3072 map read at 4096 = the comparison's 3 x 2 tiles
  const m = planDepthTiles(4096, 2733, 770);
  assert.deepEqual([m.side, m.nx, m.ny, m.tiles.length], [1733, 3, 2, 6]);
});

await test("crop, weights, fit", () => {
  const rgba = new Uint8ClampedArray(4 * 4 * 4).map((_, i) => i);
  const c = cropRgba(rgba, 4, { x: 1, y: 2, w: 2, h: 2 });
  assert.deepEqual([...c.slice(0, 4)], [36, 37, 38, 39]);
  const wts = tileWeights({ x: 0, y: 0, w: 10, h: 10 }, 20, 10, 4);
  assert.equal(wts.wx[0], 1);                 // the picture's border keeps full weight
  assert.ok(wts.wx[9] < 0.2 && wts.wx[5] === 1);   // a ramp towards the neighbour
  // G = 2 T + 0.1 is found again
  const W = 8, r = { x: 0, y: 0, w: 8, h: 8 }, T = new Float32Array(64).map((_, i) => (i % 8) / 8 + Math.floor(i / 8) / 16);
  const G = T.map((t) => 2 * t + 0.1);
  const f = fitTile(T, G, W, r, tileWeights(r, 8, 8, 2), 1);
  assert.ok(Math.abs(f.a - 2) < 1e-5 && Math.abs(f.b - 0.1) < 1e-5);
  assert.equal(fitTile(new Float32Array(64).fill(0.5), G, W, r, tileWeights(r, 8, 8, 2), 1), null);   // flat tile: keep G
  assert.equal(fitTile(T, T.map((t) => 1 - t), W, r, tileWeights(r, 8, 8, 2), 1), null);            // inverted: keep G
});

await test("blend: tiles with their own scale / offset fuse into the global map without seams", () => {
  const W = 64, H = 32, G = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) G[y * W + x] = Math.sin(x / 9) * 0.3 + y / 64;
  const tiles = [{ x: 0, y: 0, w: 40, h: 32 }, { x: 24, y: 0, w: 40, h: 32 }];
  const b = tileBlend(G, W, H, 16);
  for (const [k, r] of tiles.entries()) {
    const T = new Float32Array(r.w * r.h);
    for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) T[y * r.w + x] = (G[(r.y + y) * W + r.x + x] - 0.05 * (k + 1)) / (k + 2);   // own scale + offset
    b.add(T, r);
  }
  const { D, used } = b.result();
  assert.equal(used, 2);
  let worst = 0; for (let i = 0; i < D.length; i++) worst = Math.max(worst, Math.abs(D[i] - G[i]));
  assert.ok(worst < 1e-4, `max error ${worst}`);
});

await test("fitSide keeps the shape", () => {
  assert.deepEqual(fitSide(4320, 7680, 4096), { w: 2304, h: 4096, scale: 4096 / 7680 });
  assert.deepEqual(fitSide(1000, 800, 4096), { w: 1000, h: 800, scale: 1 });
});

await test("relinkDepth: an upscaled picture gets the old picture's map, never over its own", async () => {
  globalThis.foundry ??= { utils: { mergeObject: (a, b) => Object.assign(a, b), deepClone: (o) => structuredClone(o), getProperty: (o, k) => k.split(".").reduce((v, p) => v?.[p], o), setProperty: () => true, debounce: (f) => f }, applications: { api: {}, handlebars: {} }, data: { fields: {} } };
  globalThis.Hooks ??= { on: () => 0, once: () => 0, callAll: () => true, off: () => {} };
  globalThis.game = { i18n: { has: () => false, localize: (k) => k, format: (k) => k }, user: { isGM: true }, settings: { get: () => ({}) } };
  const { relinkDepth } = await import("../scripts/scene/scene-map.mjs");
  const store = new Map([["maps/a.webp", { depth: "maps/a_depth.png", format: "png16", mask: null, sidecar: true, rev: 5 }]]);
  const index = { keyOf: (s) => s, lookup: async (s) => store.get(s) ?? null, remember: async (s, info) => { store.set(s, info); return true; } };
  assert.equal(await relinkDepth("maps/a.webp", "maps/a-up.webp", { index }), true);
  assert.equal(store.get("maps/a-up.webp").depth, "maps/a_depth.png");
  assert.equal(store.get("maps/a-up.webp").rev, 5);
  store.set("maps/b-up.webp", { depth: "own.png" });
  store.set("maps/b.webp", { depth: "old.png" });
  assert.equal(await relinkDepth("maps/b.webp", "maps/b-up.webp", { index }), false);
  assert.equal(store.get("maps/b-up.webp").depth, "own.png");
  assert.equal(await relinkDepth("maps/none.webp", "maps/x.webp", { index }), false);
});

console.log(`${passed} passed`);
