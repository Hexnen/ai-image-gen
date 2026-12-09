// 2026-12-09 (owner "Tak. Oba", after the WebP measurement): (1) big saves get the higher WebP quality: a type's quality that is
// its default ("auto") is raised to BIG_QUALITY (0.92) when the saved file's longer side is >= BIG_EDGE (4096); a quality the GM
// set (Output tab, "Auto" unticked) wins at every size. (2) a finished canvas (sketch map, AI Tile, composite, pipeline token) goes
// to the saver as it is: encoded once, no PNG in between. Fake canvas / Foundry, no network, no keys, no paid call. The pixel
// identity of (2) in a real browser: dev/check-canvas-save.mjs (headless Chrome).
// Run from the module folder: node dev/test-save-quality.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// ---------- fake browser + Foundry ----------
const encodes = [];   // every canvas encode: [width, height, type, quality]
/** A canvas whose encode gives a blob of the asked type (records it) and whose 2D context accepts every call. */
class FakeCanvas {
  constructor(w, h) { this.width = w; this.height = h; }
  getContext() { return new Proxy({}, { get: (t, k) => (k in t ? t[k] : () => undefined), set: (t, k, v) => { t[k] = v; return true; } }); }
  async convertToBlob({ type = "image/png", quality } = {}) { encodes.push([this.width, this.height, type, quality]); return new Blob([new Uint8Array(16)], { type }); }
}
globalThis.OffscreenCanvas = FakeCanvas;
let bitmap = { width: 1024, height: 1024 };
const decodes = [];
globalThis.createImageBitmap = async (b) => { decodes.push(b.type); return { ...bitmap, close() {} }; };
const store = new Map();
const uploads = [];
class DataField { constructor(o = {}) { Object.assign(this, o); } }
globalThis.ui = { notifications: { error() {}, warn() {}, info() {}, notify: () => ({}) } };
globalThis.Hooks = { callAll() {}, call() { return true; }, on() {}, once() {}, off() {} };
globalThis.foundry = {
  data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField } },
  utils: { randomID: () => Math.random().toString(36).slice(2, 10), getRoute: (p) => `/${p}`, escapeHTML: (s) => String(s), deepClone: structuredClone },
  applications: { apps: { FilePicker: { implementation: {
    async createDirectory() { throw new Error("EEXIST"); },
    async browse() { return { files: [] }; },
    async upload(_s, dir, file) { uploads.push({ path: `${dir}/${file.name}`, type: file.type, size: file.size }); return { path: `${dir}/${file.name}` }; }
  } } } }
};
const modules = new Map();
let optimizeOn = true;
globalThis.game = {
  user: { id: "gm", name: "GM", isGM: true, can: () => true },
  get users() { return [this.user]; },
  i18n: { lang: "en", has: () => false, format: (k, d) => `${k} ${JSON.stringify(d ?? {})}`, localize: (k) => k },
  modules,
  system: { id: "test" },
  settings: {
    get: (ns, k) => (k === "optimizeImages" ? optimizeOn : store.has(`${ns}.${k}`) ? structuredClone(store.get(`${ns}.${k}`)) : undefined),
    set: async (ns, k, v) => { store.set(`${ns}.${k}`, structuredClone(v)); return v; }
  }
};

const O = await import("../scripts/optimize.mjs");
const { saveImageBlobEx } = await import("../scripts/save-image.mjs");
const T = await import("../scripts/image-types.mjs");
const CS = await import("../scripts/config-store.mjs");
const { MODULE_ID } = await import("../scripts/constants.mjs");
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

// a PNG / JPEG / WebP header of a given size (imageSize reads it, no decoding)
function pngHeader(w, h) {
  const b = new Uint8Array(33);
  b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(b.buffer).setUint32(16, w);
  new DataView(b.buffer).setUint32(20, h);
  b[24] = 8; b[25] = 2;
  return new Blob([b], { type: "image/png" });
}

// ---------- (1) the quality rule ----------
await test("rule: auto = the type's default below 4096 px, at least 0.92 from 4096 px (saved size); an explicit quality wins at every size", () => {
  assert.equal(O.BIG_EDGE, 4096);
  assert.equal(O.BIG_QUALITY, 0.92);
  assert.equal(O.DEFAULT_OUTPUT.quality, 0.85, "the general default stays 0.85 (small files unchanged)");
  const auto = { quality: 0.85, qualityAuto: true }, own = { quality: 0.85, qualityAuto: false };
  assert.equal(O.saveQuality(auto, 4095), 0.85);
  assert.equal(O.saveQuality(auto, 4096), 0.92);
  assert.equal(O.saveQuality(auto, 8192), 0.92);
  assert.equal(O.saveQuality(own, 8192), 0.85, "the GM's 85 % stays 85 % on a big map");
  assert.equal(O.saveQuality({ quality: 0.6, qualityAuto: false }, 8192), 0.6, "also lower");
  assert.equal(O.saveQuality({ quality: 0.95, qualityAuto: true }, 8192), 0.95, "a type default above 0.92 is never lowered");
  assert.equal(O.saveQuality({ quality: 0.9, qualityAuto: true }, 4096), 0.92, "AI Tile's 0.9 default: 0.92 at 4096");
  // the SAVED size counts: a 8K picture saved with a 3072 limit is a small file
  assert.equal(O.savedLongest(8192, 3072), 3072);
  assert.equal(O.savedLongest(5000, 0), 5000);
  assert.equal(O.saveQuality(auto, O.savedLongest(8192, 3072)), 0.85);
});

await test("auto vs explicit: the saved flag decides; a save without it is auto when it holds the type's default (every old save stored the slider's value)", () => {
  assert.equal(O.qualityIsAuto({}), true, "nothing saved");
  assert.equal(O.qualityIsAuto({ outQuality: 0.85 }), true, "old save, untouched slider");
  assert.equal(O.qualityIsAuto({ outQuality: 0.7 }), false, "old save, the GM's own value");
  assert.equal(O.qualityIsAuto({ outQuality: 0.92 }, 0.92), true, "against the type's own default (sketch, scene, variants)");
  assert.equal(O.qualityIsAuto({ outQuality: 0.85 }, 0.92), false, "85 % on a type whose default is 92 % was chosen");
  assert.equal(O.qualityIsAuto({ outQuality: 0.85, outQualityAuto: false }), false, "the flag wins");
  assert.equal(O.qualityIsAuto({ outQuality: 0.5, outQualityAuto: true }), true);
  assert.equal(O.outputOptsFromConfig({}).qualityAuto, true);
  assert.equal(O.outputOptsFromConfig({ outQuality: 0.85, outQualityAuto: false }).qualityAuto, false);
});

await test("config store: unsaved types are auto; Save keeps the GM's explicit value (also 85 %), Auto stores the type's default; old saves read as above", async () => {
  T.registerImageType({ key: "mytest.big", label: "Big", group: "G", owner: MODULE_ID, defaults: { output: { maxEdge: 8192, format: "webp", quality: 0.92 } } });
  const plain = "test.Actor.npc";
  assert.equal(CS.getConfig(plain).outQualityAuto, true);
  assert.equal(CS.getConfig(plain).outQuality, 0.85);
  assert.equal(CS.getConfig("mytest.big").outQualityAuto, true);
  assert.equal(CS.getConfig("mytest.big").outQuality, 0.92);
  assert.equal(CS.defaultQuality("mytest.big"), 0.92);
  assert.equal(CS.defaultQuality(plain), 0.85);
  // explicit 85 %: kept, and the save path does not raise it
  await CS.setConfig(plain, { ...CS.getConfig(plain), outQualityAuto: false, outQuality: 0.85 });
  let c = CS.getConfig(plain);
  assert.deepEqual([c.outQualityAuto, c.outQuality], [false, 0.85]);
  assert.equal(O.saveQuality(O.outputOptsFromConfig(c), 8192), 0.85, "explicit type setting wins on a big file");
  // back to auto: the slider's value is not kept, the type's default is
  await CS.setConfig(plain, { ...c, outQualityAuto: true, outQuality: 0.6 });
  c = CS.getConfig(plain);
  assert.deepEqual([c.outQualityAuto, c.outQuality], [true, 0.85]);
  assert.equal(O.saveQuality(O.outputOptsFromConfig(c), 8192), 0.92);
  assert.equal(O.saveQuality(O.outputOptsFromConfig(c), 2048), 0.85);
  // a caller without the flag (old code paths, copies): inferred like an old save
  await CS.setConfig(plain, { ...c, outQualityAuto: undefined, outQuality: 0.7 });
  assert.deepEqual([CS.getConfig(plain).outQualityAuto, CS.getConfig(plain).outQuality], [false, 0.7]);
  // old saves (no flag) as stored in a world before this change
  const types = store.get(`${MODULE_ID}.imageTypes`);
  const old = (q) => { const { outQualityAuto: _a, ...rest } = types["test|Actor|npc"]; return { ...rest, outQuality: q }; };
  store.set(`${MODULE_ID}.imageTypes`, { ...types, "test|Actor|npc": old(0.85), "mytest|big": { ...old(0.85) } });
  assert.deepEqual([CS.getConfig(plain).outQualityAuto, CS.getConfig(plain).outQuality], [true, 0.85], "old untouched 85 % = auto");
  assert.deepEqual([CS.getConfig("mytest.big").outQualityAuto, CS.getConfig("mytest.big").outQuality], [false, 0.85], "85 % saved on a 92 % type = the GM's");
  // the Output tab / generate dialog text
  assert.deepEqual(O.qualityInfo(CS.getConfig(plain)), { pct: 85, auto: true, bigPct: 92, bigEdge: 4096 });
  assert.deepEqual(O.qualityInfo({ outQuality: 0.85, outMaxEdge: 3072 }), { pct: 85, auto: true, bigPct: null, bigEdge: 4096 }, "a limit below 4096: one quality");
  assert.equal(O.qualityInfo({ outQuality: 0.7, outQualityAuto: false }).bigPct, null);
  assert.deepEqual(O.qualityInfo(CS.getConfig("mytest.big")), { pct: 85, auto: false, bigPct: null, bigEdge: 4096 });
});

await test("save path: a file (built-in encoder) gets the rule from its saved size; local-media-optimizer gets it from the file header (no decode)", async () => {
  modules.delete("local-media-optimizer");
  const opts = O.outputOptsFromConfig({ outQuality: 0.85, outMaxEdge: 8192 });
  for (const [w, h, maxEdge, want] of [[4672, 3504, 8192, 0.92], [3000, 2000, 8192, 0.85], [8192, 6554, 3072, 0.85], [9344, 7008, 8192, 0.92]]) {
    bitmap = { width: w, height: h };
    encodes.length = 0;
    const r = await O.optimizeForSave(new Blob([new Uint8Array(8)], { type: "image/png" }), { ...opts, maxEdge });
    assert.equal(r.via, "builtin");
    assert.equal(encodes.length, 1);
    assert.equal(encodes[0][2], "image/webp");
    assert.equal(encodes[0][3], want, `${w}x${h} limit ${maxEdge}`);
  }
  bitmap = { width: 8192, height: 6554 };
  encodes.length = 0;
  await O.optimizeForSave(new Blob([new Uint8Array(8)], { type: "image/png" }), { ...opts, qualityAuto: false });
  assert.equal(encodes[0][3], 0.85, "explicit");
  // bare callers: no quality = auto; a quality without the flag = explicit (REF_OUTPUT 0.9 stays 0.9)
  encodes.length = 0;
  await O.optimizeForSave(new Blob([new Uint8Array(8)], { type: "image/png" }));
  await O.optimizeForSave(new Blob([new Uint8Array(8)], { type: "image/png" }), O.REF_OUTPUT);
  assert.deepEqual(encodes.map((e) => e[3]), [0.92, 0.9]);
  // local-media-optimizer: the quality it is asked for
  const asked = [];
  modules.set("local-media-optimizer", { active: true, version: "1.2.0", api: { optimizeImage: async (b, o) => { asked.push(o.quality); return { blob: b, changed: false }; } } });
  try {
    await O.optimizeForSave(pngHeader(4672, 3504), opts);
    await O.optimizeForSave(pngHeader(3000, 2000), opts);
    await O.optimizeForSave(pngHeader(8192, 8192), { ...opts, maxEdge: 2048 });
    await O.optimizeForSave(pngHeader(8192, 8192), { ...opts, qualityAuto: false });
    assert.deepEqual(asked, [0.92, 0.85, 0.85, 0.85]);
  } finally { modules.delete("local-media-optimizer"); }
});

// ---------- (2) a canvas straight to the encoder ----------
await test("canvas save: encoded ONCE in the saved format (no PNG, no decode), quality by the rule, local-media-optimizer not asked (it only takes files)", async () => {
  const asked = [];
  modules.set("local-media-optimizer", { active: true, version: "1.2.0", api: { optimizeImage: async (b) => { asked.push(b); return { blob: b }; } } });
  try {
    const opts = O.outputOptsFromConfig({ outQuality: 0.85, outMaxEdge: 8192 });
    for (const [w, h, want] of [[8192, 6554, 0.92], [4380, 3504, 0.92], [3072, 2458, 0.85]]) {
      encodes.length = 0; decodes.length = 0;
      const r = await O.optimizeForSave(new FakeCanvas(w, h), opts);
      assert.deepEqual(encodes, [[w, h, "image/webp", want]], `${w}x${h}`);
      assert.equal(decodes.length, 0, "nothing decoded");
      assert.deepEqual([r.via, r.width, r.height, r.format, r.quality, r.bytesBefore, r.blob.type], ["canvas", w, h, "webp", want, null, "image/webp"]);
    }
    // a limit below the canvas: drawn smaller once, encoded once
    encodes.length = 0;
    const r = await O.optimizeForSave(new FakeCanvas(8192, 4096), { ...opts, maxEdge: 2048 });
    assert.deepEqual(encodes, [[2048, 1024, "image/webp", 0.85]]);
    assert.deepEqual([r.width, r.height], [2048, 1024]);
    assert.equal(asked.length, 0);
  } finally { modules.delete("local-media-optimizer"); }
});

await test("saveImageBlobEx with a canvas: one WebP encode and upload (optimize on / off), a lossless PNG for passthrough", async () => {
  const opts = O.outputOptsFromConfig({ outQuality: 0.85 });
  for (const on of [true, false]) {
    optimizeOn = on;
    encodes.length = 0; uploads.length = 0;
    const { path, stats } = await saveImageBlobEx(new FakeCanvas(8192, 6554), { dir: "ai-image-gen/t", name: "map", optimize: opts });
    assert.deepEqual(encodes, [[8192, 6554, "image/webp", 0.92]], `optimize ${on}`);
    assert.match(path, /\.webp$/);
    assert.equal(uploads[0].type, "image/webp");
    assert.equal(stats.bytesBefore, null);
  }
  optimizeOn = true;
  encodes.length = 0;
  const { path } = await saveImageBlobEx(new FakeCanvas(100, 50), { dir: "ai-image-gen/t", name: "raw", passthrough: true });
  assert.deepEqual(encodes, [[100, 50, "image/png", undefined]]);
  assert.match(path, /\.png$/);
});

await test("wiring: the sketch map, AI Tile, composite and pipeline token hand their canvas to the saver (no intermediate PNG)", () => {
  const sk = src("scripts/sketch/sketch-flow.mjs");
  const fin = sk.slice(sk.indexOf("export async function finishPainting("), sk.indexOf("export const putAwayData"));
  assert.doesNotMatch(fin, /convertToBlob/, "finishPainting encodes nothing");
  assert.match(fin, /canvas: c, width: W, height: H/);
  assert.match(sk, /saveImageBlobEx\(fin\.canvas, \{ dir, name: slugWith\(scene\.name, "-map", "scene"\), optimize: \{ \.\.\.out, maxEdge, alpha: false \} \}\)/);
  assert.match(src("scripts/tile/tile-flow.mjs"), /saveImageBlobEx\(cand\.tile, \{/);
  assert.match(src("scripts/background/background-flow.mjs"), /saveImageBlobEx\(c, \{ dir, name: compositeName\(stem, tag\), exactName: true,/);
  assert.match(src("scripts/pipeline/pipeline-run.mjs"), /const \{ path \} = await saveImageBlobEx\(c, \{/);
  // the raw model file is still saved untouched (passthrough) before the paint is finished (2026-12-09: as a raw: the world setting
  // "Keep the raw model file" off holds it in memory only, save-image.mjs saveRawImageEx)
  assert.match(sk, /output: \{ passthrough: true, raw: true \}/);
  // upscale / variants: encoded once in the worker at the big-file quality
  assert.match(src("scripts/upscale/upscale-flow.mjs"), /format: "image\/webp", quality: BIG_QUALITY,/);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
