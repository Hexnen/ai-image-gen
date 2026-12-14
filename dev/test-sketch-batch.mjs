// 2026-12-09 "Map from sketch" through the provider's Batch API (owner: every model and every run mode, like the rest of
// ai-gen). The real chain from the paint flow to the provider's request and back: submitSketchBatch -> api.submitImageBatch
// -> batch submitBatch -> submitOpenAI / submitGemini (JSONL captured from a stubbed fetch); the record in a fake world
// setting; the result ingested by checkOpenAI on a "fresh page" (handler registered again, no browser secrets) -> the
// registered sketch handler -> the SAME post-paint path as Now (finishPaint); stale scenes, parked results and the pick;
// prices per mode; the paint window's options. Fake Foundry, stubbed fetch / canvas: NO network, NO real key, NO paid call.
// Run from the module folder: node dev/test-sketch-batch.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// ---------- fake browser + Foundry ----------
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4]);
const PNG_B64 = Buffer.from(PNG).toString("base64");
const ls = new Map();
const ORIGIN = "http://fake.test";   // the page's origin (Data files are served from the fake disk below; never a network call)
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
const { MODULE_ID, SKETCH_APPLY_ID } = await import("../scripts/constants.mjs");
const T = await import("../scripts/image-types.mjs");
const Rn = await import("../scripts/sketch/sketch-render.mjs");
const api = await import("../scripts/api.mjs");
const Fl = await import("../scripts/sketch/sketch-flow.mjs");
const Ext = await import("../scripts/batch/external.mjs");
const R = await import("../scripts/batch/record.mjs");
const { checkOpenAI } = await import("../scripts/batch/openai.mjs");
const { applyBatchItem, applyPickedExternal, finishPatch } = await import("../scripts/batch/apply.mjs");
const MC = await import("../scripts/model-choice.mjs");
const provMod = await import("../scripts/providers/index.mjs");
const { getKey } = await import("../scripts/settings.mjs");
R.tuning.verifyMs = 0;
T.registerImageType({ key: Rn.SKETCH_TYPE_KEY, label: "Map from sketch", group: "Scenes", owner: MODULE_ID,
  defaults: Rn.SKETCH_TYPE_DEFAULTS });
const history = [];
modules.set(MODULE_ID, { id: MODULE_ID, active: true, api: { ...api, history: { recordSketch: async (...a) => { history.push(a); } } } });
const KEY = "sk-test-not-real";
store.set(`${MODULE_ID}.apiKey.openai`, KEY);
store.set(`${MODULE_ID}.apiKey.gemini`, "gm-test-not-real");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// ---------- a fake scene: a 10 x 8 squares room with a door, a table and a well ----------
/** A document's data without its methods (Foundry's toObject). */
function toObject() { const { toObject: _t, ...d } = this; return structuredClone(d); }
function mkScene(id = "S1", name = "Inn") {
  const level = { id: "L1", background: { src: "maps/old.webp" }, async update(p) { this.background.src = p["background.src"]; return this; } };
  const coll = { Wall: "walls", Drawing: "drawings", Tile: "tiles", AmbientLight: "lights" };
  const sc = {
    id, name, documentName: "Scene", uuid: `Scene.${id}`, width: 1000, height: 800,
    dimensions: { sceneX: 0, sceneY: 0, sceneWidth: 1000, sceneHeight: 800, size: 100, distance: 5 },
    grid: { size: 100, distance: 5, units: "ft", type: 1 }, flags: {},
    walls: [
      { _id: "w1", id: "w1", c: [0, 0, 1000, 0] }, { _id: "w2", id: "w2", c: [1000, 0, 1000, 800] },
      { _id: "w3", id: "w3", c: [1000, 800, 0, 800] }, { _id: "w4", id: "w4", c: [0, 800, 0, 0] },
      { _id: "w5", id: "w5", c: [500, 0, 500, 300], door: 1 }
    ],
    lights: [], tiles: [],
    drawings: [
      { _id: "d1", id: "d1", x: 200, y: 200, shape: { type: "r", width: 200, height: 100 }, text: "table", toObject },
      { _id: "d2", id: "d2", x: 700, y: 500, shape: { type: "e", width: 100, height: 100 }, text: "well", toObject }
    ],
    levels: new Map([["L1", level]]), firstLevel: level,
    getFlag(ns, k) { return this.flags?.[ns]?.[k]; },
    async update(patch) {
      for (const [p, v] of Object.entries(patch)) { const parts = p.split("."); const last = parts.pop(); let cur = this; for (const k of parts) cur = cur[k] ??= {}; cur[last] = structuredClone(v); }
      return this;
    },
    async unsetFlag(ns, k) { delete this.flags?.[ns]?.[k]; },
    getEmbeddedDocument(cls, did) { return this[coll[cls]].find((d) => d.id === did) ?? null; },
    async deleteEmbeddedDocuments(cls, ids) { this[coll[cls]] = this[coll[cls]].filter((d) => !ids.includes(d.id)); },
    async createEmbeddedDocuments(cls, data) { const docs = data.map((d) => ({ ...d, id: d._id ?? `n${++rid}`, _id: d._id ?? `n${rid}`, toObject })); this[coll[cls]].push(...docs); return docs; },
    async updateEmbeddedDocuments(cls, list) { for (const u of list) Object.assign(this.getEmbeddedDocument(cls, u._id) ?? {}, u); }
  };
  return sc;
}
const scenes = new Map();
game.scenes = { get: (sid) => scenes.get(sid) ?? null };
const reports = [];
Fl.sketchTestHooks.report = (scene, r, layout, o) => reports.push({ scene: scene.id, r, o });
const openaiCfg = { provider: "openai", model: "gpt-image-2.5-sunburst" };

// ---------- price per mode ----------
await test("price: the batch rate is about half the Now rate for the same model; a model without a Batch API says why", () => {
  const sc = mkScene("P1"); scenes.set(sc.id, sc);
  const fast = Fl.estimateSketch(sc, { description: "x", ...openaiCfg, count: 2 });
  const batch = Fl.estimateSketch(sc, { description: "x", ...openaiCfg, count: 2, mode: "batch" });
  assert.equal(fast.mode, "sync"); assert.equal(batch.mode, "batch");
  assert.ok(batch.perImage > 0 && batch.perImage < fast.perImage * 0.75, `${batch.perImage} vs ${fast.perImage}`);
  assert.equal(batch.cost, batch.perImage * 2);
  assert.equal(fast.canBatch, true);
  const g = Fl.estimateSketch(sc, { provider: "gemini", model: "gemini-3.1-flash-image", mode: "batch" });
  assert.ok(g.canBatch && g.perImage > 0 && g.model === "gemini-3.1-flash-image");
  const n26 = Fl.estimateSketch(sc, { provider: "openai", model: "gpt-image-2.6-flare" });
  assert.equal(n26.canBatch, false); assert.equal(n26.noBatchReason, "model");
  const or = Fl.estimateSketch(sc, { provider: "openrouter", model: "openai/gpt-image-2.5-flare" });
  assert.equal(or.canBatch, false); assert.equal(or.noBatchReason, "provider");
  // the scene's proportions, whatever the model
  assert.ok(Math.abs(fast.width / fast.height - 1000 / 800) < 0.1);
});

// ---------- the paint window's options ----------
await test("window options: every provider's every model listed, the run's one selected, no key marked; the choice reads back", () => {
  const groups = MC.modelGroups(openaiCfg, { hasKey: (id) => id !== "openrouter", noKey: "no key" });
  const prov = provMod;
  assert.deepEqual(groups.map((g) => g.label), Object.entries(prov.PROVIDERS).map(([id, p]) => (id === "openrouter" ? `${p.label} (no key)` : p.label)));
  for (const [i, id] of Object.keys(prov.PROVIDERS).entries()) assert.deepEqual(groups[i].models.map((m) => m.value), prov.listModels(id).map((m) => `${id}|${m.id}`));
  assert.deepEqual(groups.flatMap((g) => g.models).filter((m) => m.selected).map((m) => m.value), ["openai|gpt-image-2.5-sunburst"]);
  assert.deepEqual(MC.parseModelChoice("openrouter|openai/gpt-image-2.5-flare"), { provider: "openrouter", model: "openai/gpt-image-2.5-flare" });
  // live check 2026-12-09: two "Nano Banana 3" in the depth run window; the closed select shows no group, so every label is unique
  const labels = groups.flatMap((g) => g.models.map((m) => m.label));
  assert.equal(new Set(labels).size, labels.length, `no two models read the same: ${labels.join(", ")}`);
  const lab = (v) => groups.flatMap((g) => g.models).find((m) => m.value === v)?.label;
  assert.equal(lab("gemini|gemini-nano-banana-3"), "Nano Banana 3", "the direct one stays plain");
  const orNb3 = prov.listModels("openrouter").find((m) => m.label === "Nano Banana 3");
  assert.equal(lab(`openrouter|${orNb3.id}`), "Nano Banana 3 · OpenRouter");
  assert.equal(lab("openai|gpt-image-2.5-sunburst"), prov.getModel("openai", "gpt-image-2.5-sunburst").label);
  assert.match(src("scripts/run-choice-ui.mjs"), /export const modelOptionsHtml = \(choice\) => modelGroups\(/, "the shared picker (sketch, scene, depth run) reads modelGroups");
  assert.deepEqual(MC.parseModelChoice(""), {});
  assert.equal(MC.batchOffKey("model"), "AIIMG.GenUi.BatchOff.model");
  assert.equal(MC.batchOffKey("provider"), "AIIMG.GenUi.BatchOff.provider");
  const app = src("scripts/sketch/sketch-app.mjs");
  // 2026-12-09: the Model / Thinking / Mode rows are shared with "Generuj scenę" (run-choice-ui.mjs), no copy in the window
  const ui = src("scripts/run-choice-ui.mjs");
  assert.match(app, /\$\{runChoiceRows\(\{ cls: "aiimg-sketch", choice: choice0,/);
  assert.match(app, /wireRunChoice\(\{ el, f, cls: "aiimg-sketch",/);
  assert.doesNotMatch(app, /modelGroups\(|thinkingOptions\(|batchOffKey\(/, "no inline copy left");
  assert.match(ui, /<select name="model">\$\{modelOpts\}<\/select>/);
  assert.match(ui, /RUN_MODES\.map\(\(m\) => `<label class="aiimg-seg-opt"/);
  assert.match(ui, /<input type="radio" name="run" value="\$\{m\}"/);
  assert.match(ui, /rb\.disabled = !batch;/, "Batch off for a model without a Batch API");
  // fix 2026-12-10: the sketch window has no "More options": its hint points at its own Model list (the generate window keeps
  // "under More options", where its model choice is)
  assert.match(ui, /F\(batchOffKey\(fast\.noBatchReason, "list"\)/, "with the reason, pointing at the window's Model list");
  assert.equal(MC.batchOffKey("model", "list"), "AIIMG.GenUi.BatchOff.modelList");
  assert.equal(MC.batchOffKey("provider", "list"), "AIIMG.GenUi.BatchOff.provider");
  assert.match(src("scripts/generate-dialog.mjs"), /F\(batchOffKey\(r\.noBatchReason\), /, "the generate window (it has More options) keeps the default");
  assert.match(src("templates/generate.hbs"), /AIIMG\.GenUi\.More"/, "the generate window really has More options");
  assert.doesNotMatch(app, /AIIMG\.GenUi\.More"/, "the sketch window really has none");
  for (const l of ["en", "pl"]) {
    const j = JSON.parse(src(`lang/${l}.json`));
    const hint = j["AIIMG.GenUi.BatchOff.modelList"];
    assert.ok(hint && hint.includes("{model}"), `${l} modelList`);
    assert.doesNotMatch(hint, /More options|Więcej opcji/, `${l}: no More options in the list hint`);
    assert.match(hint, /Model/, `${l}: names the Model list`);
    assert.match(j["AIIMG.GenUi.BatchOff.model"], l === "en" ? /More options/ : /Więcej opcji/, `${l}: the generate window's hint unchanged`);
  }
  assert.match(app, /refs > cur\.maxRefs \? F\("AIIMG\.Gen\.Block\.tooManyRefs"/, "too many pictures for the model: said, Paint off");
  assert.match(app, /\.\.\.runIn\(f\) \};/, "the paint gets the model and the mode");
  assert.match(app, /AIIMG\.Sketch\.BatchSentPick" : "AIIMG\.Sketch\.BatchSent"/);
  assert.match(src("scripts/generate-dialog.mjs"), /return modelGroups\(cfg, \{ hasKey: \(id\) => !!getKey\(id\)/, "one model list for both windows");
  for (const l of ["en", "pl"]) {
    const j = JSON.parse(src(`lang/${l}.json`));
    for (const k of ["BatchSent", "BatchSentPick", "ChangedSince", "OpenWindow", "Err.noBatchModel", "Err.noBatchProvider", "Err.tooManyRefs", "Err.sceneGone"]) assert.ok(j[`AIIMG.Sketch.${k}`], `${l} ${k}`);
  }
});

// ---------- batch submit: the request per provider ----------
let openaiRec = null;
const S1 = mkScene("S1", "Inn"); scenes.set(S1.id, S1);
Fl.sketchTestHooks.submit = (o) => api.submitImageBatch(o);
// the page's start: sketch-entry registers the handler (a "reload" below does it again)
Ext.registerBatchApply(SKETCH_APPLY_ID, (a) => Fl.applySketchBatchItem(a));
await test("submit (OpenAI gpt-image-2.5-sunburst): ONE edits request per version, the schematic uploaded once, the scene's size, a record with the apply id", async () => {
  const before = sent.openai.length;
  const r = await Fl.paintFromSketch(S1, { mode: "batch", count: 2, description: "a cosy inn", ...openaiCfg, placeholders: "hide" });
  assert.equal(r.mode, "batch"); assert.equal(r.count, 2);
  openaiRec = R.getBatch(r.batch.id);
  assert.equal(openaiRec.status, "pending"); assert.equal(openaiRec.provider, "openai"); assert.equal(openaiRec.model, "gpt-image-2.5-sunburst");
  assert.equal(openaiRec.pick, true, "two versions wait for the GM's pick");
  const lines = sent.openai[before];
  assert.equal(lines.length, 2);
  const est = Fl.estimateSketch(S1, openaiCfg);
  for (const l of lines) {
    assert.equal(l.url, "/v1/images/edits");
    assert.equal(l.body.model, "gpt-image-2.5-sunburst");
    assert.equal(l.body.images.length, 1, "the schematic only (the type has no style references)");
    assert.ok(l.body.images[0].file_id);
    assert.equal(l.body.size, `${est.width}x${est.height}`);
    assert.equal(l.body.quality, "high");
    assert.equal(l.body.output_format, "png");
    assert.match(l.body.prompt, /a cosy inn/);
    assert.match(l.body.prompt, /table/);
  }
  assert.equal(lines[0].body.images[0].file_id, lines[1].body.images[0].file_id, "one upload of the schematic");
  // the record: what any GM needs to apply it, never the GM's words (H-06)
  const it = openaiRec.items[0];
  assert.equal(it.meta.apply, SKETCH_APPLY_ID);
  assert.equal(it.meta.typeKey, Rn.SKETCH_TYPE_KEY);
  const p = it.meta.payload;
  assert.deepEqual(Object.keys(p).sort(), ["jobId", "levelId", "map", "objectWalls", "outH", "outMaxEdge", "outW", "placeholders", "sceneId", "sig", "styleId", "view"].sort());
  assert.equal(p.sceneId, "S1"); assert.equal(p.levelId, "L1"); assert.equal(p.map, "maps/old.webp"); assert.equal(p.placeholders, "hide");
  assert.equal(p.outW, est.width); assert.equal(p.outH, est.height);
  assert.match(it.meta.saveTo.dir, /sketch\/inn$/); assert.match(it.meta.saveTo.name, /^inn-raw-/);
  const world = JSON.stringify([...store.entries()].filter(([k]) => /\.batch/.test(k)));
  assert.ok(!/cosy inn/.test(world), "the description stays in the sending browser");
  assert.equal(history.length, 1, "the sketch sent is map-history version 0, as in Now");
});

await test("price (fix 2026-12-10): the batch record is priced like the window, prompt text included; the limit reserves more, never less", async () => {
  // the real run: the window said $0.051, the record (and its log row) $0.044, the bill $0.053: the batch priced no prompt text
  const rec = openaiRec;
  assert.ok(rec, "the submit test above ran");
  const desc = Fl.paintDescription(await Fl.layoutOf(S1), "a cosy inn", Fl.styleFor(S1));
  const win = api.estimateGeneration({ typeKey: Rn.SKETCH_TYPE_KEY, aspectRatio: 1000 / 800, refsCount: 1, count: 2, mode: "batch", description: desc, ...openaiCfg });
  assert.ok(Math.abs(rec.estimatedDisplay / win.cost - 1) < 0.005, `record ${rec.estimatedDisplay} vs window ${win.cost}`);
  assert.ok(rec.estimatedCost >= rec.estimatedDisplay - 1e-12, "the reserved limit is never below the expected price");
  // the old path (no prompt text: TEXT_TOKENS_MIN) was lower by the long prompt's text
  const { estimateBatchCost } = await import("../scripts/batch/cost.mjs");
  const noText = estimateBatchCost("openai", "gpt-image-2.5-sunburst", rec.items.map(() => ({ refs: [1], width: win.width, height: win.height, quality: "high" })));
  assert.ok(rec.estimatedDisplay > noText * 1.05, `the prompt's text is priced: ${rec.estimatedDisplay} > ${noText}`);
  // every batch handler goes through submitBatch -> estimateBatchInfo with the items' prompts (not only the sketch)
  const b = src("scripts/batch/index.mjs");
  assert.match(b, /const \{ limit: estimatedCost, display: estimatedDisplay \} = estimateBatchInfo\(provider, model, items\);/);
  assert.match(b, /reserveBudget\(estimatedCost, /);
  assert.match(b, /estimatedDisplay \/ items\.length\);/, "the submit log rows show the expected price");
});

await test("price (fix 2026-12-10): estimateBatchInfo prices each item's prompt (promptChars, else its prompt), learned or table", async () => {
  const CL = await import("../scripts/cost-learning.mjs");
  const it = { width: 2416, height: 1744, quality: "high", refs: [1] };
  const p12k = "x".repeat(12800);
  const none = CL.estimateBatchInfo("openai", "gpt-image-2.5-sunburst", [it]);
  const withPrompt = CL.estimateBatchInfo("openai", "gpt-image-2.5-sunburst", [{ ...it, prompt: p12k }]);
  const withChars = CL.estimateBatchInfo("openai", "gpt-image-2.5-sunburst", [{ ...it, prompt: "short", promptChars: 12800 }]);
  assert.deepEqual(withPrompt, withChars, "promptChars wins over the prompt's length");
  // the real run's numbers (2416x1744 high, one ref): $0.0441 without the text, billed $0.0532 with ~3,200 text tokens
  assert.ok(Math.abs(none.display - 0.044139) < 0.0005, `no text: ${none.display}`);
  assert.ok(Math.abs(withPrompt.display / 0.053217 - 1) < 0.05, `with the text: ${withPrompt.display} vs billed 0.053217`);
  assert.equal(CL.estimateBatchLimit("openai", "gpt-image-2.5-sunburst", [{ ...it, prompt: p12k }]), withPrompt.limit);
  // learned (enough logged runs): base + this prompt's text, the limit with the margin
  const KEY = { provider: "openai", model: "gpt-image-2.5-sunburst", quality: "high", size: "2416x1744", refsCount: 1 };
  const runs = [0.053217, 0.0532, 0.05325].map((cost, i) => ({ ...KEY, ts: `2026-12-0${i + 1}T10:00:00Z`, kind: "batch-result", status: "ok", costKind: "actual", cost, tokens: { in: 4716, img: 1518, out: 2610 } }));
  CL.setLearned(CL.summarize(runs));
  try {
    const l = CL.estimateBatchInfo("openai", "gpt-image-2.5-sunburst", [{ ...it, prompt: p12k }]);
    assert.ok(Math.abs(l.display / 0.0532 - 1) < 0.02, `learned with the text: ${l.display}`);
    assert.ok(l.limit >= l.display * CL.LIMIT_MARGIN - 1e-12);
    assert.ok(CL.estimateBatchInfo("openai", "gpt-image-2.5-sunburst", [{ ...it, prompt: "a" }]).display < l.display, "a short prompt costs less");
  } finally { CL.setLearned(new Map()); }
});

await test("submit (Gemini Nano Banana 2): batchGenerateContent lines, ref1 = the schematic, the scene's aspect", async () => {
  const S2 = mkScene("S2", "Cellar"); scenes.set(S2.id, S2);
  const before = sent.gemini.length;
  const r = await Fl.paintFromSketch(S2, { mode: "batch", count: 1, description: "damp cellar", provider: "gemini", model: "gemini-3.1-flash-image" });
  const rec = R.getBatch(r.batch.id);
  assert.equal(rec.provider, "gemini"); assert.equal(rec.model, "gemini-3.1-flash-image"); assert.ok(!rec.pick, "one version applies by itself");
  const lines = sent.gemini[before];
  assert.equal(lines.length, 1);
  const parts = lines[0].request.contents[0].parts;
  assert.equal(parts[0].text, "ref1:"); assert.ok(parts[1].file_data.file_uri);
  assert.match(parts.at(-1).text, /damp cellar/);
  assert.equal(lines[0].request.generation_config.image_config.aspect_ratio, "5:4");
  assert.ok(sent.calls.some((c) => c.includes("models/gemini-3.1-flash-image:batchGenerateContent")));
  await R.removeBatch(rec.id);
});

await test("NB3 size (fix 2026-12-08, first real NB3 sketch: planned 1536x1152, 1K came back 1152x864): the tier that reaches the planned map, its real size everywhere", async () => {
  const S3 = mkScene("S3", "Vault"); scenes.set(S3.id, S3);
  const nb3 = { provider: "gemini", model: "gemini-nano-banana-3" };
  // the type plans 2048x2048 reshaped to the scene (1000 x 800 -> 5:4, ~4.2 Mpx, what OpenAI is sent): NB3 2K 5:4 = 2272x1817
  const gpt = Fl.estimateSketch(S3, openaiCfg);
  const est = Fl.estimateSketch(S3, { ...nb3, description: "x" });
  assert.equal(est.imageSize, "2K");
  assert.deepEqual([est.width, est.height], [2272, 1817], "the real NB3 picture (AI Studio table), not the type's size reshaped");
  assert.ok(est.width * est.height >= gpt.width * gpt.height * 0.85, "not half the map OpenAI paints");
  // the old way (the type's 1K): a quarter of the pixels
  assert.ok(est.width * est.height > 4 * 1120 * 895 * 0.9);
  // the price: 2K image + medium thinking at 2K (899 measured, catalogue thoughtsBySize) + the schematic + the prompt's text, Now ~= 2x Batch
  const batch = Fl.estimateSketch(S3, { ...nb3, description: "x", mode: "batch" });
  assert.ok(est.perImage > 0.0504 + 899 * 7.5 / 1e6, `2K + thinking: ${est.perImage}`);
  assert.ok(Math.abs(batch.perImage * 2 - est.perImage) < 1e-9);
  // the Batch line asks for 2K at 5:4 and the record plans the crop on the real size
  const before = sent.gemini.length;
  const r = await Fl.paintFromSketch(S3, { mode: "batch", count: 1, description: "vault", ...nb3 });
  const rec = R.getBatch(r.batch.id);
  const line = sent.gemini[before][0];
  assert.deepEqual(line.request.generation_config.image_config, { aspect_ratio: "5:4", image_size: "2K" });
  assert.deepEqual([rec.items[0].meta.payload.outW, rec.items[0].meta.payload.outH], [2272, 1817]);
  await R.removeBatch(rec.id);
});

await test("default model (owner 2026-12-08): an unsaved sketch type paints with Nano Banana 3 at the auto tier; no Gemini key = the window says so, a paint is refused", async () => {
  const { getConfig, DEFAULT_CONFIG } = await import("../scripts/config-store.mjs");
  assert.ok(provMod.getModel("gemini", Rn.SKETCH_TYPE_DEFAULTS.model), "the default is a catalogue model");
  assert.equal(DEFAULT_CONFIG.provider, "openai", "other types keep the module default");
  const cfg = getConfig(Rn.SKETCH_TYPE_KEY);
  assert.deepEqual([cfg.provider, cfg.model, cfg.imageSize], ["gemini", "gemini-nano-banana-3", "1K"]);
  const S7 = mkScene("S7", "Default"); scenes.set(S7.id, S7);
  const est = Fl.estimateSketch(S7);
  assert.deepEqual([est.provider, est.model, est.imageSize], ["gemini", "gemini-nano-banana-3", "2K"], "1K is only the floor: a typical map gets 2K");
  const { DialogV2 } = foundry.applications.api;
  const wait0 = DialogV2.wait, keyName = `${MODULE_ID}.apiKey.gemini`, key0 = store.get(keyName);
  const seen = [];
  DialogV2.wait = async ({ content }) => { seen.push(content); return null; };
  try {
    const { openSketch } = await import("../scripts/sketch/sketch-app.mjs");
    await openSketch({ scene: S7 });
    assert.match(seen[0], /<option value="gemini\|gemini-nano-banana-3" selected>/, "the window starts on Nano Banana 3");
    assert.doesNotMatch(seen[0], /AIIMG\.SceneMap\.GenNoKey/);
    store.delete(keyName);
    await openSketch({ scene: S7 });
    assert.match(seen[1], /<option value="gemini\|gemini-nano-banana-3" selected>/, "still opens, on the same model");
    assert.match(seen[1], /AIIMG\.SceneMap\.GenNoKey/, "and says the key is missing");
    const n = sent.calls.length;
    // (noKey in preparePaint; with this file's generate hook installed the same refusal comes from generate-flow's pre-flight)
    await assert.rejects(Fl.paintFromSketch(S7, { description: "x" }), (e) => /^No API key for Google Gemini/.test(e.message));
    assert.equal(sent.calls.length, n, "nothing sent");
  } finally { DialogV2.wait = wait0; store.set(keyName, key0); }
});

await test("submit refusals: a model without a Batch API (2.6, OpenRouter) and a missing key send nothing", async () => {
  const n = sent.calls.length;
  await assert.rejects(Fl.paintFromSketch(S1, { mode: "batch", provider: "openai", model: "gpt-image-2.6-flare" }), (e) => e.code === "noBatchModel");
  await assert.rejects(Fl.paintFromSketch(S1, { mode: "batch", provider: "openrouter", model: "openai/gpt-image-2.5-flare" }), (e) => e.code === "noBatchProvider");
  assert.equal(sent.calls.slice(n).filter((c) => /POST/.test(c)).length, 0);
  assert.match(src("scripts/sketch/sketch-flow.mjs"), /if \(sketchRefs\(\) > est\.maxRefs\) throw err\("tooManyRefs"/);
});

// ---------- apply after reload: the persisted record, a fresh page, the shared post-paint path ----------
/** A finished OpenAI batch: one output row per item. */
function complete(rec) {
  const out = `file-out-${rec.id}`;
  remote.set(rec.remoteId, { status: "completed", output_file_id: out });
  outFiles.set(out, rec.items.map((i) => JSON.stringify({ custom_id: i.id, response: { status_code: 200, body: { data: [{ b64_json: PNG_B64 }], usage: { input_tokens: 600, output_tokens: 400, input_tokens_details: { image_tokens: 500, text_tokens: 100 } } } } })).join("\n") + "\n");
}
/** A "reload": the browser's secrets gone (another browser / cleared), the handler registered again as sketch-entry does at every start. */
function freshPage() {
  ls.clear();
  Ext.registerBatchApply(SKETCH_APPLY_ID, (a) => Fl.applySketchBatchItem(a));
}

await test("apply after reload: one version, from the world record alone (no browser secrets), applied on ingest through finishPaint", async () => {
  const S3 = mkScene("S3", "Barn"); scenes.set(S3.id, S3);
  const r = await Fl.paintFromSketch(S3, { mode: "batch", count: 1, description: "hay", ...openaiCfg, objectWalls: true });
  complete(R.getBatch(r.batch.id));
  freshPage();
  const est = Fl.estimateSketch(S3, openaiCfg);
  bitmapSize = { width: est.width, height: est.height };
  reports.length = 0;
  await checkOpenAI(KEY, R.getBatch(r.batch.id));
  const rec = R.getBatch(r.batch.id);
  assert.equal(rec.status, "done", JSON.stringify({ ...rec, items: undefined }));
  assert.equal(rec.applied, 1);
  const st = S3.flags[MODULE_ID].sketch;
  assert.ok(st, "the sketch record");
  assert.match(S3.firstLevel.background.src, /sketch\/barn\/barn-map/, "the level's map is the painting");
  assert.equal(st.previous, "maps/old.webp");
  assert.match(st.raw, /sketch\/barn\/barn-raw-/);
  assert.equal(S3.drawings.length, 0, "placeholders put away (remove)");
  assert.equal(st.removed.length, 2);
  assert.equal(S3.flags[MODULE_ID].sceneMode, "map");
  assert.equal(st.style, null, "no style");
  assert.deepEqual(st.view, { mode: "flat" });
  assert.equal(reports.length, 1, "the GM is told (done, drift)");
  assert.equal(reports[0].o.changed, false);
  assert.equal(typeof reports[0].r.driftWarn, "boolean");
});

await test("Now and Batch run one post-paint path: the same record from the same picture", async () => {
  const A = mkScene("NA", "Same"), B = mkScene("NB", "Same"); scenes.set(A.id, A); scenes.set(B.id, B);
  const est = Fl.estimateSketch(A, openaiCfg);
  bitmapSize = { width: est.width, height: est.height };
  disk.set("ai-image-gen/sketch/same/raw.png", new Blob([PNG], { type: "image/png" }));
  Fl.sketchTestHooks.generate = async () => ({ path: "ai-image-gen/sketch/same/raw.png", cost: 0.1 });
  const now = await Fl.paintFromSketch(A, { placeholders: "hide", ...openaiCfg });
  Fl.sketchTestHooks.generate = null;
  const r = await Fl.paintFromSketch(B, { mode: "batch", placeholders: "hide", ...openaiCfg });
  const item = R.getBatch(r.batch.id).items[0];
  const bat = await Fl.applySketchBatchItem({ path: "ai-image-gen/sketch/same/raw.png", payload: item.meta.payload, secret: null });
  const strip = (s) => ({ ...s, at: 0, painted: "", hidden: s.hidden.map((h) => h.documentName) });
  assert.deepEqual(strip(B.flags[MODULE_ID].sketch), strip(A.flags[MODULE_ID].sketch));
  assert.equal(now.cost, 0.1);
  assert.deepEqual(Object.keys(bat).sort(), Object.keys(now).filter((k) => k !== "cost").sort());
  const f = src("scripts/sketch/sketch-flow.mjs");
  const call = (name) => f.slice(f.indexOf(`export async function ${name}`), f.indexOf("\n}\n", f.indexOf(`export async function ${name}`)));
  assert.match(call("paintFromSketch"), /finishPaint\(scene, p, res\.path, o\)/);
  assert.match(call("applySketchBatchItem"), /finishPaint\(scene, \{ target, layout, view: layout\.view, style, frame, dir: sketchDir\(scene\) \}, path, p\)/);
  assert.equal((f.match(/await Uf\.setSource\(target, path\)/g) ?? []).length, 1, "the map is set in one place");
  assert.equal((f.match(/await storePlaceholders\(scene, layout, mode/g) ?? []).length, 1, "the placeholders are put away in one place");
  await R.removeBatch(r.batch.id);
});

// ---------- stale targets ----------
await test("stale: the scene deleted = a permanent error with the module's words; the result file stays", async () => {
  const S4 = mkScene("S4", "Gone"); scenes.set(S4.id, S4);
  const r = await Fl.paintFromSketch(S4, { mode: "batch", ...openaiCfg });
  scenes.delete("S4");
  complete(R.getBatch(r.batch.id));
  freshPage();
  await checkOpenAI(KEY, R.getBatch(r.batch.id));
  const rec = R.getBatch(r.batch.id);
  assert.equal(rec.status, "done");
  assert.equal(rec.applied, 0);
  assert.equal(rec.failed.length, 1);
  assert.match(rec.failed[0].error, /^\[module:sceneGone\] AIIMG\.Sketch\.Err\.sceneGone|The scene of this painting/);
  assert.ok(!rec.failed[0].retry, "permanent: not retried");
  assert.ok([...disk.keys()].some((k) => /sketch\/gone\/gone-raw-/.test(k)), "the paid picture is kept");
});

await test("stale: the sketch edited (or the map changed) after sending = nothing applied, the result waits for a pick (parked); the pick applies it and warns", async () => {
  const S5 = mkScene("S5", "Edited"); scenes.set(S5.id, S5);
  const r = await Fl.paintFromSketch(S5, { mode: "batch", ...openaiCfg });
  S5.walls.push({ _id: "w9", id: "w9", c: [200, 400, 800, 400] });   // a wall added meanwhile
  complete(R.getBatch(r.batch.id));
  freshPage();
  await checkOpenAI(KEY, R.getBatch(r.batch.id));
  let rec = R.getBatch(r.batch.id);
  assert.equal(rec.status, "awaiting-pick");
  assert.equal(rec.parked, "changed");
  assert.equal(rec.candidates.length, 1);
  assert.equal(S5.firstLevel.background.src, "maps/old.webp", "nothing applied");
  assert.equal(S5.drawings.length, 2);
  // the GM picks it in the batches window (pick-app: claimed, then applyPickedExternal, then the record is closed)
  reports.length = 0;
  const path = await applyPickedExternal(rec, rec.candidates[0]);
  assert.match(S5.firstLevel.background.src, /sketch\/edited\/edited-map/);
  assert.equal(path, rec.candidates[0].path, "a parked result is already in the sketch folder");
  assert.equal(reports[0].o.changed, true, "told the sketch changed since");
  // a map changed by hand meanwhile parks too
  const S6 = mkScene("S6", "Repainted"); scenes.set(S6.id, S6);
  const r6 = await Fl.paintFromSketch(S6, { mode: "batch", ...openaiCfg });
  S6.firstLevel.background.src = "maps/by-hand.webp";
  assert.deepEqual(await Fl.applySketchBatchItem({ path: "x.png", payload: R.getBatch(r6.batch.id).items[0].meta.payload }), { park: "changed" });
  assert.equal(S6.firstLevel.background.src, "maps/by-hand.webp");
});

await test("pick: two versions wait in the candidates folder (no handler yet); the chosen one is copied out and applied; the window claims and closes the record", async () => {
  complete(openaiRec);
  freshPage();
  let handled = 0;
  Ext.registerBatchApply(SKETCH_APPLY_ID, (a) => { handled++; return Fl.applySketchBatchItem(a); });
  const est = Fl.estimateSketch(S1, openaiCfg);
  bitmapSize = { width: est.width, height: est.height };
  await checkOpenAI(KEY, R.getBatch(openaiRec.id));
  const rec = R.getBatch(openaiRec.id);
  assert.equal(rec.status, "awaiting-pick");
  assert.equal(rec.candidates.length, 2);
  assert.ok(rec.candidates.every((c) => c.path.startsWith(`ai-image-gen/_candidates/${rec.id}/`)));
  assert.equal(handled, 0, "nothing applied before the pick");
  const path = await applyPickedExternal(rec, rec.candidates[1]);
  assert.equal(handled, 1);
  assert.match(path, /^ai-image-gen\/sketch\/inn\//, "copied out of the candidates folder (H-04)");
  assert.match(S1.firstLevel.background.src, /sketch\/inn\/inn-map/);
  assert.equal(S1.flags[MODULE_ID].sketch.raw, path);
  assert.ok(S1.drawings.every((d) => d.hidden), "placeholders hidden (the mode sent)");
  const pa = src("scripts/pick-app.mjs");
  assert.match(pa, /if \(disk && !\(await this\.#stillAwaiting\(\)\)\) return;/, "claimed first (two GMs cannot both apply)");
  assert.match(pa, /if \(disk\) await this\.#finishBatch\(\{ status: "done", picked: path, parked: undefined \}\);/);
  assert.match(pa, /if \(first\?\.meta\?\.apply\) \{[\s\S]*commit: \(c\) => applyPickedExternal\(getBatch\(batchId\) \?\? rec, c[,)]/);
});

await test("other modules' batches are unchanged: no pick = the handler at once; a handler's {park} parks; finishPatch waits for a pick", async () => {
  let got = null;
  Ext.registerBatchApply("other.mod", (a) => { got = a; });
  const item = { id: "i1", meta: { apply: "other.mod", payload: { a: 1 }, saveTo: { dir: "x/y", name: "z1" } } };
  const r1 = await applyBatchItem(item, new Blob([PNG], { type: "image/png" }), { id: "bX", provider: "openai", model: "m" }, null, { cost: 0.01 });
  assert.deepEqual([r1.ok, r1.candidate, got.payload.a, got.picked], [true, undefined, 1, undefined]);
  Ext.registerBatchApply("other.mod", () => ({ park: "changed" }));
  const r2 = await applyBatchItem({ ...item, id: "i2", meta: { ...item.meta, saveTo: { dir: "x/y", name: "z2" } } }, new Blob([PNG], { type: "image/png" }), { id: "bX" }, null, {});
  assert.deepEqual([r2.ok, r2.candidate, r2.parked], [true, true, true]);
  assert.equal(finishPatch({ id: "bX" }, { applied: 0, failed: [], cost: 0, candidates: [{ id: "i2", path: r2.path, parked: true }] }).status, "awaiting-pick");
});

await test("window price (fix 2026-12-10): every input that changes the prompt reprices: style, the GM's words, the view; model, mode and count too", async () => {
  // the real run: the window opened with no style ($0.051), the GM picked Comic and painted: still $0.051 (the price was built
  // once from the style the scene had at open). A fake dialog drives the real window code (sketch-app.mjs) through its inputs.
  const S = mkScene("SW", "Window"); scenes.set(S.id, S);
  const m = modules.get(MODULE_ID);
  const realEst = m.api.estimateGeneration;
  const calls = [];
  m.api = { ...m.api, estimateGeneration: (o) => { const e = realEst(o); calls.push({ o, e }); return e; } };
  const node = (props = {}) => {
    const ls = {};
    return { ...props, listeners: ls, style: {}, addEventListener(t, fn) { (ls[t] ??= []).push(fn); }, fire(t) { for (const fn of ls[t] ?? []) fn({}); } };
  };
  const radios = ["fast", "batch"].map((v) => node({ value: v, checked: v === "fast", disabled: false }));
  const f = {
    description: node({ value: "" }), style: node({ value: "" }), mode: node({ value: "flat" }), strength: node({ value: "50" }), cx: node({ value: "50" }), cy: node({ value: "50" }),
    grid: node({ checked: true }), lights: node({ checked: true }), objectWalls: node({ checked: true }), placeholders: node({ value: "remove" }), count: node({ value: "1" }),
    model: node({ value: "openai|gpt-image-2.5-sunburst" }), run: { get value() { return radios.find((r) => r.checked)?.value; } }
  };
  const sel = {
    form: { elements: f }, ".aiimg-sketch-preview img": node(), ".aiimg-sketch-busy": node(), 'button[data-action="paint"]': node(),
    '[data-run-price="fast"]': node(), '[data-run-price="batch"]': node(), ".aiimg-sketch-runhint": node(), ".aiimg-sketch-price": node(), ".aiimg-sketch-block": node()
  };
  const el = { matches: () => false, querySelector: (s) => sel[s] ?? null, querySelectorAll: (s) => (s === 'input[name="run"]' ? radios : []) };
  const descLen = () => calls.at(-1).o.description.length;
  const cost = () => calls.at(-1).e.cost;
  const seen = {};
  const { DialogV2 } = foundry.applications.api;
  const wait0 = DialogV2.wait;
  DialogV2.wait = async ({ render }) => {
    render(null, { element: el });
    seen.flat = [descLen(), cost()];
    // the art style: Comic adds its text to the prompt
    f.style.value = "comic"; f.style.fire("change");
    seen.comic = [descLen(), cost()];
    // the GM's words, as typed
    f.description.value = "rainy alleys at night, neon signs over the doors"; f.description.fire("input");
    seen.words = [descLen(), cost()];
    // the view: perspective adds its words
    f.mode.value = "perspective"; f.mode.fire("change");
    seen.persp = [descLen(), cost()];
    // the run mode: Batch is priced at the batch rate, the same description
    radios[0].checked = false; radios[1].checked = true; radios[1].fire("change");
    seen.batchText = sel['[data-run-price="batch"]'].textContent;
    seen.priceLine = sel[".aiimg-sketch-price"].innerHTML;
    return null;
  };
  try {
    const { openSketch } = await import("../scripts/sketch/sketch-app.mjs");
    assert.equal(await openSketch({ scene: S }), null);
  } finally { DialogV2.wait = wait0; m.api = { ...m.api, estimateGeneration: realEst }; }
  assert.ok(seen.comic[0] > seen.flat[0] && seen.comic[1] > seen.flat[1], `Comic reprices: ${seen.flat} -> ${seen.comic}`);
  assert.ok(seen.words[0] > seen.comic[0] && seen.words[1] > seen.comic[1], `the GM's words reprice: ${seen.comic} -> ${seen.words}`);
  assert.ok(seen.persp[0] > seen.words[0] && seen.persp[1] > seen.words[1], `perspective reprices: ${seen.words} -> ${seen.persp}`);
  // the window prices exactly what the paint would send (preparePaint builds the description the same way)
  const L = await Fl.layoutOf(S);
  const want = Fl.paintDescription({ ...L, view: { ...L.view, mode: "perspective", strength: 0.5, cx: 0.5, cy: 0.5 } }, "rainy alleys at night, neon signs over the doors", Fl.styleFor(S, "comic"));
  assert.equal(calls.at(-1).o.description, want, "the description priced = the one the paint sends");
  assert.equal(calls.at(-1).o.mode, "batch");
  assert.ok(seen.batchText && seen.batchText.startsWith("$"), `batch price shown: ${seen.batchText}`);
  assert.equal(S.flags[MODULE_ID]?.[(await import("../scripts/sketch/sketch-styles.mjs")).STYLE_FLAG], "comic", "the style is still saved on the scene");
  const app = src("scripts/sketch/sketch-app.mjs");
  assert.match(app, /f\.description\?\.addEventListener\("input", refreshRun\);/);
  assert.match(app, /const viewChanged = \(\) => \{ saveView\(\); redraw\(\); refreshRun\(\); \};/);
});

await test("window preview (fix 2026-12-08: the caption kept 2416x1744 after Nano Banana 3 was picked): the size line and price follow the chosen model", async () => {
  const S = mkScene("SV", "Preview"); scenes.set(S.id, S);
  const node = (props = {}) => {
    const ls = {};
    return { ...props, listeners: ls, style: {}, addEventListener(t, fn) { (ls[t] ??= []).push(fn); }, fire(t) { for (const fn of ls[t] ?? []) fn({}); } };
  };
  const radios = ["fast", "batch"].map((v) => node({ value: v, checked: v === "fast", disabled: false }));
  const f = {
    description: node({ value: "" }), style: node({ value: "" }), mode: node({ value: "flat" }), strength: node({ value: "50" }), cx: node({ value: "50" }), cy: node({ value: "50" }),
    grid: node({ checked: true }), lights: node({ checked: true }), objectWalls: node({ checked: true }), placeholders: node({ value: "remove" }), count: node({ value: "1" }),
    model: node({ value: "openai|gpt-image-2.5-sunburst" }), run: { get value() { return radios.find((r) => r.checked)?.value; } }
  };
  const sel = {
    form: { elements: f }, ".aiimg-sketch-preview img": node(), ".aiimg-sketch-busy": node(), ".aiimg-sketch-size": node({ innerHTML: "" }), 'button[data-action="paint"]': node(),
    '[data-run-price="fast"]': node(), '[data-run-price="batch"]': node(), ".aiimg-sketch-runhint": node(), ".aiimg-sketch-price": node(), ".aiimg-sketch-block": node()
  };
  const el = { matches: () => false, querySelector: (s) => sel[s] ?? null, querySelectorAll: (s) => (s === 'input[name="run"]' ? radios : []) };
  const seen = {};
  const { DialogV2 } = foundry.applications.api;
  const wait0 = DialogV2.wait;
  const settle = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0)); };
  DialogV2.wait = async ({ render, content }) => {
    seen.content = content;
    render(null, { element: el });
    f.model.value = "gemini|gemini-nano-banana-3"; f.model.fire("change");
    await settle();
    seen.nb3 = [sel[".aiimg-sketch-size"].innerHTML, sel[".aiimg-sketch-price"].innerHTML];
    f.model.value = "openai|gpt-image-2.5-sunburst"; f.model.fire("change");
    await settle();
    seen.gpt = [sel[".aiimg-sketch-size"].innerHTML, sel[".aiimg-sketch-price"].innerHTML];
    return null;
  };
  try {
    const { openSketch } = await import("../scripts/sketch/sketch-app.mjs");
    assert.equal(await openSketch({ scene: S }), null);
  } finally { DialogV2.wait = wait0; }
  const g = Fl.estimateSketch(S, openaiCfg), n = Fl.estimateSketch(S, { provider: "gemini", model: "gemini-nano-banana-3" });
  assert.match(seen.content, /<span class="aiimg-sketch-size">\d+×\d+ px · \d+ px \//, "the size line is its own element");
  // (fix 2026-12-09, real NB3 4K paint) the caption is labelled as the saved map, not "Sent picture" (that stays the image's alt)
  assert.match(seen.content, /<figcaption class="hint">AIIMG\.Sketch\.SavedMap · <span class="aiimg-sketch-size">/);
  assert.match(seen.content, /<img alt="AIIMG\.Sketch\.Preview"/);
  // (fix 2026-12-09) the caption is the MAP as saved: the 1000 x 800 scene cut out of the returned picture (one scale), its
  // px per square; the returned picture's size is the price line's
  const mapOf = (e) => { const q = Math.min(e.width / 1000, e.height / 800); return `${Math.round(1000 * q)}×${Math.round(800 * q)} px · ${Math.round(q * 100)} px / `; };
  assert.ok(seen.nb3[0].startsWith(mapOf(n)), `NB3: ${seen.nb3[0]} (want ${mapOf(n)})`);
  assert.match(seen.nb3[1], new RegExp(`"w":${n.width},"h":${n.height}`), "the price line: the returned picture");
  assert.ok(seen.gpt[0].startsWith(mapOf(g)), `back to GPT: ${seen.gpt[0]}`);
  assert.notEqual(seen.nb3[0], seen.gpt[0]);
});

// fix 2026-12-09, real NB3 4K / 8K paints (4672x3504, 9344x7008): the type's maxEdge 4096 was not on the saved-file list and
// became 3072, so both maps were saved at 3072 (85 px / square) while the window promised 130 / 260 and the record said 130 / 228
await test("saved map size (fix 2026-12-09): the paid 4K / 8K resolution is kept up to the map cap (8192) or the GM's limit; pxPerSquare and the caption are the saved map's", async () => {
  const { getConfig, setConfig, normalizeOutput } = await import("../scripts/config-store.mjs");
  const O = await import("../scripts/optimize.mjs");
  const Fr = await import("../scripts/sketch/sketch-frame.mjs");
  // the list has the edges the types ask for; nothing a registered type asks for is rounded down any more
  for (const e of [4096, 6144, 8192]) { assert.ok(O.MAX_EDGES.includes(e), `${e} on the list`); assert.equal(normalizeOutput({ outMaxEdge: e }).outMaxEdge, e); }
  assert.equal(Rn.SKETCH_TYPE_DEFAULTS.output.maxEdge, Fr.PAINT_MAX_EDGE);
  assert.equal(getConfig(Rn.SKETCH_TYPE_KEY).outMaxEdge, 8192, "the unsaved sketch type keeps its default (was 3072)");
  for (const f of ["scripts/module.mjs", "scripts/variant/variant-entry.mjs"]) {
    for (const m of src(f).matchAll(/output: \{ maxEdge: (\d+)/g)) assert.equal(normalizeOutput({ outMaxEdge: Number(m[1]) }).outMaxEdge, Number(m[1]), `${f} ${m[1]}`);
  }
  // the real paints on a 1000 x 800 scene (5:4 inside NB3's 4:3 picture)
  const S = mkScene("SK8", "Big"); scenes.set(S.id, S);
  const raw = "ai-image-gen/sketch/big/big-raw-test.jpg";
  disk.set(raw, new Blob([PNG], { type: "image/png" }));
  const drawn = [], encoded = [];
  const OC = globalThis.OffscreenCanvas;
  // (2026-12-09) every encode of a map-size canvas, as asked: the finished map must be encoded once, straight to the saved format
  globalThis.OffscreenCanvas = class extends OC {
    constructor(w, h) { super(w, h); drawn.push([w, h]); }
    async convertToBlob({ type = "image/png" } = {}) { if (this.width >= 1000 || this.height >= 1000) encoded.push([this.width, this.height, type]); return new Blob([PNG], { type }); }
  };
  const paint = async (w, h) => {
    bitmapSize = { width: w, height: h };
    drawn.length = 0; encoded.length = 0;
    const r = await Fl.applySketchBatchItem({ path: raw, payload: { sceneId: S.id, levelId: "L1", outW: w, outH: h }, picked: true });
    const enc = [...encoded];   // the paint and its save only (the schematic below is the window's own picture)
    const map = (await Fl.renderSchematic(S, { width: w, height: h })).map;
    return { st: r.state, map, big: drawn.find(([a, b]) => a >= 1000 || b >= 1000), enc };
  };
  try {
    // 4K: the whole crop (4380 x 3504, 438 px / square), not 3072
    let p = await paint(4672, 3504);
    assert.deepEqual(p.big, [4380, 3504], "the map drawn at the crop's own size");
    assert.deepEqual(p.enc, [[4380, 3504, "image/webp"]], "the finished map: one WebP encode, no intermediate PNG");
    assert.equal(p.st.pxPerSquare, 438);
    assert.deepEqual([p.map.width, p.map.height, p.map.pxPerSquare], [4380, 3504, 438], "the window's caption = the saved map");
    // 8K: the crop is 8760 x 7008, the map cap 8192 x 6554 (819 px / square, recorded from the map as saved)
    p = await paint(9344, 7008);
    assert.deepEqual(p.big, [8192, 6554]);
    assert.deepEqual(p.enc, [[8192, 6554, "image/webp"]], "8K: one WebP encode, no intermediate PNG");
    assert.equal(p.st.pxPerSquare, 819);
    assert.deepEqual([p.map.width, p.map.height, p.map.pxPerSquare], [8192, 6554, 819]);
    // a GM's lower limit (Output tab): drawn at that size straight away, the record and the caption follow it
    await setConfig(Rn.SKETCH_TYPE_KEY, { ...getConfig(Rn.SKETCH_TYPE_KEY), outMaxEdge: 3072 });
    assert.equal(getConfig(Rn.SKETCH_TYPE_KEY).outMaxEdge, 3072);
    p = await paint(9344, 7008);
    assert.deepEqual(p.big, [3072, 2458]);
    assert.equal(p.st.pxPerSquare, 307);
    assert.equal(p.map.pxPerSquare, 307);
  } finally {
    globalThis.OffscreenCanvas = OC;
    await setConfig(Rn.SKETCH_TYPE_KEY, { ...getConfig(Rn.SKETCH_TYPE_KEY), outMaxEdge: 8192 });
  }
  // the saver's measured width wins when it reports one (an optimizer that shrank it after all)
  const flow = src("scripts/sketch/sketch-flow.mjs");
  assert.match(flow, /const savedW = Number\(stats\?\.width\) > 0 \? Number\(stats\.width\) : fin\.width;/);
  assert.match(flow, /pxPerSquare: Math\.round\(savedW \/ layout\.rect\.w \* layout\.grid\.size\)/);
});

await test("wiring: the handler and its batches-window entry (scene name, kind, Open) are registered at every start; api.sketch.paint takes the mode", () => {
  const e = src("scripts/sketch/sketch-entry.mjs");
  assert.match(e, /registerBatchApply\(SKETCH_APPLY_ID, \(a\) => flow\(\)\.then\(\(m\) => m\.applySketchBatchItem\(a\)\)/);
  assert.match(e, /describe: \(item\) => \(\{ name: game\.scenes\?\.get\?\.\(item\?\.meta\?\.payload\?\.sceneId\)\?\.name/);
  assert.match(e, /open: \(\{ item \}\) =>/);
  assert.match(e, /paint: \(scene, o\) => flow\(\)\.then\(\(m\) => m\.paintFromSketch\(sceneOf\(scene\), o\)\)/);
  assert.match(src("scripts/sketch/sketch-flow.mjs"), /if \(runMode\(o\.mode\) === "batch"\) return submitSketchBatch\(scene, o\);/);
  assert.match(src("scripts/api.mjs"), /return submitBatch\(\{ provider: cfg0\.provider, model: cfg0\.model, items: out, pick: !!pick && out\.length > 1 \}\);/);
});

// ---------- thinking level (2026-12-08, owner "dodaj": a per-run choice in the sketch window, like the type settings') ----------
await test("thinking options (model-choice.mjs, shared with the type settings window): the model's own catalog levels, current or default selected", () => {
  const lab = (k) => k.split(".").pop();
  assert.deepEqual(MC.thinkingOptions("gemini", "gemini-nano-banana-3", "high", lab).map((o) => [o.id, o.selected, o.label]),
    [["minimal", false, "minimal"], ["medium", false, "medium (default)"], ["high", true, "high"]]);
  // NB2 has no "medium": a level the model lacks = its default selected
  assert.deepEqual(MC.thinkingOptions("gemini", "gemini-3.1-flash-image", "medium", lab).map((o) => [o.id, o.selected]), [["minimal", true], ["high", false]]);
  // no levels (OpenAI; Nano Banana Pro always thinks): no choice
  assert.deepEqual(MC.thinkingOptions("openai", "gpt-image-2.5-sunburst", "high", lab), []);
  assert.deepEqual(MC.thinkingOptions("gemini", "gemini-3-pro-image", "high", lab), []);
  // the settings window's form: every level, the missing ones disabled
  assert.deepEqual(MC.thinkingOptions("gemini", "gemini-3.1-flash-image", "", lab, { all: true }).map((o) => [o.id, o.disabled, o.selected]),
    [["minimal", false, true], ["medium", true, false], ["high", false, false]]);
  assert.match(src("scripts/config-app.mjs"), /thinkingLevels: thinkingOptions\(cfg\.provider, cfg\.model, cfg\.thinkingLevel, L, \{ all: true \}\)/);
});

await test("thinking: the estimate takes the run's level (a level the model lacks = its default; none = the type's); Batch lines and the record follow it", async () => {
  const S = mkScene("TH", "Think"); scenes.set(S.id, S);
  const nb3 = { provider: "gemini", model: "gemini-nano-banana-3" };
  const lo = Fl.estimateSketch(S, { ...nb3, description: "x", thinkingLevel: "minimal" });
  const mid = Fl.estimateSketch(S, { ...nb3, description: "x" });
  const hi = Fl.estimateSketch(S, { ...nb3, description: "x", thinkingLevel: "high" });
  assert.deepEqual([lo.thinkingLevel, mid.thinkingLevel, hi.thinkingLevel], ["minimal", "medium", "high"]);
  assert.ok(lo.perImage < mid.perImage && mid.perImage < hi.perImage, `${lo.perImage} < ${mid.perImage} < ${hi.perImage}`);
  assert.equal(Fl.estimateSketch(S, { provider: "gemini", model: "gemini-3.1-flash-image", thinkingLevel: "medium" }).thinkingLevel, "minimal");
  assert.equal(Fl.estimateSketch(S, { ...openaiCfg, thinkingLevel: "high" }).thinkingLevel, undefined);
  // Batch: the line asks for the level (the model's default is not sent: batch/gemini.mjs thinkingCfg), the submit log row and the
  // record's price follow it
  const logs = [];
  const call0 = Hooks.callAll;
  Hooks.callAll = (h, e) => { if (h === "aiImageGen.logUpdate") logs.push(e); };
  try {
    const recs = {};
    for (const lvl of ["high", "minimal"]) {
      const before = sent.gemini.length;
      const r = await Fl.paintFromSketch(S, { mode: "batch", count: 1, description: "think", ...nb3, thinkingLevel: lvl });
      const line = sent.gemini[before][0];
      assert.deepEqual(line.request.generation_config.thinking_config, { thinking_level: lvl }, JSON.stringify(line.request.generation_config));
      recs[lvl] = R.getBatch(r.batch.id);
      assert.equal(logs.at(-1).thinkingLevel, lvl, "the call log row");
      await R.removeBatch(recs[lvl].id);
    }
    assert.ok(recs.minimal.estimatedCost < recs.high.estimatedCost, `record price: ${recs.minimal.estimatedCost} < ${recs.high.estimatedCost}`);
  } finally { Hooks.callAll = call0; }
});

await test("thinking in the window: shown only for a model with levels, starts on the type's saved level, reprices, follows the model, goes to the paint", async () => {
  const S = mkScene("TW", "Think window"); scenes.set(S.id, S);
  const CS = await import("../scripts/config-store.mjs");
  const cfg0 = CS.getConfig(Rn.SKETCH_TYPE_KEY);
  await CS.setConfig(Rn.SKETCH_TYPE_KEY, { ...cfg0, provider: "gemini", model: "gemini-nano-banana-3", thinkingLevel: "high" });
  const m = modules.get(MODULE_ID);
  const realEst = m.api.estimateGeneration;
  const calls = [];
  m.api = { ...m.api, estimateGeneration: (o) => { const e = realEst(o); calls.push({ o, e }); return e; } };
  const node = (props = {}) => {
    const ls = {};
    return { ...props, listeners: ls, style: {}, addEventListener(t, fn) { (ls[t] ??= []).push(fn); }, fire(t) { for (const fn of ls[t] ?? []) fn({}); } };
  };
  const radios = ["fast", "batch"].map((v) => node({ value: v, checked: v === "fast", disabled: false }));
  const f = {
    description: node({ value: "" }), style: node({ value: "" }), mode: node({ value: "flat" }), strength: node({ value: "50" }), cx: node({ value: "50" }), cy: node({ value: "50" }),
    grid: node({ checked: true }), lights: node({ checked: true }), objectWalls: node({ checked: true }), placeholders: node({ value: "remove" }), count: node({ value: "1" }),
    model: node({ value: "gemini|gemini-nano-banana-3" }), thinking: node({ value: "high", innerHTML: "" }), run: { get value() { return radios.find((r) => r.checked)?.value; } }
  };
  const row = node({ hidden: false });
  const sel = {
    form: { elements: f }, ".aiimg-sketch-preview img": node(), ".aiimg-sketch-busy": node(), ".aiimg-sketch-size": node(), ".aiimg-sketch-think": row, 'button[data-action="paint"]': node(),
    '[data-run-price="fast"]': node(), '[data-run-price="batch"]': node(), ".aiimg-sketch-runhint": node(), ".aiimg-sketch-price": node(), ".aiimg-sketch-block": node()
  };
  const el = { matches: () => false, querySelector: (s) => sel[s] ?? null, querySelectorAll: (s) => (s === 'input[name="run"]' ? radios : []) };
  // the window's price calls (they carry the prompt); the preview's redraw only asks for the size
  const last = () => calls.filter((c) => typeof c.o.description === "string").at(-1);
  const seen = {};
  const { DialogV2 } = foundry.applications.api;
  const wait0 = DialogV2.wait;
  const settle = async () => { for (let i = 0; i < 50; i++) await new Promise((r) => setTimeout(r, 0)); };
  let gen = null;
  Fl.sketchTestHooks.generate = async (o) => { gen = o; throw Object.assign(new Error("cancelled"), { cancelled: true }); };
  DialogV2.wait = async ({ render, content, buttons }) => {
    seen.content = content;
    render(null, { element: el });
    seen.start = [last().o.thinkingLevel, last().e.cost];
    f.thinking.value = "minimal"; f.thinking.fire("change");
    seen.minimal = [last().o.thinkingLevel, last().e.cost, sel['[data-run-price="fast"]'].textContent];
    // OpenAI: no levels, the row hidden, nothing sent
    f.model.value = "openai|gpt-image-2.5-sunburst"; f.model.fire("change"); await settle();
    seen.openai = [row.hidden, f.thinking.value, f.thinking.innerHTML, "thinkingLevel" in last().o];
    // Nano Banana 2 (minimal / high): back on the type's saved level
    f.model.value = "gemini|gemini-3.1-flash-image"; f.model.fire("change"); await settle();
    seen.nb2 = [row.hidden, f.thinking.value, last().o.thinkingLevel, (f.thinking.innerHTML.match(/<option/g) ?? []).length];
    // NB3 keeps the GM's "high"; "medium" picked, then NB2 (no medium): its default
    f.model.value = "gemini|gemini-nano-banana-3"; f.model.fire("change"); await settle();
    seen.nb3 = f.thinking.value;
    f.thinking.value = "medium"; f.thinking.fire("change");
    f.model.value = "gemini|gemini-3.1-flash-image"; f.model.fire("change"); await settle();
    seen.nb2b = f.thinking.value;
    // NB3 high, the paint button: the level goes to the paid call
    f.model.value = "gemini|gemini-nano-banana-3"; f.model.fire("change"); await settle();
    f.thinking.value = "high"; f.thinking.fire("change");
    return buttons[0].callback(null, { form: { elements: f } });
  };
  try {
    const { openSketch } = await import("../scripts/sketch/sketch-app.mjs");
    assert.equal(await openSketch({ scene: S }), null);
  } finally {
    DialogV2.wait = wait0; m.api = { ...m.api, estimateGeneration: realEst }; Fl.sketchTestHooks.generate = null;
    await CS.setConfig(Rn.SKETCH_TYPE_KEY, cfg0);
  }
  // the row: the type settings window's words, the type's saved level selected
  assert.match(seen.content, /<div class="form-group aiimg-sketch-think"><label>AIIMG\.Config\.Thinking<\/label><div class="form-fields"><select name="thinking"><option value="minimal">AIIMG\.Thinking\.minimal<\/option><option value="medium">AIIMG\.Thinking\.medium \(AIIMG\.Thinking\.default\)<\/option><option value="high" selected>AIIMG\.Thinking\.high<\/option><\/select>/);
  assert.equal(seen.start[0], "high");
  assert.equal(seen.minimal[0], "minimal");
  assert.ok(seen.minimal[1] < seen.start[1], `minimal reprices down: ${seen.start[1]} -> ${seen.minimal[1]}`);
  assert.ok(seen.minimal[2].startsWith("$"));
  assert.deepEqual(seen.openai, [true, "", "", false]);
  assert.deepEqual(seen.nb2, [false, "high", "high", 2]);
  assert.equal(seen.nb3, "high");
  assert.equal(seen.nb2b, "minimal");
  assert.equal(gen?.thinkingLevel, "high", "Now: the generate call gets the window's level");
  assert.equal(gen?.model, "gemini-nano-banana-3");
});

await test("batch saved size (fix 2026-12-09): the record keeps the type's limit at sending; the result is drawn and saved with it, not the limit at arrival", async () => {
  const { getConfig, setConfig } = await import("../scripts/config-store.mjs");
  const S = mkScene("SKL", "Limit"); scenes.set(S.id, S);
  const r = await Fl.paintFromSketch(S, { mode: "batch", count: 1, description: "x", ...openaiCfg });
  const payload = R.getBatch(r.batch.id).items[0].meta.payload;
  assert.equal(payload.outMaxEdge, getConfig(Rn.SKETCH_TYPE_KEY).outMaxEdge, "the limit the window's caption used");
  const raw = "ai-image-gen/sketch/limit/limit-raw-test.jpg";
  disk.set(raw, new Blob([PNG], { type: "image/png" }));
  const paint = async (o) => { bitmapSize = { width: 9344, height: 7008 }; return (await Fl.applySketchBatchItem({ path: raw, payload: { sceneId: S.id, levelId: "L1", outW: 9344, outH: 7008, ...o }, picked: true })).state; };
  try {
    // sent at 3072, the GM raised the limit to 8192 before it arrived: still 3072 (307 px / square), as the caption said
    assert.equal((await paint({ outMaxEdge: 3072 })).pxPerSquare, 307);
    // sent at 8192, lowered to 3072 since: 8192 (819 px / square)
    await setConfig(Rn.SKETCH_TYPE_KEY, { ...getConfig(Rn.SKETCH_TYPE_KEY), outMaxEdge: 3072 });
    assert.equal((await paint({ outMaxEdge: 8192 })).pxPerSquare, 819);
    // an older record without it: the type's limit now (as before)
    assert.equal((await paint({})).pxPerSquare, 307);
  } finally {
    await setConfig(Rn.SKETCH_TYPE_KEY, { ...getConfig(Rn.SKETCH_TYPE_KEY), outMaxEdge: 8192 });
    bitmapSize = { width: 1024, height: 1024 };
  }
});

// ---------- 2026-12-09 world setting "Keep the raw model file" (default on = as before) ----------
await test("\"Keep the raw model file\" off, Now: the raw is asked as `output.raw`, held in memory (blob: URL), painted from, released, never recorded", async () => {
  const { resolveObjectURL } = await import("node:buffer");
  const S = mkScene("RAWN", "Rawnow"); scenes.set(S.id, S);
  const est = Fl.estimateSketch(S, openaiCfg);
  bitmapSize = { width: est.width, height: est.height };
  const f0 = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith("blob:")) { const b = resolveObjectURL(String(url)); return b ? new Response(b) : new Response("", { status: 404 }); }
    return f0(url, init);
  };
  store.set(`${MODULE_ID}.keepRawFiles`, false);
  let asked = null, url = "";
  const { saveRawImageEx } = await import("../scripts/save-image.mjs");
  Fl.sketchTestHooks.generate = async (o) => {
    asked = o;
    // what generateImage's commit does with `output.raw` (api.mjs): saveRawImageEx -> memory with the setting off
    const r = await saveRawImageEx(new Blob([PNG], { type: "image/png" }), { dir: o.saveTo.dir, name: o.saveTo.name, passthrough: true });
    url = r.path;
    return { path: r.path, cost: 0.1 };
  };
  const files0 = disk.size;
  try {
    const res = await Fl.paintFromSketch(S, { ...openaiCfg });
    assert.equal(asked.output.raw, true);
    assert.equal(asked.output.passthrough, true);
    assert.match(url, /^blob:/);
    assert.equal(res.raw, "");
    assert.equal(S.flags[MODULE_ID].sketch.raw, "", "no blob: URL in the scene's record");
    assert.match(S.firstLevel.background.src, /rawnow-map/);
    assert.equal(resolveObjectURL(url), undefined, "the memory raw is released");
    assert.ok(![...disk.keys()].some((k) => /rawnow-raw/.test(k)), "no raw file uploaded");
    assert.equal(disk.size, files0 + 1, "only the map");
  } finally {
    Fl.sketchTestHooks.generate = null; globalThis.fetch = f0; store.delete(`${MODULE_ID}.keepRawFiles`);
    bitmapSize = { width: 1024, height: 1024 };
  }
  // api.mjs generateImage: `output.raw` goes through saveRawImageEx (the chosen version only, in the picker)
  const a = src("scripts/api.mjs");
  assert.match(a, /const raw = !!output\?\.raw && !\(pick && rawTaken\);/);
  assert.match(a, /await \(raw \? saveRawImageEx : saveImageBlobEx\)\(cand\.blob, \{/);
});

await test("\"Keep the raw model file\": on keeps the batch raw (recorded); off empties it after the map is saved, and an emptied raw is refused (permanent)", async () => {
  const BIG = new Blob([PNG, new Uint8Array(4096)], { type: "image/png" });
  const head0 = globalThis.fetch;
  // the fake server answers HEAD with the file's size (save-image.mjs fileBytes)
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    if ((init.method ?? "GET").toUpperCase() === "HEAD" && u.startsWith("/")) {
      const b = disk.get(decodeURIComponent(u.slice(1)).split("?")[0]);
      return b ? new Response(null, { headers: { "content-length": String(b.size) } }) : new Response(null, { status: 404 });
    }
    return head0(url, init);
  };
  const paint = async (id) => {
    const S = mkScene(id, id); scenes.set(S.id, S);
    const est = Fl.estimateSketch(S, openaiCfg);
    bitmapSize = { width: est.width, height: est.height };
    const r = await Fl.paintFromSketch(S, { mode: "batch", count: 1, ...openaiCfg });
    const item = R.getBatch(r.batch.id).items[0];
    const raw = `${item.meta.saveTo.dir}/${item.meta.saveTo.name}.png`;
    disk.set(raw, BIG);
    const res = await Fl.applySketchBatchItem({ path: raw, payload: item.meta.payload, secret: null });
    await R.removeBatch(r.batch.id);
    return { S, raw, res, payload: item.meta.payload };
  };
  try {
    const on = await paint("RAWON");
    assert.equal(disk.get(on.raw).size, BIG.size, "on: the raw stays");
    assert.equal(on.S.flags[MODULE_ID].sketch.raw, on.raw);
    store.set(`${MODULE_ID}.keepRawFiles`, false);
    const off = await paint("RAWOFF");
    assert.ok(disk.get(off.raw).size <= 1024, `off: the raw is emptied (${disk.get(off.raw).size} B)`);
    assert.match(off.S.firstLevel.background.src, /rawoff-map/, "the map is painted and saved");
    assert.equal(off.S.flags[MODULE_ID].sketch.raw, "", "an emptied raw is not recorded");
    // handled again (a picked / re-ingested result): never painted from the 1x1 tombstone
    await assert.rejects(Fl.applySketchBatchItem({ path: off.raw, payload: off.payload, picked: true }), (e) => e.permanent === true && e.code === "rawEmptied");
    // a version still to pick (candidates folder) is never emptied
    const { dropUsedRaw } = await import("../scripts/save-image.mjs");
    const cand = "ai-image-gen/_candidates/b1/v1.png";
    disk.set(cand, BIG);
    assert.equal(await dropUsedRaw(cand), false);
    assert.equal(disk.get(cand).size, BIG.size);
  } finally {
    globalThis.fetch = head0; store.delete(`${MODULE_ID}.keepRawFiles`);
    bitmapSize = { width: 1024, height: 1024 };
  }
});

// 2026-12-09 live UI check (the depth run window's twin): a Cancel whose callback returns null is answered with its action
// "cancel" by DialogV2 (`callback() ?? button.action`, foundry dialog.mjs _onSubmit); the paint window must not paint then.
await test("paint window: Cancel and X paint nothing (DialogV2's `callback() ?? action` fallback simulated)", async () => {
  const { DialogV2 } = foundry.applications.api;
  const wait0 = DialogV2.wait;
  let press = "cancel", asked = 0;
  DialogV2.wait = async ({ buttons }) => {
    asked++;
    if (press === "x") return null;
    const b = buttons.find((x) => x.action === press);
    assert.ok(b, `a ${press} button`);
    return (await b.callback?.({}, { form: { elements: {} } }, null)) ?? b.action;
  };
  const n = sent.calls.length, k = notes.length;
  try {
    const { openSketch } = await import("../scripts/sketch/sketch-app.mjs");
    for (const p of ["cancel", "x"]) { press = p; assert.equal(await openSketch({ scene: S1 }), null, p); }
  } finally { DialogV2.wait = wait0; }
  assert.equal(asked, 2);
  assert.equal(sent.calls.length, n, "nothing sent");
  assert.deepEqual(notes.slice(k).filter(([, m]) => /Sketch\.(Working|Failed)/.test(m)), [], "no paint started");
});

console.log(`${passed} sketch batch tests passed`);
