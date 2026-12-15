// P20 [W7] / D160-D161 (sync-primitives.md §22): every item of a batch is applied exactly once and its cost booked exactly once when
// the ingesting tab crashes or freezes at the worst moment and a sibling tab takes the batch over. Live: harness suite "aigen"
// --only B2,B3 (B3 booked 0.04 of 0.05 in 4/4 runs: crash between the item's marker and its cost; B2 applied i3 twice in 1/4 runs:
// freeze between the apply and the marker).
// Node only: two pages of one GM. Page A = the module's ingest.mjs + record.mjs; page B = a second record.mjs instance AND a second
// ingest.mjs instance bound to it (loaded from its source with its "./record.mjs" import pointed at B's record instance), each page
// with its own copy of the world settings; the "server" is a third map; a cut page misses broadcasts. No network, no paid calls.
// Run: node dev/test-batch-exactly-once.mjs (from the module folder)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const server = new Map();
const copies = { A: new Map(), B: new Map() };
const cut = new Set();
let viewer = "A";
const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const testIO = {
  online: () => !cut.has(viewer),
  settings: { refresh: async (key) => { if (cut.has(viewer)) return false; const v = server.get(key); if (v === undefined) copies[viewer].delete(key); else copies[viewer].set(key, clone(v)); return true; } }
};
globalThis.ui = { notifications: { error() {}, warn() {}, info() {} } };
globalThis.Hooks = { callAll() {}, on() {}, off() {}, once() {} };
let rid = 0;
class DataField { constructor(o = {}) { Object.assign(this, o); } }
class ForcedDeletion { static create() { return new ForcedDeletion(); } }
globalThis.foundry = {
  data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField }, operators: { ForcedDeletion } },
  utils: { randomID: () => `id${++rid}`, getRoute: (p) => `/${p}`, escapeHTML: (s) => s, deepClone: structuredClone },
  applications: { apps: { FilePicker: { implementation: null } } }
};
// the GM user (one document; its flag writes merge dotted keys like Foundry). hangCost: a page whose next spend write never
// returns (the tab crashed right before / while it booked the cost)
const hangCost = new Map();   // page -> resolve() called when it reaches the write
const gm = { id: "gm1", name: "GM", isGM: true, active: true, flags: {}, can: () => true, async update(ch) {
  if (hangCost.has(viewer) && Object.keys(ch).some((p) => /\.spend\./.test(p))) { hangCost.get(viewer)(); return new Promise(() => {}); }
  for (const [p, v] of Object.entries(ch)) {
    const parts = p.split("."); const last = parts.pop(); let cur = this; for (const k of parts) cur = cur[k] ??= {};
    if (v instanceof ForcedDeletion) delete cur[last]; else cur[last] = structuredClone(v);
  }
  return this;
}, updateSource(ch) {   // Foundry: merge into the local copy, no write, no hooks
  const merge = (t, v) => { for (const [k, x] of Object.entries(v)) { if (x && typeof x === "object" && !Array.isArray(x)) merge(t[k] ??= {}, x); else t[k] = structuredClone(x); } };
  merge(this, ch);
} };
globalThis.game = {
  user: gm, userId: "gm1",
  i18n: { has: () => false, format: (k) => k, localize: (k) => k },
  modules: new Map(),
  users: Object.assign([gm], { get: (id) => (id === "gm1" ? gm : null), activeGM: gm }),
  settings: {
    get: (ns, key) => { const k = `${ns}.${key}`; const c = copies[viewer]; return c.has(k) ? clone(c.get(k)) : key === "optimizeImages" ? false : undefined; },
    set: async (ns, key, v) => {
      const k = `${ns}.${key}`;
      server.set(k, clone(v));
      for (const p of Object.keys(copies)) if (p === viewer || !cut.has(p)) copies[p].set(k, clone(v));
      return v;
    }
  }
};
const disk = new Set();
const hangUpload = new Map();   // page -> {reached, gate}: that page's next upload waits (the tab froze while saving the file)
foundry.applications.apps.FilePicker.implementation = {
  async createDirectory() { throw new Error("EEXIST: already exists"); },
  async browse(src, dir) { return { files: [...disk].filter((p) => p.startsWith(`${dir}/`)) }; },
  async upload(source, dir, file) {
    const h = /\.png$/.test(file.name) ? hangUpload.get(viewer) : null;   // an image, not the call log
    if (h) { hangUpload.delete(viewer); h.reached(); await h.gate; }
    const p = `${dir}/${file.name}`; disk.add(p); return { path: p, status: "success" };
  }
};
globalThis.fetch = async (url) => (String(url).includes("_log/") ? new Response("[]", { status: 404 }) : new Response("", { status: 404 }));

// ---------- page A (the module) and page B (its own record + ingest instances) ----------
const here = path.dirname(fileURLToPath(import.meta.url));
const batchDir = path.resolve(here, "../scripts/batch");
const tag = Date.now();
const RA = await import("../scripts/batch/record.mjs");
const recordB = `${pathToFileURL(path.join(batchDir, "record.mjs")).href}?pageB=${tag}`;
const RB = await import(recordB);
const IA = await import("../scripts/batch/ingest.mjs");
const limitsB = `${pathToFileURL(path.resolve(batchDir, "../limits.mjs")).href}?pageB=${tag}`;   // B's own cost queue
const src = readFileSync(path.join(batchDir, "ingest.mjs"), "utf8").replace(/from "(\.\.?\/[^"]+)"/g, (m, spec) =>
  `from "${spec === "./record.mjs" ? recordB : spec === "../limits.mjs" ? limitsB : pathToFileURL(path.resolve(batchDir, spec)).href}"`);
const IB = await import(`data:text/javascript;base64,${Buffer.from(src).toString("base64")}`);
const { registerBatchApply } = await import("../scripts/batch/external.mjs");
const { MODULE_ID } = await import("../scripts/constants.mjs");
globalThis.MoinenSync.io = testIO;
for (const R of [RA, RB]) { R.tuning.verifyMs = 5; R.tuning.refreshMs = 300; }
IA.ingestTuning.retryDelaysMs = [0, 0]; IB.ingestTuning.retryDelaysMs = [0, 0]; IA.ingestTuning.noHandlerWaitMs = 0; IB.ingestTuning.noHandlerWaitMs = 0;
(await import("../scripts/sync/doc-write.mjs")).writeTuning.ms = 400;   // a crashed page's hung write gives up quickly (the test goes on)

const applies = [];
let onApply = null;   // (page, itemId) -> optional promise the handler waits on (a freeze right after the side effect)
registerBatchApply("test.once", async ({ item, batch }) => {
  const page = viewer;
  applies.push({ page, b: batch.id, i: item.id });
  if (onApply) await onApply(page, item.id);
});
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString("base64");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.log(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const items = (n, id) => Array.from({ length: n }, (_, k) => ({ id: `i${k + 1}`, meta: { apply: "test.once", name: `t-${k + 1}`, saveTo: { dir: "ai-image-gen/_t", name: `${id}-i${k + 1}.png` } } }));
const onServer = (id) => { for (const v of server.values()) if (v?.id === id) return v; return null; };
const spent = () => Object.values(gm.flags?.[MODULE_ID]?.spend ?? {}).reduce((s, x) => s + (Number(x?.monthCost) || 0), 0);
const perItem = (id) => { const per = {}; for (const a of applies) if (a.b === id) per[a.i] = (per[a.i] ?? 0) + 1; return per; };
const rowsOf = (cur) => (async function* () { for (const it of cur.items) yield { id: it.id, b64: PNG, mime: "image/png", cost: 0.01 }; })();
/** one ingest pass, as the providers run it (openai.mjs / gemini.mjs check) */
const ingest = (I, id) => I.withLease(id, async (cur) => {
  const st = await I.ingestRows(cur, rowsOf(cur));
  if (st.lost) return;
  await I.failMissing(cur, st);
  if (!st.lost && !st.incomplete) await I.finishBatch(cur, st);
});
/** page A is gone for its siblings (S1 declared it dead) and its socket is cut; B ingests the batch to the end */
async function takeOver(id) {
  cut.add("A");
  globalThis.__aigenNodePages.delete(RA.leasePageId());
  viewer = "B";
  assert.equal(await IB.withLease(id, async (cur) => {
    const st = await IB.ingestRows(cur, rowsOf(cur));
    assert.ok(!st.lost, "B keeps the batch");
    await IB.failMissing(cur, st);
    await IB.finishBatch(cur, st);
  }), true, "B takes the lease of the dead / frozen A");
  assert.equal(onServer(id)?.status, "done", "B finished the batch");
}
const fresh = async (id, n) => {
  applies.length = 0; onApply = null; hangCost.clear(); hangUpload.clear(); cut.clear();
  globalThis.__aigenNodePages.add(RA.leasePageId());
  gm.flags = {};
  viewer = "A";
  await RA.putBatch({ id, status: "pending", provider: "mock", createdAt: Date.now(), items: items(n, id) });
};

await test("B3: A crashes after i1's marker, before its cost: the sibling finishes, every item once, cost booked once (0.03)", async () => {
  const id = "E1";
  await fresh(id, 3);
  let reached; const atCost = new Promise((r) => { reached = r; });
  hangCost.set("A", reached);
  ingest(IA, id).catch(() => {});           // A: applies i1, writes its marker, then dies in the cost write
  await atCost;
  assert.deepEqual(RA.getBatch(id)?.ingest?.ids, ["i1"], "the setup: i1's marker is on the record");
  await takeOver(id);
  assert.deepEqual(perItem(id), { i1: 1, i2: 1, i3: 1 }, `every item applied exactly once (${JSON.stringify(applies)})`);
  assert.ok(Math.abs(spent() - 0.03) < 1e-9, `cost booked once in all: 0.03 (booked ${spent()})`);
});

await test("B2: A freezes right after applying i2 (before its marker); B takes over: i2 is not applied again, cost 0.03, A stops after the thaw", async () => {
  const id = "E2";
  await fresh(id, 3);
  let thaw, frozen; const gate = new Promise((r) => { thaw = r; }), atFreeze = new Promise((r) => { frozen = r; });
  onApply = (page, i) => (page === "A" && i === "i2" ? (frozen(), gate) : null);
  const run = ingest(IA, id);
  await atFreeze;
  await takeOver(id);
  onApply = null;
  viewer = "A"; cut.delete("A"); globalThis.__aigenNodePages.add(RA.leasePageId());
  thaw();
  await run;
  assert.deepEqual(perItem(id), { i1: 1, i2: 1, i3: 1 }, `every item applied exactly once (${JSON.stringify(applies)})`);
  assert.ok(Math.abs(spent() - 0.03) < 1e-9, `cost booked once in all: 0.03 (booked ${spent()})`);
  assert.equal(onServer(id).status, "done", "the record stays done after A's thaw");
});

await test("B2b: A freezes while saving i2's file (before the apply); B applies i2; after the thaw A does not apply it (no fence-less apply)", async () => {
  const id = "E3";
  await fresh(id, 3);
  let thaw, frozen; const gate = new Promise((r) => { thaw = r; }), atFreeze = new Promise((r) => { frozen = r; });
  const run = (async () => {
    // A's i1 goes through; its i2 upload waits
    onApply = (page, i) => { if (page === "A" && i === "i1") hangUpload.set("A", { reached: frozen, gate }); return null; };
    await ingest(IA, id);
  })();
  await atFreeze;
  onApply = null;
  await takeOver(id);
  viewer = "A"; cut.delete("A"); globalThis.__aigenNodePages.add(RA.leasePageId());
  thaw();
  await run;
  assert.deepEqual(perItem(id), { i1: 1, i2: 1, i3: 1 }, `every item applied exactly once (${JSON.stringify(applies)})`);
  assert.ok(Math.abs(spent() - 0.03) < 1e-9, `cost booked once in all: 0.03 (booked ${spent()})`);
});

await test("an apply intent of THIS page whose confirmation never came (no side effect called here) is applied, not skipped", async () => {
  const id = "E4";
  await fresh(id, 1);
  const cur = await RA.claimLease(id);
  assert.ok(cur);
  // the record says "applying i1 by this page", but this page never called the side effect (e.g. the intent write timed out)
  assert.equal(await RA.markIngested(id, [], 0, [], [], { applying: { id: "i1", page: RA.leasePageId(), path: null } }), true);
  await RA.releaseLease(id);
  await ingest(IA, id);
  assert.deepEqual(perItem(id), { i1: 1 });
  assert.ok(Math.abs(spent() - 0.01) < 1e-9, `booked ${spent()}`);
});

await test("bughunt6: a page without the item's handler (module off / stale tab) burns no attempt: the item waits, a page with it applies it", async () => {
  const id = "E5";
  await fresh(id, 1);
  await RA.patchBatch(id, { items: [{ id: "i1", meta: { apply: "test.late", name: "late", saveTo: { dir: "ai-image-gen/_t", name: `${id}-i1.png` } } }] });
  const run = () => IA.withLease(id, async (cur) => {
    const st = await IA.ingestRows(cur, rowsOf(cur));
    if (st.lost) return;
    await IA.failMissing(cur, st);
    if (!st.lost && !st.incomplete) await IA.finishBatch(cur, st);
  });
  for (let k = 0; k < 5; k++) await run();   // before: the 3rd check settled it failed ("gave up after 3 attempts")
  const rec = onServer(id);
  assert.equal(rec.status, "pending", `still waiting (${rec.status}: ${JSON.stringify(rec.failed ?? rec.ingest?.failed)})`);
  assert.ok(!(rec.ingest?.ids ?? []).includes("i1"), "not settled");
  assert.ok(!rec.ingest?.attempts?.i1, `no attempt counted (${JSON.stringify(rec.ingest?.attempts)})`);
  const got = [];
  const off = registerBatchApply("test.late", async (a) => { got.push(a.item.id); });
  await run();
  off();
  assert.deepEqual(got, ["i1"], "applied once the handler is there");
  assert.equal(onServer(id).status, "done");
  assert.deepEqual(onServer(id).failed ?? [], []);
});

await test("keyed item cost: booked twice (two pages, a repeat) = once; getUsage counts it once", async () => {
  const LA = await import("../scripts/limits.mjs");
  const LB = await import(limitsB);
  gm.flags = {}; hangCost.clear(); viewer = "A";
  await LA.bookItemCosts("K1", { i1: 0.02, i2: 0.03 });
  await LB.bookItemCosts("K1", { i1: 0.02 });
  gm.flags[MODULE_ID].spend[LA.itemShareKey("K1", "i2")] = undefined; delete gm.flags[MODULE_ID].spend[LA.itemShareKey("K1", "i2")];
  await LB.bookItemCosts("K1", { i2: 0.03 });    // missing from the copy: written again with the same key
  await LA.bookItemCosts("K1", { i2: 0.03 });
  assert.ok(Math.abs(spent() - 0.05) < 1e-9, `booked ${spent()}`);
  assert.ok(Math.abs(LA.getUsage().month - 0.05) < 1e-9, JSON.stringify(LA.getUsage()));
  assert.notEqual(LA.itemShareKey("a.b", "c"), LA.itemShareKey("a", "b.c"));
  assert.ok(!LA.itemShareKey("x.y", "i.1").includes("."), "no dot in a flag key");
});

await test("a stale page re-reads the spend flags once per socket epoch (a keyed share written while it was cut is not lost to its view)", async () => {
  const LA = await import("../scripts/limits.mjs");
  const p2 = (n) => String(n).padStart(2, "0"), d = new Date(), month = `${d.getFullYear()}-${p2(d.getMonth() + 1)}`;
  gm.flags = { [MODULE_ID]: { spend: { [LA.itemShareKey("S1", "i1")]: { day: `${month}-01`, dayCost: 0.01, month, monthCost: 0.01 } } } };
  const onSrv = structuredClone(gm.flags); onSrv[MODULE_ID].spend[LA.itemShareKey("S0", "i9")] = { day: `${month}-01`, dayCost: 0.04, month, monthCost: 0.04 };
  let gets = 0;
  const deps = { stale: () => true, epoch: () => 7, get: async () => { gets++; return { flags: structuredClone(onSrv) }; } };
  assert.ok(Math.abs(LA.getUsage().month - 0.01) < 1e-9, "the setup: the copy misses a share");
  assert.equal(await LA.resyncSpend(deps), true);
  assert.ok(Math.abs(LA.getUsage().month - 0.05) < 1e-9, JSON.stringify(LA.getUsage()));
  assert.equal(await LA.resyncSpend(deps), false, "once per epoch");
  assert.equal(gets, 1);
  assert.equal(await LA.resyncSpend({ ...deps, stale: () => false, epoch: () => 8 }), false, "a fresh page reads nothing");
});

console.log(`${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
