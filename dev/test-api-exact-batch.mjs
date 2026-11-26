// Lossless saves for other modules (review blocker B1 of Talking Heads' expressions plan): saveTo.exactName,
// output.passthrough, RGBA PNG writer, and batch results handed to a module's registered handler (api.submitImageBatch +
// registerBatchApply). Pure Node with a fake FilePicker; no network. Run from the module folder:
//   node dev/test-api-exact-batch.mjs
import assert from "node:assert/strict";
import { inflateSync } from "node:zlib";

// ---- minimal Foundry fakes (only what save-image.mjs / apply.mjs touch) ----
const disk = new Map();   // path -> {bytes, options}
let uploads = 0;
globalThis.game = { user: { isGM: true, id: "gm", name: "GM", can: () => true }, settings: { get: () => false }, i18n: { localize: (k) => k, format: (k) => k } };
globalThis.ui = { notifications: { error() {}, warn() {}, info() {} } };
class F { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: F, StringField: F, ObjectField: F, BooleanField: F, ArrayField: F, SchemaField: F } }, utils: { escapeHTML: (x) => String(x), randomID: () => Math.random().toString(36).slice(2, 18) }, applications: { apps: { FilePicker: { implementation: {
  async createDirectory() { return true; },
  async browse(_src, dir) { return { files: [...disk.keys()].filter((p) => p.slice(0, p.lastIndexOf("/")) === dir) }; },
  async upload(_src, dir, file, _body, options) {
    uploads++;
    const path = `${dir}/${file.name}`;
    disk.set(path, { bytes: new Uint8Array(await file.arrayBuffer()), options, type: file.type });
    return { path };
  }
} } } } };

const { exactFileName, saveImageBlobEx, EXACT_NAME_RE } = await import("../scripts/save-image.mjs");
const { encodePng, crc32 } = await import("../scripts/depth/post.mjs");
const { registerBatchApply, batchApplyHandler } = await import("../scripts/batch/external.mjs");
const { applyBatchItem } = await import("../scripts/batch/apply.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

/** Decode what encodePng writes (Paeth rows, 8 bit): -> {w, h, color, px: Uint8Array}. */
function readPng(bytes) {
  const b = Buffer.from(bytes);
  let o = 8, ihdr = null; const idat = [];
  while (o < b.length) {
    const len = b.readUInt32BE(o), type = b.toString("latin1", o + 4, o + 8), data = b.subarray(o + 8, o + 8 + len);
    assert.equal((crc32(b.subarray(o + 4, o + 8 + len)) ^ 0xffffffff) >>> 0, b.readUInt32BE(o + 8 + len), `crc ${type}`);
    if (type === "IHDR") ihdr = { w: data.readUInt32BE(0), h: data.readUInt32BE(4), depth: data[8], color: data[9] };
    if (type === "IDAT") idat.push(data);
    o += 12 + len;
  }
  const ch = { 0: 1, 2: 3, 4: 2, 6: 4 }[ihdr.color], stride = ihdr.w * ch;
  const f = inflateSync(Buffer.concat(idat)); const px = new Uint8Array(stride * ihdr.h);
  const paeth = (a, b2, c) => { const p = a + b2 - c, pa = Math.abs(p - a), pb = Math.abs(p - b2), pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b2 : c; };
  for (let y = 0; y < ihdr.h; y++) {
    assert.equal(f[y * (stride + 1)], 4, "Paeth filter");
    for (let x = 0; x < stride; x++) {
      const a = x >= ch ? px[y * stride + x - ch] : 0, b2 = y ? px[(y - 1) * stride + x] : 0, c = x >= ch && y ? px[(y - 1) * stride + x - ch] : 0;
      px[y * stride + x] = (f[y * (stride + 1) + 1 + x] + paeth(a, b2, c)) & 0xff;
    }
  }
  return { ...ihdr, px };
}

const PNG_SIG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82]);
const fakePng = (tag) => new Blob([PNG_SIG, new TextEncoder().encode(tag)], { type: "image/png" });

await test("exactFileName: caller's stem exactly + extension of the real type; unsafe stems refused", () => {
  assert.equal(exactFileName("smile.k3j9x0_raw", "image/png"), "smile.k3j9x0_raw.png");
  assert.equal(exactFileName("anchor.ab12cd", "image/webp"), "anchor.ab12cd.webp");
  for (const bad of ["", "../x", "a/b", "a\\b", ".hidden", "a..b", "spa ce", "zażółć", "x".repeat(121)]) {
    assert.throws(() => exactFileName(bad, "image/png"), /safe file name/, bad);
    assert.ok(!EXACT_NAME_RE.test(bad), bad);
  }
});

await test("encodePng RGBA (colour type 6): lossless round trip; a pixel with alpha 0 keeps its RGB", async () => {
  const w = 5, h = 3, raw = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) raw.set([(i * 37) & 255, (i * 91) & 255, (i * 13 + 200) & 255, i % 3 === 0 ? 0 : (i * 50) & 255], i * 4);
  raw.set([12, 250, 251, 0], 0);   // a keyed pixel bled with colour, fully transparent
  const png = readPng(await encodePng({ width: w, height: h, colorType: 6, bitDepth: 8, raw }));
  assert.equal(png.color, 6); assert.equal(png.w, w); assert.equal(png.h, h);
  assert.deepEqual([...png.px], [...raw]);
  assert.deepEqual([...png.px.subarray(0, 4)], [12, 250, 251, 0]);
});

await test("encodePng: grey+alpha works, unknown colour types and wrong sizes are refused", async () => {
  const png = readPng(await encodePng({ width: 2, height: 1, colorType: 4, bitDepth: 8, raw: Uint8Array.from([10, 0, 200, 255]) }));
  assert.deepEqual([...png.px], [10, 0, 200, 255]);
  await assert.rejects(encodePng({ width: 1, height: 1, colorType: 3, bitDepth: 8, raw: new Uint8Array(1) }), /colour type 3/);
  await assert.rejects(encodePng({ width: 2, height: 2, colorType: 6, bitDepth: 8, raw: new Uint8Array(15) }), /PNG/);
});

await test("passthrough + exactName: provider bytes saved untouched under the exact name, marked optimized", async () => {
  const blob = fakePng("RAW-1");
  const { path, stats } = await saveImageBlobEx(blob, { dir: "mth/sets/s1", name: "smile.aaaaaa_raw", exactName: true, passthrough: true, optimize: { maxEdge: 64, format: "webp", quality: 0.5 } });
  assert.equal(path, "mth/sets/s1/smile.aaaaaa_raw.png");
  const f = disk.get(path);
  assert.deepEqual([...f.bytes], [...new Uint8Array(await blob.arrayBuffer())], "bytes untouched (no WebP, no resize)");
  assert.equal(f.options.optimized, true, "local-media-optimizer must not re-encode it");
  assert.equal(stats.via, "passthrough");
});

await test("exactName: an existing file is an error (Foundry would overwrite it); ifExists reuse returns it without upload", async () => {
  await assert.rejects(saveImageBlobEx(fakePng("RAW-2"), { dir: "mth/sets/s1", name: "smile.aaaaaa_raw", exactName: true, passthrough: true }), /already exists/);
  const before = uploads;
  const r = await saveImageBlobEx(fakePng("RAW-2"), { dir: "mth/sets/s1", name: "smile.aaaaaa_raw", exactName: true, passthrough: true, ifExists: "reuse" });
  assert.equal(r.path, "mth/sets/s1/smile.aaaaaa_raw.png"); assert.equal(r.reused, true); assert.equal(uploads, before);
  const old = disk.get(r.path).bytes;
  assert.equal(new TextDecoder().decode(old.subarray(16)), "RAW-1", "the first file was not overwritten");
});

await test("without exactName the old naming (slug + time + random suffix) is unchanged", async () => {
  const { path } = await saveImageBlobEx(fakePng("X"), { dir: "mth/other", name: "Smile Raw", passthrough: true });
  assert.match(path, /^mth\/other\/smile-raw-[a-z0-9]+\.png$/);
});

await test("registerBatchApply: id rules, replace, unregister only its own handler", () => {
  assert.throws(() => registerBatchApply("bad id!", () => {}), /bad id/);
  assert.throws(() => registerBatchApply("ok.id", null), /function/);
  const f1 = () => {}, f2 = () => {};
  const off1 = registerBatchApply("t.one", f1);
  registerBatchApply("t.one", f2);
  off1();                                    // f1 is no longer the handler: nothing removed
  assert.equal(batchApplyHandler("t.one"), f2);
  assert.equal(batchApplyHandler("t.none"), null);
});

await test("batch item with meta.apply: saved lossless under saveTo, handler gets path/payload/cost, document untouched", async () => {
  const calls = [];
  registerBatchApply("mth.expr", async (a) => { calls.push(a); });
  const item = { id: "smile", target: { field: "img" }, meta: { apply: "mth.expr", saveTo: { dir: "mth/sets/s2", name: "smile.bbbbbb_raw" }, payload: { actorUuid: "Actor.x", key: "smile" } } };
  const blob = fakePng("RAW-S");
  const r = await applyBatchItem(item, blob, { id: "b1", provider: "openai", model: "gpt-image-2.5-flare" }, undefined, { cost: 0.0105 });
  assert.equal(r.ok, true);
  assert.equal(r.path, "mth/sets/s2/smile.bbbbbb_raw.png");
  assert.deepEqual([...disk.get(r.path).bytes], [...new Uint8Array(await blob.arrayBuffer())]);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].payload, { actorUuid: "Actor.x", key: "smile" });
  assert.equal(calls[0].cost, 0.0105);
  assert.equal(calls[0].batch.model, "gpt-image-2.5-flare");
});

await test("handler failure / missing handler: the image stays saved, the error is not permanent (retried with the saved path)", async () => {
  registerBatchApply("mth.fail", async () => { throw new Error("depth busy"); });
  const item = { id: "sad", meta: { apply: "mth.fail", saveTo: { dir: "mth/sets/s3", name: "sad.cccccc_raw" } } };
  const r1 = await applyBatchItem(item, fakePng("RAW-SAD"), { id: "b2" });
  assert.equal(r1.ok, false); assert.equal(r1.permanent, false); assert.equal(r1.path, "mth/sets/s3/sad.cccccc_raw.png");
  const before = uploads;
  let got = null;
  registerBatchApply("mth.fail", async (a) => { got = a.path; });
  const r2 = await applyBatchItem(item, fakePng("RAW-SAD"), { id: "b2" }, r1.path);
  assert.equal(r2.ok, true); assert.equal(got, r1.path); assert.equal(uploads, before, "no second upload");
  const r3 = await applyBatchItem({ id: "x", meta: { apply: "mth.nobody", saveTo: { dir: "mth/sets/s3", name: "x.dddddd_raw" } } }, fakePng("X"), { id: "b3" });
  assert.equal(r3.ok, false); assert.match(r3.error, /No handler "mth.nobody"/); assert.ok(disk.has(r3.path));
  const r4 = await applyBatchItem({ id: "y", meta: { apply: "mth.fail2" } }, fakePng("Y"), { id: "b4" });
  assert.equal(r4.ok, false); assert.match(r4.path, /^ai-image-gen\/_candidates\/b4\//, "no saveTo: kept in the candidates folder");
});

await test("bugfix H-12: a handler's own readable reason (userMessage + code) is what the record keeps, not 'provider error'", async () => {
  registerBatchApply("mth.cut", async () => { throw Object.assign(new Error("No key colour"), { userMessage: "Brak tła w kolorze klucza.", code: "noKey", permanent: true }); });
  const r = await applyBatchItem({ id: "z", meta: { apply: "mth.cut", saveTo: { dir: "mth/sets/s3", name: "z.eeeeee_raw" } } }, fakePng("Z"), { id: "b5" });
  assert.equal(r.ok, false); assert.equal(r.permanent, true);
  assert.equal(r.error, "[module:noKey] Brak tła w kolorze klucza.");
  const { reasonFor } = await import("../scripts/batch-ui.mjs");
  assert.deepEqual(reasonFor(r.error), { text: "Brak tła w kolorze klucza.", raw: r.error });
  // a plain handler error keeps its old text (and the old "provider error" wording); a bad code is dropped
  const { moduleErrorText } = await import("../scripts/batch/apply.mjs");
  assert.equal(moduleErrorText(new Error("x")), "");
  assert.equal(moduleErrorText({ userMessage: "Tekst", code: "bad code!" }), "[module] Tekst");
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
