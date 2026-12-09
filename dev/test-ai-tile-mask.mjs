// AI Tile freehand mask (scripts/tile/tile-mask.mjs, owner's queued feature 2026-12): the mask model, the raster shared by
// the map overlay / the sent picture / the tile alpha, the OpenAI mask PNG (size, alpha), the feathered composite that
// changes only pixels inside the mask, the batch record carrying the mask, the provider requests (OpenAI gets a mask,
// Gemini / OpenRouter never) and the UI wiring. Node only, stubbed fetch, placeholder keys: NO real call.
// Run from the module folder: node dev/test-ai-tile-mask.mjs
import assert from "node:assert/strict";
import fs from "node:fs";

globalThis.game = { user: { isGM: true, id: "gm" }, settings: { get: () => undefined }, i18n: { localize: (k) => k, format: (k) => k, has: () => false }, modules: new Map() };
class F { constructor(o) { this.o = o; } }
globalThis.foundry ??= { data: { fields: { NumberField: F, StringField: F, ObjectField: F, BooleanField: F, DataField: F, ArrayField: F, SchemaField: F } }, utils: { escapeHTML: (s) => s } };

const M = await import("../scripts/tile/tile-mask.mjs");
const C = await import("../scripts/tile/tile-core.mjs");
const { decodePng } = await import("../scripts/img/png.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const RECT = { x: 1000, y: 2000, width: 400, height: 300 };   // the selection, scene px
const disc = (x, y, w, e = false) => ({ e, w, pts: [[x, y]] });
const at = (A, w, x, y) => A[y * w + x];

// ---------- the mask model ----------

await test("normalizeMask: eraser flag kept, junk dropped, points capped over all strokes, strokes capped", () => {
  const n = M.normalizeMask({ inv: 1, ops: [{ e: 1, w: 10, pts: [[1.04, 2], ["x", 1]] }, { w: 0, pts: [[1, 1]] }, null, { w: 5, pts: [] }, { w: 8, pts: [{ x: 3, y: 4 }] }] });
  assert.deepEqual(n, { inv: true, ops: [{ e: true, w: 10, pts: [[1, 2]] }, { e: false, w: 8, pts: [[3, 4]] }] });
  assert.deepEqual(M.normalizeMask(undefined), { ops: [], inv: false });
  const many = M.normalizeMask({ ops: Array.from({ length: M.MASK_MAX_OPS + 20 }, () => disc(0, 0, 2)) });
  assert.equal(many.ops.length, M.MASK_MAX_OPS);
  const long = M.normalizeMask({ ops: Array.from({ length: 4 }, () => ({ w: 2, pts: Array.from({ length: 1500 }, (_, i) => [i, 0]) })) });
  assert.ok(M.maskPoints(long) <= M.MASK_MAX_POINTS, "batch record stays small");
});

await test("maskUsed / maskIn: a mask needs a painted stroke in the rectangle; eraser-only or outside = no mask", () => {
  assert.equal(M.maskUsed(M.normalizeMask({ ops: [disc(1100, 2100, 20, true)] })), false);
  assert.equal(M.maskIn({ ops: [disc(1100, 2100, 20, true)] }, RECT), null);
  assert.equal(M.maskIn({ ops: [disc(100, 100, 20)] }, RECT), null, "painted far outside");
  const m = M.maskIn({ inv: true, ops: [disc(1100, 2100, 20), disc(10, 10, 4)] }, RECT);
  assert.deepEqual(m, { inv: true, ops: [{ e: false, w: 20, pts: [[1100, 2100]] }] }, "outside strokes dropped, inversion kept");
});

await test("translateMask moves every stroke with the rectangle, keeps eraser + inversion", () => {
  const t = M.translateMask({ inv: true, ops: [{ e: true, w: 4, pts: [[1, 2]] }] }, 10, -5);
  assert.deepEqual(t, { inv: true, ops: [{ e: true, w: 4, pts: [[11, -3]] }] });
});

// ---------- raster ----------

await test("rasterMask: paint, eraser in order, inversion only inside the rectangle, nothing outside it", () => {
  const view = { x: 900, y: 1900, width: 600, height: 500 };   // more than the rectangle (like the sent picture)
  const w = 600, h = 500;   // 1 px per scene px
  const m = { inv: false, ops: [disc(1100, 2100, 60), disc(1100, 2100, 20, true)] };
  const A = M.rasterMask(m, view, w, h, RECT);
  assert.equal(at(A, w, 200, 200), 0, "erased centre (scene 1100,2100)");
  assert.equal(at(A, w, 200 + 25, 200), 1, "ring left by the eraser is painted");
  assert.equal(at(A, w, 200 + 35, 200), 0, "outside the brush");
  const inv = M.rasterMask({ ...m, inv: true }, view, w, h, RECT);
  assert.equal(at(inv, w, 200, 200), 1, "inverted: the erased hole changes");
  assert.equal(at(inv, w, 200 + 25, 200), 0, "inverted: the painted ring stays");
  assert.equal(at(inv, w, 350, 300), 1, "inverted: the rest of the rectangle changes");
  assert.equal(at(inv, w, 50, 50), 0, "never outside the rectangle (scene 950,1950)");
  assert.equal(at(inv, w, 550, 450), 0);
  // a stroke over the rectangle's edge is cut at the edge
  const edge = M.rasterMask({ ops: [disc(1000, 2150, 40)] }, view, w, h, RECT);
  assert.equal(at(edge, w, 99, 250), 0, "scene x 999 is outside");
  assert.equal(at(edge, w, 100, 250), 1, "scene x 1000 is inside");
});

await test("the same mask at different raster sizes covers the same part of the scene (overlay, sent picture, tile)", () => {
  const m = M.maskIn({ ops: [{ w: 40, pts: [[1050, 2050], [1350, 2250]] }] }, RECT);
  const big = M.rasterMask(m, RECT, 400, 300, RECT), small = M.rasterMask(m, RECT, 200, 150, RECT);
  const cov = M.coverage(big);
  assert.ok(cov > 0.1 && cov < 0.4, `coverage ${cov}`);
  assert.ok(Math.abs(M.coverage(small) - cov) < 0.02, "same share at half size");
  assert.ok(M.coverage(M.rasterMask({ ops: [] }, RECT, 40, 30, RECT)) === 0);
});

// ---------- feather, outline, composite ----------

await test("featherAlpha: 0 outside the mask, ramps inwards, 255 from `feather` px inside; 0 = sharp", () => {
  const w = 101, h = 101, A = new Uint8Array(w * h);
  for (let y = 20; y < 81; y++) for (let x = 20; x < 81; x++) A[y * w + x] = 1;   // 61×61 square
  const hard = M.featherAlpha(A, w, h, 0);
  assert.equal(at(hard, w, 20, 50), 255);
  assert.equal(at(hard, w, 19, 50), 0);
  const f = M.featherAlpha(A, w, h, 10);
  for (let i = 0; i < A.length; i++) if (!A[i]) assert.equal(f[i], 0, "outside the mask is untouched");
  assert.ok(at(f, w, 20, 50) < 20, "edge pixel almost transparent");
  let prev = -1;
  for (let x = 20; x <= 32; x++) { assert.ok(at(f, w, x, 50) >= prev, "monotonic inwards"); prev = at(f, w, x, 50); }
  assert.equal(at(f, w, 31, 50), 255, "full at 10 px in");
  assert.equal(at(f, w, 50, 50), 255);
  // the raster's own border is an edge too (the rectangle's edge fades, as with the plain rectangle)
  const full = M.featherAlpha(new Uint8Array(w * h).fill(1), w, h, 10);
  assert.ok(at(full, w, 0, 50) < 20 && at(full, w, 50, 50) === 255);
});

await test("outlineOf: the red line lies just outside the mask, `lw` px thick, never inside it", () => {
  const w = 80, h = 60, A = new Uint8Array(w * h);
  for (let y = 20; y < 40; y++) for (let x = 20; x < 60; x++) A[y * w + x] = 1;
  const O = M.outlineOf(A, w, h, 4);
  for (let i = 0; i < A.length; i++) if (A[i]) assert.equal(O[i], 0);
  assert.equal(at(O, w, 19, 30), 1);
  assert.equal(at(O, w, 16, 30), 1, "4 px out");
  assert.equal(at(O, w, 15, 30), 0, "5 px out");
  assert.equal(at(O, w, 5, 5), 0);
});

await test("composite: the tile (result + feathered mask alpha) over the map changes ONLY pixels inside the mask", () => {
  const w = 120, h = 90;
  const m = M.maskIn({ ops: [{ w: 120, pts: [[1150, 2100], [1250, 2150]] }, disc(1180, 2120, 30, true)] }, RECT);
  const tileRect = RECT, scale = w / RECT.width;
  const hard = M.rasterMask(m, tileRect, w, h, tileRect);
  const alpha = M.featherAlpha(hard, w, h, 8 * scale);   // processResult: feather (scene px) × file scale
  const base = new Uint8ClampedArray(w * h * 4), tile = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) { base.set([40, 90, 140, 255], i * 4); tile.set([250, (i * 7) & 255, 10, 255], i * 4); }
  M.applyAlpha(tile, alpha);
  let inside = 0, changed = 0;
  for (let i = 0; i < w * h; i++) {
    const a = tile[i * 4 + 3] / 255;
    const out = [0, 1, 2].map((c) => Math.round(base[i * 4 + c] * (1 - a) + tile[i * 4 + c] * a));
    const same = out.every((v, c) => v === base[i * 4 + c]);
    if (!hard[i]) assert.ok(same, `pixel ${i % w},${Math.floor(i / w)} outside the mask changed`);
    else { inside++; if (!same) changed++; }
  }
  assert.ok(inside > 500 && changed / inside > 0.9, `most mask pixels take the result (${changed}/${inside})`);
  assert.equal(hard[Math.round((2120 - 2000) * scale) * w + Math.round((1180 - 1000) * scale)], 0, "the erased spot stays the map");
});

// ---------- OpenAI mask PNG ----------

await test("OpenAI mask: PNG of the sent picture's size, RGBA, alpha 0 exactly where the model may paint, opaque elsewhere", async () => {
  const region = { x: 800, y: 1850, width: 800, height: 600 };   // sent area around RECT
  const w = 512, h = 384;
  const m = M.maskIn({ ops: [{ w: 50, pts: [[1100, 2100], [1300, 2200]] }] }, RECT);
  const A = M.rasterMask(m, region, w, h, RECT);
  const png = await M.maskPng(A, w, h);
  const d = await decodePng(png);
  assert.deepEqual([d.w, d.h, d.colorType, d.bitDepth], [w, h, 6, 8]);
  let n0 = 0;
  for (let i = 0; i < w * h; i++) {
    assert.equal(d.data[i * 4 + 3], A[i] ? 0 : 255);
    if (!A[i]) assert.deepEqual([d.data[i * 4], d.data[i * 4 + 1], d.data[i * 4 + 2]], [0, 0, 0]);
    n0 += A[i];
  }
  assert.ok(n0 > 100, "something transparent");
  assert.ok(png.length < 20000, `small file (${png.length} B)`);
});

// ---------- providers ----------

const PNG1 = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const picture = new Blob([PNG1], { type: "image/png" });
const B64 = Buffer.from(PNG1).toString("base64");

await test("OpenAI Now: images/edits gets the mask PNG next to the one picture (stubbed fetch)", async () => {
  const openai = await import("../scripts/providers/openai.mjs");
  const A = new Uint8Array(16 * 16); A.fill(1, 0, 64);
  const mask = new Blob([await M.maskPng(A, 16, 16)], { type: "image/png" });
  const calls = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init) => { calls.push({ url: String(url), init }); return new Response(JSON.stringify({ data: [{ b64_json: B64 }] }), { status: 200 }); };
  try { await openai.generate({ apiKey: "sk-test-placeholder", model: "gpt-image-2.6-flare", prompt: "p", refs: [picture], mask, width: 1024, height: 1024 }); }
  finally { globalThis.fetch = real; }
  const form = calls[0].init.body;
  assert.equal(form.getAll("image[]").length, 1);
  const sent = form.get("mask");
  assert.ok(sent, "mask field");
  assert.equal(sent.size, mask.size);
  // the generation core passes a mask to OpenAI only (Gemini / OpenRouter have no mask parameter)
  assert.match(read("scripts/generate-flow.mjs"), /\.\.\.\(mask && cfg\.provider === "openai" \? \{ mask \} : \{\}\)/);
});

await test("OpenAI Batch: the mask is uploaded once and every edit line carries it as `mask` (stubbed fetch)", async () => {
  const { submitOpenAI } = await import("../scripts/batch/openai.mjs");
  const A = new Uint8Array(8 * 8); A.fill(1, 0, 16);
  const mask = new Blob([await M.maskPng(A, 8, 8)], { type: "image/png" });
  const items = [1, 2].map((i) => ({ id: `t${i}`, prompt: "p", refs: [picture], mask, width: 1024, height: 1024, quality: "low" }));
  let n = 0, jsonl = null;
  const uploads = [];
  const real = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).endsWith("/files")) {
      const purpose = init.body.get("purpose");
      if (purpose === "batch") jsonl = await init.body.get("file").text();
      else uploads.push(init.body.get("file").size);
      return new Response(JSON.stringify({ id: `file-${n++}` }), { status: 200 });
    }
    if (String(url).endsWith("/batches")) return new Response(JSON.stringify({ id: "batch_x" }), { status: 200 });
    return new Response("{}", { status: 404 });
  };
  try { await submitOpenAI({ apiKey: "sk-test-placeholder", model: "gpt-image-2.5-flare", items }); }
  finally { globalThis.fetch = real; }
  assert.deepEqual(uploads.sort(), [picture.size, mask.size].sort(), "picture + mask, each once");
  const lines = jsonl.trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 2);
  for (const l of lines) {
    assert.equal(l.url, "/v1/images/edits");
    assert.ok(l.body.mask?.file_id, "mask file id");
    assert.notEqual(l.body.mask.file_id, l.body.images[0].file_id);
  }
  assert.equal(lines[0].body.mask.file_id, lines[1].body.mask.file_id);
});

await test("Gemini Batch: no mask anywhere in the request (the picture + prompt carry it)", () => {
  const g = read("scripts/batch/gemini.mjs");
  assert.ok(!/mask/i.test(g));
});

// ---------- prompt ----------

await test("prompt: the mask sentence only with a mask; the default prompt without one is word for word the previous default", () => {
  const vars = { description: "a collapsed wall", grid: 50, distance: 5, units: "ft" };
  const off = C.renderTilePrompt(C.DEFAULT_TILE_PROMPT, vars);
  assert.equal(off, C.renderTilePrompt(C.LEGACY_TILE_PROMPTS[4], vars));
  assert.ok(!/freehand/.test(off));
  const on = C.renderTilePrompt(C.DEFAULT_TILE_PROMPT, { ...vars, mask: C.MASK_PROMPT });
  assert.ok(on.includes(`red rectangle: a collapsed wall. ${C.MASK_PROMPT} The red rectangle is a hard border`), on);
  assert.equal(C.renderTilePrompt("Paint {description}.", { description: "x", mask: C.MASK_PROMPT }), `Paint x. ${C.MASK_PROMPT}`, "own template: appended");
  assert.equal(C.tilePromptTemplate(C.LEGACY_TILE_PROMPTS[4]), C.DEFAULT_TILE_PROMPT, "the saved previous default migrates");
  assert.ok(/^[\x20-\x7e]+$/.test(C.MASK_PROMPT));
});

// ---------- batch carries the mask ----------

await test("batch record: packGeometry carries the packed mask (relative, whole px); unpack returns it on the scene; JSON-safe and small", () => {
  const m = M.maskIn({ inv: true, ops: [{ w: 30.04, pts: [[1100.4, 2100.6], [1200, 2150]] }, { e: true, w: 10, pts: [[1150, 2120]] }] }, RECT);
  const g = C.packGeometry({ sceneId: "s1", bbox: RECT, region: RECT, ratio: 4 / 3, points: C.rectOf(RECT), feather: 8, mask: M.packMask(m, RECT) });
  const stored = JSON.parse(JSON.stringify(g));
  assert.deepEqual(stored.mask, { inv: 1, ops: [{ e: 0, w: 30, pts: [[100, 101], [200, 150]] }, { e: 1, w: 10, pts: [[150, 120]] }] });
  const back = M.unpackMask(stored.mask, stored.bbox);
  assert.deepEqual(back, { inv: true, ops: [{ e: false, w: 30, pts: [[1100, 2101], [1200, 2150]] }, { e: true, w: 10, pts: [[1150, 2120]] }] });
  assert.equal(C.packGeometry({ sceneId: "s1", bbox: RECT, region: RECT, ratio: 1, points: C.rectOf(RECT), feather: 0 }).mask, undefined, "no mask, no key");
  assert.equal(M.packMask(null, RECT), null);
  assert.equal(M.unpackMask(undefined, RECT), null);
  // the batch result is cut with the same raster as Now
  const now = M.rasterMask(m, RECT, 200, 150, RECT), later = M.rasterMask(back, RECT, 200, 150, RECT);
  let diff = 0;
  for (let i = 0; i < now.length; i++) diff += now[i] !== later[i];
  assert.ok(diff / now.length < 0.01, `rounding moves at most an edge pixel here and there (${diff})`);
  // worst case record size stays well under the batch record's comfort zone
  const big = M.normalizeMask({ ops: Array.from({ length: 40 }, (_, i) => ({ w: 20, pts: Array.from({ length: 100 }, (_, j) => [1000 + j * 4, 2000 + i * 7]) })) });
  assert.ok(JSON.stringify(M.packMask(big, RECT)).length < 60000);
});

await test("batch flow wiring: submit packs job.mask into meta.tile and sends the OpenAI mask file; apply unpacks it into processResult's geom", () => {
  const src = read("scripts/tile/tile-flow.mjs");
  assert.match(src, /feather: job\.geom\.feather, mask: packMask\(job\.mask, job\.tileRect\) \}\);/);
  assert.match(src, /prompt, refs, \.\.\.\(job\.maskBlob \? \{ mask: job\.maskBlob \} : \{\}\)/);
  assert.match(src, /mask: unpackMask\(g\.mask, g\.bbox\) \};/, "geomFromMeta");
  assert.match(src, /const \{ canvas: tile \} = await processResult\(blob, geom, /, "batch apply cuts with the geometry (and its mask)");
  const img = read("scripts/tile/tile-image.mjs");
  assert.match(img, /if \(geom\.mask\) \{[\s\S]*rasterMask\(geom\.mask, geom\.tileRect, w, h, geom\.tileRect\)[\s\S]*featherAlpha\(M, w, h, Math\.max\(0, Number\(geom\.feather\) \|\| 0\) \* r\.scale\)/);
  assert.match(src, /geom: \{ points, region: plan\.region, tileRect, ratio: plan\.ratio, feather: o\.feather, mask: painted \}/, "Now uses the same geom.mask");
  assert.match(src, /if \(known === undefined && job\.send && !job\.mask\)/, "no W9 growth with a mask");
  assert.equal(C.tileRectFor({ tileRect: RECT, expansion: { expanded: true, rect: { x: 0, y: 0, width: 9, height: 9 } }, crop: false, masked: true }), RECT);
});

// ---------- options + UI wiring ----------

await test("options: maskSize remembered and clamped; old W7-A `mask` key still ignored", () => {
  assert.equal(C.normalizeTileOptions({}).maskSize, M.MASK_SIZE.def);
  assert.equal(C.normalizeTileOptions({ maskSize: 1 }).maskSize, M.MASK_SIZE.min);
  assert.equal(C.normalizeTileOptions({ maskSize: "999" }).maskSize, M.MASK_SIZE.max);
  assert.equal(C.normalizeTileOptions({ maskSize: "abc" }).maskSize, M.MASK_SIZE.def);
  assert.ok(!("mask" in C.normalizeTileOptions({ mask: true })));
  assert.equal(C.DEFAULT_TILE_OPTS.maskSize, M.MASK_SIZE.def);
});

await test("UI wiring: HUD mask mode (paint, eraser, size slider, undo, invert, clear), overlay from the shared raster, dialog section, EN+PL", () => {
  const draw = read("scripts/tile/tile-draw.mjs");
  for (const a of ["maskPaint", "maskErase", "maskUndo", "maskInvert", "maskClear"]) assert.match(draw, new RegExp(`data-action="${a}"`));
  assert.match(draw, /data-mode="mask"/);
  assert.match(draw, /type="range" name="maskSize" min="\$\{MASK_SIZE\.min\}" max="\$\{MASK_SIZE\.max\}"/);
  assert.match(draw, /if \(this\.undo\.length > MASK_UNDO\) this\.undo\.shift\(\);/, "a few undo steps, bounded");
  assert.match(draw, /stampOp\(/, "the overlay uses the shared raster");
  assert.match(draw, /mask: maskIn\(this\.mask, b\)/, "only the mask in the rectangle leaves the tool");
  assert.ok(!/ctrlKey|e\.key === "[a-z]"/.test(draw), "no new keyboard shortcuts");
  const app = read("scripts/tile/tile-app.mjs");
  assert.match(app, /mask: TileDialog\.#onMask,/);
  assert.match(app, /clearMask: TileDialog\.#onClearMask,/);
  assert.match(app, /return startAiTile\(\{ points, strokes, mask, description, mode \}\);/, "back to the map keeps the mask");
  assert.match(app, /canCrop: !!this\.job && !this\.job\.mask && !this\.pasted/);
  assert.match(app, /prepareJob\(\{ scene: this\.scene, points: this\.points, strokes: this\.strokes, mask: this\.mask,/);
  const tpl = read("templates/tile-dialog.hbs");
  assert.match(tpl, /data-action="mask"/);
  assert.match(tpl, /data-action="clearMask"/);
  assert.match(tpl, /class="aiimg-tile-maskview" src="\{\{maskView\}\}"/);
  const keys = ["ToolMask", "MaskTool", "MaskPaint", "MaskErase", "MaskSize", "MaskUndo", "MaskInvert", "MaskClear", "HintMask", "MaskFull",
    "ErrMaskEmpty", "MaskTitle", "MaskHint", "MaskOn", "MaskOnFile", "MaskInverted", "MaskNone", "MaskDraw", "MaskEdit"];
  for (const l of ["en", "pl"]) {
    const j = JSON.parse(read(`lang/${l}.json`));
    for (const k of keys) assert.ok(j[`AIIMG.Tile.${k}`], `${l} ${k}`);
  }
  const used = [...new Set([...draw.matchAll(/AIIMG\.Tile\.(Mask\w+|HintMask|ToolMask|ErrMaskEmpty)/g), ...app.matchAll(/AIIMG\.Tile\.(Mask\w+)/g), ...tpl.matchAll(/AIIMG\.Tile\.(Mask\w+)/g), ...read("scripts/tile/tile-flow.mjs").matchAll(/AIIMG\.Tile\.(\w*Mask\w*)/g)].map((x) => x[1]))];
  for (const k of used) assert.ok(keys.includes(k), `key used in code is tested: ${k}`);
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
