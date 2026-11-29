// Upscale (każdy obraz): kafle, zakładki, wagi mieszania, składanie pasami (bez szwów), blokada kolorów, wyrównanie, koszt,
// stan zadania (scripts/upscale/upscale-core.mjs). Run from the module folder: node dev/test-upscale-core.mjs
import assert from "node:assert/strict";
import {
  UPSCALE_TYPE_KEY, SCALES, OUT_EDGES, WEBP_MAX_EDGE, MAX_OUT_PIXELS, DEFAULT_UPSCALE_OPTS, normalizeUpscaleOptions,
  requestEdge, outputSize, axisLayout, outSpans, axisWeights, planUpscale, bandHeight, costEstimate, inputImages,
  cellMeans, lockColours, toGray, estimateShift, BandStitcher, newJobState, sameJob, jobProgress, todoTiles, withTile,
  resultName, isVideoPath, upscaleDescription, DEFAULT_UPSCALE_PROMPT, CONTEXT_PROMPT, tileName,
  normalizeUpscaleSettings, textHash, MAP_UPSCALE_PROMPT, MAP_UPSCALE_OPTS, OPENAI_EDGE
} from "../scripts/upscale/upscale-core.mjs";
import { fillPromptTemplate } from "../scripts/config-ui-model.mjs";

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const near = (a, b, eps, msg = "") => assert.ok(Math.abs(a - b) <= eps, `${msg} ${a} != ${b} (eps ${eps})`);

// syntetyczna "mapa": gładkie pole + ostre krawędzie (siatka co 37 px), deterministyczna
const mapPx = (W, H) => {
  const a = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 4;
    const edge = x % 37 < 2 || y % 37 < 2 ? 60 : 0;
    a[i] = 80 + 60 * Math.sin(x / 50) + edge; a[i + 1] = 100 + 50 * Math.cos(y / 70) + edge; a[i + 2] = 120 + 40 * Math.sin((x + y) / 90); a[i + 3] = 255;
  }
  return a;
};
const crop = (a, W, x, y, w, h) => {
  const o = new Uint8ClampedArray(w * h * 4);
  for (let r = 0; r < h; r++) o.set(a.subarray(((y + r) * W + x) * 4, ((y + r) * W + x + w) * 4), r * w * 4);
  return o;
};
/** Powiększenie najbliższym sąsiadem (k całkowite), opcjonalny odcień (tint) i przesunięcie treści o (dx,dy) px wyniku. */
const upscaleTile = (a, w, h, k, tint = [0, 0, 0], shift = [0, 0]) => {
  const W = w * k, H = h * k, o = new Uint8ClampedArray(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const sx = Math.min(w - 1, Math.max(0, Math.floor((x - shift[0]) / k))), sy = Math.min(h - 1, Math.max(0, Math.floor((y - shift[1]) / k)));
    const i = (y * W + x) * 4, j = (sy * w + sx) * 4;
    o[i] = a[j] + tint[0]; o[i + 1] = a[j + 1] + tint[1]; o[i + 2] = a[j + 2] + tint[2]; o[i + 3] = 255;
  }
  return o;
};
const stitchAll = (plan, tileFor, { hard = false } = {}) => {
  const W = plan.out.width, H = plan.out.height, out = new Uint8ClampedArray(W * H * 4);
  const wx = axisWeights(plan.colSpans, W, { hard }), wy = axisWeights(plan.rowSpans, H, { hard });
  const st = new BandStitcher(W, H, bandHeight(plan), (rgba, y0, n) => out.set(rgba, y0 * W * 4));
  let row = -1;
  for (const t of plan.tiles) {
    if (t.r !== row) { st.beginRow(t.oy); row = t.r; }
    st.add(tileFor(t), t.ow, t.oh, t.ox, t.oy, wx[t.c], wy[t.r]);
  }
  st.finish();
  return out;
};
/** Największy skok między sąsiednimi px (jasność różnicy względem ideału, na obu osiach): szew = skok. */
const maxJump = (a, b, W, H) => {
  const g = (i) => (a[i] - b[i] + a[i + 1] - b[i + 1] + a[i + 2] - b[i + 2]) / 3;
  let best = 0;
  for (let y = 1; y < H; y++) for (let x = 1; x < W; x++) {
    const i = (y * W + x) * 4, v = g(i);
    best = Math.max(best, Math.abs(v - g(i - 4)), Math.abs(v - g(i - W * 4)));
  }
  return best;
};

test("type key, options normalise, defaults", () => {
  assert.match(UPSCALE_TYPE_KEY, /^[a-z0-9][a-z0-9_-]{0,63}\.[A-Za-z0-9_-]{1,64}$/);
  assert.deepEqual(normalizeUpscaleOptions({}), { ...DEFAULT_UPSCALE_OPTS });
  assert.deepEqual(normalizeUpscaleOptions({ scale: "3", maxEdge: "12288", lock: "false", align: 0, context: "true", hint: "x" }),
    { scale: 3, maxEdge: 12288, lock: false, align: false, context: true, hint: "x" });
  assert.equal(normalizeUpscaleOptions({ scale: 5, maxEdge: 9999 }).scale, 2);
  assert.equal(normalizeUpscaleOptions({ scale: 5, maxEdge: 9999 }).maxEdge, DEFAULT_UPSCALE_OPTS.maxEdge);
  assert.ok(SCALES.includes(2) && OUT_EDGES.includes(WEBP_MAX_EDGE));
});

test("request edge per provider", () => {
  assert.equal(requestEdge("openai", ""), OPENAI_EDGE);
  assert.equal(requestEdge("gemini", "2K"), 2048);
  assert.equal(requestEdge("gemini", "4K"), 4096);
  assert.equal(requestEdge("gemini", ""), 2048); // default 2K
  assert.equal(requestEdge("openrouter", ""), 1024);
});

test("output size: scale, cap by the longer side, WebP limit, pixel cap, aspect kept", () => {
  assert.deepEqual(outputSize(2800, 2100, 2, 8192), { width: 5600, height: 4200, scale: 2, capped: false, gain: 2 });
  const c = outputSize(5000, 3000, 2, 8192);
  assert.equal(c.width, 8192); assert.equal(c.height, 4915); assert.ok(c.capped);
  near(c.width / c.height, 5000 / 3000, 0.001, "aspect");
  const w = outputSize(9000, 9000, 4, 16383);
  assert.ok(w.width * w.height <= MAX_OUT_PIXELS + 2 * w.width, "pixel cap");
  assert.ok(outputSize(10000, 100, 4, 99999).width <= WEBP_MAX_EDGE);
});

test("axis layout: covers the axis, overlap ≥ asked, first at 0, last at the end", () => {
  for (const [len, T, O] of [[2800, 1024, 128], [1025, 1024, 128], [5000, 512, 64], [3000, 1000, 125], [1900, 1024, 128]]) {
    const L = axisLayout(len, T, O);
    assert.equal(L[0].start, 0);
    assert.equal(L.at(-1).start + L.at(-1).size, len);
    for (let i = 1; i < L.length; i++) {
      const ov = L[i - 1].start + L[i - 1].size - L[i].start;
      assert.ok(ov >= O, `overlap ${ov} < ${O} (len ${len})`);
    }
  }
  assert.deepEqual(axisLayout(800, 1024, 128), [{ start: 0, size: 800 }]);
});

test("weights: partition of unity on every output pixel (soft and hard)", () => {
  for (const hard of [false, true]) for (const [len, T, O, k] of [[2800, 1024, 128, 2], [1100, 1024, 128, 3], [3000, 600, 75, 1.7]]) {
    const L = axisLayout(len, T, O), outLen = Math.round(len * k), spans = outSpans(L, outLen / len);
    const W = axisWeights(spans, outLen, { hard });
    const sum = new Float64Array(outLen);
    spans.forEach((s, i) => W[i].forEach((v, j) => { sum[s.a + j] += v; assert.ok(v >= 0 && v <= 1 + 1e-6); }));
    for (let p = 0; p < outLen; p++) near(sum[p], 1, 1e-5, `pixel ${p}`);
    assert.equal(spans[0].a, 0); assert.equal(spans.at(-1).b, outLen);
  }
});

test("weights: smooth ramps (no jump inside a tile) and full weight outside the overlap", () => {
  const L = axisLayout(2800, 1024, 128), spans = outSpans(L, 2), W = axisWeights(spans, 5600);
  for (const w of W) for (let j = 1; j < w.length; j++) assert.ok(Math.abs(w[j] - w[j - 1]) < 0.02, `jump ${w[j - 1]} -> ${w[j]}`);
  assert.equal(W[0][0], 1);
  assert.equal(W[0][Math.floor((spans[1].a - spans[0].a) / 2)], 1);
});

test("plan: 2800×2100 map, OpenAI 2048, 2× -> 3×3 tiles of 1024 px, overlap 128, output 5600×4200", () => {
  const p = planUpscale({ srcW: 2800, srcH: 2100, R: 2048, opts: { scale: 2, maxEdge: 8192 } });
  assert.equal(p.T, 1024); assert.equal(p.O, 128);
  assert.equal(p.cols.length, 3); assert.equal(p.rows.length, 3); assert.equal(p.tiles.length, 9);
  assert.deepEqual([p.out.width, p.out.height], [5600, 4200]);
  assert.ok(p.ok);
  assert.equal(p.tiles[4].name, "t-01-01");
  for (const t of p.tiles) { assert.ok(t.ow >= 2040 && t.ow <= 2056); assert.equal(t.ox, Math.round(t.x * 2)); }
  assert.equal(bandHeight(p), Math.max(...p.rowSpans.map((s) => s.b - s.a)));
});

test("plan: small map is one tile (no overlap), map near the cap is refused (gain)", () => {
  const p = planUpscale({ srcW: 700, srcH: 500, R: 1024, opts: { scale: 2 } });
  assert.equal(p.tiles.length, 2);   // 500 px square tiles over 700 px width
  assert.equal(p.T, 500);
  const one = planUpscale({ srcW: 500, srcH: 500, R: 1024, opts: { scale: 2 } });
  assert.equal(one.tiles.length, 1); assert.equal(one.O, 0);
  const big = planUpscale({ srcW: 7600, srcH: 4000, R: 2048, opts: { scale: 2, maxEdge: 8192 } });
  assert.equal(big.ok, false); assert.equal(big.reason, "gain");
});

test("cost estimate = tiles × price of one tile request; inputs 1 (+1 context)", () => {
  assert.deepEqual(costEstimate(9, 0.07), { tiles: 9, perTile: 0.07, total: 9 * 0.07 });
  assert.equal(costEstimate(-1, 1).total, 0);
  assert.equal(inputImages({}), 1);
  assert.equal(inputImages({ context: true }), 2);
});

test("stitch of exact tiles reproduces the image (no seams, soft and hard)", () => {
  const W = 300, H = 220, a = mapPx(W, H);
  const p = planUpscale({ srcW: W, srcH: H, R: 256, opts: { scale: 2 } });
  assert.ok(p.tiles.length >= 4, `tiles ${p.tiles.length}`);
  for (const hard of [false, true]) {
    const out = stitchAll(p, (t) => upscaleTile(crop(a, W, t.x, t.y, t.w, t.h), t.w, t.h, 2), { hard });
    const ref = upscaleTile(a, W, H, 2);
    let maxd = 0;
    for (let i = 0; i < out.length; i++) maxd = Math.max(maxd, Math.abs(out[i] - ref[i]));
    assert.ok(maxd <= 1, `max diff ${maxd}`);
  }
});

test("per-tile tint: hard cut shows seams, blend + colour lock removes them", () => {
  const W = 300, H = 220, a = mapPx(W, H);
  const p = planUpscale({ srcW: W, srcH: H, R: 256, opts: { scale: 2 } });
  const tints = [[30, -20, 10], [-25, 15, -10], [10, 25, -30], [-15, -15, 25], [20, 0, -20], [0, -30, 15]];
  const tileOf = (t, lock) => {
    const srcT = crop(a, W, t.x, t.y, t.w, t.h);
    const px = upscaleTile(srcT, t.w, t.h, 2, tints[t.idx % tints.length]);
    if (lock) lockColours(px, t.ow, t.oh, cellMeans(srcT, t.w, t.h, p.gx, p.gx), p.gx, p.gx);
    return px;
  };
  const ref = upscaleTile(a, W, H, 2);
  // szew = skok RÓŻNICY względem idealnego wyniku (siatka mapy sama ma ostre krawędzie, różnica ich nie ma)
  const jump = (img) => maxJump(img, ref, p.out.width, p.out.height);
  const hardJump = jump(stitchAll(p, (t) => tileOf(t, false), { hard: true }));
  const blendJump = jump(stitchAll(p, (t) => tileOf(t, false)));
  const good = stitchAll(p, (t) => tileOf(t, true));
  const goodJump = jump(good);
  assert.ok(hardJump > 10, `hard seams should show: ${hardJump}`);
  assert.ok(blendJump < hardJump / 4, `blend alone spreads the seam: ${blendJump} vs ${hardJump}`);
  assert.ok(goodJump <= 3, `blend+lock hides seams: ${goodJump}`);
  console.log(`     seam jump: hard ${hardJump.toFixed(1)}, blend ${blendJump.toFixed(1)}, blend+lock ${goodJump.toFixed(1)}`);
  // kolor wraca do oryginału
  let d = 0;
  for (let i = 0; i < good.length; i += 4) d += Math.abs(good[i] - ref[i]) + Math.abs(good[i + 1] - ref[i + 1]) + Math.abs(good[i + 2] - ref[i + 2]);
  assert.ok(d / (good.length / 4) / 3 < 3, `mean colour error ${d / (good.length / 4) / 3}`);
});

test("colour lock keeps detail: a high-frequency pattern survives, a flat offset is removed", () => {
  const w = 64, h = 64, px = new Uint8ClampedArray(w * h * 4), src = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    const chk = ((i % w) + Math.floor(i / w)) % 2 ? 40 : -40;
    for (let k = 0; k < 3; k++) { src[i * 4 + k] = 128; px[i * 4 + k] = 160 + chk; }
    src[i * 4 + 3] = px[i * 4 + 3] = 255;
  }
  const r = lockColours(px, w, h, cellMeans(src, w, h, 8), 8);
  near(r.mean, 32, 0.5, "delta");
  let mean = 0; for (let i = 0; i < w * h; i++) mean += px[i * 4];
  near(mean / (w * h), 128, 0.6, "mean back to the original");
  assert.equal(Math.abs(px[0] - px[4]), 80, "checkerboard contrast kept");
});

test("align: finds a shift of the content, ignores noise", () => {
  const W = 200, H = 200, a = mapPx(W, H), g = toGray(a, W, H);
  const b = new Float32Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) b[y * W + x] = g[Math.min(H - 1, Math.max(0, y - 3)) * W + Math.min(W - 1, Math.max(0, x - 5))];
  const s = estimateShift(g, b, W, H, 8);
  assert.deepEqual([s.dx, s.dy, s.used], [5, 3, true]);
  const n = g.map((v, i) => v + ((i * 7919) % 5) - 2);
  const z = estimateShift(g, n, W, H, 8);
  assert.deepEqual([z.dx, z.dy, z.used], [0, 0, false]);
});

test("band stitcher keeps memory to one band and refuses rows going up", () => {
  const rows = [];
  const st = new BandStitcher(100, 50, 20, (rgba, y0, n) => rows.push([y0, n, rgba.length]));
  assert.equal(st.bytes, 100 * 20 * 3 * 4);
  st.beginRow(0); st.add(new Uint8ClampedArray(100 * 20 * 4), 100, 20, 0, 0, new Float32Array(100).fill(1), new Float32Array(20).fill(1));
  st.beginRow(15); st.add(new Uint8ClampedArray(100 * 20 * 4), 100, 20, 0, 15, new Float32Array(100).fill(1), new Float32Array(20).fill(1));
  st.beginRow(30); st.add(new Uint8ClampedArray(100 * 20 * 4), 100, 20, 0, 30, new Float32Array(100).fill(1), new Float32Array(20).fill(1));
  st.finish();
  assert.deepEqual(rows.map((r) => [r[0], r[1]]), [[0, 15], [15, 15], [30, 20]]);
  assert.throws(() => st.beginRow(10));
});

test("job state: new, progress, todo, withTile (arrays copied), same-job check", () => {
  const plan = planUpscale({ srcW: 2800, srcH: 2100, R: 2048, opts: MAP_UPSCALE_OPTS });
  const cfg = { provider: "openai", model: "gpt-image-2.6-flare", quality: "high" };
  const st = newJobState({ jobId: "abc123", levelId: "L1", src: "maps/a.webp", plan, cfg, opts: {}, dir: "ai-image-gen/upscale/a/abc123" });
  assert.deepEqual(jobProgress(st), { total: 9, done: 0, failed: 0, pending: 9, batch: 0, complete: false });
  let s2 = withTile(st, 0, "d", { path: "x/t-00-00.png", cost: 0.07 });
  s2 = withTile(s2, 1, "f", { error: "HTTP 500" });
  s2 = withTile(s2, 2, "b");
  assert.equal(st.status[0], "p", "original untouched");
  assert.deepEqual(todoTiles(s2), [1, 3, 4, 5, 6, 7, 8]);
  assert.deepEqual(todoTiles(s2, { includeBatch: true }), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(s2.errors[1], "HTTP 500"); assert.equal(s2.spent, 0.07);
  assert.ok(sameJob(st, { src: "maps/a.webp", plan, cfg, opts: {} }));
  assert.ok(!sameJob(st, { src: "maps/a.webp", plan, cfg: { ...cfg, quality: "low" }, opts: {} }));
  assert.ok(!sameJob(st, { src: "maps/a.webp", plan, cfg, opts: { context: true } }));
  assert.ok(!sameJob(st, { src: "maps/b.webp", plan, cfg, opts: {} }));
  const all = plan.tiles.reduce((s, t) => withTile(s, t.idx, "d", { path: `p${t.idx}` }), st);
  assert.ok(jobProgress(all).complete);
  // no secrets / prompts in the state (a scene flag every player reads)
  assert.ok(!JSON.stringify(st).match(/apiKey|"prompt"|sk-|AIza/i)) // no secrets, no prompt text (only its hash);
});

test("Upscale tab settings: defaults, map defaults, junk refused, empty prompt falls back", () => {
  const d = normalizeUpscaleSettings(undefined);
  assert.equal(d.enabled, true); assert.equal(d.provider, ""); assert.equal(d.prompt, DEFAULT_UPSCALE_PROMPT);
  assert.equal(d.maxEdge, DEFAULT_UPSCALE_OPTS.maxEdge);
  const m = normalizeUpscaleSettings({}, { ...MAP_UPSCALE_OPTS, prompt: MAP_UPSCALE_PROMPT });
  assert.equal(m.maxEdge, 8192); assert.equal(m.prompt, MAP_UPSCALE_PROMPT);
  assert.ok(MAP_UPSCALE_PROMPT.includes("battle map") && !DEFAULT_UPSCALE_PROMPT.includes("battle map"));
  const j = normalizeUpscaleSettings({ enabled: "false", provider: "evil", imageSize: "9K", prompt: "   ", scale: 4, model: "m" });
  assert.equal(j.enabled, false); assert.equal(j.provider, ""); assert.equal(j.imageSize, ""); assert.equal(j.prompt, DEFAULT_UPSCALE_PROMPT);
  assert.equal(j.scale, 4); assert.equal(j.model, "m");
  // normalising twice keeps a map type's own defaults (getConfig + settingsOf both normalise)
  assert.deepEqual(normalizeUpscaleSettings(m), m);
});

test("job state per field and prompt: another image field or a changed prompt is a new job", () => {
  const plan = planUpscale({ srcW: 400, srcH: 400, R: 1024, opts: { scale: 2 } });
  const cfg = { provider: "openai", model: "x", quality: "high" };
  const st = newJobState({ jobId: "j", src: "a.png", plan, cfg, opts: {}, dir: "d", field: "img", prompt: "P1" });
  assert.equal(plan.tiles.length, 1); // small image = one tile
  assert.ok(!("prompt" in st)); assert.equal(st.promptHash, textHash("P1"));
  assert.ok(sameJob(st, { src: "a.png", plan, cfg, opts: {}, field: "img", prompt: "P1" }));
  assert.ok(!sameJob(st, { src: "a.png", plan, cfg, opts: {}, field: "prototypeToken.texture.src", prompt: "P1" }));
  assert.ok(!sameJob(st, { src: "a.png", plan, cfg, opts: {}, field: "img", prompt: "P2" }));
  assert.notEqual(textHash("a"), textHash("b")); assert.equal(textHash("ą"), textHash("ą"));
});

test("names, video check, prompt with and without notes / context", () => {
  assert.equal(tileName(3, 12), "t-03-12");
  assert.equal(resultName("worlds/x/maps/Old Town (night).webp", 2, "abcdefghijkl"), "Old-Town-night-x2-abcdefgh");
  assert.equal(resultName("m.png", 1.6384, "j"), "m-x1_64-j");
  assert.ok(isVideoPath("maps/a.webm")); assert.ok(!isVideoPath("maps/a.webp"));
  const plain = fillPromptTemplate(DEFAULT_UPSCALE_PROMPT, { description: upscaleDescription({}) });
  assert.ok(plain.endsWith("borders or frames.") && !plain.includes("{"), plain);
  const ctx = fillPromptTemplate(DEFAULT_UPSCALE_PROMPT, { description: upscaleDescription({ hint: "Keep the pixel-art look.", context: true }) });
  assert.ok(ctx.endsWith(`frames. Keep the pixel-art look. ${CONTEXT_PROMPT}`), ctx);
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
