// 2026-12-09 (real 6-token NB3 batch): on a GM page `api.callLog.readLog()` kept the submit rows "pending" and showed no
// result rows after the batch finished, even after flushLog, while _log/2026-12.json had the ok rows: another GM page had
// ingested the batch and written the file; this page's cache was read once and re-read only when it wrote the month itself.
// Now readers (readLog, logBatchResult, settleBatchLog) re-read the recent month files and merge by id (call-log.mjs
// refreshFromFiles): the file is the base, this page's own unwritten / changed rows stay. Fake Foundry, fake FilePicker,
// fake fetch and localStorage. No network, no keys. Run from the module folder: node dev/test-call-log-refresh.mjs
import assert from "node:assert/strict";

const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
const files = new Map();
let failUpload = null;
let rid = 0;
globalThis.ui = { notifications: { error() {}, warn() {}, info() {} } };
globalThis.Hooks = { callAll() {}, on() {}, off() {} };
class DataField { constructor(o = {}) { Object.assign(this, o); } }
globalThis.foundry = {
  data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField } },
  utils: { randomID: () => `id${++rid}`, getRoute: (p) => `/${p}`, deepClone: structuredClone },
  applications: { apps: { FilePicker: { implementation: {
    async createDirectory() { throw new Error("EEXIST"); },
    async browse(src, dir) { return { files: [...files.keys()].filter((k) => k.startsWith(`${dir}/`)) }; },
    async upload(source, dir, file) {
      if (failUpload?.(file.name)) return { status: "error" };
      files.set(`${dir}/${file.name}`, await file.text());
      return { path: `${dir}/${file.name}`, status: "success" };
    }
  } } } }
};
globalThis.fetch = async (url) => {
  const path = String(url).replace(/^\//, "").replace(/\?.*$/, "");
  if (!files.has(path)) return { ok: false, status: 404, text: async () => "" };
  return { ok: true, status: 200, text: async () => files.get(path) };
};
globalThis.game = { user: { id: "gm1", name: "GM", isGM: true, can: () => true }, i18n: { has: () => false, format: (k) => k, localize: (k) => k }, settings: { get: () => undefined, set: async () => {} } };

const L = await import("../scripts/call-log.mjs");
L.logTuning.bakEveryMs = 1e12;   // no .bak copies in the fake folder
L.logRefresh.everyMs = 0;

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const FILE = `ai-image-gen/_log/${new Date().toISOString().slice(0, 7)}.json`;
const fileRows = () => JSON.parse(files.get(FILE));
/** Another GM page writes the month file (what its writeMonth would leave there). */
const otherPageWrites = (fn) => files.set(FILE, JSON.stringify(fn(fileRows())));
const rec = { id: "B1", status: "done", provider: "gemini", model: "nb3", createdAt: Date.now() - 1000, items: [{ id: "i1", meta: { name: "Tank" } }, { id: "i2", meta: { name: "Jeep" } }] };

await test("a page that only reads sees the result rows and settled submit rows another GM page wrote", async () => {
  for (const it of rec.items) await L.logCall({ kind: "batch-submit", status: "pending", batchId: "B1", itemId: it.id, provider: "gemini", model: "nb3", prompt: "secret words" });
  assert.equal(fileRows().length, 2);
  // the ingesting page (another GM) settles the submit rows and writes the results
  otherPageWrites((rows) => [
    ...rows.map((r) => ({ ...r, status: "ok" })),
    ...rec.items.map((it, i) => ({ id: `other${i}`, kind: "batch-result", status: "ok", batchId: "B1", itemId: it.id, cost: 0.05, ts: new Date().toISOString(), user: "GM2" }))
  ]);
  await L.flushLog();   // nothing dirty here: before the fix this left the cache as it was
  const log = await L.readLog();
  const mine = log.filter((e) => e.batchId === "B1");
  assert.deepEqual(mine.filter((e) => e.kind === "batch-submit").map((e) => e.status), ["ok", "ok"]);
  assert.equal(mine.filter((e) => e.kind === "batch-result").length, 2);
  assert.equal(mine.find((e) => e.kind === "batch-submit").prompt, "secret words", "this browser's prompt still restored (decision 27)");
});

await test("settleBatchLog after another page ingested: nothing doubled, nothing written", async () => {
  const before = files.get(FILE);
  const r = await L.settleBatchLog(rec);
  assert.deepEqual(r, { added: 0, updated: 0 });
  assert.equal(files.get(FILE), before);
  assert.equal(await L.logBatchResult(rec, "i1", { ok: true, cost: 0.05 }), null, "a result row another page wrote is not written twice");
});

await test("this page's own row not written yet (upload refused) survives the re-read; the other page's new row joins it", async () => {
  failUpload = () => true;
  const own = await L.logCall({ kind: "fast", status: "ok", provider: "openai", model: "m", cost: 0.04 });
  failUpload = null;
  assert.ok(own?.id);
  assert.ok(!fileRows().some((r) => r.id === own.id), "not in the file yet");
  otherPageWrites((rows) => [...rows, { id: "otherFast", kind: "fast", status: "ok", ts: new Date().toISOString(), cost: 0.02 }]);
  const ids = (await L.readLog()).map((e) => e.id);
  assert.ok(ids.includes(own.id), "own unwritten row kept");
  assert.ok(ids.includes("otherFast"), "the other page's row read");
  await L.flushLog();
  const inFile = fileRows().map((r) => r.id);
  assert.ok(inFile.includes(own.id) && inFile.includes("otherFast"), "both in the file after this page writes");
});

await test("another GM cleared the log: rows this page did not touch go; re-reads are throttled for readers", async () => {
  files.set(FILE, "[]");
  assert.equal((await L.readLog()).length, 0);
  L.logRefresh.everyMs = 60_000;
  await L.readLog();   // takes the slot
  otherPageWrites(() => [{ id: "late", kind: "fast", status: "ok", ts: new Date().toISOString() }]);
  assert.ok(!(await L.readLog()).some((e) => e.id === "late"), "within the interval: the cache as it is");
  // a settle always reads first (forced)
  await L.settleBatchLog({ ...rec, id: "B2", items: [] });
  assert.ok((await L.readLog()).some((e) => e.id === "late"), "the forced re-read brought it in");
  L.logRefresh.everyMs = 0;
});

console.log(`${passed} call-log refresh tests passed`);
