// 2026-12-09 (owner: cut-out tokens, e.g. vehicles seen from above, barely moved with the token parallax: helicopter 0.1 %,
// car 14 %, tank 28 % of their pixels vs. 30 % on a ringed token). A picture's shape from its alpha (img/alpha-shape.mjs), the
// cut-out token configuration (token-core shapeUniforms: no rim band, focus on the ground), its wiring in the filter, and the
// depth run's cut-out map (the picture's alpha as the mask, the normalisation over the object only). Pure Node, stubbed I/O:
// NO model, NO network, NO paid call.
// Run from the module folder: node dev/test-token-cutout.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const F = class {};
globalThis.foundry ??= {};
foundry.data ??= { fields: { NumberField: F, StringField: F, ObjectField: F, BooleanField: F, DataField: F } };
foundry.utils ??= { escapeHTML: (s) => s, getRoute: (p) => `/${p}` };
foundry.applications ??= { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (B) => class extends B {}, DialogV2: { confirm: async () => true } } };
globalThis.game ??= { settings: { get: () => undefined }, user: { isGM: true }, i18n: { localize: (k) => k, format: (k) => k, has: () => false }, modules: new Map() };

const { alphaShape, rgbaShape, ALPHA_SHAPE, SHAPE_SIDE } = await import("../scripts/img/alpha-shape.mjs");
const { shapeUniforms, FOCUS, CUTOUT, TOKEN_FS, TOKEN_FS_FRAMED } = await import("../scripts/parallax/token-core.mjs");
const { normalizeRobust, postProcess } = await import("../scripts/depth/post.mjs");
const { runDepth, isTokenPicture } = await import("../scripts/depth/run.mjs");
const { normalizeDepth } = await import("../scripts/depth-settings.mjs");
const { createDepthIndex, encodeDataPath } = await import("../scripts/depth/depth-index.mjs");
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// ------------------------------------------------------------------ synthetic alphas (0..1), SHAPE_SIDE square
const S = SHAPE_SIDE;
const make = (fn, w = S, h = S) => { const A = new Float32Array(w * h); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) A[y * w + x] = fn((x + 0.5) / w, (y + 0.5) / h) ? 1 : 0; return A; };
const disc = make((u, v) => Math.hypot(u - 0.5, v - 0.5) <= 0.5);
const ring = make((u, v) => { const r = Math.hypot(u - 0.5, v - 0.5); return r <= 0.5 && r >= 0.35; });    // a painted ring, art clear inside? (art fills it in practice)
const full = make(() => true);
const roundedSquare = make((u, v) => !(Math.hypot(Math.max(0, Math.abs(u - 0.5) - 0.4), Math.max(0, Math.abs(v - 0.5) - 0.4)) > 0.1));
const hex = make((u, v) => { const x = Math.abs(u - 0.5), y = Math.abs(v - 0.5); return y <= 0.433 && x * 0.866 + y * 0.5 <= 0.433; });
const car = make((u, v) => Math.abs(u - 0.5) <= 0.17 && Math.abs(v - 0.5) <= 0.45);                    // a car from above
const tank = make((u, v) => (Math.abs(u - 0.5) <= 0.2 && Math.abs(v - 0.55) <= 0.38) || (Math.abs(u - 0.5) <= 0.02 && v < 0.2 && v > 0.03));
const heli = make((u, v) => { const x = u - 0.5, y = v - 0.5; return Math.abs(x - y) < 0.05 && Math.hypot(x, y) < 0.46 || Math.abs(x + y) < 0.05 && Math.hypot(x, y) < 0.46 || Math.abs(x) < 0.07 && Math.abs(y) < 0.42; });
const figure = make((u, v) => Math.hypot(u - 0.55, v - 0.7) < 0.42 || Math.hypot(u - 0.3, v - 0.2) < 0.15);   // a cut-out figure reaching the border

await test("alphaShape: full-bleed pictures are 'full', round tokens / rings / hexes / rounded squares 'round', objects on a clear background 'cutout'", () => {
  assert.equal(alphaShape(full, S, S).shape, "full");
  assert.equal(alphaShape(roundedSquare, S, S).shape, "full", "a square token with rounded corners has almost no background");
  for (const [n, A] of [["disc", disc], ["ring", ring], ["hex", hex]]) assert.equal(alphaShape(A, S, S).shape, "round", n);
  for (const [n, A] of [["car", car], ["tank", tank], ["helicopter", heli], ["figure", figure]]) assert.equal(alphaShape(A, S, S).shape, "cutout", n);
  const c = alphaShape(car, S, S);
  assert.ok(c.clear > 0.5 && c.ring < 0.5, JSON.stringify(c));
});

await test("alphaShape: 0..255 alpha (max), RGBA bytes, non-square pictures, junk input = 'full' (the filter as before)", () => {
  const A8 = Uint8Array.from(car, (a) => a * 255);
  assert.equal(alphaShape(A8, S, S, { max: 255 }).shape, "cutout");
  const rgba = new Uint8ClampedArray(S * S * 4);
  for (let i = 0; i < S * S; i++) rgba.set([200, 10, 10, A8[i]], i * 4);
  assert.deepEqual(rgbaShape(rgba, S, S), alphaShape(A8, S, S, { max: 255 }));
  // a 1 × 2 vehicle token (64 × 32 copy): the ring circles scale with the shorter side
  const wide = make((u, v) => Math.abs(u - 0.5) <= 0.45 && Math.abs(v - 0.5) <= 0.2, 64, 32);
  assert.equal(alphaShape(wide, 64, 32).shape, "cutout");
  assert.equal(alphaShape(make(() => true, 64, 32), 64, 32).shape, "full");
  for (const bad of [null, new Float32Array(3)]) assert.equal(alphaShape(bad, S, S).shape, "full");
  assert.equal(rgbaShape(null, S, S).shape, "full");
  assert.equal(ALPHA_SHAPE.ringR.every((r) => r < 0.5), true, "the circles lie inside every round token");
});

await test("shapeUniforms: a cut-out takes the whole look (uWhole) with focus on the ground; round / full / framed tokens unchanged", () => {
  assert.deepEqual(shapeUniforms("cutout"), { uFocus: CUTOUT.focus, uWhole: 1, uHoleFill: CUTOUT.holeFill });
  assert.deepEqual([CUTOUT.focus, CUTOUT.holeFill], [0, 0]);
  const plain = { uFocus: FOCUS, uWhole: 0, uHoleFill: 1 };
  for (const s of ["round", "full", "", undefined, "framed"]) assert.deepEqual(shapeUniforms(s), plain, String(s));
  assert.deepEqual(shapeUniforms("cutout", true), plain, "a Tokenizer frame is the rim");
  assert.equal(FOCUS, 0.45, "framed / round tokens keep their focus");
});

await test("shader: uWhole skips the rim band before any tap (both programs); without it the rim rule is the old one", () => {
  for (const fs of [TOKEN_FS, TOKEN_FS_FRAMED]) {
    assert.match(fs, /uniform float uWhole;/);
    const rim = fs.slice(fs.indexOf("float rimW("));
    assert.match(rim, /^float rimW\(vec2 uv\)\{\n  if \(uWhole > 0\.5\) return 1\.0;\n  if \(uOff == uCam\.xy\) return 1\.0;\n/);
    assert.ok(rim.indexOf("uWhole") < rim.indexOf("for (int k"), "no taps for a cut-out");
  }
});

await test("shader: a cut-out's alpha is its object's (moves with it); clear pixels only searched when the object can reach them", () => {
  for (const fs of [TOKEN_FS, TOKEN_FS_FRAMED]) {
    assert.match(fs, /float a = uWhole > 0\.5 \? \(c\.a > 0\.004 \? c\.a : 0\.0\) : orig\.a;/);
    assert.match(fs, /if \(\(orig\.a <= 0\.0 && \(uWhole < 0\.5 \|\| clearAround\(uv\)\)\)/);
    assert.match(fs, /for \(int k = 0; k < 4; k\+\+\) if \(inpOr\(clamp\(uv - uOff \* \(float\(k\) \/ 3\.0 - uFocus\), 0\.0, 1\.0\), vec4\(0\.0\)\)\.a > 0\.0\) return false;/);
    assert.match(fs, /if \(uWhole > 0\.5 && c\.a < 0\.5 && h > 0\.0\) \{/, "a fringe hit takes the colour just inside the object");
  }
  const tp = read("scripts/parallax/token-parallax.mjs");
  assert.match(tp, /if \(!f \|\| !f\.enabled \|\| f\.uniforms\.uWhole\) return base\.call\(this, renderer\);/, "the void pass keeps the filter for a cut-out");
});

await test("token parallax wiring: the view classifies its picture once (not a framed one), sets the shape uniforms, reports the shape", () => {
  const src = read("scripts/parallax/token-parallax.mjs");
  assert.match(src, /import \{ rgbaShape, SHAPE_SIDE \} from "\.\.\/img\/alpha-shape\.mjs";/);
  assert.match(src, /this\.shape = fr \? "framed" : await pictureShape\(this\.src\);/);
  assert.match(src, /Object\.assign\(this\.filter\.uniforms, shapeUniforms\(this\.shape, !!fr\)\);/);
  assert.match(src, /uFocus: FOCUS, uWhole: 0,/, "default = the old filter");
  assert.match(src, /shape: this\.shape \?\? "",/);
  assert.doesNotMatch(src, /const FOCUS = /, "one focus constant (token-core)");
  const load = src.slice(src.indexOf("  async load() {"), src.indexOf("  releaseEntry("));
  assert.ok(load.indexOf("pictureShape(") < load.indexOf("new (filterClass())"), "classified before the filter exists (a view destroyed meanwhile leaves nothing)");
});

// ------------------------------------------------------------------ depth: the object's own relief

await test("normalizeRobust objectRange: both bounds from the figure (the object spans 0..1); default keeps the background as the low bound", () => {
  const n = 400, D = new Float32Array(n), A = new Float32Array(n);
  for (let i = 0; i < n; i++) { const fg = i >= 200; A[i] = fg ? 1 : 0; D[i] = fg ? 0.7 + 0.3 * ((i - 200) / 199) : 0.1; }
  const old = normalizeRobust(D, { mask: A, lowPct: 1, highPct: 99 });
  const obj = normalizeRobust(D, { mask: A, lowPct: 1, highPct: 99, objectRange: true });
  const fgMin = (r) => Math.min(...r.out.slice(200));
  assert.ok(fgMin(old) > 0.6, `old: the object stays at the top (${fgMin(old)})`);
  assert.ok(fgMin(obj) < 0.02 && Math.max(...obj.out.slice(200)) === 1, `cut-out: the object spans 0..1 (${fgMin(obj)})`);
  assert.ok(obj.out.slice(0, 200).every((v) => v === 0), "the background falls to 0");
  const pp = postProcess(D, { w: 20, h: 20, mask: A, post: { objectRange: true, flyingPixels: false, guided: false, smoothPx: 0, gamma: 1 } });
  assert.ok(Math.min(...pp.depth.slice(220, 380)) < 0.1, "postProcess passes objectRange on");
});

const W = 96, H = 96;
function harness(alphaFn) {
  const uploads = new Map();
  const store = { v: 1, list: [] };
  const index = createDepthIndex({
    read: () => structuredClone(store), write: async (x) => { Object.assign(store, structuredClone(x)); },
    listDir: async () => [], readJson: async () => { throw new Error("404"); }, canBrowse: () => true, canWrite: () => true, now: () => 1, writeDelayMs: 0
  });
  const io = {
    ensureDir: async () => {}, list: async () => new Set(), sleep: async () => {},
    upload: async (dir, file) => { const p = `${dir}/${file.name}`; uploads.set(p, file); return { path: encodeDataPath(p) }; }
  };
  // the picture: a car from above (opaque inside), the background clear (alphaFn = null: a full-bleed picture)
  const inCar = (x, y) => Math.abs(x - W / 2) < W * 0.18 && Math.abs(y - H / 2) < H * 0.42;
  const img = () => {
    const rgba = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) rgba.set([150, 30, 30, alphaFn ? (alphaFn(x, y, inCar) ? 255 : 0) : 255], (y * W + x) * 4);
    return { rgba, w: W, h: H, blob: new Blob([new Uint8Array([1, 2, 3])], { type: "image/webp" }) };
  };
  // what a depth model gives for it: the dark background far, the car near, its roof a little nearer than its bonnet
  const D = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) D[y * W + x] = inCar(x, y) ? 0.7 + 0.3 * Math.max(0, 1 - Math.hypot((x - W / 2) / (W * 0.18), (y - H / 2) / (H * 0.42))) : 0.08;
  const calls = { mask: 0 };
  return {
    uploads, calls, D, inCar,
    deps: {
      io, index, now: () => 1_700_000_000_000,
      loadImage: async () => img(),
      engine: {
        probeWebGPU: async () => ({ ok: true, f16: true }), isCached: async () => true, isLoaded: () => true,
        estimateDepth: async () => ({ D: Float32Array.from(D), step: { label: "Depth Anything V2 Large", repo: "x", device: "webgpu", dtype: "fp16", resolution: 518 }, loadMs: 1, inferMs: 1 }),
        figureMask: async () => { calls.mask++; return { A: null }; }
      }
    }
  };
}
const ui = () => ({});
const sidecar = async (h, r) => JSON.parse(await h.uploads.get(decodeURIComponent(r.metaPath).replace(/^\/?/, "")).text());
// the object's depth range: 5th / 95th percentile of the car's pixels (its very edge is blurred by the guided filter without a mask)
const objRange = (h, depth) => {
  const v = [];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (h.inCar(x, y)) v.push(depth[y * W + x]);
  v.sort((a, b) => a - b);
  return { lo: v[Math.floor(v.length * 0.05)], hi: v[Math.floor(v.length * 0.95)] };
};

const TOKEN = { target: "token", name: "Car" };
await test("runDepth on a cut-out TOKEN picture: its alpha is the mask (no BiRefNet), the map spans the object's own relief, sidecar `cutout`", async () => {
  const h = harness((x, y, inCar) => inCar(x, y));
  const r = await runDepth({ path: "ai-image-gen/x/car-token.webp", depth: normalizeDepth({ engine: "browser", mask: true }), ui: ui(), deps: h.deps, subject: TOKEN });
  assert.ok(r.notes.includes("cutout"), r.notes.join());
  assert.equal(r.cutout, true);
  assert.equal(h.calls.mask, 0, "the alpha is exact: no figure-mask model run");
  const { lo, hi } = objRange(h, r.depth);
  assert.ok(hi - lo > 0.6, `the object's relief fills the range (${lo.toFixed(3)}..${hi.toFixed(3)})`);
  const meta = await sidecar(h, r);
  assert.equal(meta.cutout, true);
  assert.equal(meta.maskModel, "cutout");
});

await test("runDepth on a full-bleed picture: no cut-out (as before: the object keeps 'near vs. background')", async () => {
  const h = harness(null);
  const r = await runDepth({ path: "ai-image-gen/x/portrait.webp", depth: normalizeDepth({ engine: "browser" }), ui: ui(), deps: h.deps, subject: TOKEN });
  assert.ok(!r.notes.includes("cutout"));
  assert.ok(!r.cutout);
  const { lo } = objRange(h, r.depth);
  assert.ok(lo > 0.5, `the car stays near (${lo.toFixed(3)})`);
  const meta = await sidecar(h, r);
  assert.equal(meta.cutout, undefined);
});

await test("runDepth: a caller's own mask wins over the cut-out rule (the character pipeline's ToonOut mask)", async () => {
  const h = harness((x, y, inCar) => inCar(x, y));
  const own = new Float32Array(W * H).fill(1);
  const r = await runDepth({ path: "ai-image-gen/x/car-token.webp", depth: normalizeDepth({ engine: "browser" }), ui: ui(), deps: h.deps, maskA: own, subject: TOKEN });
  assert.ok(r.notes.includes("ownMask") && !r.notes.includes("cutout"), r.notes.join());
});

await test("runDepth: a cut-out picture that is not a token's (portrait, Talking Heads bust via api.depth.run, tile, scene) keeps the old map", async () => {
  for (const subject of [null, { target: "portrait" }, { target: "scene" }, { caller: "x" }]) {
    const h = harness((x, y, inCar) => inCar(x, y));
    const r = await runDepth({ path: "ai-image-gen/x/bust.webp", depth: normalizeDepth({ engine: "browser" }), ui: ui(), deps: h.deps, ...(subject ? { subject } : {}) });
    assert.ok(!r.notes.includes("cutout") && !r.cutout, JSON.stringify(subject));
  }
});

await test("isTokenPicture: a document's token picture (prototype token, token), else any actor's / the scene's tokens; paths normalised", () => {
  const actor = { documentName: "Actor", prototypeToken: { texture: { src: "ai-image-gen/v/car-token.webp" } } };
  const token = { documentName: "Token", texture: { src: "ai-image-gen/v/tank.webp" } };
  assert.equal(isTokenPicture("ai-image-gen/v/car-token.webp", actor), true);
  assert.equal(isTokenPicture("/ai-image-gen/v/car-token.webp", actor), true, "leading slash");
  assert.equal(isTokenPicture("ai-image-gen/v/car-portrait.webp", actor), false);
  assert.equal(isTokenPicture("ai-image-gen/v/tank.webp", token), true);
  assert.equal(isTokenPicture("ai-image-gen/v/tank.webp", { document: token }), true, "a placeable");
  assert.equal(isTokenPicture("", actor), false);
  const g = globalThis.game.actors, c = globalThis.canvas;
  globalThis.game.actors = [actor];
  globalThis.canvas = { tokens: { placeables: [{ document: token }] } };
  try {
    assert.equal(isTokenPicture("ai-image-gen/v/car-token.webp"), true, "any actor");
    assert.equal(isTokenPicture("ai-image-gen/v/tank.webp"), true, "a token of the scene");
    assert.equal(isTokenPicture("ai-image-gen/v/other.webp"), false);
  } finally { globalThis.game.actors = g; globalThis.canvas = c; }
});

await test("wiring: api.depth.run with a document and the depth window mark a token's picture as a token run", () => {
  assert.match(read("scripts/depth/entry.mjs"), /target: document\.documentName === "Scene" \? "scene" : isTokenPicture\(path, document\) \? "token" : undefined/);
  assert.match(read("scripts/depth/depth-app.mjs"), /\.\.\.\(isTokenPicture\(this\.path\) \? \{ subject: \{ target: "token" \} \} : \{\}\),/);
  assert.match(read("scripts/depth/auto-token.mjs"), /target: "token", caller: AUTO_TOKEN_DEPTH/, "the automatic token depth says so itself");
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
