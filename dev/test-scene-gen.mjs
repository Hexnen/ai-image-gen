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
  // 2026-12-09: a gridless illustration has no padding (no empty band around it); a map keeps Foundry's default; token
  // parallax is never set here (the world default, preCreateScene)
  assert.equal(P.sceneData({ name: "C", src: "c", w: 3072, h: 2048, mode: "totm" }).padding, 0);
  assert.ok(!("padding" in P.sceneData({ name: "M", src: "m", w: 2048, h: 2048, squares: 20 })));
  for (const m of ["map", "totm"]) assert.ok(!("tokenParallax" in P.sceneData({ name: "X", src: "x", w: 100, h: 100, mode: m }).flags[MODULE_ID]));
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
const persp = [node(), node()];
function fakeWindow({ model = "gemini|gemini-nano-banana-3", style = "" } = {}) {
  const radios = ["fast", "batch"].map((v) => node({ value: v, checked: v === "fast", disabled: false }));
  const f = {
    view: node({ value: "flat" }), strength: node({ value: "10" }), cx: node({ value: "50" }), cy: node({ value: "50" }),
    name: node({ value: "AIIMG.SceneMap.GenNameDefault" }), description: node({ value: "" }), style: node({ value: style }),
    shape: node({ value: "1:1", innerHTML: "" }), tier: node({ value: "auto", innerHTML: "" }), squares: node({ value: "24" }), model: node({ value: model }), thinking: node({ value: "medium", innerHTML: "" }),
    run: { get value() { return radios.find((r) => r.checked)?.value; } }
  };
  const sel = {
    form: { elements: f }, ".aiimg-scene-think": node(), ".aiimg-scene-runhint": node(), ".aiimg-scene-size": node({ innerHTML: "" }), ".aiimg-scene-price": node({ innerHTML: "" }),
    ".aiimg-scene-nokey": node({ innerHTML: "" }), ".aiimg-scene-squares": node(), ".aiimg-scene-tier": node(), ".aiimg-scene-mode-hint": node({ dataset: {} }), ".aiimg-scene-settings": node(),
    'button[data-action="ok"]': node(), '[data-run-price="fast"]': node(), '[data-run-price="batch"]': node()
  };
  const el = { matches: () => false, querySelector: (s) => sel[s] ?? null, querySelectorAll: (s) => (s === 'input[name="run"]' ? radios : s === ".aiimg-scene-persp" ? persp : []) };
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
    seen.perspHidden0 = persp.every((g) => g.hidden);
    // the perspective view: its rows shown, its camera in the priced template, the answers carry the view
    f.view.value = "perspective"; f.view.fire("change");
    f.strength.value = "14"; f.cx.value = "40"; f.strength.fire("change");
    seen.persp = { shown: persp.every((g) => !g.hidden), tpl: estCalls.at(-1).promptTemplate ?? "", hint: sel[".aiimg-scene-mode-hint"].dataset.tooltip, answers: ok.callback(null, { form: w.form }) };
    // the shape: 9:16 (NB3 has it), the caption follows
    f.shape.value = "9:16"; f.shape.fire("change");
    seen.tall = sel[".aiimg-scene-size"].innerHTML;
    f.view.value = "flat"; f.view.fire("change");
    // OpenAI 2.6 Flare has no Batch API: Batch off, the reason said, Now checked again; no thinking levels; its own shapes
    f.model.value = "openai|gpt-image-2.6-flare"; f.model.fire("change");
    seen.flare = { batchOff: radios[1].disabled, now: radios[0].checked, hint: sel[".aiimg-scene-runhint"].innerHTML, thinkHidden: sel[".aiimg-scene-think"].hidden, shapes: f.shape.innerHTML, shape: f.shape.value };
    f.shape.value = "1:1";
    // the mode: an untouched model follows the type; a touched one stays
    f.view.value = "totm"; f.view.fire("change");
    seen.totm = { model: f.model.value, squaresHidden: sel[".aiimg-scene-squares"].hidden, size: sel[".aiimg-scene-size"].innerHTML, shape: f.shape.value, perspHidden: persp.every((g) => g.hidden) };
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
  assert.deepEqual(seen.answers, { mode: "map", view: { mode: "flat", strength: 0.1, cx: 0.5, cy: 0.5 }, name: "AIIMG.SceneMap.GenNameDefault", description: "a ruined chapel in a pine forest", shape: "1:1", squares: 24,
    style: "comic", provider: "gemini", model: "gemini-nano-banana-3", thinkingLevel: "medium", run: "batch" });
  // three views, the first row named apart from the Now / Batch row; the shapes are the model's aspects
  assert.match(seen.content, /<select name="view"><option value="flat" selected>AIIMG\.SceneMap\.View\.flat<\/option><option value="perspective">AIIMG\.SceneMap\.View\.perspective<\/option><option value="totm">/);
  assert.match(seen.content, /<option value="1:1" selected>AIIMG\.SceneMap\.Shape\.square 1:1<\/option>/);
  assert.match(seen.content, /<option value="9:16">AIIMG\.SceneMap\.Shape\.portrait 9:16<\/option>/);
  assert.match(seen.content, /<option value="21:9">AIIMG\.SceneMap\.Shape\.landscape 21:9<\/option>/);
  assert.match(seen.content, /name="strength"[^]*name="cx"[^]*name="cy"/, "the sketch window's lean / centre rows");
  assert.equal(seen.perspHidden0, true, "flat: no lean rows");
  assert.equal(seen.persp.shown, true);
  assert.match(seen.persp.tpl, /VIEW: CENTRAL PERSPECTIVE: one camera very high above the point 40% across and 50% down the map[^]*about 14% as wide as the building itself/);
  assert.ok(!seen.persp.tpl.includes(U.MAP_VIEW_FLAT), "the flat camera sentence swapped out");
  assert.equal(seen.persp.hint, "AIIMG.SceneMap.ViewHint.perspective");
  assert.deepEqual([seen.persp.answers.mode, seen.persp.answers.view], ["map", { mode: "perspective", strength: 0.14, cx: 0.4, cy: 0.5 }]);
  assert.equal(seen.tall, "AIIMG.Sketch.SavedMap · 3060×5440 px · 128 px / AIIMG.Sketch.Square", "NB3 4K 9:16 (this test saves unshrunk: image optimisation off)");
  { const [, w, h] = seen.tall.match(/(\d+)×(\d+)/).map(Number); assert.ok(Math.abs(w / h - 9 / 16) < 0.01, seen.tall); }
  assert.deepEqual([seen.flare.batchOff, seen.flare.now, seen.flare.thinkHidden], [true, true, true]);
  assert.match(seen.flare.shapes, /value="9:16"/);
  assert.ok(!/value="1:4"/.test(seen.flare.shapes), "OpenAI: only ratios within its 3:1 rule");
  assert.equal(seen.flare.shape, "9:16", "the GM's shape kept when the new model has it");
  assert.equal(seen.totm.perspHidden, true);
  assert.match(seen.flare.hint, /AIIMG\.GenUi\.BatchOff\.modelList/);
  assert.equal(seen.totm.model, "openai|gpt-image-2.6-flare", "the GM's model stays");
  assert.equal(seen.totm.squaresHidden, true);
  assert.equal(seen.totm.shape, "3:2");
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
  DialogV2.prompt = async ({ render }) => { render(null, { element: w.el, setPosition() {} }); w.f.view.value = "totm"; w.f.view.fire("change"); after = w.f.model.value; return null; };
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
    // the run's job id (2026-12-14): a picture that waited on disk and is accepted again never makes a second scene
    const { sceneGenJob, ...flags } = sc.flags[MODULE_ID];
    assert.ok(sceneGenJob);
    assert.deepEqual(flags, { sceneMode: "map", sceneDescription: "a ruined chapel", [STYLE_FLAG]: "painted", sketchView: { mode: "flat", strength: 0.1, cx: 0.5, cy: 0.5 } });
    // a style: the template's look words left out (the style alone decides the look), the camera kept
    assert.ok(c.promptTemplate && !c.promptTemplate.includes(U.MAP_LOOK) && c.promptTemplate.includes(U.MAP_VIEW_FLAT), c.promptTemplate);
    assert.equal(viewed, v0 + 1, "Now shows the new scene");
    assert.equal(game.user.flags[MODULE_ID][G.LAST_STYLE_FLAG], "painted", "the window starts on it next time");
    // OpenAI: the aspect only (the type's budget), as before
    await G.runSceneGen({ mode: "map", name: "B", description: "x", shape: "landscape", squares: 24, style: "", provider: "openai", model: "gpt-image-2.5-sunburst", run: "fast" });
    assert.deepEqual([calls[1].aspectRatio, calls[1].width, calls[1].imageSize], [3 / 2, undefined, undefined]);
    assert.equal(calls[1].description, "x", "no style: the words as before");
    assert.equal(calls[1].promptTemplate, undefined, "no style, flat: the type's own template");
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
    assert.deepEqual(Object.keys(it.meta.payload).sort(), ["jobId", "maxEdge", "mode", "name", "saved", "squares", "styleId", "view"]);
    assert.deepEqual([it.meta.payload.maxEdge, it.meta.payload.saved], [4096, { width: 4096, height: 4096, pxPerSquare: 171 }], "the caption's size recorded");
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
  assert.deepEqual(done.results, [{ id: rec.items[0].id, path: map }], "the record keeps the map as the item's result (Pracownia's thumbnail), not the raw");
  // 2026-12-09: the batch log row reports the map's own save (bytes / via / format), not the raw passthrough save; raw size apart
  const { readLog, flushLog } = await import("../scripts/call-log.mjs");
  await flushLog();
  const row = (await readLog()).find((x) => x.batchId === rec.id && x.kind === "batch-result");
  assert.ok(row, "a result row");
  assert.equal(row.status, "ok");
  assert.notEqual(row.optimizedVia, "passthrough", "the map's save, not the raw's");
  assert.equal(row.bytesAfter, disk.get(map).size, "the saved map's bytes");
  assert.equal(row.savedFormat, map.split(".").pop().toLowerCase().replace("jpg", "jpeg"), "the saved map's format");
  assert.equal(row.rawBytes, PNG.length, "the raw passthrough file's size kept apart");
  // handled twice: still one scene
  const again = await G.applySceneGenBatchItem({ path: map, payload: rec.items[0].meta.payload });
  assert.equal(again.scene, sc);
  assert.equal(scenes.length, n0 + 1);
  // 2026-12-09: two applies of one job at once on this page (the check and a retry / pick): one scene, the same result
  const pl = { ...rec.items[0].meta.payload, jobId: "conc1" };
  const [c1, c2] = await Promise.all([G.applySceneGenBatchItem({ path: map, payload: pl }), G.applySceneGenBatchItem({ path: map, payload: pl })]);
  assert.equal(c1.scene, c2.scene);
  assert.equal(scenes.filter((x) => x.flags?.[MODULE_ID]?.[G.JOB_FLAG] === "conc1").length, 1, "no second scene of the job");
  assert.equal(scenes.length, n0 + 2);
  assert.ok(notes.some(([k, m]) => k === "info" && m.startsWith("AIIMG.SceneMap.GenDone")));
});

await test("\"Keep the raw model file\" (2026-12-09): on (default) the batch raw stays; off it is emptied once the scene's map is saved, and an emptied raw never makes a scene", async () => {
  const BIG = Buffer.concat([Buffer.from(PNG), Buffer.alloc(4096, 7)]).toString("base64");   // a "real" picture (> 1 KB)
  const run = async (name) => {
    G.sceneGenTestHooks.submit = (o) => api.submitImageBatch(o);
    let rec;
    try { rec = R.getBatch((await G.runSceneGen({ mode: "map", name, description: "x", shape: "square", squares: 24, provider: "openai", model: "gpt-image-2.5-sunburst", run: "batch" })).batch.id); }
    finally { G.sceneGenTestHooks.submit = null; }
    const out = `file-out-${rec.id}`;
    remote.set(rec.remoteId, { status: "completed", output_file_id: out });
    outFiles.set(out, rec.items.map((i) => JSON.stringify({ custom_id: i.id, response: { status_code: 200, body: { data: [{ b64_json: BIG }], usage: { input_tokens: 600, output_tokens: 400, input_tokens_details: { image_tokens: 500, text_tokens: 100 } } } } })).join("\n") + "\n");
    await checkOpenAI(KEY, R.getBatch(rec.id));
    assert.equal(R.getBatch(rec.id).status, "done");
    const to = rec.items[0].meta.saveTo;
    const raw = [...disk.keys()].find((k) => k.startsWith(`${to.dir}/${to.name}.`));
    assert.ok(raw, "the batch saved the raw first");
    return { rec, raw, sc: scenes.find((x) => x.flags?.[MODULE_ID]?.[G.JOB_FLAG] === rec.items[0].meta.payload.jobId) };
  };
  const on = await run("Keep On");
  assert.ok(on.sc, "scene made");
  assert.ok(disk.get(on.raw).size > 4096, "setting on: the raw stays as it was");
  store.set(`${MODULE_ID}.keepRawFiles`, false);
  try {
    const off = await run("Keep Off");
    assert.ok(off.sc, "scene made");
    assert.ok(disk.has(off.sc.levels[0].background.src), "the map is saved");
    assert.ok(disk.get(off.raw).size <= 1024, `setting off: the raw is emptied (${disk.get(off.raw).size} B)`);
    // the scene deleted, the item handled again: the emptied raw is refused (permanent), no scene from a 1x1 picture
    scenes.splice(scenes.indexOf(off.sc), 1);
    const n = scenes.length;
    await assert.rejects(G.applySceneGenBatchItem({ path: off.raw, payload: off.rec.items[0].meta.payload }), (e) => e.permanent === true && e.code === "rawEmptied");
    assert.equal(scenes.length, n);
  } finally { store.delete(`${MODULE_ID}.keepRawFiles`); }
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

// ---------- 2026-12-09: the real NB3 8K Batch test's fixes + the three views ----------
await test("shapes follow the model: NB3's 14 aspects (9:16 too), OpenAI's ratios within 3:1; old names still read; the wanted size and the call's aspect follow", () => {
  const nb3 = P.sceneShapes("gemini", "gemini-nano-banana-3");
  assert.equal(nb3.length, 14);
  assert.deepEqual(nb3.slice(0, 2), ["1:1", "5:4"], "square first, then landscape from the squarest");
  assert.ok(nb3.includes("9:16") && nb3.includes("16:9") && nb3.includes("1:8"));
  assert.ok(nb3.indexOf("4:5") > nb3.indexOf("8:1"), "portrait after landscape");
  const oa = P.sceneShapes("openai", "gpt-image-2.6-flare");
  assert.ok(oa.includes("9:16") && !oa.includes("1:4"));
  assert.deepEqual(P.sceneShapes("gemini", "gemini-3-pro-image").length, 10);
  assert.deepEqual(["square", "landscape", "portrait", "9:16", "bogus"].map(P.shapeAspect), ["1:1", "3:2", "2:3", "9:16", "1:1"]);
  assert.deepEqual(["1:1", "16:9", "9:16"].map(P.shapeKind), ["square", "landscape", "portrait"]);
  assert.equal(P.fitShape("1:8", oa), "9:16", "a shape the model lacks: the nearest it has");
  assert.equal(P.fitShape("portrait", nb3), "2:3");
  assert.deepEqual(P.wantedSize({ squares: 24, shape: "9:16", maxEdge: 8192 }), { width: 2400, height: 4267 });
  assert.deepEqual(P.sceneSizeArgs("openai", { shape: "9:16" }), { aspectRatio: 9 / 16 });
  const e = est({ shape: "9:16", squares: 39 });
  assert.equal(e.width / e.height, 6120 / 10880, "NB3 sends 9:16 (the owner's ask), not 2:3");
});

await test("theatre of the mind: a Size row (Auto / 1K / 2K / 4K up to the type's saved-file limit, the shared tier list), price and caption follow; maps: no row", async () => {
  const MC = await import("../scripts/model-choice.mjs");
  // the shared list: up to the first tier that reaches the limit; none = every tier; no tiers = no row
  const ids = (l) => l.map((o) => o.id);
  assert.deepEqual(ids(MC.sizeTierChoices("gemini", "gemini-nano-banana-3", "auto", { maxEdge: 4096 })), ["auto", "1K", "2K", "4K"]);
  assert.deepEqual(ids(MC.sizeTierChoices("gemini", "gemini-nano-banana-3", "auto", { maxEdge: 3072 })), ["auto", "1K", "2K", "4K"], "4K is the first tier that reaches 3072");
  assert.deepEqual(ids(MC.sizeTierChoices("gemini", "gemini-nano-banana-3", "auto")), ["auto", "1K", "2K", "4K", "8K"]);
  assert.equal(MC.sizeTierChoices("openai", "gpt-image-2.5-sunburst", "auto"), null);
  // the depth window's list is the same list (one copy)
  assert.ok(src("scripts/config-depth.mjs").includes("return sizeTierChoices(provider, model, current,"));
  // the size arguments: a named tier for theatre of the mind; a map ignores it (its squares decide)
  assert.deepEqual(P.sceneSizeArgs("gemini", { mode: "totm", shape: "9:16", tier: "4K" }), { aspectRatio: 9 / 16, imageSize: "4K" });
  assert.deepEqual(P.sceneSizeArgs("gemini", { mode: "totm", shape: "9:16", tier: "auto" }), { aspectRatio: 9 / 16, imageSize: "auto" });
  assert.equal(P.sceneSizeArgs("gemini", { mode: "map", shape: "1:1", squares: 6, tier: "8K" }).imageSize, "auto");
  assert.equal(est({ mode: "totm", shape: "9:16" }).imageSize, "2K", "auto: the type's 2048 budget, as before");
  const t4 = est({ mode: "totm", shape: "9:16", tier: "4K" });
  assert.equal(t4.imageSize, "4K");
  assert.deepEqual([t4.width, t4.height], [3060, 5440]);
  assert.ok(t4.cost > est({ mode: "totm", shape: "9:16" }).cost, "the price follows the tier");
  // the window
  const w = fakeWindow();
  const { f, sel } = w;
  const seen = {};
  const { DialogV2 } = foundry.applications.api;
  const p0 = DialogV2.prompt;
  DialogV2.prompt = async ({ content, render, ok }) => {
    seen.content = content;
    render(null, { element: w.el, setPosition() {} });
    seen.flatHidden = sel[".aiimg-scene-tier"].hidden;
    f.view.value = "totm"; f.view.fire("change");
    seen.totmHidden = sel[".aiimg-scene-tier"].hidden;
    seen.options = f.tier.innerHTML;
    seen.autoSize = sel[".aiimg-scene-size"].innerHTML;
    f.shape.value = "9:16"; f.tier.value = "4K"; f.tier.fire("change");
    seen.size4 = sel[".aiimg-scene-size"].innerHTML;
    seen.price4 = sel[".aiimg-scene-price"].innerHTML;
    seen.answers = ok.callback(null, { form: w.form });
    f.view.value = "flat"; f.view.fire("change");
    seen.backHidden = sel[".aiimg-scene-tier"].hidden;
    seen.flatAnswers = ok.callback(null, { form: w.form });
    return null;
  };
  try { assert.equal(await G.generateScene(), null); } finally { DialogV2.prompt = p0; }
  assert.match(seen.content, /<div class="form-group aiimg-scene-tier" hidden>[^]*<select name="tier">/, "a map starts without the row");
  assert.deepEqual([seen.flatHidden, seen.totmHidden, seen.backHidden], [true, false, true]);
  assert.match(seen.options, /<option value="auto" selected>AIIMG\.SceneMap\.TierAuto<\/option><option value="1K">1K<\/option><option value="2K">2K<\/option><option value="4K">4K<\/option>$/, "up to the type's 4096 limit");
  assert.equal(seen.size4, "AIIMG.SceneMap.GenSaved · 3060×5440 px", "the caption follows the tier (this test saves unshrunk)");
  assert.match(seen.price4, /3060[^]*5440/);
  assert.equal(seen.answers.tier, "4K");
  assert.ok(!("tier" in seen.flatAnswers), "a map's answers carry no tier");
});

await test("views: flat map, central-perspective map (the sketch's camera words, lean and centre), theatre of the mind; recorded as the sketch's view", async () => {
  const { VIEW_FLAG } = await import("../scripts/sketch/sketch-layout.mjs");
  const W = await import("../scripts/sketch/view-words.mjs");
  assert.deepEqual(P.SCENE_VIEWS, ["flat", "perspective", "totm"]);
  assert.deepEqual(P.viewChoice("flat"), { mode: "map", view: { mode: "flat", strength: 0.1, cx: 0.5, cy: 0.5 } });
  assert.deepEqual(P.viewChoice("perspective", { strength: 0.2, cx: 0.3, cy: 0.6 }), { mode: "map", view: { mode: "perspective", strength: 0.2, cx: 0.3, cy: 0.6 } });
  assert.deepEqual(P.viewChoice("totm"), { mode: "totm", view: null });
  assert.equal(P.viewChoice("?").view.mode, "flat", "default: flat");
  const pv = P.sceneViewText({ mode: "perspective", strength: 0.1, cx: 0.5, cy: 0.5 });
  assert.ok(pv.includes(W.perspCameraText({ cx: 0.5, cy: 0.5 })) && pv.includes(W.PERSP_FLAT_PARTS.replace(/\.$/, "")), "the sketch's camera words, one copy");
  assert.ok(pv.includes(W.perspLeanText(0.1)) && pv.endsWith(W.MAP_SHADOWS_SENTENCE), "the lean and the shadows, one copy (view-words.mjs)");
  assert.match(pv, /at most about 10% as wide as the building itself/);
  const persp = { mode: "perspective", strength: 0.1, cx: 0.5, cy: 0.5 };
  const a = P.scenePrompt({ template: U.MAP_GENERATE_PROMPT, description: "a city block", mode: "map", view: persp });
  assert.equal(a.promptTemplate, U.MAP_GENERATE_PROMPT.replace(U.MAP_VIEW_FLAT, pv));
  assert.equal(a.description, "a city block");
  assert.deepEqual(P.scenePrompt({ template: U.MAP_GENERATE_PROMPT, description: "x", mode: "map", view: { mode: "flat" } }), { description: "x" }, "flat: the type's template");
  // an own template without the camera sentence: the perspective goes after the words
  const own = P.scenePrompt({ template: "Map: {description}.", description: "a crypt", mode: "map", view: persp });
  assert.equal(own.promptTemplate, undefined);
  assert.ok(own.description.startsWith("a crypt. VIEW: CENTRAL PERSPECTIVE") && !own.description.endsWith("."));
  assert.deepEqual(P.scenePrompt({ template: U.SCENE_GENERATE_PROMPT, description: "x", mode: "totm", view: persp }), { description: "x" }, "theatre of the mind: no map view");
  // recorded where the sketch keeps its view; theatre of the mind none
  assert.deepEqual(P.sceneData({ name: "A", src: "a", w: 100, h: 100, squares: 6, view: persp }).flags[MODULE_ID][VIEW_FLAG], persp);
  assert.ok(!(VIEW_FLAG in P.sceneData({ name: "B", src: "b", w: 100, h: 100, mode: "totm", view: persp }).flags[MODULE_ID]));
  // Now: the call gets the swapped template, the scene the view
  const calls = [];
  G.sceneGenTestHooks.generate = async (o) => { calls.push(o); return { path: "ai-image-gen/x/p.webp", cost: 0.1 }; };
  try {
    const sc = await G.runSceneGen({ mode: "map", view: { mode: "perspective", strength: 0.14, cx: 0.4, cy: 0.5 }, name: "P", description: "a market", shape: "1:1", squares: 24, style: "", run: "fast" });
    assert.match(calls[0].promptTemplate, /CENTRAL PERSPECTIVE: one camera very high above the point 40% across and 50% down[^]*about 14% as wide/);
    assert.deepEqual(sc.flags[MODULE_ID][VIEW_FLAG], { mode: "perspective", strength: 0.14, cx: 0.4, cy: 0.5 });
    const t = await G.runSceneGen({ mode: "totm", name: "T", description: "a tavern", shape: "16:9", squares: 24, style: "", run: "fast" });
    assert.ok(!(VIEW_FLAG in t.flags[MODULE_ID]));
  } finally { G.sceneGenTestHooks.generate = null; }
});

await test("prompt fix 2026-12-09 (paid 3-view test): a mild lean that scales with the strength; flat roofs to the footprint edge, raised structures from above, short shadows; SKETCH_PROMPT untouched", async () => {
  const W = await import("../scripts/sketch/view-words.mjs");
  const Rn = await import("../scripts/sketch/sketch-render.mjs");
  const { createHash } = await import("node:crypto");
  // the lean is the sliver of wall at the picture's edge as a share of the building's width: it follows the strength
  const pct = (s) => Number(P.sceneViewText({ mode: "perspective", strength: s }).match(/at most about (\d+)% as wide as the building itself/)[1]);
  assert.deepEqual([0.02, 0.1, 0.2, 0.3].map(pct), [2, 10, 20, 30]);
  const pv = P.sceneViewText({ mode: "perspective", strength: 0.1, cx: 0.5, cy: 0.5 });
  assert.match(pv, /very high[^]*long telephoto lens[^]*never a low drone, wide-angle or oblique shot/);
  assert.match(pv, /near that point only roofs show, no wall at all/);
  assert.match(pv, /halfway to the edge about half of that/);
  assert.ok(!/of its distance from that point farther out/.test(pv), "the old distance-share wording (read as a drone photo) is gone");
  // second paid test (lopsided: tall fronts above the centre, little below, a water tower lying down): all four ways named with
  // the wall they show, the same amount each way, one window row at most, everything upright
  assert.match(pv, /above that point shows a thin sliver of its bottom wall, one below it a thin sliver of its top wall, one left of it a thin sliver of its right wall, one right of it a thin sliver of its left wall/);
  assert.match(pv, /the same thin amount in every direction[^]*never more on one side of the picture than on the other \(no tilted camera\)/);
  assert.match(pv, /at most one row of windows/);
  assert.ok(pv.includes(W.PERSP_UPRIGHT) && /water tanks[^]*stand vertical, never lying on their side/.test(W.PERSP_UPRIGHT));
  // the flat view's non-camera rules stay in the perspective view (one copy each): roofs fill the footprint (+ only the sliver),
  // raised structures show their deck, short soft shadows
  for (const k of ["MAP_ROOFS_FLAT", "MAP_RAISED", "MAP_SHADOWS_SENTENCE"]) assert.ok(U.MAP_VIEW_FLAT.includes(W[k]), `flat: ${k}`);
  assert.equal(U.MAP_VIEW_FLAT, `VIEW: ${W.TOP_DOWN_VIEW}. ${W.MAP_ROOFS_FLAT} ${W.MAP_RAISED} ${W.MAP_SHADOWS_SENTENCE}`, "flat: the camera sentence + the shared rules");
  for (const k of ["MAP_ROOFS_PERSP", "MAP_RAISED", "MAP_SHADOWS_SENTENCE"]) assert.ok(pv.includes(W[k]), `perspective: ${k}`);
  assert.match(W.MAP_ROOFS_PERSP, /each roof fills its building's whole footprint right up to the footprint's edge, and the only extra is that thin sliver/);
  assert.ok(!pv.includes(W.MAP_ROOFS_FLAT) && !pv.includes(W.TOP_DOWN_VIEW), "no flat camera words in the perspective view");
  // the flat template is byte for byte the one saved worlds hold (scenePrompt finds and swaps exactly it)
  assert.equal(createHash("sha256").update(U.MAP_VIEW_FLAT).digest("hex"), "559b9173a7eb76b239b7c75427865f16f950296d474aafab726c79d68bbe6b3f");
  // flat: roofs fill the footprint, no wall strips, raised structures show their top, shadows short (a style may set the light)
  assert.match(U.MAP_VIEW_FLAT, /each roof fills its building's whole footprint right up to the footprint's edge, with no strip of wall, brick or windows along any side/);
  assert.match(U.MAP_VIEW_FLAT, /Raised structures \([^)]*\) show only their top surface from above \(deck, rails, walkway\), never their side trusses, bracing or girders/);
  assert.match(U.MAP_VIEW_FLAT, /Cast shadows are short and soft[^]*unless the art style itself sets the light/);
  assert.ok(U.LEGACY_MAP_GENERATE_PROMPTS.length >= 2 && !U.LEGACY_MAP_GENERATE_PROMPTS.includes(U.MAP_GENERATE_PROMPT), "the previous default migrates to the new one (module.mjs)");
  // no scene-specific words in the template (the test scene was a city block with an elevated train)
  assert.ok(!/train|subway|city block|tenement/i.test(U.MAP_VIEW_FLAT + pv));
  // the sketch's template is byte-identical (the flat-view words did not change; only its perspective note's camera did)
  assert.equal(createHash("sha256").update(Rn.SKETCH_PROMPT).digest("hex"), "a4a0543414c94b8e11db2c59424f411f16da4a9d8dcc1adc89ef0c3bfde2b6a0");
  assert.match(Rn.perspectiveText({ mode: "perspective", cx: 0.5, cy: 0.5 }), /^VIEW: CENTRAL PERSPECTIVE \(this replaces the strict top-down rule above\): one camera very high above the point 50% across and 50% down the map, looking straight down through a long telephoto lens[^]*The plan is already drawn in this perspective/);
});

await test("prompt: the map's camera is strictly top-down (the sketch's flat-view words, roofs not facades); the look words yield to a style only", async () => {
  const W = await import("../scripts/sketch/view-words.mjs");
  const Rn = await import("../scripts/sketch/sketch-render.mjs");
  assert.ok(U.MAP_GENERATE_PROMPT.includes(`VIEW: ${W.TOP_DOWN_VIEW}.`));
  assert.match(U.MAP_VIEW_FLAT, /roofs from straight above[^]*never their facades:[^]*no wall faces, window rows, fire escapes or doors seen down their sides[^]*nothing leans outward/);
  assert.ok(Rn.SKETCH_PROMPT.includes(`VIEW (unless the notes at the end ask for CENTRAL PERSPECTIVE): ${W.TOP_DOWN_VIEW}.`), "the sketch reads the same words");
  assert.ok(Rn.perspectiveText({ mode: "perspective", cx: 0.5, cy: 0.5 }).includes(W.perspCameraText({ cx: 0.5, cy: 0.5 })));
  // what the template asks is unchanged: scale, edge to edge, no grid / text / tokens
  assert.match(U.MAP_GENERATE_PROMPT, /one consistent scale \(a person would fill about one 5-foot square\), even lighting with soft shadows\. Fill the whole picture edge to edge\. No grid lines, text, labels, legend, compass, borders, frames, tokens or characters\.$/);
  const { BUILTIN_STYLES } = await import("../scripts/sketch/sketch-styles.mjs");
  const comic = BUILTIN_STYLES.find((x) => x.id === "comic");
  const m = P.scenePrompt({ template: U.MAP_GENERATE_PROMPT, description: "x", style: comic, mode: "map", view: { mode: "flat" } });
  assert.equal(m.promptTemplate, U.MAP_GENERATE_PROMPT.replace(U.MAP_LOOK, ""));
  assert.ok(!/soft shadows/.test(m.promptTemplate) && /no soft shading/.test(m.description), "the comic style's look alone");
  assert.ok(m.promptTemplate.includes("(a person would fill about one 5-foot square). Fill"));
  const t = P.scenePrompt({ template: U.SCENE_GENERATE_PROMPT, description: "x", style: comic, mode: "totm" });
  assert.equal(t.promptTemplate, U.SCENE_GENERATE_PROMPT.replace(U.SCENE_LOOK, ""));
  assert.ok(t.promptTemplate.includes("far wall, and rich environmental detail. Fill"));
  // the earlier defaults move to the new ones (module.mjs), an own template stays
  assert.ok(U.LEGACY_MAP_GENERATE_PROMPTS[0].includes("(orthographic, no perspective, no horizon)") && !U.LEGACY_MAP_GENERATE_PROMPTS.includes(U.MAP_GENERATE_PROMPT));
  assert.ok(U.LEGACY_SCENE_GENERATE_PROMPTS[0].includes("; atmospheric, mood-setting lighting and rich environmental detail."));
  const mod = src("scripts/module.mjs");
  assert.match(mod, /\[UPSCALE_TYPE_KEY, MAP_GENERATE_PROMPT, \[MAP_UPSCALE_PROMPT, \.\.\.LEGACY_MAP_GENERATE_PROMPTS\]\], \[TOTM_TYPE_KEY, SCENE_GENERATE_PROMPT, LEGACY_SCENE_GENERATE_PROMPTS\]/);
  assert.match(mod, /patchSavedConfig\(key, \(s\) => \(old\.includes\(s\.promptTemplate\) \? \{ promptTemplate: now \} : null\)\)/);
});

await test("Batch: saved at the size the window showed (the type's limit at sending), not the limit when the result arrives", async () => {
  // the record keeps the limit; the type's limit lowered afterwards
  G.sceneGenTestHooks.submit = async (o) => o;
  let sentO;
  try { sentO = (await G.runSceneGen({ mode: "map", view: { mode: "perspective" }, name: "Lim", description: "x", shape: "1:1", squares: 40, style: "", run: "batch" })).batch; }
  finally { G.sceneGenTestHooks.submit = null; }
  const payload = sentO.items[0].payload;
  assert.equal(payload.maxEdge, 4096);
  assert.deepEqual(payload.view, { mode: "perspective", strength: 0.1, cx: 0.5, cy: 0.5 });
  assert.match(sentO.promptTemplate, /CENTRAL PERSPECTIVE/, "the batch is sent the view's template too");
  const raw = "ai-image-gen/x/lim-raw.png";
  disk.set(raw, new Blob([PNG], { type: "image/png" }));
  store.set(`${MODULE_ID}.imageTypes`, { [`${MODULE_ID}|upscale`]: { ...P.SCENE_TYPE_MODEL, width: 2048, height: 2048, outMaxEdge: 2048 } });
  store.set(`${MODULE_ID}.optimizeImages`, true);
  const OC = globalThis.OffscreenCanvas, made = [];
  globalThis.OffscreenCanvas = class extends OC { constructor(w, h) { super(w, h); made.push([w, h]); } async convertToBlob({ type = "image/png" } = {}) { return new Blob([PNG], { type }); } };
  bitmapSize = { width: 8192, height: 8192 };
  pic = { w: 4096, h: 4096 };
  try {
    made.length = 0;
    const r = await G.applySceneGenBatchItem({ path: raw, payload: { ...payload, jobId: "lim1" } });
    assert.ok(made.some(([w, h]) => w === 4096 && h === 4096), `saved at the recorded 4096: ${JSON.stringify(made)}`);
    assert.ok(!made.some(([w]) => w === 2048), "not at the type's limit now");
    assert.deepEqual(r.scene.flags[MODULE_ID].sketchView, payload.view, "the view recorded on the scene");
    // an older record without the limit: the type's limit now (as before)
    made.length = 0;
    const { maxEdge, saved, ...old } = payload;
    await G.applySceneGenBatchItem({ path: raw, payload: { ...old, jobId: "lim2" } });
    assert.ok(made.some(([w, h]) => w === 2048 && h === 2048), JSON.stringify(made));
  } finally {
    globalThis.OffscreenCanvas = OC;
    bitmapSize = { width: 1024, height: 1024 };
    store.delete(`${MODULE_ID}.imageTypes`); store.delete(`${MODULE_ID}.optimizeImages`);
  }
});

await test("lang: the view row and the run row are named apart (View / When, Widok / Kiedy); three view labels and hints in both languages", () => {
  const en = JSON.parse(src("lang/en.json")), pl = JSON.parse(src("lang/pl.json"));
  assert.deepEqual([en["AIIMG.SceneMap.GenMode"], en["AIIMG.GenUi.When"]], ["View", "When"]);
  assert.deepEqual([pl["AIIMG.SceneMap.GenMode"], pl["AIIMG.GenUi.When"]], ["Widok", "Kiedy"]);
  assert.equal(pl["AIIMG.SceneMap.GenMode"], pl["AIIMG.Sketch.Mode"], "the sketch window's word for its view row");
  assert.deepEqual(P.SCENE_VIEWS.map((v) => pl[`AIIMG.SceneMap.View.${v}`]), ["Z góry, płasko", "Z góry, perspektywa centralna", "Teatr umysłu"]);
  for (const v of P.SCENE_VIEWS) for (const k of [`AIIMG.SceneMap.View.${v}`, `AIIMG.SceneMap.ViewHint.${v}`]) { assert.ok(en[k], `en ${k}`); assert.ok(pl[k], `pl ${k}`); }
  for (const k of ["square", "landscape", "portrait"]) assert.ok(en[`AIIMG.SceneMap.Shape.${k}`] && pl[`AIIMG.SceneMap.Shape.${k}`]);
});

await test("theatre of the mind Size row: the Auto label fits its half-row select (live check 2026-12-09: 'Auto (from the type's size)' was cut)", () => {
  const en = JSON.parse(src("lang/en.json")), pl = JSON.parse(src("lang/pl.json"));
  assert.equal(en["AIIMG.SceneMap.TierAuto"], "Auto (type size)");
  assert.equal(pl["AIIMG.SceneMap.TierAuto"], "Auto (rozmiar typu)");
  // the paired row's select shows about 20 characters (the Thinking row's "Medium (default)" beside it fits)
  for (const l of [en, pl]) assert.ok(l["AIIMG.SceneMap.TierAuto"].length <= 19, l["AIIMG.SceneMap.TierAuto"]);
});

// 2026-12-09 live UI check: the depth run window's Cancel returned null from its callback, DialogV2 answered the button's
// action ("cancel": `callback() ?? button.action`, foundry dialog.mjs _onSubmit), and the run started with the type's settings.
await test("depth run window: Cancel and X run nothing (DialogV2's `callback() ?? action` fallback simulated); Run still runs", async () => {
  const api0 = foundry.applications.api, wait0 = api0.DialogV2.wait;
  let started = 0, asked = 0, press = "cancel";
  // the real DialogV2 answer: the pressed button's callback value, or its action when that is null / undefined; X = null
  class FakeDialog { constructor() { started++; } async render() { throw new Error("stop: the run started"); } addEventListener() {} }
  FakeDialog.wait = async ({ buttons, content }) => {
    asked++;
    assert.match(content, /name="engine"/);
    if (press === "x") return null;
    const b = buttons.find((x) => x.action === press);
    const elements = { engine: { value: "browser" }, model: { value: "" }, quality: { value: "" }, size: { value: "" }, thinking: { value: "" }, run: { value: "fast" }, doDepth: { checked: true }, doNormals: { checked: false } };
    return (await b.callback?.({}, { form: { elements } }, null)) ?? b.action;
  };
  foundry.applications.api = { ...api0, DialogV2: FakeDialog };
  const level = { id: "L1", background: { src: "maps/city.webp" } };
  const scene = { documentName: "Scene", id: "scDepth", name: "City", flags: {}, firstLevel: level, levels: { get: (id) => (id === "L1" ? level : null) }, getFlag() { return undefined; }, dimensions: { sceneWidth: 2048, sceneHeight: 1024 } };
  const n0 = sent.calls.length;
  try {
    const { chooseAndRunSceneDepth } = await import("../scripts/scene/scene-depth-run.mjs");
    for (const p of ["cancel", "x"]) {
      press = p;
      assert.equal(await chooseAndRunSceneDepth(scene), null, `${p}: nothing`);
      assert.equal(started, 0, `${p}: no run started`);
    }
    assert.equal(asked, 2, "the window was shown both times");
    assert.equal(sent.calls.length, n0, "nothing sent");
    // the Run button's object still runs (the progress window is created: the run began)
    press = "run";
    await chooseAndRunSceneDepth(scene).catch(() => null);
    assert.equal(started, 1, "Run starts the run");
  } finally { foundry.applications.api = api0; api0.DialogV2.wait = wait0; }
});

console.log(`test-scene-gen: ${passed} passed`);
