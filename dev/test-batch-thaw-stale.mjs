// aigen B2 (2026-12-01, run aigen-2026-12-01T13-31-07 and zz-aigen-b2-2026-12-01T14-21-35): a GM tab frozen in the middle of a
// batch ingest whose socket was cut during the freeze comes back with an OUT-OF-DATE copy of the batch record (it missed every
// broadcast of the sibling that took the batch over and finished it). Before the fix that copy still said "pending, my lease,
// ingested i1", and the thawed tab
//   (a) released "its" lease with a write of the WHOLE stale record (the record is one world setting): the finished batch went
//       back to "pending, i1" on the server, and the jobs tab ingested i2..i5 a second time (live trace: 8 applies, cost 0.09);
//   (b) when its fence passed on the stale copy (the lease is judged on the local copy), applied the next item and wrote a
//       marker from the stale record (double apply AND double cost).
// The fix (batch/record.mjs freshSlot): every read-modify-write of a batch slot and the ingest fence first re-read that slot from
// the server (moinen-sync D90 io.settings.refresh: a round trip on the same socket, so the copy is current) and write nothing
// while the socket is down; a lease write whose base changed meanwhile is refused (compare page+gen after the re-read).
// Node only: two pages of one GM (A = this module instance, B = a second record.mjs instance), each with its OWN copy of the
// world settings; the "server" is a third map; a cut page misses broadcasts. No network, no Foundry, no paid calls.
// Run: node dev/test-batch-thaw-stale.mjs (from the module folder)
import assert from "node:assert/strict";

// ---------- fake Foundry: one server, a copy per page ----------
const server = new Map();                      // "ns.key" -> value (the truth)
const copies = { A: new Map(), B: new Map() }; // each page's local copy (what game.settings.get reads there)
const cut = new Set();                         // pages whose socket is down / was down: they miss broadcasts
let viewer = "A";                              // the page whose code runs now (the test switches it; nothing else runs then)
const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const asPage = async (p, fn) => { const was = viewer; viewer = p; try { return await fn(); } finally { viewer = was; } };
const refreshes = [];
// the library's io as record.mjs finds it in Foundry (globalThis.MoinenSync.io, set after the imports below): online() and the
// D90 settings.refresh(key)
const testIO = {
  online: () => !cut.has(viewer),
  settings: { refresh: async (key) => { if (cut.has(viewer)) return false; refreshes.push({ page: viewer, key }); const v = server.get(key); if (v === undefined) copies[viewer].delete(key); else copies[viewer].set(key, clone(v)); return true; } }
};
globalThis.ui = { notifications: { error() {}, warn() {}, info() {} } };
globalThis.Hooks = { callAll() {}, on() {}, off() {}, once() {} };
let rid = 0;
class DataField { constructor(o = {}) { Object.assign(this, o); } }
globalThis.foundry = {
  data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField } },
  utils: { randomID: () => `id${++rid}`, getRoute: (p) => `/${p}`, escapeHTML: (s) => s, deepClone: structuredClone },
  applications: { apps: { FilePicker: { implementation: null } } }
};
const booked = { A: 0, B: 0 };
const gm = { id: "gm1", name: "GM", isGM: true, active: true, flags: {}, can: () => true, async update(ch) {
  for (const [path, v] of Object.entries(ch)) {
    if (/\.spend\./.test(path) && v && typeof v === "object") booked[viewer] = Number(v.monthCost) || 0;
    const parts = path.split("."); const last = parts.pop(); let cur = this; for (const k of parts) cur = cur[k] ??= {}; cur[last] = structuredClone(v);
  }
  return this;
} };
globalThis.game = {
  user: gm, userId: "gm1",
  i18n: { has: () => false, format: (k) => k, localize: (k) => k },
  modules: new Map(),
  users: Object.assign([gm], { get: (id) => (id === "gm1" ? gm : null), activeGM: gm }),
  settings: {
    get: (ns, key) => { const k = `${ns}.${key}`; const c = copies[viewer]; return c.has(k) ? clone(c.get(k)) : key === "optimizeImages" ? false : undefined; },
    // a write: the server stores it, the writer has its echo, every page whose socket works gets the broadcast. A write sent while
    // the writer's socket is down is buffered by socket.io and reaches the server after the reconnect (here: at once).
    set: async (ns, key, v) => {
      const k = `${ns}.${key}`;
      server.set(k, clone(v));
      for (const p of Object.keys(copies)) if (p === viewer || !cut.has(p)) copies[p].set(k, clone(v));
      return v;
    }
  }
};
// files: the external apply saves under meta.saveTo (passthrough, ifExists "reuse")
const disk = new Set();
foundry.applications.apps.FilePicker.implementation = {
  async createDirectory() { throw new Error("EEXIST: already exists"); },
  async browse(src, dir) { return { files: [...disk].filter((p) => p.startsWith(`${dir}/`)) }; },
  async upload(source, dir, file) { const path = `${dir}/${file.name}`; disk.add(path); return { path, status: "success" }; }
};
globalThis.fetch = async (url) => (String(url).includes("_log/") ? new Response("[]", { status: 404 }) : new Response("", { status: 404 }));

// ---------- the module, page A, and page B's record layer ----------
const lib = await import("../scripts/sync/lib.mjs");
const RA = await import("../scripts/batch/record.mjs");
const RB = await import(`../scripts/batch/record.mjs?pageB=${Date.now()}`);
const I = await import("../scripts/batch/ingest.mjs");
const { registerBatchApply } = await import("../scripts/batch/external.mjs");
globalThis.MoinenSync.io = testIO;
RA.tuning.verifyMs = 5; RB.tuning.verifyMs = 5;
RA.tuning.refreshMs = 300; RB.tuning.refreshMs = 300;   // how long a write waits for a socket that is down
I.ingestTuning.retryDelaysMs = [0, 0];
const applies = [];
registerBatchApply("test.thaw", ({ item, batch }) => { applies.push({ page: viewer, b: batch.id, i: item.id }); });
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]).toString("base64");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.log(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const items = (n, id) => Array.from({ length: n }, (_, k) => ({ id: `i${k + 1}`, meta: { apply: "test.thaw", name: `t-${k + 1}`, saveTo: { dir: "ai-image-gen/_t", name: `${id}-i${k + 1}.png` } } }));
const onServer = (id) => { for (const v of server.values()) if (v?.id === id) return v; return null; };
const pageOf = (R, id) => R.getBatch(id)?.lease?.page;

/**
 * B takes the batch over while A is frozen and its socket is cut: B's page declares A gone (S1), claims the lease, ingests the
 * items A had not marked yet (applies + markers + cost), finishes "done". A then thaws with a reconnected socket and its old copy.
 */
async function takeOverWhileAFrozen(id, aPage) {
  cut.add("A");
  globalThis.__aigenNodePages.delete(aPage);           // B's S1 verdict: A is gone
  await asPage("B", async () => {
    const cur = await RB.claimLease(id);
    assert.ok(cur, "B takes the lease of the frozen A");
    const done = new Set(cur.ingest?.ids ?? []);
    let cost = Number(cur.ingest?.cost) || 0;
    for (const it of cur.items) {
      if (done.has(it.id)) continue;
      applies.push({ page: "B", b: id, i: it.id });
      done.add(it.id); cost += 0.01;
      assert.equal(await RB.markIngested(id, done, cost), true);
      booked.B += 0.01;
    }
    const fin = await RB.patchBatch(id, { status: "done", applied: done.size, cost, completedAt: Date.now(), ingest: undefined, lease: undefined }, { onlyActive: true, lease: true });
    assert.equal(fin?.status, "done");
  });
  globalThis.__aigenNodePages.add(aPage);              // A thaws: the same page id talks again
  cut.delete("A");                                     // its socket is back (a reconnect: it never gets what it missed)
}

await test("thawed tab with a stale copy, fence and marker: no second apply, no second cost, the finished record stays done", async () => {
  const id = "T1";
  await asPage("A", () => RA.putBatch({ id, status: "pending", provider: "mock", createdAt: Date.now(), items: items(4, id) }));
  applies.length = 0; booked.A = 0; booked.B = 0;
  let thaw, frozen;
  const gate = new Promise((r) => { thaw = r; }), atFreeze = new Promise((r) => { frozen = r; });
  let aPage = null, st = null;
  const run = asPage("A", () => I.withLease(id, async (cur) => {
    aPage = pageOf(RA, id);
    const rows = (async function* () {
      for (const it of cur.items) {
        if (it.id === "i2") { frozen(); await gate; }   // A freezes before its 2nd row
        yield { id: it.id, b64: PNG, mime: "image/png", cost: 0.01 };
      }
    })();
    st = await I.ingestRows(cur, rows);
    if (st.lost) return;
    await I.failMissing(cur, st);
    if (!st.lost && !st.incomplete) await I.finishBatch(cur, st);
  }));
  await atFreeze;
  assert.deepEqual(applies.map((a) => a.i), ["i1"], "A applied i1 before the freeze");
  viewer = "B";
  await takeOverWhileAFrozen(id, aPage);
  viewer = "A";
  assert.equal(copies.A.get([...copies.A.keys()].find((k) => copies.A.get(k)?.id === id)).status, "pending", "A's copy is stale (the setup)");
  thaw();
  await run;
  const per = {}; for (const a of applies) per[a.i] = (per[a.i] ?? 0) + 1;
  assert.deepEqual(per, { i1: 1, i2: 1, i3: 1, i4: 1 }, `every item applied exactly once (applies ${JSON.stringify(applies)})`);
  assert.ok(Math.abs(booked.A - 0.01) < 1e-9, `A booked only its own i1 (booked ${booked.A})`);
  assert.equal(onServer(id).status, "done", "the finished record is not put back to pending on the server");
  assert.equal(onServer(id).lease, undefined);
  assert.equal(st?.lost, true, "A learns it lost the batch");
});

await test("the thawed tab's lease release (the live trace): decided on its stale copy, refused after the re-read (claim changed), the finished record is not reverted", async () => {
  const id = "T2";
  await asPage("A", () => RA.putBatch({ id, status: "pending", provider: "mock", createdAt: Date.now(), items: items(3, id) }));
  applies.length = 0;
  const cur = await asPage("A", () => RA.claimLease(id));
  assert.ok(cur);
  await asPage("A", () => RA.markIngested(id, ["i1"], 0.01));
  const aPage = pageOf(RA, id);
  await takeOverWhileAFrozen(id, aPage);
  assert.equal(onServer(id).status, "done");
  // A's ingest stopped at its fence (in the live trace: the socket was down) and withLease's finally releases the lease
  await asPage("A", () => RA.releaseLease(id).catch(() => {}));
  const s = onServer(id);
  assert.equal(s.status, "done", `still done on the server (was put back to "${s.status}" with ingest ${JSON.stringify(s.ingest?.ids)})`);
  assert.equal(s.ingest, undefined);
});

await test("a marker or lease patch while this page's socket is down is not sent (socket.io would send it later, from the old copy)", async () => {
  const id = "T3";
  await asPage("A", () => RA.putBatch({ id, status: "pending", provider: "mock", createdAt: Date.now(), items: items(1, id) }));
  assert.ok(await asPage("A", () => RA.claimLease(id)));
  cut.add("A");
  assert.equal(await asPage("A", () => RA.markIngested(id, ["i1"], 0.01)), false, "no marker while offline");
  assert.equal(onServer(id).ingest, undefined, "nothing reached the server");
  assert.equal(await asPage("A", () => RA.patchBatch(id, { status: "done" }, { onlyActive: true, lease: true })), null, "a lease patch while offline writes nothing");
  cut.delete("A");
  await asPage("A", () => RA.releaseLease(id));
  assert.equal(onServer(id).lease, undefined, "online again: the release lands");
});

await test("node without the library io (other tests): writes go through unchanged", async () => {
  const io = globalThis.MoinenSync.io; globalThis.MoinenSync.io = null;
  try {
    const id = "T4";
    await asPage("A", () => RA.putBatch({ id, status: "pending", provider: "mock", createdAt: Date.now(), items: items(1, id) }));
    assert.ok(await asPage("A", () => RA.claimLease(id)));
    assert.equal(await asPage("A", () => RA.markIngested(id, ["i1"], 0.01)), true);
    await asPage("A", () => RA.releaseLease(id));
    assert.equal(onServer(id).lease, undefined);
  } finally { globalThis.MoinenSync.io = io; }
});

void lib;
console.log(`${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
