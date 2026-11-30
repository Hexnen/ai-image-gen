// 2026-11-30 character pipeline, phase 2: pure rules of the background composite (scripts/background/background-core.mjs).
// Settings, framing (fill / fit / tile, scale, offset), drag / wheel, colour composite, depth plane + feather, key
// colour flattening, per-actor storage rules. No Foundry, no network. Run from the module folder: node dev/test-background.mjs
import assert from "node:assert/strict";
const B = await import("../scripts/background/background-core.mjs");

let n = 0;
const t = (name, fn) => { try { fn(); n++; } catch (e) { console.error(`FAIL ${name}`); throw e; } };
const near = (a, b, eps = 1e-6, msg = "") => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b}`);

t("normalizeBackground: defaults, clamps, base", () => {
  assert.deepEqual(B.normalizeBackground(null), { src: "", fit: "cover", scale: 1, x: 0, y: 0, dim: 0, depth: 0, light: "" });
  assert.equal(B.normalizeBackground({ light: "  rainy\n neon alley " }).light, "rainy neon alley", "D9 light (phase 3)");
  assert.equal(B.normalizeBackground({}, { light: "dusk" }).light, "dusk");
  const b = B.normalizeBackground({ src: "  a/b.webp ", fit: "bogus", scale: 99, x: -5, y: "0.25", dim: 3, depth: -1 });
  assert.equal(b.src, "a/b.webp"); assert.equal(b.fit, "cover"); assert.equal(b.scale, 4); assert.equal(b.x, -1);
  assert.equal(b.y, 0.25); assert.equal(b.dim, 0.8); assert.equal(b.depth, 0);
  assert.equal(B.normalizeBackground({ scale: "" }, { scale: 2, fit: "tile" }).scale, 2, "empty string falls to the base");
  assert.equal(B.normalizeBackground({}, { fit: "tile" }).fit, "tile");
  assert.equal(B.hasTexture({ src: "x.png" }), true); assert.equal(B.hasTexture({}), false);
});

t("backgroundRect: cover fills, contain fits, centred, offset by share of the frame", () => {
  // square texture 100x100 into a 2:3 frame 200x300
  let r = B.backgroundRect({ fit: "cover" }, 100, 100, 200, 300);
  assert.deepEqual([r.dw, r.dh], [300, 300]); assert.equal(r.dx, -50); assert.equal(r.dy, 0); assert.equal(r.tile, false);
  r = B.backgroundRect({ fit: "contain" }, 100, 100, 200, 300);
  assert.deepEqual([r.dw, r.dh, r.dx, r.dy], [200, 200, 0, 50]);
  r = B.backgroundRect({ fit: "cover", scale: 2, x: 0.1, y: -0.2 }, 100, 100, 200, 300);
  assert.deepEqual([r.dw, r.dh], [600, 600]);
  near(r.dx, (200 - 600) / 2 + 20); near(r.dy, (300 - 600) / 2 - 60);
  // cover always covers the frame at scale 1 (any aspect)
  for (const [tw, th] of [[50, 400], [400, 50], [123, 77]]) {
    const c = B.backgroundRect({ fit: "cover" }, tw, th, 200, 300);
    assert.ok(c.dx <= 1e-9 && c.dy <= 1e-9 && c.dx + c.dw >= 200 - 1e-9 && c.dy + c.dh >= 300 - 1e-9, `${tw}x${th}`);
  }
  // Fill never shows an edge: a big offset stops at the texture's border; Fit and a texture smaller than the frame do not
  r = B.backgroundRect({ fit: "cover", y: 0.5 }, 300, 200, 200, 200);
  assert.equal(r.dy, 0); near(r.dx, -50);
  r = B.backgroundRect({ fit: "cover", x: -1 }, 300, 200, 200, 200);
  near(r.dx, -100);
  r = B.backgroundRect({ fit: "cover", scale: 0.5, x: 0.2 }, 100, 100, 200, 200);
  near(r.dx, 50 + 40);
  r = B.backgroundRect({ fit: "contain", y: 0.25 }, 100, 100, 200, 200);
  near(r.dy, 50);
  // degenerate sizes do not throw
  assert.equal(B.backgroundRect({}, 0, 0, 200, 300).dw, 200);
});

t("tile: natural size times scale, first tile at or left/above the corner, tiles cover the frame", () => {
  const r = B.backgroundRect({ fit: "tile", scale: 0.5, x: 0.13 }, 64, 64, 200, 300);
  assert.equal(r.tile, true); assert.equal(r.dw, 32);
  assert.ok(r.dx <= 0 && r.dx > -32 && r.dy <= 0 && r.dy > -32);
  const tiles = B.tileOrigins(r, 200, 300);
  const maxX = Math.max(...tiles.map((o) => o.x)) + r.dw, maxY = Math.max(...tiles.map((o) => o.y)) + r.dh;
  assert.ok(maxX >= 200 && maxY >= 300);
  // every frame pixel column is inside a tile
  for (let x = 0; x < 200; x += 7) assert.ok(tiles.some((o) => o.x <= x && x < o.x + r.dw));
  // offset that is a whole tile = the same tiling
  const r2 = B.backgroundRect({ fit: "tile", scale: 0.5, x: 0.13 + 32 / 200 }, 64, 64, 200, 300);
  near(r2.dx, r.dx, 1e-9); near(r2.dy, r.dy, 1e-9);
  // absurdly small tiles are refused instead of drawing millions
  assert.deepEqual(B.tileOrigins({ tile: true, dx: 0, dy: 0, dw: 0.1, dh: 0.1 }, 4000, 4000), []);
});

t("drag + wheel: offset by preview share, clamped; wheel ×1.1", () => {
  assert.deepEqual(B.dragOffset({ x: 0, y: 0 }, 50, -30, 200, 300), { x: 0.25, y: -0.1 });
  assert.deepEqual(B.dragOffset({ x: 0.9 }, 100, 0, 100, 100), { x: 1, y: 0 });
  near(B.wheelScale({ scale: 1 }, -100), 1.1, 1e-3); near(B.wheelScale({ scale: 1 }, 100), 0.909, 1e-3);
  assert.equal(B.wheelScale({ scale: 4 }, -1), 4); assert.equal(B.wheelScale({ scale: 0.1 }, 1), 0.1);
});

t("compositeRGBA: figure over background, dim, contain band = black, opaque out", () => {
  const bg = new Uint8ClampedArray([200, 100, 50, 255,  200, 100, 50, 255,  10, 10, 10, 0]);
  const fig = new Uint8ClampedArray([255, 255, 255, 255,  0, 0, 0, 0,  0, 0, 255, 128]);
  const out = B.compositeRGBA(bg, fig, 3, { dim: 0.5 });
  assert.deepEqual([...out.slice(0, 4)], [255, 255, 255, 255], "opaque figure wins");
  assert.deepEqual([...out.slice(4, 8)], [100, 50, 25, 255], "background darkened by half");
  // half-transparent blue over a transparent (band) background: blue * 0.5 over black
  assert.deepEqual([...out.slice(8, 12)], [0, 0, 128, 255]);
  assert.ok(out.every((v, i) => i % 4 !== 3 || v === 255));
});

t("featherWeight: 1 deep inside, ~0 outside, a ramp inside the edge, no leak outside", () => {
  const w = 40, h = 1, A = new Float32Array(w);
  for (let x = 10; x < 30; x++) A[x] = 1;
  const W = B.featherWeight(A, w, h, 4);
  assert.equal(W[20], 1); assert.equal(W[5], 0); assert.equal(W[35], 0);
  assert.ok(W[10] > 0 && W[10] < 1, "edge pixel is part way");
  assert.ok(W[10] < W[12] && W[12] <= W[14], "ramps up inward");
  for (let x = 0; x < 10; x++) assert.equal(W[x], 0, "never outside the figure");
  const hard = B.featherWeight(A, w, h, 0);
  assert.deepEqual([...hard], [...A]);
  assert.equal(B.featherPx(1024, 1536), 6); assert.equal(B.featherPx(100, 100), 2);
});

t("compositeDepth: flat background plane, figure keeps its map, never behind the plane", () => {
  const w = 30, h = 30, N = w * h;
  const A = new Float32Array(N), D = new Float32Array(N);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x;
    D[i] = 0.3 + 0.02 * x;                 // the original map: its old background is NOT flat
    if (x >= 8 && x < 22 && y >= 8 && y < 22) { A[i] = 1; D[i] = 0.9; }
  }
  const out = B.compositeDepth(D, A, w, h, { bgDepth: 0, feather: 2 });
  for (const i of [0, 5, 29, w * 29 + 29, w * 3 + 25]) assert.equal(out[i], 0, "background = the plane, the old background is gone");
  near(out[15 * w + 15], 0.9, 1e-6, "figure keeps its depth");
  const mid = out[15 * w + 8];
  assert.ok(mid > 0 && mid < 0.9, "soft edge");
  // a plane nearer than part of the figure: the figure is lifted to the plane, never behind it
  const D2 = Float32Array.from(D); D2[15 * w + 15] = 0.1;
  const out2 = B.compositeDepth(D2, A, w, h, { bgDepth: 0.4, feather: 0 });
  assert.equal(out2[0], Math.fround(0.4)); near(out2[15 * w + 15], 0.4, 1e-6);
  // values stay in 0..1
  assert.ok(out.every((v) => v >= 0 && v <= 1));
});

t("flattenOn + keyColourFor: figure on the key colour; the key least present on the figure", () => {
  const px = new Uint8ClampedArray([255, 0, 0, 255,  0, 0, 0, 0,  0, 0, 0, 128]);
  const f = B.flattenOn(px, 3, B.KEY_COLOURS.cyan);
  assert.deepEqual([...f.slice(0, 4)], [255, 0, 0, 255]);
  assert.deepEqual([...f.slice(4, 8)], [0, 255, 255, 255]);
  assert.deepEqual([...f.slice(8, 12)], [0, 127, 127, 255]);
  const n = 50, cyanFig = new Uint8ClampedArray(n * 4), plain = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i++) { cyanFig.set([20, 230, 240, 255], i * 4); plain.set([120, 90, 70, 255], i * 4); }
  assert.equal(B.keyColourFor(plain, n), "cyan", "tie keeps the Talking Heads default");
  assert.equal(B.keyColourFor(cyanFig, n), "magenta", "a cyan hero is not flattened on cyan");
  const transparentCyan = new Uint8ClampedArray(n * 4); for (let i = 0; i < n; i++) transparentCyan.set([0, 255, 255, 0], i * 4);
  assert.equal(B.keyColourFor(transparentCyan, n), "cyan", "transparent pixels do not count");
});

const FIG = { original: "ai-image-gen/x/hero.webp", cutout: "ai-image-gen/x/hero_cutout-a1.png", depth: "ai-image-gen/x/hero-webp-1.browser-z_depth.png", at: 1 };

t("records: figure needs original + cutout; composite record shape; history capped", () => {
  assert.equal(B.figureOf(null), null); assert.equal(B.figureOf({ original: "a" }), null);
  assert.deepEqual(B.figureOf(FIG), FIG);
  assert.equal(B.compositeOf({}), null);
  const c = B.compositeOf({ path: "p.webp", history: ["a", "", 3, "b", "c", "d", "e", "f", "g"] });
  assert.deepEqual(c.history, ["a", "b", "c", "d", "e"]);
});

t("figureState: composite / original / stale / none (query strings ignored)", () => {
  const comp = { path: "ai-image-gen/x/hero_composite-b2.webp", history: ["ai-image-gen/x/hero_composite-a1.webp"] };
  assert.equal(B.figureState(null, comp, comp.path), "none");
  assert.equal(B.figureState(FIG, comp, comp.path + "?v=3"), "composite");
  assert.equal(B.figureState(FIG, comp, comp.history[0]), "composite", "an older composite restored from the history");
  assert.equal(B.figureState(FIG, comp, FIG.original), "original");
  assert.equal(B.figureState(FIG, comp, "ai-image-gen/x/other.webp"), "stale", "a new portrait: the figure is old");
  assert.equal(B.canRecomposite(FIG, comp, comp.path, { src: "t.png" }), true);
  assert.equal(B.canRecomposite(FIG, comp, comp.path, {}), false, "no texture");
  assert.equal(B.canRecomposite(FIG, comp, "new.webp", { src: "t.png" }), false, "stale figure");
});

t("compositeRecords: never overwrites, background copied, previous composite kept in history", () => {
  const bg = { src: "tex/brick.png", fit: "tile", scale: 0.5 };
  const r1 = B.compositeRecords({ figure: FIG, background: bg, path: "ai-image-gen/x/hero_composite-a1.webp", depth: "d1.png", now: 10 });
  assert.deepEqual(r1.figure, FIG);
  assert.deepEqual(r1.background, B.normalizeBackground(bg), "a full copy: later type changes do not touch it");
  assert.deepEqual(r1.composite, { path: "ai-image-gen/x/hero_composite-a1.webp", depth: "d1.png", at: 10, history: [] });
  const r2 = B.compositeRecords({ figure: FIG, background: { src: "tex/sky.webp" }, path: "ai-image-gen/x/hero_composite-b2.webp", prev: r1.composite, now: 20 });
  assert.deepEqual(r2.composite.history, ["ai-image-gen/x/hero_composite-a1.webp"]);
  assert.equal(r2.composite.depth, "");
  // the same path again does not duplicate itself into the history
  const r3 = B.compositeRecords({ figure: FIG, background: bg, path: r2.composite.path, prev: r2.composite });
  assert.deepEqual(r3.composite.history, ["ai-image-gen/x/hero_composite-a1.webp"]);
  assert.throws(() => B.compositeRecords({ figure: FIG, background: bg, path: FIG.original }), /never overwrites/);
  assert.throws(() => B.compositeRecords({ figure: FIG, background: bg, path: FIG.cutout + "?x" }), /never overwrites/);
  assert.throws(() => B.compositeRecords({ figure: null, background: bg, path: "a.webp" }), /No figure/);
  assert.equal(B.compositeRecords({ figure: { ...FIG, at: 0 }, background: bg, path: "z.webp", now: 77 }).figure.at, 77, "an undated figure gets the composite's time");
  assert.throws(() => B.compositeRecords({ figure: FIG, background: bg, path: "" }), /No composite path/);
  // history never grows past COMPOSITE_HISTORY
  let prev = null;
  for (let i = 0; i < 9; i++) prev = B.compositeRecords({ figure: FIG, background: bg, path: `c${i}.webp`, prev }).composite;
  assert.equal(prev.history.length, B.COMPOSITE_HISTORY); assert.equal(prev.history[0], "c7.webp");
});

t("figureReference (D7): composite or original -> the figure flattened; anything else as it is", () => {
  const comp = { path: "c.webp", history: [] };
  assert.deepEqual(B.figureReference(FIG, comp, "c.webp"), { src: FIG.cutout, flatten: true });
  assert.deepEqual(B.figureReference(FIG, comp, FIG.original), { src: FIG.cutout, flatten: true });
  assert.equal(B.figureReference(FIG, comp, "token.webp"), null);
  assert.equal(B.figureReference(null, comp, "c.webp"), null);
});

t("compositeName: fresh tag, never the cutout/composite suffix twice", () => {
  assert.equal(B.compositeName("hero", "abc"), "hero_composite-abc");
  assert.equal(B.compositeName("hero_cutout-x1", "abc"), "hero_composite-abc");
  assert.equal(B.compositeName("hero_composite-x1", "q"), "hero_composite-q");
  assert.equal(B.compositeName("Kapitan Łoś!", "q"), "Kapitan-Łoś_composite-q");
  assert.equal(B.compositeName("", "q"), "portrait_composite-q");
});

console.log(`test-background: ${n} passed`);
