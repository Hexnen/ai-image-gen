// Owner decision 27: the call log files (Data/ai-image-gen/_log/*.json, public to anyone with the URL) never hold the
// GM's prompts or descriptions; the calling GM's browser keeps them (scripts/log-secrets.mjs) and old files are stripped
// once at start, the local store written BEFORE the file. Pure parts + call-log with fake Foundry, fake FilePicker,
// fake fetch and fake localStorage. No network, no keys.
// Run from the module folder: node dev/test-log-secrets.mjs
import assert from "node:assert/strict";

let mem = new Map();
const fakeStorage = (m) => ({ getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) });
globalThis.localStorage = fakeStorage(mem);

const files = new Map();
const uploads = [];
let failUpload = null; // (name) => bool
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
      const text = await file.text();
      files.set(`${dir}/${file.name}`, text); uploads.push(file.name);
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

const LS = await import("../scripts/log-secrets.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const PROMPT = "Portrait of the mayor, secretly the villain Mauler";
const DESC = "The mayor is the villain in disguise";
const DIR = "ai-image-gen/_log";
const month = new Date().toISOString().slice(0, 7);
// a key with a null value (a redacted broken file) is fine; any text is not
const noSecretText = (t) => !/mayor|"(prompt|description)":(?!null)/.test(t);

// ------------------------------------------------------------------------------------------------ pure

await test("splitEntry / stripEntries: prompt and description leave, localOnly marks them, input unchanged", () => {
  const e = { id: "a", kind: "fast", prompt: PROMPT, description: DESC, cost: 0.04 };
  const { pub, secret } = LS.splitEntry(e);
  assert.deepEqual(pub, { id: "a", kind: "fast", cost: 0.04, localOnly: true });
  assert.deepEqual(secret, { prompt: PROMPT, description: DESC });
  assert.equal(e.prompt, PROMPT);
  assert.deepEqual(LS.splitEntry({ id: "b", kind: "fast" }), { pub: { id: "b", kind: "fast" }, secret: null });
  const r = LS.stripEntries([e, { id: "b" }, { id: "c", prompt: "" }]);
  assert.ok(r.changed);
  assert.deepEqual(r.secrets, { a: { prompt: PROMPT, description: DESC } });
  assert.ok(!JSON.stringify(r.arr).includes("prompt"), "an empty prompt field is dropped too");
  assert.equal(LS.stripEntries(r.arr).changed, false, "stripping a stripped array changes nothing (idempotent)");
});

await test("store: texts kept once, lookup, withSecrets, remove + compact", () => {
  let s = LS.addToStore(null, { a: { prompt: PROMPT, description: DESC }, b: { prompt: PROMPT } }, 1);
  assert.equal(s.texts.length, 2, "the repeated prompt is stored once");
  assert.deepEqual(LS.lookup(s, "b"), { prompt: PROMPT });
  assert.deepEqual(LS.withSecrets({ id: "a", localOnly: true }, s), { id: "a", localOnly: true, prompt: PROMPT, description: DESC });
  assert.deepEqual(LS.withSecrets({ id: "a", prompt: "own" }, s).prompt, "own", "a value already there wins");
  s = LS.addToStore(s, { a: { prompt: PROMPT, description: DESC } }, 5);
  assert.equal(s.ids.a.at, 1, "re-adding keeps the first time and adds no texts");
  assert.equal(s.texts.length, 2);
  s = LS.removeFromStore(s, ["a"]);
  assert.deepEqual(s.texts, [PROMPT], "the description nobody points at is gone");
  assert.deepEqual(LS.lookup(s, "b"), { prompt: PROMPT });
  assert.deepEqual(LS.dropOldest(LS.addToStore(s, { c: { prompt: "x" } }, 9), 1).ids, { c: { at: 9, p: 0 } });
  assert.deepEqual(LS.normStore("junk"), { v: 1, texts: [], ids: {} });
});

await test("saveLogSecrets: a full storage drops the oldest others, never the ones being saved; total refusal -> false", () => {
  const m = new Map();
  let limit = Infinity;
  globalThis.localStorage = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { if (String(v).length > limit) throw new Error("QuotaExceeded"); m.set(k, String(v)); } };
  LS.resetStoreCache();
  const warn = console.warn; console.warn = () => {};
  for (let i = 0; i < 8; i++) assert.ok(LS.saveLogSecrets({ [`old${i}`]: { prompt: `old prompt ${i} `.repeat(20) } }, i));
  limit = JSON.stringify(LS.readStore()).length + 50;
  assert.ok(LS.saveLogSecrets({ fresh: { prompt: "fresh prompt ".repeat(20) } }, 100));
  assert.ok(LS.logSecretOf("fresh"), "the new prompt is kept");
  assert.equal(LS.logSecretOf("old0"), null, "the oldest went");
  limit = 5;
  assert.equal(LS.saveLogSecrets({ huge: { prompt: "y".repeat(500) } }), false);
  console.warn = warn;
  globalThis.localStorage = fakeStorage(mem);
  LS.resetStoreCache();
});

await test("redactSecretText: a broken file keeps its shape but loses the words", async () => {
  const { redactSecretText } = await import("../scripts/call-log.mjs");
  const broken = `[{"id":"a","prompt":"${PROMPT} with \\"quotes\\"","cost":1},{"id":"b","description":"${DESC}`;
  const red = redactSecretText(broken);
  assert.ok(noSecretText(red), red);
  assert.ok(red.includes('"cost":1'));
});

// ------------------------------------------------------------------------------------------------ migration + new writes

const oldEntries = [
  { id: "o1", ts: `${month}-01T10:00:00.000Z`, kind: "fast", status: "ok", prompt: PROMPT, description: DESC, cost: 0.04, user: "GM" },
  { id: "o2", ts: `${month}-01T11:00:00.000Z`, kind: "batch-submit", status: "pending", prompt: PROMPT, batchId: "B1", itemId: "i1", cost: 0.02, user: "GM" },
  { id: "o3", ts: `${month}-01T12:00:00.000Z`, kind: "fast", status: "error", error: "boom", user: "GM" }
];
files.set(`${DIR}/${month}.json`, JSON.stringify(oldEntries));
files.set(`${DIR}/${month}.bak.json`, JSON.stringify(oldEntries.slice(0, 2)));
files.set(`${DIR}/2020-01.corrupt-123.json`, `[{"id":"x","prompt":"${PROMPT}"`);

const log = await import("../scripts/call-log.mjs");
log.logTuning.bakEveryMs = 0;

await test("migration, interrupted: the store is written first, a failed upload leaves the file as it was", async () => {
  failUpload = (name) => name === `${month}.json`;
  await log.initLog();
  await log.flushLog();
  assert.deepEqual(LS.logSecretOf("o1"), { prompt: PROMPT, description: DESC }, "this browser has the old prompt");
  assert.deepEqual(LS.logSecretOf("o2"), { prompt: PROMPT });
  assert.equal(JSON.parse(files.get(`${DIR}/${month}.json`))[0].prompt, PROMPT, "the month file is not lost or half-written");
  const rows = await log.readLog();
  assert.equal(rows.find((e) => e.id === "o1").prompt, PROMPT, "the GM still sees it");
});

await test("migration completes on the next write: month, .bak and .corrupt files hold no prompts", async () => {
  failUpload = null;
  await log.logCall({ kind: "fast", status: "ok", prompt: "A new prompt about the mayor", description: DESC, cost: 0.01 });
  await log.flushLog();
  for (const [k, t] of files) assert.ok(noSecretText(t), `${k} still has words: ${t.slice(0, 200)}`);
  const onDisk = JSON.parse(files.get(`${DIR}/${month}.json`));
  assert.equal(onDisk.length, 4);
  assert.ok(onDisk.find((e) => e.id === "o1").localOnly);
  assert.ok(!onDisk.find((e) => e.id === "o3").localOnly, "an entry without a prompt gets no marker");
  const rows = await log.readLog();
  assert.equal(rows.find((e) => e.id === "o1").description, DESC);
  assert.ok(rows.find((e) => /new prompt/.test(e.prompt ?? "")), "the new entry keeps its prompt in memory");
});

await test("batch-result inherits the submit row's prompt in memory, the file has none", async () => {
  const rec = { id: "B1", provider: "openai", model: "m", endpoint: "/v1", createdAt: Date.now() - 5, items: [{ id: "i1", meta: { name: "Mayor" } }] };
  const e = await log.logBatchResult(rec, "i1", { ok: true, cost: 0.02 });
  assert.equal(e.prompt, PROMPT);
  await log.flushLog();
  const onDisk = JSON.parse(files.get(`${DIR}/${month}.json`)).find((x) => x.kind === "batch-result");
  assert.ok(onDisk.localOnly && !("prompt" in onDisk));
});

await test("idempotent: a fresh page load (same browser) uploads nothing and restores every prompt", async () => {
  const before = uploads.length;
  const log2 = await import(`../scripts/call-log.mjs?reload=${Date.now()}`);
  await log2.initLog();
  await log2.flushLog();
  assert.equal(uploads.length, before, `no file rewritten: ${uploads.slice(before)}`);
  const rows = await log2.readLog();
  assert.equal(rows.find((e) => e.id === "o1").prompt, PROMPT);
  assert.equal(rows.filter((e) => e.prompt).length, 4);
});

await test("another browser / GM: entries load without prompts but with the localOnly marker; writing keeps them out", async () => {
  globalThis.localStorage = fakeStorage(new Map());
  LS.resetStoreCache();
  globalThis.game.user = { id: "gm2", name: "GM2", isGM: true, can: () => true };
  const log3 = await import(`../scripts/call-log.mjs?other=${Date.now()}`);
  const rows = await log3.readLog();
  const o1 = rows.find((e) => e.id === "o1");
  assert.ok(o1.localOnly && !o1.prompt && !o1.description);
  await log3.logCall({ kind: "fast", status: "ok", prompt: "GM2 secret prompt", cost: 0.01 });
  await log3.flushLog();
  const text = files.get(`${DIR}/${month}.json`);
  assert.ok(!text.includes("GM2 secret") && noSecretText(text));
  assert.equal(JSON.parse(text).length, 6, "GM2's write merged with what GM1 wrote");
  globalThis.localStorage = fakeStorage(mem);
  LS.resetStoreCache();
  globalThis.game.user = { id: "gm1", name: "GM", isGM: true, can: () => true };
});

await test("a player reads nothing (readLog), and clearLog forgets this browser's prompts", async () => {
  globalThis.game.user = { id: "p1", name: "Player", isGM: false };
  assert.deepEqual(await log.readLog(), []);
  globalThis.game.user = { id: "gm1", name: "GM", isGM: true, can: () => true };
  assert.ok(LS.logSecretOf("o1"));
  await log.clearLog();
  assert.equal(LS.logSecretOf("o1"), null);
  for (const [k, t] of files) assert.ok(noSecretText(t), k);
});

await test("bugfix: a clear whose upload failed is still a clear on retry (the old file is not merged back)", async () => {
  await log.logCall({ kind: "fast", status: "ok", prompt: "x", cost: 0.01 });
  await log.flushLog();
  assert.equal(JSON.parse(files.get(`${DIR}/${month}.json`)).length, 1);
  failUpload = (name) => name === `${month}.json`;
  await log.clearLog();
  assert.equal(JSON.parse(files.get(`${DIR}/${month}.json`)).length, 1, "the failed upload left the file");
  failUpload = null;
  await log.flushLog();
  assert.deepEqual(JSON.parse(files.get(`${DIR}/${month}.json`)), []);
  assert.deepEqual(await log.readLog(), []);
});

await test("bughunt r3: a second GM/tab's stale copy never reverts another client's row update or brings a cleared log back", async () => {
  const A = log;
  const B = await import(`../scripts/call-log.mjs?tabB=${Date.now()}`);
  const p = await A.logCall({ kind: "batch-submit", status: "pending", cost: 0.01 });
  assert.equal((await B.readLog()).find((x) => x.id === p.id)?.status, "pending", "B loaded the pending row");
  await A.updateCall(p.id, { status: "ok" });
  const b1 = await B.logCall({ kind: "fast", status: "ok", cost: 0.02 });
  let disk = JSON.parse(files.get(`${DIR}/${month}.json`));
  assert.equal(disk.find((x) => x.id === p.id).status, "ok", "A's update survives B's write");
  assert.ok(disk.some((x) => x.id === b1.id));
  assert.equal((await B.readLog()).find((x) => x.id === p.id).status, "ok", "B now shows the file's version");
  await A.clearLog();
  const b2 = await B.logCall({ kind: "fast", status: "ok", cost: 0.03 });
  disk = JSON.parse(files.get(`${DIR}/${month}.json`));
  assert.deepEqual(disk.map((x) => x.id), [b2.id], "the cleared rows do not come back");
  assert.deepEqual((await B.readLog()).map((x) => x.id), [b2.id]);
});

console.log(`\n${passed} tests passed`);
