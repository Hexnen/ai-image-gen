// 2026-12-09 "Generuj scenę" in line with the sketch window (owner "Tak", then "I styl?"): Nano Banana 3 as the scene types'
// default (saved choices kept), the per-run Model / Thinking / Now-Batch rows shared with the sketch window, the art style (same
// list, own frame, both modes), the Gemini size tier from the wanted map, the saved-size caption, the grid exactly `squares`
// across, and Batch through the module's batch system (submit -> provider JSONL from a stubbed fetch -> ingest on a fresh page ->
// the registered handler -> the scene). The real window code is driven through a fake DialogV2. Fake Foundry, stubbed fetch:
// NO network, NO real key, NO paid call.
// Run from the module folder: node dev/test-scene-gen.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4]);
const PNG_B64 = Buffer.from(PNG).toString("base64");
const ls = new Map();
const ORIGIN = "http://fake.test";
globalThis.location = { origin: ORIGIN };
globalThis.localStorage = { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k), clear: () => ls.clear() };
/** A 2D context that accepts every call (paintOps, drift): pixels are opaque white, text 0.6 em per letter. */
const ctx2d = (c) => new Proxy({}, {
  get(t, k) {
    if (k in t) return t[k];
    if (k === "canvas") return c;
    if (k === "measureText") return (s) => ({ width: String(s).length * 8 });
    if (k === "getImageData") return (x, y, w, h) => ({ data: new Uint8ClampedArray(w * h * 4).fill(255), width: w, height: h });
    if (k === "createLinearGradient" || k === "createRadialGradient" || k === "createPattern") return () => ({ addColorStop() {} });
    return () => undefined;
  },
  set(t, k, v) { t[k] = v; return true; }
});
globalThis.OffscreenCanvas = class { constructor(w, h) { this.width = w; this.height = h; } getContext() { return ctx2d(this); } async convertToBlob() { return new Blob([PNG], { type: "image/png" }); } };
let bitmapSize = { width: 1024, height: 1024 };
globalThis.createImageBitmap = async () => ({ ...bitmapSize, close() {} });

const store = new Map();
const notes = [];
globalThis.ui = { notifications: { error: (m) => notes.push(["error", String(m)]), warn: (m) => notes.push(["warn", String(m)]), info: (m) => notes.push(["info", String(m)]), notify: () => ({}) } };
globalThis.Hooks = { callAll() {}, call() { return true; }, on() {}, once() {}, off() {} };
let rid = 0;
class DataField { constructor(o = {}) { Object.assign(this, o); } }
const disk = new Map();   // Data path -> Blob
const FP = {
  async createDirectory() { throw new Error("EEXIST: already exists"); },
  async browse(_s, dir) { return { files: [...disk.keys()].filter((p) => p.slice(0, p.lastIndexOf("/")) === dir), dirs: [] }; },
  async upload(_s, dir, file) { const path = `${dir}/${file.name}`; disk.set(path, file); return { path, status: "success" }; }
};
globalThis.foundry = {
  data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField } },
  utils: {
    randomID: () => `rid${++rid}`, getRoute: (p) => `/${p}`, escapeHTML: (s) => String(s), deepClone: (v) => structuredClone(v),
    getProperty: (o, p) => p.split(".").reduce((a, k) => a?.[k], o), mergeObject: (a, b) => Object.assign(a, b)
  },
  applications: {
    api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (B) => class extends B {}, DialogV2: class {} },
    apps: { FilePicker: { implementation: FP } },
    instances: new Map()
  }
};
const modules = new Map();
globalThis.game = {
  user: { id: "gm1", name: "GM", isGM: true, can: () => true, flags: {}, async update() { return this; } },
  world: { id: "w" },
  i18n: { lang: "en", has: () => false, format: (k, d) => `${k} ${JSON.stringify(d ?? {})}`, localize: (k) => k },
  modules,
  system: { id: "test" },
  get users() { return [this.user]; },
  settings: {
    get: (ns, key) => (store.has(`${ns}.${key}`) ? structuredClone(store.get(`${ns}.${key}`)) : key === "optimizeImages" ? false : undefined),
    set: async (ns, key, v) => { store.set(`${ns}.${key}`, structuredClone(v)); return v; }
  },
  scenes: null
};

// ---------- stubbed providers ----------
const sent = { openai: [], gemini: [], calls: [] };
const remote = new Map(), outFiles = new Map();
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), method = (init.method ?? "GET").toUpperCase();
  sent.calls.push(`${method} ${u}`);
  let m;
  const local = u.startsWith("/") ? u : u.startsWith(ORIGIN) ? u.slice(ORIGIN.length) : "";
  if (local) { const b = disk.get(decodeURIComponent(local.slice(1)).split("?")[0]); return b ? new Response(b) : new Response("", { status: 404 }); }
  if (u.endsWith("api.openai.com/v1/files") && method === "POST") {
    if (init.body.get("purpose") === "batch") sent.openai.push((await init.body.get("file").text()).trim().split("\n").map((l) => JSON.parse(l)));
    return new Response(JSON.stringify({ id: `file-${++rid}` }));
  }
  if (u.endsWith("/v1/batches") && method === "POST") return new Response(JSON.stringify({ id: `batch_${++rid}` }));
  if (method === "GET" && (m = /\/v1\/batches\/([^/]+)$/.exec(u))) { const b = remote.get(m[1]); return b ? new Response(JSON.stringify({ id: m[1], ...b })) : new Response("{}", { status: 404 }); }
  if (method === "GET" && (m = /\/v1\/files\/([^/]+)\/content$/.exec(u))) return outFiles.has(m[1]) ? new Response(outFiles.get(m[1])) : new Response("{}", { status: 404 });
  if (method === "DELETE") return new Response("{}");
  if (u.includes("/upload/v1beta/files")) {
    const text = await init.body.text();
    const jl = text.split("\n").filter((l) => l.startsWith('{"key"'));
    if (jl.length) sent.gemini.push(jl.map((l) => JSON.parse(l)));
    return new Response(JSON.stringify({ file: { name: `files/f${++rid}`, uri: `https://g/files/f${rid}` } }));
  }
  if (u.includes(":batchGenerateContent")) return new Response(JSON.stringify({ name: `batches/b${++rid}` }));
  if (u.includes("_log/")) return new Response("[]", { status: 404 });
  return new Response("{}", { status: 404 });
};

// ---------- the module ----------
const { MODULE_ID, SCENE_GEN_APPLY_ID } = await import("../scripts/constants.mjs");
const T = await import("../scripts/image-types.mjs");
const U = await import("../scripts/upscale/upscale-core.mjs");
const api = await import("../scripts/api.mjs");
const P = await import("../scripts/scene/scene-gen-plan.mjs");
const G = await import("../scripts/scene/scene-gen.mjs");
const Ext = await import("../scripts/batch/external.mjs");
const R = await import("../scripts/batch/record.mjs");
const { checkOpenAI } = await import("../scripts/batch/openai.mjs");
const { getConfig } = await import("../scripts/config-store.mjs");
const { requestConfig } = await import("../scripts/upscale/upscale-flow.mjs");
const { STYLE_FLAG } = await import("../scripts/sketch/sketch-styles.mjs");
const provMod = await import("../scripts/providers/index.mjs");
R.tuning.verifyMs = 0;
// the two scene types as module.mjs registers them (its sceneDefaults; the source is pinned below)
const sceneDefaults = (promptTemplate, prompt) => ({ ...P.SCENE_TYPE_MODEL, promptTemplate, width: 2048, height: 2048, quality: "high",
  refPurpose: "max", refMaxEdge: 768, output: { maxEdge: 4096, format: "webp", quality: 0.92 },
  upscale: { ...U.MAP_UPSCALE_OPTS, prompt, provider: "openai", model: provMod.defaultModelId("openai") }, depth: { ...U.MAP_DEPTH_DEFAULTS } });
T.registerImageType({ key: U.UPSCALE_TYPE_KEY, label: "Scene map", group: "Scenes", owner: MODULE_ID, defaults: sceneDefaults(U.MAP_GENERATE_PROMPT, U.MAP_UPSCALE_PROMPT) });
T.registerImageType({ key: U.TOTM_TYPE_KEY, label: "Theatre of the mind", group: "Scenes", owner: MODULE_ID, defaults: sceneDefaults(U.SCENE_GENERATE_PROMPT, U.SCENE_UPSCALE_PROMPT) });
modules.set(MODULE_ID, { id: MODULE_ID, active: true, api: { ...api } });
const KEY = "sk-test-not-real";
store.set(`${MODULE_ID}.apiKey.openai`, KEY);
store.set(`${MODULE_ID}.apiKey.gemini`, "gm-test-not-real");
// the GM user keeps its flags (the window's last style)
game.user.update = async function (patch) { for (const [p, v] of Object.entries(patch)) { const parts = p.split("."); const last = parts.pop(); let cur = this; for (const k of parts) cur = cur[k] ??= {}; cur[last] = v; } return this; };
// scenes: Scene.create records the data; view / thumbnail counted
const scenes = [];
let viewed = 0;
game.scenes = { find: (fn) => scenes.find(fn), get: (id) => scenes.find((s) => s.id === id) ?? null };
globalThis.getDocumentClass = () => ({ create: async (data) => {
  const s = { ...structuredClone(data), id: `sc${++rid}`, async view() { viewed++; }, async createThumbnail() { return {}; }, async update() { return this; }, getFlag(ns, k) { return this.flags?.[ns]?.[k]; } };
  scenes.push(s); return s;
} });
G.sceneGenTestHooks.size = async () => ({ w: pic.w, h: pic.h });
let pic = { w: 4096, h: 4096 };

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const MAP = U.UPSCALE_TYPE_KEY;
const est = (o) => G.estimateScene({ mode: "map", shape: "square", squares: 24, description: "a ruined chapel", ...o });

await test("defaults: both scene types generate with Nano Banana 3 (1K floor); the upscale keeps OpenAI; a saved type keeps its own model", () => {
  for (const k of [MAP, U.TOTM_TYPE_KEY]) {
    const c = getConfig(k);
    assert.deepEqual([c.provider, c.model, c.imageSize], ["gemini", "gemini-nano-banana-3", "1K"], k);
    assert.equal(c.outMaxEdge, 4096);
    assert.equal(requestConfig(k, c.upscale).cfg.provider, "openai", "the upscale does not follow the Image tab to NB3");
  }
  const m = src("scripts/module.mjs");
  assert.match(m, /const sceneDefaults = \(promptTemplate, prompt\) => \(\{ \.\.\.SCENE_TYPE_MODEL, promptTemplate,/);
  assert.match(m, /upscale: \{ \.\.\.MAP_UPSCALE_OPTS, prompt, provider: "openai", model: providers\.defaultModelId\("openai"\) \}/);
  assert.match(m, /registerSceneGen\(\);/);
  // a world that saved the type (the "invincible" world: OpenAI 2.6 Flare, limit 3072) keeps it: no migration
  const types = { [`${MODULE_ID}|upscale`]: { provider: "openai", model: "gpt-image-2.6-flare", imageSize: "1K", outMaxEdge: 3072, width: 2048, height: 2048, upscale: { provider: "", model: "" } } };
  store.set(`${MODULE_ID}.imageTypes`, types);
  try {
    const c = getConfig(MAP);
    assert.deepEqual([c.provider, c.model, c.outMaxEdge], ["openai", "gpt-image-2.6-flare", 3072]);
    const e = est({});
    assert.equal(e.model, "gpt-image-2.6-flare");
    assert.equal(e.saved.width, Math.min(3072, e.width));
  } finally { store.delete(`${MODULE_ID}.imageTypes`); }
});

await test("size tier: a map's tier comes from squares x 100 px under the type's limit, never below the type's tier; theatre of the mind and OpenAI as before", () => {
  assert.equal(P.MAP_PX_PER_SQUARE, 100);
  assert.deepEqual(P.wantedSize({ squares: 24, shape: "square", maxEdge: 4096 }), { width: 2400, height: 2400 });
  assert.deepEqual(P.wantedSize({ squares: 80, shape: "landscape", maxEdge: 4096 }), { width: 4096, height: 2731 });
  assert.equal(P.wantedSize({ mode: "totm", squares: 24 }), null);
  const tier = (o) => est(o).imageSize;
  assert.equal(tier({ squares: 12 }), "2K", "1200 px: 1K (1024) falls short, 2K reaches it");
  assert.equal(tier({ squares: 24 }), "4K", "2400 px: 2K (2048) falls short");
  assert.equal(tier({ squares: 6 }), "1K");
  assert.equal(tier({ squares: 80 }), "4K", "8000 px wanted, the type saves at most 4096: no 8K paid for");
  assert.equal(tier({ mode: "totm", shape: "landscape" }), "2K", "theatre of the mind: the type's 2048 budget");
  // the GM's higher tier stays (the type's own tier is the floor)
  store.set(`${MODULE_ID}.imageTypes`, { [`${MODULE_ID}|upscale`]: { ...P.SCENE_TYPE_MODEL, imageSize: "4K", width: 2048, height: 2048, outMaxEdge: 8192 } });
  try {
    assert.equal(tier({ squares: 6 }), "4K");
    assert.equal(tier({ squares: 80 }), "8K", "a type saving up to 8192 may get 8K for a big map");
  } finally { store.delete(`${MODULE_ID}.imageTypes`); }
  // OpenAI: the type's budget reshaped, exactly what the call got before
  const o = est({ provider: "openai", model: "gpt-image-2.5-sunburst", shape: "landscape" });
  const before = api.estimateGeneration({ typeKey: MAP, provider: "openai", model: "gpt-image-2.5-sunburst", aspectRatio: 3 / 2 });
  assert.deepEqual([o.width, o.height], [before.width, before.height]);
  assert.deepEqual(o.sizeArgs, { aspectRatio: 3 / 2 });
});

await test("caption data: the saved picture under the type's limit and its grid in px per square; the grid is exactly `squares` across", () => {
  const e = est({});
  assert.deepEqual([e.width, e.height], [4096, 4096], "NB3 4K square");
  assert.deepEqual([e.saved.width, e.saved.height, e.saved.pxPerSquare], [4096, 4096, 171]);
  const t = est({ mode: "totm", shape: "landscape" });
  assert.equal(t.saved.pxPerSquare, 0, "no squares in theatre of the mind");
  assert.deepEqual(P.savedSize(8192, 4096, 4096), { width: 4096, height: 2048 });
  assert.deepEqual(P.savedSize(8192, 4096, 4096, false), { width: 8192, height: 4096 }, "image optimisation off: saved as returned");
  const d = P.sceneData({ name: "A", src: "a.webp", w: 4096, h: 4096, squares: 24 });
  assert.deepEqual([d.grid.size, d.width, d.height], [171, 4104, 4104], "24 squares of 171 px; the picture fills the scene");
  assert.equal(d.width / d.grid.size, 24);
  const l = P.sceneData({ name: "B", src: "b.webp", w: 3072, h: 2048, squares: 30, style: "comic" });
  assert.equal(l.width / l.grid.size, 30);
  assert.equal(l.height, Math.round(2048 * l.width / 3072));
  assert.equal(l.flags[MODULE_ID][STYLE_FLAG], "comic", "the style recorded where the sketch window reads it");
  assert.equal(P.sceneData({ name: "C", src: "c", w: 3072, h: 2048, mode: "totm" }).width, 3072, "theatre of the mind: the picture's own size");
});

await test("style: the GM's words then the style with its own frame (no sketch plan); theatre of the mind keeps eye level; no style = the words as before", async () => {
  const { BUILTIN_STYLES } = await import("../scripts/sketch/sketch-styles.mjs");
  const comic = BUILTIN_STYLES.find((s) => s.id === "comic"), painted = BUILTIN_STYLES.find((s) => s.id === "painted");
  assert.equal(P.sceneDescription("  a ruined  chapel ", null), "a ruined chapel");
  const m = P.sceneDescription("a ruined chapel.", comic, "map");
  assert.ok(m.startsWith("a ruined chapel. ART STYLE (the look only: how things are drawn, coloured and shaded; the view"), m);
  assert.ok(m.includes("Ben-Day halftone"));
  assert.ok(m.endsWith(P.SCENE_STYLE_TAIL.map) && /top-down view/.test(m));
  assert.ok(!/the plan|plan's/i.test(P.SCENE_STYLE_HEAD + P.SCENE_STYLE_TAIL.map + P.SCENE_STYLE_TAIL.totm), "no sketch plan in this frame");
  const t = P.sceneDescription("a ruined chapel", painted, "totm");
  assert.match(t, /eye-level illustration of the place, not a map/);
  for (const [tpl, d] of [[U.MAP_GENERATE_PROMPT, m], [U.SCENE_GENERATE_PROMPT, t]]) {
    const p = tpl.replace("{description}", d);
    assert.ok(!p.includes("..") && !/\.\s\./.test(p), p);
  }
  // reprices: the style is text input
  assert.ok(est({ style: comic }).cost > est({}).cost);
});

// ---------- the window (the real code through a fake DialogV2) ----------
const node = (props = {}) => {
  const lsn = {};
  return { ...props, listeners: lsn, style: {}, hidden: false, addEventListener(t, fn) { (lsn[t] ??= []).push(fn); }, fire(t) { for (const fn of lsn[t] ?? []) fn({}); } };
};
function fakeWindow({ model = "gemini|gemini-nano-banana-3", style = "" } = {}) {
  const radios = ["fast", "batch"].map((v) => node({ value: v, checked: v === "fast", disabled: false }));
  const f = {
    mode: node({ value: "map" }), name: node({ value: "AIIMG.SceneMap.GenNameDefault" }), description: node({ value: "" }), style: node({ value: style }),
    shape: node({ value: "square" }), squares: node({ value: "24" }), model: node({ value: model }), thinking: node({ value: "medium", innerHTML: "" }),
    run: { get value() { return radios.find((r) => r.checked)?.value; } }
  };
  const sel = {
    form: { elements: f }, ".aiimg-scene-think": node(), ".aiimg-scene-runhint": node(), ".aiimg-scene-size": node({ innerHTML: "" }), ".aiimg-scene-price": node({ innerHTML: "" }),
    ".aiimg-scene-nokey": node({ innerHTML: "" }), ".aiimg-scene-squares": node(), ".aiimg-scene-mode-hint": node(), ".aiimg-scene-settings": node(),
    'button[data-action="ok"]': node(), '[data-run-price="fast"]': node(), '[data-run-price="batch"]': node()
  };
  const el = { matches: () => false, querySelector: (s) => sel[s] ?? null, querySelectorAll: (s) => (s === 'input[name="run"]' ? radios : []) };
  return { f, sel, el, radios, form: { elements: f } };
}

await test("window: starts on Nano Banana 3 and the last style; caption, price and Batch follow squares, style, words, model, mode; the answers carry the run", async () => {
  game.user.flags = { [MODULE_ID]: { [G.LAST_STYLE_FLAG]: "ink" } };
  const w = fakeWindow({ style: "ink" });
  const { f, sel, radios } = w;
  const seen = {};
  const { DialogV2 } = foundry.applications.api;
  const p0 = DialogV2.prompt;
  const m = modules.get(MODULE_ID), realEst = m.api.estimateGeneration, estCalls = [];
  m.api = { ...m.api, estimateGeneration: (o) => { estCalls.push(o); return realEst(o); } };
  DialogV2.prompt = async ({ content, render, ok }) => {
    seen.content = content;
    render(null, { element: w.el, setPosition() {} });
    seen.first = [sel[".aiimg-scene-size"].innerHTML, sel[".aiimg-scene-price"].innerHTML];
    f.squares.value = "12"; f.squares.fire("change");
    seen.small = sel[".aiimg-scene-size"].innerHTML;
    f.squares.value = "24"; f.squares.fire("change");
    const d0 = estCalls.at(-1).description.length;
    f.style.value = "comic"; f.style.fire("change");
    seen.comicDearer = estCalls.at(-1).description.length !== d0 && estCalls.at(-1).description.includes("Ben-Day") && estCalls.some((o) => o.description.includes("Pen-and-ink"));
    f.description.value = "a ruined chapel in a pine forest"; f.description.fire("input");
    radios[0].checked = false; radios[1].checked = true; radios[1].fire("change");
    seen.batchPrice = sel['[data-run-price="batch"]'].textContent;
    seen.batchLine = sel[".aiimg-scene-price"].innerHTML;
    seen.answers = ok.callback(null, { form: w.form });
    // OpenAI 2.6 Flare has no Batch API: Batch off, the reason said, Now checked again; no thinking levels
    f.model.value = "openai|gpt-image-2.6-flare"; f.model.fire("change");
    seen.flare = { batchOff: radios[1].disabled, now: radios[0].checked, hint: sel[".aiimg-scene-runhint"].innerHTML, thinkHidden: sel[".aiimg-scene-think"].hidden };
    // the mode: an untouched model follows the type; a touched one stays
    f.mode.value = "totm"; f.mode.fire("change");
    seen.totm = { model: f.model.value, squaresHidden: sel[".aiimg-scene-squares"].hidden, size: sel[".aiimg-scene-size"].innerHTML, shape: f.shape.value };
    return null;
  };
  try { assert.equal(await G.generateScene(), null); } finally { DialogV2.prompt = p0; m.api = { ...m.api, estimateGeneration: realEst }; }
  assert.match(seen.content, /<option value="gemini\|gemini-nano-banana-3" selected>/, "Nano Banana 3 selected");
  assert.match(seen.content, /<option value="ink" selected>/, "the last style");
  assert.match(seen.content, /<select name="thinking">[^]*value="medium" selected/);
  assert.match(seen.content, /name="run" value="batch"/);
  assert.match(seen.content, /<select name="style">/);
  assert.match(seen.content, /data-aiimg-edit-styles/);
  assert.equal(seen.first[0], "AIIMG.Sketch.SavedMap · 4096×4096 px · 171 px / AIIMG.Sketch.Square");
  assert.match(seen.first[1], /Nano Banana 3[^]*4096[^]*4096/);
  assert.equal(seen.small, "AIIMG.Sketch.SavedMap · 2048×2048 px · 171 px / AIIMG.Sketch.Square", "12 squares: 2K, the same sharpness");
  assert.ok(seen.comicDearer, "the style reprices (its text is priced as prompt input)");
  assert.ok(seen.batchPrice.startsWith("$"), seen.batchPrice);
  assert.deepEqual(seen.answers, { mode: "map", name: "AIIMG.SceneMap.GenNameDefault", description: "a ruined chapel in a pine forest", shape: "square", squares: 24,
    style: "comic", provider: "gemini", model: "gemini-nano-banana-3", thinkingLevel: "medium", run: "batch" });
  assert.deepEqual([seen.flare.batchOff, seen.flare.now, seen.flare.thinkHidden], [true, true, true]);
  assert.match(seen.flare.hint, /AIIMG\.GenUi\.BatchOff\.modelList/);
  assert.equal(seen.totm.model, "openai|gpt-image-2.6-flare", "the GM's model stays");
  assert.equal(seen.totm.squaresHidden, true);
  assert.equal(seen.totm.shape, "landscape");
  assert.match(seen.totm.size, /^AIIMG\.SceneMap\.GenSaved · \d+×\d+ px$/);
  const s = src("scripts/scene/scene-gen.mjs");
  assert.match(s, /\$\{runChoiceRows\(\{ cls: "aiimg-scene",/, "the sketch window's rows, not a copy");
  assert.match(s, /styleOptionsHtml\(styleList\(savedStyles\(\), localizeOr\)/, "the sketch window's style list");
  assert.match(s, /openStyleEditor\(\)/, "and its editor");
});

await test("window: an untouched model follows the mode's type", async () => {
  store.set(`${MODULE_ID}.imageTypes`, { [`${MODULE_ID}|scene-totm`]: { provider: "openai", model: "gpt-image-2.5-sunburst", width: 2048, height: 2048 } });
  const w = fakeWindow();
  const { DialogV2 } = foundry.applications.api;
  const p0 = DialogV2.prompt;
  let after;
  DialogV2.prompt = async ({ render }) => { render(null, { element: w.el, setPosition() {} }); w.f.mode.value = "totm"; w.f.mode.fire("change"); after = w.f.model.value; return null; };
  try { await G.generateScene(); } finally { DialogV2.prompt = p0; store.delete(`${MODULE_ID}.imageTypes`); }
  assert.equal(after, "openai|gpt-image-2.5-sunburst");
});

// ---------- Now ----------
await test("Now: the picker call gets the type, the styled words, the wanted size with the auto tier and the run's model; the scene has the grid, mode and style", async () => {
  const calls = [];
  G.sceneGenTestHooks.generate = async (o) => { calls.push(o); return { path: "ai-image-gen/x/map.webp", cost: 0.1 }; };
  game.user.flags = {};
  pic = { w: 4096, h: 4096 };
  const n0 = scenes.length, v0 = viewed;
  try {
    const sc = await G.runSceneGen({ mode: "map", name: "Chapel", description: "a ruined chapel", shape: "square", squares: 24, style: "painted", provider: "gemini", model: "gemini-nano-banana-3", thinkingLevel: "high", run: "fast" });
    assert.ok(sc && scenes.length === n0 + 1);
    const c = calls[0];
    assert.equal(c.typeKey, MAP);
    assert.deepEqual([c.width, c.height, c.imageSize, c.provider, c.model, c.thinkingLevel, c.pick, c.count], [2400, 2400, "auto", "gemini", "gemini-nano-banana-3", "high", true, 1]);
    assert.match(c.description, /^a ruined chapel\. ART STYLE[^]*Hand-painted digital battle-map art/);
    assert.deepEqual([sc.grid.size, sc.width / sc.grid.size], [171, 24]);
    assert.deepEqual(sc.flags[MODULE_ID], { sceneMode: "map", [STYLE_FLAG]: "painted" });
    assert.equal(viewed, v0 + 1, "Now shows the new scene");
    assert.equal(game.user.flags[MODULE_ID][G.LAST_STYLE_FLAG], "painted", "the window starts on it next time");
    // OpenAI: the aspect only (the type's budget), as before
    await G.runSceneGen({ mode: "map", name: "B", description: "x", shape: "landscape", squares: 24, style: "", provider: "openai", model: "gpt-image-2.5-sunburst", run: "fast" });
    assert.deepEqual([calls[1].aspectRatio, calls[1].width, calls[1].imageSize], [3 / 2, undefined, undefined]);
    assert.equal(calls[1].description, "x", "no style: the words as before");
  } finally { G.sceneGenTestHooks.generate = null; }
});

// ---------- Batch ----------
let job = null;
await test("Batch (Gemini NB3): one item through api.submitImageBatch, the tier from the wanted size, the styled prompt, a record with the apply id and no description", async () => {
  Ext.registerBatchApply(SCENE_GEN_APPLY_ID, (a) => G.applySceneGenBatchItem(a));
  const before = sent.gemini.length;
  G.sceneGenTestHooks.submit = (o) => api.submitImageBatch(o);
  try {
    const r = await G.runSceneGen({ mode: "map", name: "Crypt", description: "a flooded crypt", shape: "square", squares: 24, style: "ink", provider: "gemini", model: "gemini-nano-banana-3", thinkingLevel: "medium", run: "batch" });
    assert.equal(r.mode, "batch");
    const rec = R.getBatch(r.batch.id);
    assert.deepEqual([rec.provider, rec.model, rec.items.length], ["gemini", "gemini-nano-banana-3", 1]);
    const it = rec.items[0];
    assert.equal(it.meta.apply, SCENE_GEN_APPLY_ID);
    assert.deepEqual(Object.keys(it.meta.payload).sort(), ["jobId", "mode", "name", "squares", "styleId"]);
    assert.equal(it.meta.payload.styleId, "ink");
    assert.ok(!JSON.stringify(rec).includes("a flooded crypt"), "the description stays out of the world record");
    const lines = sent.gemini[before];
    assert.equal(lines.length, 1);
    const req = lines[0].request;
    assert.equal(JSON.stringify(req.generation_config.image_config).match(/"image_?size":"(\w+)"/i)?.[1], "4K", JSON.stringify(req.generation_config));
    assert.match(JSON.stringify(req), /a flooded crypt\. ART STYLE[^"]*Pen-and-ink/);
    assert.ok(notes.some(([k, m]) => k === "info" && m.startsWith("AIIMG.SceneMap.GenBatchSent")));
  } finally { G.sceneGenTestHooks.submit = null; }
});

await test("Batch (OpenAI 2.5) ingested on a fresh page: the registered handler saves the map like Now, creates the scene once (not viewed), tells the GM", async () => {
  G.sceneGenTestHooks.submit = (o) => api.submitImageBatch(o);
  let rec;
  try {
    const r = await G.runSceneGen({ mode: "map", name: "Barn", description: "a hay barn", shape: "landscape", squares: 30, style: "", provider: "openai", model: "gpt-image-2.5-sunburst", run: "batch" });
    rec = R.getBatch(r.batch.id);
  } finally { G.sceneGenTestHooks.submit = null; }
  const out = `file-out-${rec.id}`;
  remote.set(rec.remoteId, { status: "completed", output_file_id: out });
  outFiles.set(out, rec.items.map((i) => JSON.stringify({ custom_id: i.id, response: { status_code: 200, body: { data: [{ b64_json: PNG_B64 }], usage: { input_tokens: 600, output_tokens: 400, input_tokens_details: { image_tokens: 500, text_tokens: 100 } } } } })).join("\n") + "\n");
  // a "reload": no browser secrets; the entry registers the handler again (scene-gen-entry.mjs, the real one)
  ls.clear();
  const { registerSceneGen } = await import("../scripts/scene/scene-gen-entry.mjs");
  registerSceneGen();
  pic = { w: 1536, h: 1024 };
  const n0 = scenes.length, v0 = viewed;
  await checkOpenAI(KEY, R.getBatch(rec.id));
  const done = R.getBatch(rec.id);
  assert.equal(done.status, "done", JSON.stringify({ ...done, items: undefined }));
  assert.equal(scenes.length, n0 + 1);
  const sc = scenes.at(-1);
  job = rec.items[0].meta.payload.jobId;
  assert.equal(sc.flags[MODULE_ID][G.JOB_FLAG], job);
  assert.equal(sc.name, "Barn");
  assert.equal(sc.width / sc.grid.size, 30);
  assert.equal(viewed, v0, "a result arriving later never moves the GM's view");
  assert.ok(!(STYLE_FLAG in sc.flags[MODULE_ID]), "no style: none recorded");
  const map = sc.levels[0].background.src;
  assert.match(map, /barn-map/);
  assert.ok(disk.has(map), "the map saved as a file of its own (the type's format and limit), next to the raw picture");
  // handled twice: still one scene
  const again = await G.applySceneGenBatchItem({ path: map, payload: rec.items[0].meta.payload });
  assert.equal(again.scene, sc);
  assert.equal(scenes.length, n0 + 1);
  assert.ok(notes.some(([k, m]) => k === "info" && m.startsWith("AIIMG.SceneMap.GenDone")));
});

await test("Batch refusals: a model without a Batch API and a missing key send nothing", async () => {
  const n = sent.calls.length;
  notes.length = 0;
  G.sceneGenTestHooks.submit = (o) => api.submitImageBatch(o);
  try {
    assert.equal(await G.runSceneGen({ mode: "map", name: "X", description: "x", shape: "square", squares: 24, provider: "openai", model: "gpt-image-2.6-flare", run: "batch" }), null);
    assert.ok(notes.some(([k, m]) => k === "warn" && m.startsWith("AIIMG.GenUi.BatchOff.modelList")));
  } finally { G.sceneGenTestHooks.submit = null; }
  const k0 = store.get(`${MODULE_ID}.apiKey.gemini`);
  store.delete(`${MODULE_ID}.apiKey.gemini`);
  try { assert.equal(await G.runSceneGen({ mode: "map", name: "X", description: "x", shape: "square", squares: 24, run: "batch" }), null); }
  finally { store.set(`${MODULE_ID}.apiKey.gemini`, k0); }
  assert.ok(notes.some(([k, m]) => k === "warn" && m.startsWith("AIIMG.SceneMap.GenNoKey")));
  assert.equal(sent.calls.slice(n).filter((c) => /POST/.test(c)).length, 0);
});

await test("batches window: the entry names the scene and opens it once made", async () => {
  const e = src("scripts/scene/scene-gen-entry.mjs");
  assert.match(e, /registerBatchApply\(SCENE_GEN_APPLY_ID, /);
  assert.match(e, /openLabel: game\.i18n\.localize\("AIIMG\.SceneMap\.GenOpen"\)/);
  const v0 = viewed;
  await G.openGenerated({ jobId: job });
  assert.equal(viewed, v0 + 1);
});

await test("lang: the new keys in English and Polish", () => {
  const en = JSON.parse(src("lang/en.json")), pl = JSON.parse(src("lang/pl.json"));
  const used = new Set([...src("scripts/scene/scene-gen.mjs").matchAll(/"(AIIMG\.[A-Za-z.]+)"/g), ...src("scripts/scene/scene-gen-entry.mjs").matchAll(/"(AIIMG\.[A-Za-z.]+)"/g), ...src("scripts/run-choice-ui.mjs").matchAll(/"(AIIMG\.[A-Za-z.]+)"/g)].map((m) => m[1]));
  for (const k of used) { assert.ok(en[k], `en ${k}`); assert.ok(pl[k], `pl ${k}`); }
  assert.equal(pl["AIIMG.SceneMap.GenOpen"], "Otwórz scenę");
});

console.log(`test-scene-gen: ${passed} passed`);
