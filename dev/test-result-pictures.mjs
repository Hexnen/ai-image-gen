// 2026-12-14: Pracownia's result thumbnails (which saved picture a record / log run / source row left) and the pick
// window's context of a module's waiting version (what it belongs to, the source and the current map, what "Use this" does).
// Pure parts + fake Foundry for the scene depth context; no network, no Foundry.
// Run from the module folder: node dev/test-result-pictures.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

class DataField { constructor(o = {}) { Object.assign(this, o); } }
const docs = new Map();
globalThis.fromUuid = async (u) => docs.get(u) ?? null;
globalThis.foundry = {
  data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField } },
  utils: { randomID: () => "r1", getRoute: (p) => `/${p}`, escapeHTML: (s) => String(s), getProperty: (o, p) => p.split(".").reduce((a, k) => a?.[k], o), mergeObject: (a, b) => Object.assign(a, b) },
  applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (B) => class extends B {}, DialogV2: class {} }, apps: {}, instances: new Map() }
};
const PL = JSON.parse(readFileSync(new URL("../lang/pl.json", import.meta.url), "utf8"));
const EN = JSON.parse(readFileSync(new URL("../lang/en.json", import.meta.url), "utf8"));
const fill = (s, d) => String(s).replace(/\{(\w+)\}/g, (m, k) => (k in (d ?? {}) ? String(d[k]) : m));
globalThis.game = {
  user: { id: "gm", isGM: true }, modules: new Map(),
  i18n: { lang: "pl", has: (k) => k in PL, localize: (k) => PL[k] ?? k, format: (k, d) => fill(PL[k] ?? k, d) },
  settings: { get: () => undefined }
};

const { batchResultPaths, mergeResults, fileOfStem, keptPath } = await import("../scripts/workshop/result-pictures.mjs");
const { batchRows, logRows, sourceRows } = await import("../scripts/workshop/jobs-model.mjs");
const { pickContextOf } = await import("../scripts/pick-logic.mjs");
const { registerBatchUi, batchUi } = await import("../scripts/batch/external.mjs");
const { sceneDepthPickContext } = await import("../scripts/scene/scene-map.mjs");

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok ${n} - ${name}`); };
const NOW = Date.UTC(2026, 11, 14, 12);
const doc = (id) => ({ id, target: { uuid: "Actor.a1", field: "img" }, meta: { name: "A" } });

await test("a waiting record shows the candidates of the row's items only", () => {
  const rec = { status: "awaiting-pick", candidates: [{ id: "i1", path: "c/1.webp" }, { id: "i2", path: "c/2.webp" }] };
  assert.deepEqual(batchResultPaths(rec, ["i1"]), ["c/1.webp"]);
  assert.deepEqual(batchResultPaths(rec, ["i1", "i2"]), ["c/1.webp", "c/2.webp"]);
});

await test("a finished record: results, recovered and saved-but-not-applied files; a picked one wins; discarded shows nothing", () => {
  const items = [doc("i1"), doc("i2")];
  const done = { status: "done", items, results: [{ id: "i1", path: "a.webp" }], recovered: [{ id: "i2", path: "b.webp" }], failed: [{ id: "i2", path: "f.webp" }] };
  assert.deepEqual(batchResultPaths(done, ["i1"]), ["a.webp"]);
  assert.deepEqual(batchResultPaths(done, ["i2"]), ["b.webp", "f.webp"]);
  assert.deepEqual(batchResultPaths({ ...done, pick: true, picked: "p.webp", pickedId: "i1" }, ["i1"]), ["p.webp"]);
  // the picked file is one item's: another target of the same record keeps its own
  assert.deepEqual(batchResultPaths({ ...done, picked: "p.webp", pickedId: "i1" }, ["i2"]), ["b.webp", "f.webp"]);
  // a record picked before pickedId existed
  assert.deepEqual(batchResultPaths({ status: "done", pick: true, items, picked: "p.webp" }, ["i1", "i2"]), ["p.webp"]);
  assert.deepEqual(batchResultPaths({ ...done, discarded: true }, ["i1"]), []);
  assert.deepEqual(batchResultPaths({ status: "pending", ingest: { candidates: [{ id: "i1", path: "in.webp" }] } }, ["i1"]), ["in.webp"]);
});

await test("results merge by item; memory URLs are never kept", () => {
  assert.deepEqual(mergeResults([{ id: "i1", path: "old.webp" }], { i1: "new.webp", i2: "blob:x", i3: "c.webp" }), [{ id: "i1", path: "new.webp" }, { id: "i3", path: "c.webp" }]);
  assert.equal(keptPath("data:image/png;base64,x"), "");
  assert.equal(keptPath(undefined), "");
});

await test("an older module result is found by its saveTo name (exact stem)", () => {
  const files = ["d/m-raw-1.webp", "d/m%20a.run.png", "d/m-raw-10.webp"];
  assert.equal(fileOfStem(files, "m-raw-1"), "d/m-raw-1.webp");
  assert.equal(fileOfStem(files, "m a.run"), "d/m%20a.run.png");
  assert.equal(fileOfStem(files, "nope"), "");
  assert.equal(fileOfStem(files, ""), "");
});

await test("rows carry their pictures: batch, log run, registered source", () => {
  const rec = { id: "b1", status: "awaiting-pick", createdAt: NOW - 1000, completedAt: NOW, items: [doc("i1"), doc("i2")], candidates: [{ id: "i1", path: "c/1.webp" }, { id: "i2", path: "c/2.webp" }] };
  assert.deepEqual(batchRows([rec], {}, NOW)[0].ref.paths, ["c/1.webp", "c/2.webp"]);
  const ts = new Date(NOW - 5000).toISOString();
  const [run] = logRows([
    { id: "e1", ts, kind: "fast", status: "ok", docUuid: "Actor.a1", typeKey: "k", resultPath: "r/1.webp" },
    { id: "e2", ts, kind: "fast", status: "ok", docUuid: "Actor.a1", typeKey: "k" }
  ], { now: NOW });
  assert.deepEqual(run.ref.paths, ["r/1.webp"]);
  const rows = sourceRows("x", [{ id: "1", what: "w", thumb: "t.webp" }, { id: "2", what: "w" }]);
  assert.deepEqual(rows.map((r) => r.ref.paths), [["t.webp"], []]);
});

await test("registerBatchUi keeps `context`; pickContextOf keeps one card per picture and drops empty ones", () => {
  const off = registerBatchUi("t.ctx", { context: () => ({}) });
  assert.equal(typeof batchUi("t.ctx").context, "function");
  off();
  assert.equal(pickContextOf(null), null);
  const c = pickContextOf({ subject: " S ", pictures: [{ label: "a", path: "p" }, { label: "b", path: "p" }, { label: "c", path: "" }, { label: "d", path: "q" }] });
  assert.equal(c.subject, "S");
  assert.deepEqual(c.pictures, [{ slot: "ctx0", label: "a", path: "p" }, { slot: "ctx1", label: "d", path: "q" }]);
});

const level = { id: "l1", name: "Parter" };
let background = "maps/new.webp";
const scene = {
  uuid: "Scene.s1", id: "s1", name: "Port", documentName: "Scene",
  get background() { return { src: background }; },
  get levels() { const l = { ...level, background: { src: background } }; const m = new Map([["l1", l]]); m.contents = [l]; return m; },
  get firstLevel() { return this.levels.get("l1"); }, flags: {}
};
docs.set("Scene.s1", scene);
const item = (payload) => ({ id: "sd-1", meta: { name: "Port", payload: { kind: "depth", sceneUuid: "Scene.s1", levelId: "l1", src: "maps/old.webp", ...payload } } });

await test("a waiting depth map of a changed scene map: both pictures, and Use this says it is for the old one", async () => {
  const c = pickContextOf(await sceneDepthPickContext(item({})));
  assert.equal(c.subject, "Mapa głębi dla sceny „Port”");
  assert.deepEqual(c.pictures.map((p) => [p.label, p.path]), [["Powstała z tej mapy", "maps/old.webp"], ["Na scenie teraz", "maps/new.webp"]]);
  assert.equal(c.use, PL["AIIMG.SceneMap.Pick.UseOld"]);
  assert.equal(c.parked, PL["AIIMG.SceneMap.Pick.Parked"]);
  assert.equal(c.candidate, "Nowy obraz głębi");
});

await test("an unchanged map: one card; normals say so; a deleted scene says there is nothing to use it for", async () => {
  background = "maps/old.webp";
  const same = pickContextOf(await sceneDepthPickContext(item({})));
  assert.deepEqual(same.pictures.map((p) => p.path), ["maps/old.webp"]);
  assert.equal(same.use, PL["AIIMG.SceneMap.Pick.UseSame"]);
  assert.equal(same.parked, "");
  const normals = await sceneDepthPickContext(item({ normals: true }));
  assert.equal(normals.subject, "Mapa normalnych dla sceny „Port”");
  assert.equal(normals.use, PL["AIIMG.SceneMap.Pick.UseNormals"]);
  const gone = await sceneDepthPickContext(item({ sceneUuid: "Scene.none" }));
  assert.equal(gone.use, PL["AIIMG.SceneMap.Pick.SceneGone"]);
});

await test("every new key is in both languages", () => {
  const keys = Object.keys(EN).filter((k) => /^AIIMG\.(SceneMap\.Pick|Sketch\.Pick)\.|^AIIMG\.(Pracownia\.Shot|Pick\.(ModuleUse|MadeFrom|ActorNow))$/.test(k));
  assert.ok(keys.length >= 27, String(keys.length));
  for (const k of keys) assert.ok(PL[k], k);
  for (const k of Object.keys(PL)) if (/\.Pick\./.test(k)) assert.ok(EN[k], k);
});

console.log(`${n} tests passed`);
