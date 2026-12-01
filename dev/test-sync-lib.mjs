// Stage 5 of the sync migration (2026-12-01, Data/dev-shared/sync-primitives.md §14): the moinen-sync adapters of ai-gen in node.
//   - the S7 batch lease between two pages of one GM: one claim wins, a crashed page's lease is free at once, a release frees it
//   - ingestFence: a page that lost the lease stops before it saves; a page that is not its user's jobs page still needs the lease
//   - markIngested: a page without the lease writes no marker (settle() then books no log row and no cost)
//   - the plan engine's pure rules: a dead owner's lease is free (leaseCheck alive), unsend gives the reservation back
//   - the poller runs only on the jobs page; a forced check elsewhere is forwarded
// No network, no Foundry, no paid calls. Run: node dev/test-sync-lib.mjs (from the module folder)
import assert from "node:assert/strict";

const store = new Map();
globalThis.ui = { notifications: { error() {}, warn() {}, info() {} } };
globalThis.Hooks = { callAll() {}, on() {}, off() {}, once() {} };
let n = 0;
class DataField { constructor(o = {}) { Object.assign(this, o); } }
globalThis.foundry = {
  data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField } },
  utils: { randomID: () => `id${++n}`, deepClone: structuredClone, getRoute: (p) => `/${p}`, escapeHTML: (s) => s },
  applications: { apps: { FilePicker: { implementation: null } } }
};
const gm = { id: "gm1", name: "GM", isGM: true, active: true, flags: {}, can: () => true, async update() { return this; } };
globalThis.game = {
  user: gm, userId: "gm1",
  i18n: { has: () => false, format: (k) => k, localize: (k) => k },
  modules: new Map(),
  users: Object.assign([gm], { get: (id) => (id === "gm1" ? gm : null), activeGM: gm }),
  settings: {
    get: (ns, key) => (store.has(`${ns}.${key}`) ? structuredClone(store.get(`${ns}.${key}`)) : undefined),
    set: async (ns, key, v) => { store.set(`${ns}.${key}`, structuredClone(v)); return v; }
  }
};

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.log(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const lib = await import("../scripts/sync/lib.mjs");
const A = await import("../scripts/batch/record.mjs");
const B = await import(`../scripts/batch/record.mjs?pageB=${Date.now()}`);
A.tuning.verifyMs = 20; B.tuning.verifyMs = 20;
const mkRec = (id, extra = {}) => A.putBatch({ id, status: "pending", provider: "openai", createdAt: Date.now(), items: [], ...extra });

await test("node: the page is alone and acts; _nodeActing(false) makes it a non-acting sibling (no jobs role)", async () => {
  assert.equal(lib.inFoundry(), false);
  assert.equal(lib.role.mineNow("jobs"), true);
  lib._nodeActing(false);
  assert.equal(lib.role.mineNow("jobs"), false);
  assert.equal(await lib.confirmRole("jobs"), false);
  lib._nodeActing(null);
  assert.equal(await lib.confirmRole("jobs"), true);
});

await test("S7 ingest lease: two pages of one GM claim at once: exactly one wins; the loser stays out while it is live", async () => {
  await mkRec("L1");
  const [a, b] = (await Promise.all([A.claimLease("L1"), B.claimLease("L1")])).map(Boolean);
  assert.equal(Number(a) + Number(b), 1, `one winner (a=${a} b=${b})`);
  const win = a ? A : B, lose = a ? B : A;
  assert.equal(win.holdsLease("L1"), true);
  assert.equal(lose.holdsLease("L1"), false);
  assert.equal(!!(await lose.claimLease("L1")), false, "a live lease of a sibling blocks");
  await win.releaseLease("L1");
  assert.equal(!!(await lose.claimLease("L1")), true, "after a release the sibling may take it");
  await lose.releaseLease("L1");
});

await test("S7: the lease of a page that crashed (no longer a live sibling) is free at once, before its until", async () => {
  const C = await import(`../scripts/batch/record.mjs?pageC=${Date.now()}`);
  C.tuning.verifyMs = 20;
  await mkRec("L2");
  assert.equal(!!(await C.claimLease("L2")), true);
  assert.equal(!!(await A.claimLease("L2")), false, "C is alive: busy");
  // the crash: C's page id leaves the user's live pages (in Foundry: S1 declares it gone)
  const pages = globalThis.__aigenNodePages;
  const before = pages.size;
  const cRec = A.getBatch("L2").lease;
  pages.delete(cRec.page);
  assert.equal(pages.size, before - 1);
  assert.ok(Number(cRec.until) > Date.now(), "C's lease has not run out");
  assert.equal(!!(await A.claimLease("L2")), true, "a dead page's lease is taken over at once");
  assert.equal(C.holdsLease("L2"), false, "the thawed C no longer holds it");
  await A.releaseLease("L2");
});

await test("ingestFence: holding the lease passes; a page that lost the lease (taken over) stops; not the jobs page: the lease decides", async () => {
  const { ingestFence } = await import("../scripts/batch/ingest.mjs");
  await mkRec("L3");
  assert.equal(await ingestFence("L3"), false, "no lease: no apply");
  assert.equal(!!(await A.claimLease("L3")), true);
  assert.equal(await ingestFence("L3"), true);
  lib._nodeActing(false);   // a "Sprawdź teraz" that ran on a non-acting tab before stage 5: the lease alone decides
  assert.equal(await ingestFence("L3"), true);
  lib._nodeActing(null);
  // a sibling takes over (A was frozen; its page was declared gone and its lease taken)
  const rec = A.getBatch("L3").lease;
  globalThis.__aigenNodePages.delete(rec.page);
  assert.equal(!!(await B.claimLease("L3")), true);
  globalThis.__aigenNodePages.add(rec.page);   // A thaws
  assert.equal(await ingestFence("L3"), false, "the thawed page stops before it saves another result");
  await B.releaseLease("L3");
});

await test("markIngested: a page without the lease writes no marker (nothing to book afterwards)", async () => {
  await mkRec("L4");
  assert.equal(!!(await B.claimLease("L4")), true);
  assert.equal(await A.markIngested("L4", ["item1"], 0.04), false, "no marker without the lease");
  assert.equal(A.getBatch("L4").ingest, undefined);
  assert.equal(await B.markIngested("L4", ["item1"], 0.04), true, "the holder writes it");
  assert.deepEqual(A.getBatch("L4").ingest.ids, ["item1"]);
  await B.releaseLease("L4");
});

await test("plan rules: a lease whose owner is dead is free (alive=false); a live one blocks; unsend returns the reservation", async () => {
  const R = await import("../scripts/readiness/runner.mjs");
  const lease = { owner: "gm1:pageX", until: Date.now() + 60_000 };
  assert.equal(R.leaseCheck(lease, "gm1:me", Date.now(), 60_000).ok, false, "default: the owner is alive");
  assert.equal(R.leaseCheck(lease, "gm1:me", Date.now(), 60_000, () => false).ok, true, "a dead owner's lease is free");
  const plan = { id: "p", used: 0.5, jobs: [{ id: "j1", state: "sent", reserved: 0.2, attempts: 1, sentAt: 1, sentBy: "gm1:me", seen: 1 }, { id: "j2", state: "done", reserved: 0.3 }] };
  assert.equal(R.unsend(plan, "j1"), true);
  const j = plan.jobs[0];
  assert.equal(j.state, "waiting"); assert.equal(j.reserved, 0); assert.equal(j.attempts, 0);
  assert.equal(plan.used, 0.3);
  assert.equal(j.sentBy, undefined); assert.equal(j.sentAt, undefined);
  assert.equal(R.unsend(plan, "j2"), false, "only a sent job goes back");
});

await test("poller: runs only on the jobs page; a forced check on another tab is forwarded", async () => {
  const P = await import("../scripts/batch/poller.mjs");
  lib._nodeActing(false);
  assert.equal(await P.checkBatches({ force: true }), "forwarded");
  assert.equal(await P.checkBatches(), undefined);
  lib._nodeActing(null);
});

console.log(`${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
