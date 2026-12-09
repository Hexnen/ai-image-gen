// Fix 2026-12-09 (setConfig side effect, seen twice live on world "invincible"): a save of ONE field of a type (e.g. outMaxEdge)
// rewrote the type's whole stored `depth` block (schema v4 -> v6, resolution 518 -> 770, gen.imageSize "1K" -> "auto",
// thinkingLevel, ...) and added `outQualityAuto`. A save now writes what the caller changed; normalised / migrated defaults are
// applied on read (getConfig). Pins: the stored depth block stays byte-equal, untouched blocks stay absent, the flag is not
// added, a changed block IS stored (normalised), and every case reads back the same as before the save.
// Mocked Foundry globals, no network. Run from the module folder: node dev/test-config-save-shape.mjs
import assert from "node:assert/strict";

class Field { constructor(o) { this.o = o; } }
let types = {};
globalThis.foundry = {
  data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field, ArrayField: Field, SchemaField: Field } },
  utils: { getRoute: (p) => `http://test.localhost/${p}`, randomID: () => Math.random().toString(36).slice(2, 12), debounce: (f) => f, deepClone: (x) => structuredClone(x), mergeObject: (a, b) => ({ ...a, ...b }), escapeHTML: (s) => s }
};
globalThis.game = {
  settings: { get: (m, k) => (k === "imageTypes" ? types : undefined), set: async (m, k, v) => { if (k === "imageTypes") types = structuredClone(v); } },
  user: { isGM: true, id: "gm" }, users: [], system: { id: "invincible" }, i18n: undefined
};
globalThis.Hooks = { on() {}, once() {}, callAll() {} };
Object.defineProperty(globalThis, "navigator", { value: { ...(globalThis.navigator ?? {}), gpu: {} }, configurable: true });
const noise = []; console.warn = (...a) => noise.push(a); console.error = (...a) => noise.push(a);

const { UPSCALE_TYPE_KEY, MAP_DEPTH_DEFAULTS } = await import("../scripts/upscale/upscale-core.mjs");
const imageTypes = await import("../scripts/image-types.mjs");
const store = await import("../scripts/config-store.mjs");
const { DEPTH_SCHEMA } = await import("../scripts/depth-settings.mjs");
const sk = (k) => k.replaceAll(".", "|");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { process.stderr.write(`FAIL ${name}\n${e?.stack ?? e}\n`); process.exitCode = 1; }
};

imageTypes.registerImageType({ key: UPSCALE_TYPE_KEY, label: "Scene map", group: "g", owner: "moinens-ai-gen", defaults: { depth: { ...MAP_DEPTH_DEFAULTS } } });

// a v4 record as stored in a world before v5 / v6 (the live case: Scene map, 518 px, gen.imageSize "1K", no outQualityAuto)
const V4_DEPTH = {
  v: 4, enabled: true, engine: "browser", model: "da2-large", precision: "fp16", resolution: 518, fallback: true,
  mask: { enabled: true, model: "birefnet-lite" },
  post: { normalize: true, lowPct: 1, highPct: 99, flyingPixels: true, guided: true, edgeSnap: 1, dilatePx: 3, smoothPx: 3, gamma: 0.8 },
  output: { format: "png16", maskChannel: true },
  gen: { provider: "openai", model: "gpt-image-2.5-sunburst", quality: "low", imageSize: "1K", prompt: "my own depth prompt", maxLong: 1280, styleRef: "" },
  parallax: { strength: 0.5, sway: 0.3, light: true, rim: true, dust: false }
};
const V4_RECORD = {
  provider: "openai", model: "gpt-image-2.5-flare", width: 1536, height: 1024, promptTemplate: "{description}", refs: [], defaultMode: "fast",
  defaultCount: 1, quality: "medium", transparent: false, imageSize: "1K", thinkingLevel: "", outMaxEdge: 2048, outFormat: "webp",
  outQuality: 0.85, refPurpose: "style", refMaxEdge: 1024, refPurposes: [], depth: V4_DEPTH
};
const KEY = UPSCALE_TYPE_KEY;
const stored = () => types[sk(KEY)];
const withoutEdge = (c) => { const { outMaxEdge, ...rest } = c; return rest; };

await test("setConfig({...getConfig, outMaxEdge}) on a v4 record leaves the stored depth block byte-equal", async () => {
  types = { [sk(KEY)]: structuredClone(V4_RECORD) };
  const before = store.getConfig(KEY);
  assert.equal(before.depth.v, DEPTH_SCHEMA, "read view is migrated");
  assert.equal(before.depth.resolution, 770, "read view: the type's v5 resolution");
  await store.setConfig(KEY, { ...before, outMaxEdge: 4096 });
  assert.equal(JSON.stringify(stored().depth), JSON.stringify(V4_DEPTH));
  assert.equal(stored().outMaxEdge, 4096);
  const after = store.getConfig(KEY);
  assert.equal(after.outMaxEdge, 4096);
  assert.deepEqual(after.depth, before.depth, "reads back exactly as before");
  assert.deepEqual(withoutEdge(after), withoutEdge(before), "nothing else moved in the read view");
});

await test("the save adds no outQualityAuto and no untouched blocks (upscale, charRef, cutout, pipeline, background)", async () => {
  types = { [sk(KEY)]: structuredClone(V4_RECORD) };
  await store.setConfig(KEY, { ...store.getConfig(KEY), outMaxEdge: 4096 });
  assert.equal("outQualityAuto" in stored(), false);
  for (const b of ["upscale", "charRef", "cutout", "pipeline", "background"]) assert.equal(b in stored(), false, b);
  assert.equal(store.getConfig(KEY).outQualityAuto, true);
});

await test("a save that sends no depth also keeps the stored block as it was", async () => {
  types = { [sk(KEY)]: structuredClone(V4_RECORD) };
  const { depth, ...rest } = store.getConfig(KEY);
  await store.setConfig(KEY, { ...rest, outMaxEdge: 1024 });
  assert.equal(JSON.stringify(stored().depth), JSON.stringify(V4_DEPTH));
});

await test("a depth change the GM made IS stored (normalised), and reads back as sent", async () => {
  types = { [sk(KEY)]: structuredClone(V4_RECORD) };
  const c = store.getConfig(KEY);
  await store.setConfig(KEY, { ...c, depth: { ...c.depth, enabled: false } });
  assert.equal(stored().depth.v, DEPTH_SCHEMA);
  assert.equal(stored().depth.enabled, false);
  assert.equal(stored().depth.gen.prompt, "my own depth prompt");
  assert.deepEqual(store.getConfig(KEY).depth, { ...c.depth, enabled: false });
});

await test("an explicit quality the GM sets IS stored with its flag; a change back to auto too", async () => {
  types = { [sk(KEY)]: structuredClone(V4_RECORD) };
  await store.setConfig(KEY, { ...store.getConfig(KEY), outQualityAuto: false, outQuality: 0.7 });
  assert.equal(stored().outQualityAuto, false);
  assert.equal(stored().outQuality, 0.7);
  await store.setConfig(KEY, { ...store.getConfig(KEY), outQualityAuto: true });
  assert.equal(stored().outQualityAuto, true);
  assert.equal(store.getConfig(KEY).outQualityAuto, true);
});

await test("a first save of an unsaved type stores only blocks that differ from the type's defaults", async () => {
  types = {};
  const c = store.getConfig("invincible.Actor.superhero");
  await store.setConfig("invincible.Actor.superhero", { ...c, outMaxEdge: 512 });
  const s = types[sk("invincible.Actor.superhero")];
  for (const b of ["depth", "upscale", "charRef", "cutout", "pipeline", "background"]) assert.equal(b in s, false, b);
  const back = store.getConfig("invincible.Actor.superhero");
  assert.deepEqual(back.depth, c.depth);
  assert.equal(back.outMaxEdge, 512);
});

await test("a token sub-type with nothing saved (reads its portrait's settings) keeps them through its first save", async () => {
  types = {};
  const portrait = "invincible.Actor.superhero";
  const pc = store.getConfig(portrait);
  await store.setConfig(portrait, { ...pc, depth: { ...pc.depth, enabled: true, resolution: 518 } });
  const tok = `${portrait}.token`;
  const before = store.getConfig(tok);
  await store.setConfig(tok, { ...before, outMaxEdge: 512 });
  assert.deepEqual(store.getConfig(tok).depth, before.depth);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
