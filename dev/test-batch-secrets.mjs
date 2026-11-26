// Bugfix H-06: batch records (world settings `batch.<n>`, sent to every client, players included) never hold the GM's
// descriptions / prompts / a module's secret; the sending GM's browser keeps them (scripts/batch/secrets.mjs), and the
// records written before the fix are stripped at start. Fake Foundry settings + localStorage. No network, no keys.
// Run from the module folder: node dev/test-batch-secrets.mjs
import assert from "node:assert/strict";

const settings = new Map();
const mem = new Map();
globalThis.localStorage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
globalThis.Hooks = { callAll() {}, on() {}, off() {} };
class DataField { constructor(o = {}) { Object.assign(this, o); } }
globalThis.foundry = { data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField } },
  utils: { randomID: () => Math.random().toString(36).slice(2, 10), deepClone: structuredClone } };
globalThis.game = {
  world: { id: "w" }, user: { id: "gm", isGM: true },
  i18n: { has: () => false, format: (k) => k, localize: (k) => k },
  settings: { get: (ns, k) => settings.get(`${ns}.${k}`) ?? {}, set: async (ns, k, v) => { settings.set(`${ns}.${k}`, structuredClone(v)); return v; } }
};

const S = await import("../scripts/batch/secrets.mjs");
const R = await import("../scripts/batch/record.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
/** Everything a player's client receives: every batch slot as stored. */
const worldText = () => JSON.stringify([...settings.entries()].filter(([k]) => k.includes(".batch.")));

const DESC = "Secret villain: the mayor in disguise";
const TH_PROMPT = "Using the reference image, change the facial expression to a smug grin";

await test("splitSecrets / stripRecord: description, prompt and secret leave the record; the rest stays", () => {
  assert.deepEqual(S.splitSecrets({ name: "A", typeKey: "t", description: DESC, secret: { x: 1 } }), { meta: { name: "A", typeKey: "t" }, secret: { description: DESC, secret: { x: 1 } } });
  assert.deepEqual(S.splitSecrets({ name: "A" }), { meta: { name: "A" }, secret: null });
  const rec = { id: "B1", items: [{ id: "i1", target: { uuid: "Actor.a" }, meta: { name: "A", description: DESC, payload: { actorUuid: "Actor.a" } } }, { id: "i2", meta: { name: "B" } }] };
  const { rec: clean, secrets, changed } = S.stripRecord(rec);
  assert.ok(changed);
  assert.equal(rec.items[0].meta.description, DESC, "the input is not changed");
  assert.deepEqual(clean.items[0].meta, { name: "A", payload: { actorUuid: "Actor.a" } });
  assert.deepEqual(secrets, { i1: { description: DESC } });
  assert.equal(S.stripRecord({ id: "B2", items: [{ id: "x", meta: { name: "n" } }] }).changed, false);
});

await test("putBatch / patchBatch: the world setting never holds the description; this browser does", async () => {
  await R.putBatch({ id: "B10", status: "submitting", createdAt: Date.now(), items: [
    { id: "a", target: { uuid: "Actor.a", field: "img" }, meta: { name: "Alfa", typeKey: "sys.Actor.npc", description: DESC } },
    { id: "b", target: {}, meta: { name: "x", apply: "moinens-talking-heads", description: TH_PROMPT, secret: { clauses: { k: "my own words" } }, payload: { kind: "expr", actorUuid: "Actor.a" } } }
  ] });
  await R.patchBatch("B10", { status: "pending", remoteId: "r1" });
  const text = worldText();
  assert.ok(!text.includes("mayor") && !text.includes("smug") && !text.includes("my own words"), "no GM words in any world setting");
  const rec = R.getBatch("B10");
  assert.equal(rec.status, "pending");
  assert.equal(rec.items[1].meta.payload.kind, "expr", "what any GM needs to apply the result stays");
  assert.equal(S.itemDescription("B10", rec.items[0]), DESC, "the sending browser still knows the description");
  assert.deepEqual(S.itemSecret("B10", "b").secret, { clauses: { k: "my own words" } });
  // another browser (empty storage): no secrets, nothing breaks
  const saved = mem.get("moinens-ai-gen.batchSecrets.w");
  mem.clear();
  assert.equal(S.itemSecret("B10", "b"), null);
  assert.equal(S.itemDescription("B10", rec.items[0]), "");
  mem.set("moinens-ai-gen.batchSecrets.w", saved);
});

await test("migration: records written before the fix are stripped; their secrets stay in this browser", async () => {
  // an old record written straight into a slot (as the old code did)
  settings.set("moinens-ai-gen.batch.5", { id: "OLD", status: "done", createdAt: Date.now() - 1000, items: [{ id: "o1", meta: { name: "Beta", description: TH_PROMPT } }] });
  const n = await R.migrateBatchSecrets();
  assert.equal(n, 1);
  assert.ok(!worldText().includes("smug"));
  assert.equal(S.itemSecret("OLD", "o1").description, TH_PROMPT);
  assert.equal(await R.migrateBatchSecrets(), 0, "idempotent");
});

await test("the browser store is bounded (time and count)", () => {
  const now = Date.now();
  const s = {};
  for (let i = 0; i < S.KEEP_BATCHES + 10; i++) s[`B${i}`] = { at: now - i * 1000, items: {} };
  s.OLDEST = { at: now - S.KEEP_MS - 1, items: {} };
  const p = S.pruneStore(s, now);
  assert.equal(Object.keys(p).length, S.KEEP_BATCHES);
  assert.ok(!("OLDEST" in p) && "B0" in p);
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
