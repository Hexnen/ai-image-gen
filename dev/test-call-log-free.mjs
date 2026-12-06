// 2026-12-06 (owner: "free runs go in the log too, so the log says honestly which engine and model made each result"):
// free local runs in the call log (scripts/call-log-free.mjs + call-log.mjs logFreeRun). The row's shape, the writer
// (same file, redaction, no prompts), that free rows never count as spend, never feed cost learning and are told apart
// by the log window's "Cost" filter; runDepth's browser engine writes one row per run (ok / error / cancelled), the paid
// engines none of their own; the cutout and Steppe wiring. Fake Foundry, fake FilePicker, fake fetch: NO network, NO key.
// Run from the module folder: node dev/test-call-log-free.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const files = new Map();
let rid = 0;
globalThis.ui = { notifications: { error() {}, warn() {}, info() {} } };
const hookCalls = [];
globalThis.Hooks = { callAll(name, x) { hookCalls.push([name, x]); }, on() {}, off() {} };
class DataField { constructor(o = {}) { Object.assign(this, o); } }
globalThis.foundry = {
  data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField } },
  utils: { randomID: () => `id${++rid}`, getRoute: (p) => `/${p}`, deepClone: structuredClone, escapeHTML: (s) => s },
  applications: {
    api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (B) => class extends B {}, DialogV2: { confirm: async () => true } },
    apps: { FilePicker: { implementation: {
      async createDirectory() { throw new Error("EEXIST"); },
      async browse(src, dir) { return { files: [...files.keys()].filter((k) => k.startsWith(`${dir}/`)) }; },
      async upload(source, dir, file) { files.set(`${dir}/${file.name}`, await file.text()); return { path: `${dir}/${file.name}`, status: "success" }; }
    } } }
  }
};
globalThis.fetch = async (url) => {
  const path = String(url).replace(/^\//, "").replace(/\?.*$/, "");
  if (!files.has(path)) return { ok: false, status: 404, text: async () => "" };
  return { ok: true, status: 200, text: async () => files.get(path) };
};
const SECRET_KEY = "sk-test1234567890abcdefXYZ";
globalThis.game = {
  user: { id: "gm1", name: "GM", isGM: true, can: () => true }, modules: new Map(),
  i18n: { has: () => false, format: (k) => k, localize: (k) => k, lang: "en" },
  settings: { get: () => undefined, set: async () => {} }
};

const FREE = await import("../scripts/call-log-free.mjs");
const CL = await import("../scripts/call-log.mjs");
const { spentOf, matchesCharge } = await import("../scripts/log-logic.mjs");
const { summarize, isSample } = await import("../scripts/cost-learning.mjs");
const { runDepth } = await import("../scripts/depth/run.mjs");
const { normalizeDepth } = await import("../scripts/depth-settings.mjs");
const { createDepthIndex, encodeDataPath } = await import("../scripts/depth/depth-index.mjs");

const month = new Date().toISOString().slice(0, 7);
const fileRows = () => JSON.parse(files.get(`ai-image-gen/_log/${month}.json`) ?? "[]");

// ------------------------------------------------------------------------------------------------ pure

await test("freeRunEntry: same fields as a paid row where they apply; provider = engine, cost 0, costKind free", () => {
  const e = FREE.freeRunEntry({ kind: "depth", model: "Depth Anything V2 Large", route: "webgpu", durationMs: 1234, size: "640x480", docName: "Hero", docUuid: "Actor.a", typeKey: "actor:hero", target: "portrait", caller: "depth" });
  assert.deepEqual(e, { kind: "depth", provider: "browser", model: "Depth Anything V2 Large", status: "ok", cost: 0, costKind: "free", route: "webgpu", durationMs: 1234, size: "640x480", docName: "Hero", docUuid: "Actor.a", typeKey: "actor:hero", target: "portrait", caller: "depth" });
  assert.equal(FREE.isFreeEntry(e), true);
  const f = FREE.freeRunEntry({ kind: "cutout", model: "ToonOut", status: "error", error: new Error("boom"), cost: 5, costKind: "actual" });
  assert.deepEqual([f.cost, f.costKind, f.error, f.status], [0, "free", "boom", "error"], "a caller can never give a free row a price");
  assert.ok(!("error" in FREE.freeRunEntry({ kind: "upscale", error: "" })), "no empty error field");
  assert.deepEqual(FREE.FREE_KINDS, ["depth", "cutout", "upscale"]);
  assert.equal(FREE.freeStatusOf(Object.assign(new Error("x"), { name: "AbortError" })), "cancelled");
  assert.equal(FREE.freeStatusOf({ cancelled: true }), "cancelled");
  assert.equal(FREE.freeStatusOf(new Error("x")), "error");
});

await test("spend, budget, cost learning: a free row never counts (even a forged cost), paid rows unchanged", () => {
  const free = { kind: "depth", status: "ok", provider: "browser", model: "m", cost: 0.5, costKind: "free" };
  const paid = { kind: "fast", status: "ok", provider: "runware", model: "runware:1@1", cost: 0.0013, costKind: "actual", ts: "2026-12-06T10:00:00Z" };
  assert.equal(spentOf(free), 0);
  assert.equal(spentOf(paid), 0.0013);
  assert.equal(isSample(free), false);
  const rows = [];
  for (let i = 0; i < 4; i++) rows.push({ ...free, kind: "fast", ts: `2026-12-06T1${i}:00:00Z` }, { ...paid, ts: `2026-12-06T0${i}:00:00Z` });
  const m = summarize(rows);
  assert.equal(m.size, 1, "only the paid provider is learned");
  assert.equal([...m.values()][0].median, 0.0013, "free rows do not pull the median");
});

await test("matchesCharge: the log window's Cost filter (paid / free / all)", () => {
  const free = { costKind: "free" }, paid = { costKind: "actual" }, blocked = { kind: "limit-blocked", costKind: "estimated" };
  assert.deepEqual([free, paid, blocked].map((e) => matchesCharge(e, "")), [true, true, true]);
  assert.deepEqual([free, paid, blocked].map((e) => matchesCharge(e, "free")), [true, false, false]);
  assert.deepEqual([free, paid, blocked].map((e) => matchesCharge(e, "paid")), [false, true, true]);
});

// ------------------------------------------------------------------------------------------------ writer

await test("logFreeRun: through the one log writer: row in the month file, key redacted, hook fired; players write nothing", async () => {
  const e = await CL.logFreeRun({ kind: "cutout", model: "ToonOut", route: "toonout", status: "error", error: `Bearer ${SECRET_KEY} failed`, durationMs: 812.6, docName: "Hero", caller: "cutout" });
  assert.ok(e?.id && e.ts && e.user === "GM");
  assert.equal(e.durationMs, 813, "same clean() as paid rows");
  const row = fileRows().find((x) => x.id === e.id);
  assert.ok(row, "written to the month file");
  assert.deepEqual([row.provider, row.kind, row.cost, row.costKind, row.status], ["browser", "cutout", 0, "free", "error"]);
  assert.ok(!files.get(`ai-image-gen/_log/${month}.json`).includes(SECRET_KEY), "no key in the file");
  assert.ok(hookCalls.some(([n, x]) => n === "aiImageGen.logUpdate" && x?.id === e.id));
  const all = await CL.readLog();
  assert.ok(all.some((x) => x.id === e.id && CL.isFreeEntry(x)));
  game.user.isGM = false;
  try { assert.equal(await CL.logFreeRun({ kind: "depth", model: "m" }), null); } finally { game.user.isGM = true; }
});

// ------------------------------------------------------------------------------------------------ runDepth

const W = 96, H = 72;
const relief = () => { const D = new Float32Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) D[y * W + x] = ((x - W / 2) ** 2 + (y - H / 2) ** 2) < 400 ? 0.9 : 0.1 + 0.002 * x; return D; };
function harness({ estimate = null } = {}) {
  const store = { v: 1, list: [] };
  const index = createDepthIndex({
    read: () => structuredClone(store), write: async (x) => { Object.assign(store, structuredClone(x)); },
    listDir: async () => [], readJson: async () => { throw new Error("404"); }, canBrowse: () => true, canWrite: () => true, now: () => 1, writeDelayMs: 0
  });
  const io = { ensureDir: async () => {}, list: async () => new Set(), sleep: async () => {}, upload: async (dir, file) => ({ path: encodeDataPath(`${dir}/${file.name}`) }) };
  const rows = [];
  const img = () => ({ rgba: new Uint8ClampedArray(W * H * 4).fill(128), w: W, h: H, blob: new Blob([new Uint8Array([1])], { type: "image/webp" }) });
  return {
    rows,
    deps: {
      io, index, now: () => 1_700_000_000_000, log: async (e) => { rows.push(e); return e; },
      loadImage: async () => img(),
      decode: async () => { const D = relief(), rgba = new Uint8ClampedArray(W * H * 4); for (let i = 0; i < W * H; i++) { const v = Math.round(255 * D[i]); rgba.set([v, v, v, 255], i * 4); } return { rgba, w: W, h: H }; },
      engine: {
        probeWebGPU: async () => ({ ok: true, f16: true }), isCached: async () => true, isLoaded: () => true,
        estimateDepth: estimate ?? (async () => ({ D: relief(), step: { label: "Depth Anything V2 Large", repo: "x", device: "webgpu", dtype: "fp16", resolution: 518 }, loadMs: 1, inferMs: 1 })),
        figureMask: async () => ({ A: null })
      },
      genDeps: {
        estimate: () => ({ display: 0.012, source: "table", n: 0 }),
        execute: async () => ({ candidates: [{ blob: new Blob([new Uint8Array(10)], { type: "image/png" }), cost: 0.012 }], cost: 0.012 }),
        runware: async () => ({ blob: new Blob([new Uint8Array(10)], { type: "image/png" }), cost: 0.0013 })
      }
    }
  };
}
const ui = () => ({ confirmPaid: async () => true });
const tick = () => new Promise((r) => setTimeout(r, 0));

await test("runDepth browser engine: one free row per saved map (engine, model, device, size, subject, duration)", async () => {
  const h = harness();
  const r = await runDepth({ path: "worlds/x/hero.webp", depth: normalizeDepth({ engine: "browser" }), typeKey: "actor:hero", ui: ui(), deps: h.deps,
    subject: { uuid: "Scene.s1", name: "Docks", target: "scene" } });
  await tick();
  assert.ok(r.depthPath);
  assert.equal(h.rows.length, 1);
  const e = h.rows[0];
  assert.deepEqual([e.kind, e.provider, e.model, e.route, e.status, e.cost, e.costKind], ["depth", "browser", "Depth Anything V2 Large", "webgpu", "ok", 0, "free"]);
  assert.deepEqual([e.size, e.docUuid, e.docName, e.target, e.typeKey, e.caller], [`${W}x${H}`, "Scene.s1", "Docks", "scene", "actor:hero", "depth"]);
  assert.ok(Number.isFinite(e.durationMs) && e.durationMs >= 0);
  const h2 = harness();
  await runDepth({ path: "worlds/x/hero.webp", depth: normalizeDepth({ engine: "browser" }), ui: ui(), deps: h2.deps });
  await tick();
  assert.match(h2.rows[0].docName, /^hero/, "no subject: the picture's file name");
});

await test("runDepth browser engine: a failing or cancelled model run is logged once (error / cancelled); a refused flat map too", async () => {
  const h = harness({ estimate: async () => { throw new Error("WebGPU device lost"); } });
  await assert.rejects(runDepth({ path: "worlds/x/a.webp", depth: normalizeDepth({ engine: "browser" }), ui: ui(), deps: h.deps }), /device lost/);
  await tick();
  assert.deepEqual(h.rows.map((e) => [e.status, e.error]), [["error", "WebGPU device lost"]]);
  const h2 = harness({ estimate: async () => { throw Object.assign(new Error("Cancelled."), { name: "AbortError" }); } });
  await assert.rejects(runDepth({ path: "worlds/x/a.webp", depth: normalizeDepth({ engine: "browser" }), ui: ui(), deps: h2.deps }));
  await tick();
  assert.deepEqual(h2.rows.map((e) => e.status), ["cancelled"]);
  const flat = harness({ estimate: async () => ({ D: new Float32Array(W * H).fill(0.5), step: { label: "M", device: "wasm", resolution: 518 }, loadMs: 1, inferMs: 1 }) });
  await assert.rejects(runDepth({ path: "worlds/x/a.webp", depth: normalizeDepth({ engine: "browser" }), ui: ui(), deps: flat.deps }), (e) => e.code === "flat");
  await tick();
  assert.deepEqual(flat.rows.map((e) => [e.status, e.model, e.route]), [["error", "M", "wasm"]], "the model ran: its refused result is a failed run");
});

await test("runDepth: stops before the model runs write nothing; paid engines write no free row (their call logs itself)", async () => {
  const h = harness();
  await assert.rejects(runDepth({ path: "worlds/x/a.webp", depth: normalizeDepth({ engine: "browser" }), noDownload: true, ui: ui(),
    deps: { ...h.deps, engine: { ...h.deps.engine, isCached: async () => false, isLoaded: () => false } } }), (e) => e.code === "needsDownload");
  await tick();
  assert.equal(h.rows.length, 0, "a model never downloaded never ran");
  for (const engine of ["runware", "generative"]) {
    const p = harness();
    await runDepth({ path: "worlds/x/b.webp", depth: normalizeDepth({ engine, gen: { provider: "openai" } }), ui: ui(), deps: p.deps });
    await tick();
    assert.equal(p.rows.length, 0, engine);
  }
});

// ------------------------------------------------------------------------------------------------ wiring

await test("wiring: cutout (ToonOut, key colour, alpha) and Steppe log through logFreeRun; the log window marks and filters free rows", () => {
  const cut = read("scripts/cutout/cutout-flow.mjs");
  assert.match(cut, /import \{ logFreeRun, freeStatusOf \} from "\.\.\/call-log\.mjs";/);
  assert.match(cut, /FREE_CUTOUT_METHODS = \["toonout", "chroma", "alpha"\]/);
  assert.match(cut, /if \(FREE_CUTOUT_METHODS\.includes\(r\.method\)\) logFreeCutout\(doc, r\);/, "logged once the result is saved");
  const up = read("scripts/upscale/upscale-flow.mjs");
  assert.match(up, /logSteppeRun\(t, st, plan, todo, run, !!signal\?\.aborted\);/);
  assert.match(up, /kind: "upscale", model: STEPPE_MODEL/);
  assert.doesNotMatch(up, /Darmowe: bez budżetu, limitów i dziennika wywołań/, "the old 'not in the log' note is gone");
  const app = read("scripts/log-app.mjs");
  assert.match(app, /\.\.\.FREE_KINDS\]/);
  assert.match(app, /matchesCharge\(e, f\.charge\)/);
  assert.match(app, /isFreeEntry\(e\) \? loc\("AIIMG\.Log\.Free"\)/);
  assert.match(read("templates/log-filters.hbs"), /data-f="charge"/);
  assert.match(read("templates/log.hbs"), /aiimg-log-free/);
  for (const lang of ["en", "pl"]) {
    const j = JSON.parse(read(`lang/${lang}.json`));
    for (const k of ["AIIMG.Log.Kind.depth", "AIIMG.Log.Kind.cutout", "AIIMG.Log.Kind.upscale", "AIIMG.Log.LocalProvider", "AIIMG.Log.Free", "AIIMG.Log.FreeRuns", "AIIMG.Log.FreeTip", "AIIMG.Log.ChargeLabel", "AIIMG.Log.Charge.paid", "AIIMG.Log.Charge.free", "AIIMG.Log.LocalRun"]) assert.ok(j[k], `${lang}: ${k}`);
  }
  // Pracownia lists paid runs only (its own kinds); the free kinds never enter its runs or its money
  assert.match(read("scripts/workshop/jobs-model.mjs"), /const LOG_KINDS = new Set\(\["fast", "test", "batch-result", "limit-blocked"\]\);/);
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
