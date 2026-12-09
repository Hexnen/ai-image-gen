// 2026-12-06 (owner "1 podnieś"): the Scene map type's depth runs DA-V2 Large at 770 px (upscale-core.mjs MAP_DEPTH_DEFAULTS,
// depth-settings.mjs schema v5) through the real config store: a fresh Scene map type, an untouched old save at 518, a value
// the GM set, and portraits / tokens that keep 518. Mocked Foundry globals, no network.
// Run from the module folder: node dev/test-depth-map-default.mjs
import assert from "node:assert/strict";
import fs from "node:fs";

class Field { constructor(o) { this.o = o; } }
let types = {};
globalThis.foundry = {
  data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field, ArrayField: Field, SchemaField: Field } },
  utils: { getRoute: (p) => `http://test.localhost/${p}`, randomID: () => Math.random().toString(36).slice(2, 12), debounce: (f) => f, deepClone: (x) => structuredClone(x), mergeObject: (a, b) => ({ ...a, ...b }), escapeHTML: (s) => s }
};
globalThis.game = {
  settings: { get: (m, k) => (k === "imageTypes" ? types : undefined), set: async (m, k, v) => { if (k === "imageTypes") types = v; } },
  user: { isGM: true, id: "gm" }, users: [], system: { id: "invincible" }, i18n: undefined
};
globalThis.Hooks = { on() {}, once() {}, callAll() {} };
// a WebGPU browser (depthEnv: navigator.gpu decides V2 Large vs Small)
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

// module.mjs registers the Scene map type with these depth defaults (source pin below)
imageTypes.registerImageType({ key: UPSCALE_TYPE_KEY, label: "Scene map", group: "g", owner: "moinens-ai-gen", defaults: { depth: { ...MAP_DEPTH_DEFAULTS } } });

await test("module.mjs gives the Scene map type MAP_DEPTH_DEFAULTS", () => {
  const src = fs.readFileSync(new URL("../scripts/module.mjs", import.meta.url), "utf8");
  assert.match(src, /depth: \{ \.\.\.MAP_DEPTH_DEFAULTS \}/);
  assert.deepEqual({ ...MAP_DEPTH_DEFAULTS }, { resolution: 770 });
});

await test("a fresh Scene map type runs at 770; a portrait and a token keep 518", () => {
  types = {};
  const d = store.getConfig(UPSCALE_TYPE_KEY).depth;
  assert.equal(d.model, "da2-large");
  assert.equal(d.resolution, 770);
  assert.equal(store.getConfig("invincible.Actor.superhero").depth.resolution, 518);
  assert.equal(store.getConfig("invincible.Actor.superhero.token").depth.resolution, 518);
});

await test("an untouched v4 Scene map save at 518 reads as 770; a save that sends no depth (or the read one) leaves the stored block as it was", async () => {
  // fix 2026-12-09: migrations are applied on read (getConfig), a save of another field does not persist them
  const v4 = { v: 4, enabled: false, engine: "browser", model: "da2-large", precision: "fp16", resolution: 518 };
  types = { [sk(UPSCALE_TYPE_KEY)]: { provider: "openai", model: "gpt-image-2.5-flare", depth: structuredClone(v4) } };
  assert.equal(store.getConfig(UPSCALE_TYPE_KEY).depth.resolution, 770);
  const { depth, ...rest } = store.getConfig(UPSCALE_TYPE_KEY);
  await store.setConfig(UPSCALE_TYPE_KEY, rest);
  assert.equal(JSON.stringify(types[sk(UPSCALE_TYPE_KEY)].depth), JSON.stringify(v4));
  await store.setConfig(UPSCALE_TYPE_KEY, store.getConfig(UPSCALE_TYPE_KEY));
  assert.equal(JSON.stringify(types[sk(UPSCALE_TYPE_KEY)].depth), JSON.stringify(v4));
  assert.equal(store.getConfig(UPSCALE_TYPE_KEY).depth.resolution, 770);
  assert.equal(store.getConfig(UPSCALE_TYPE_KEY).depth.v, DEPTH_SCHEMA);
});

await test("a value the GM set stays: 518 saved after v5, a v4 portrait save at 518, a v4 map save at another model", async () => {
  types = {};
  const cfg = store.getConfig(UPSCALE_TYPE_KEY);
  await store.setConfig(UPSCALE_TYPE_KEY, { ...cfg, depth: { ...cfg.depth, resolution: 518 } });
  assert.equal(store.getConfig(UPSCALE_TYPE_KEY).depth.resolution, 518);
  types = { [sk("invincible.Actor.superhero")]: { provider: "openai", model: "gpt-image-2.5-flare", depth: { v: 4, model: "da2-large", resolution: 518 } } };
  assert.equal(store.getConfig("invincible.Actor.superhero").depth.resolution, 518);
  types = { [sk(UPSCALE_TYPE_KEY)]: { provider: "openai", model: "gpt-image-2.5-flare", depth: { v: 4, model: "da3-mono-large-onnx", resolution: 728 } } };
  assert.equal(store.getConfig(UPSCALE_TYPE_KEY).depth.resolution, 728);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
