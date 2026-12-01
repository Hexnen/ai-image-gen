// P20 (2026-12-01, Data/dev-shared/sync-primitives.md §21 D113): a server write inside one of the module's serial queues whose
// answer never comes (F18: Foundry's socket dispatch has no timeout; the ack dies with the connection) rejects "writeTimeout"
// and the queue moves on. Before: the batch-record queue waited for good, and every later record write (markers, status, the
// lease) hung with it. Node only: a fake game.settings whose first write never settles. No network, no Foundry, no paid calls.
// Run: node dev/test-write-timeout.mjs (from the module folder)
import assert from "node:assert/strict";

const store = new Map();
let hangNext = 0, sent = 0;
globalThis.ui = { notifications: { error() {}, warn() {}, info() {} } };
globalThis.Hooks = { callAll() {}, on() {}, off() {}, once() {} };
class DataField { constructor(o = {}) { Object.assign(this, o); } }
globalThis.foundry = {
  data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField } },
  utils: { randomID: () => Math.random().toString(36).slice(2, 18), getRoute: (p) => `/${p}`, escapeHTML: (s) => s, deepClone: structuredClone },
  applications: { apps: { FilePicker: { implementation: null } } }
};
const gm = { id: "gm1", name: "GM", isGM: true, active: true, flags: {}, can: () => true, update: async () => gm };
globalThis.game = {
  user: gm, userId: "gm1",
  i18n: { has: () => false, format: (k) => k, localize: (k) => k },
  users: Object.assign([gm], { get: (id) => (id === "gm1" ? gm : null), activeGM: gm }),
  settings: {
    get: (ns, key) => structuredClone(store.get(`${ns}.${key}`)),
    set: (ns, key, v) => {
      sent++;
      if (hangNext > 0) { hangNext--; return new Promise(() => {}); }   // the answer was lost: never settles
      store.set(`${ns}.${key}`, structuredClone(v));
      return Promise.resolve(v);
    }
  }
};

const W = await import("../scripts/sync/doc-write.mjs");
const R = await import("../scripts/batch/record.mjs");
R.tuning.verifyMs = 0;
W.writeTuning.ms = 300;

// the helper alone
await assert.rejects(W.timedWrite(new Promise(() => {})), /writeTimeout/);
assert.equal(await W.timedWrite(Promise.resolve(7)), 7);

// the batch-record queue
await R.putBatch({ id: "b1", status: "pending", createdAt: Date.now(), items: [] });
hangNext = 1;
const t0 = Date.now();
const lost = R.patchBatch("b1", { status: "done" });
const after = R.patchBatch("b1", { note: "later" });   // queued behind the lost write
await assert.rejects(lost, /writeTimeout/, "the lost write rejects instead of hanging");
const saved = await Promise.race([after, new Promise((_, rej) => setTimeout(() => rej(new Error("queue still stuck")), 3000))]);
assert.ok(Date.now() - t0 < 2500, `${Date.now() - t0} ms`);
assert.equal(saved.note, "later", "the next write of the queue ran");
assert.equal(sent, 3);
console.log("test-write-timeout: ok (a lost settings answer rejects writeTimeout; the record queue moves on)");
process.exit(0);
