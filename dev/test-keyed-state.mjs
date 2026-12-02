// AIG-7 (owner 2026-12-02): image history and upscale job state are stored per entry / per tile with keyed writes
// (moinen-sync S5: each write sends only its own keys, library diffPaths), and the old whole-object data is migrated on read.
// The fake server below merges dotted-path updates like Foundry (objects merged key by key, ForcedDeletion removes a key,
// last write wins per key, F4) and lets two pages hold STALE copies: both compute their write before either sees the other's.
// Run from the module folder: node dev/test-keyed-state.mjs
import assert from "node:assert/strict";

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ---------- fake Foundry: one server document, per-page copies, held broadcasts ----------
class ForcedDeletion { static create() { return new ForcedDeletion(); } }
const F = new Proxy(function () {}, { get: (_, k) => (k === "prototype" ? {} : F), construct: () => ({}), apply: () => F });
let seq = 0;
globalThis.foundry = {
  data: { fields: F, operators: { ForcedDeletion } },
  abstract: { DataModel: class {} },
  applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (c) => c, DialogV2: {} }, apps: { FilePicker: { implementation: null } } },
  utils: {
    randomID: () => `r${(++seq).toString(36).padStart(6, "0")}`, getRoute: (p) => `/${p}`, escapeHTML: (s) => String(s), deepClone: structuredClone,
    hasProperty: () => false, getProperty: () => undefined, debounce: (fn) => fn, fromUuidSync: () => null
  }
};
globalThis.game = { user: { id: "gm", isGM: true, can: () => true }, i18n: { lang: "en", has: () => false, format: (k) => k, localize: (k) => k }, modules: new Map(), settings: { get: () => undefined } };
globalThis.Hooks = { on: () => 1, off() {}, once: () => 1, callAll() {} };
globalThis.CONFIG = {};
globalThis.ui = { notifications: { notify: () => ({}), info() {}, warn() {}, error() {}, remove() {} } };

const MOD = "moinens-ai-gen";
const isPlain = (v) => !!v && typeof v === "object" && !Array.isArray(v) && !(v instanceof ForcedDeletion);
function applyPath(obj, path, v) {
  const ks = path.split(".");
  let o = obj;
  for (const k of ks.slice(0, -1)) { if (!isPlain(o[k])) o[k] = {}; o = o[k]; }
  const last = ks.at(-1);
  if (v instanceof ForcedDeletion) { delete o[last]; return; }
  if (isPlain(v)) { if (!isPlain(o[last])) o[last] = {}; for (const [k, x] of Object.entries(v)) applyPath(o[last], k, x); return; }
  o[last] = structuredClone(v);
}
const getP = (o, p) => String(p).split(".").reduce((a, k) => (a == null ? undefined : a[k]), o);

/** A server document; `page()` gives a copy that sees its own writes at once and other pages' writes only on `sync()`. */
function server(data) {
  const S = { source: structuredClone(data), writes: [] };
  S.page = () => {
    const d = {
      uuid: "Actor.a", name: "A", documentName: "Actor", _source: structuredClone(S.source),
      get img() { return this._source.img; },
      get flags() { return this._source.flags; },
      getFlag(scope, key) { return getP(this._source.flags?.[scope], key); },
      async update(upd) {
        S.writes.push(upd);
        for (const [k, v] of Object.entries(upd)) applyPath(S.source, k, v);
        // the writer's own copy gets its own change (its echo); other pages' writes only on sync()
        for (const [k, v] of Object.entries(upd)) applyPath(this._source, k, v);
        return this;
      },
      async unsetFlag(scope, key) { return this.update({ [`flags.${scope}.${key}`]: ForcedDeletion.create() }); },
      sync() { this._source = structuredClone(S.source); }
    };
    return d;
  };
  return S;
}

const H = await import("../scripts/history.mjs");
const { legacyEntryId, HISTORY_KEYED } = await import("../scripts/history-core.mjs");
const core = await import("../scripts/upscale/upscale-core.mjs");
// two pages = two instances of the flow module (each its own serial queue, like two browser tabs)
const flowA = await import("../scripts/upscale/upscale-flow.mjs?pageA");
const flowB = await import("../scripts/upscale/upscale-flow.mjs?pageB");

const legacyList = [
  { path: "v3.webp", at: 300, next: "v4.webp", source: "fast" },
  { path: "v2.webp", at: 200, next: "v3.webp", ref: "B1", source: "batch" },
  { path: "v1.webp", at: 100, next: "v2.webp" }
];

// ---------- history ----------
test("history: the old array is read as before, every entry with a stable id", () => {
  const S = server({ img: "v4.webp", flags: { [MOD]: { history: { portrait: legacyList } } } });
  const a = S.page(), b = S.page();
  const la = H.historyOf(a, "portrait"), lb = H.historyOf(b, "portrait");
  assert.deepEqual(la.map((e) => e.path), ["v3.webp", "v2.webp", "v1.webp"]);
  assert.deepEqual(la.map((e) => e.id), lb.map((e) => e.id), "two pages give an old entry the same id");
  assert.equal(la[0].id, legacyEntryId(legacyList[0]));
  assert.ok(H.hasHistory(a));
});

test("history: the first write migrates the old array to keys and drops it in the same update", async () => {
  const S = server({ img: "v4.webp", flags: { [MOD]: { history: { portrait: legacyList } } } });
  const a = S.page();
  globalThis.fromUuid = async () => a;
  await H.applyWithHistory({ uuid: a.uuid, field: "img", slot: "portrait" }, "v5.webp", { source: "fast" });
  a.sync();
  assert.equal(S.writes.length, 1, "one update");
  assert.equal(getP(S.source, `flags.${MOD}.history.portrait`), undefined, "old array gone");
  assert.equal(Object.keys(getP(S.source, `flags.${MOD}.${HISTORY_KEYED}.portrait`)).length, 4);
  assert.deepEqual(H.historyOf(a, "portrait").map((e) => e.path), ["v4.webp", "v3.webp", "v2.webp", "v1.webp"]);
  assert.equal(H.historyOf(a, "portrait")[2].ref, "B1", "entry fields kept");
  // undo from the migrated data still works
  const r = await H.undoApplied([{ uuid: a.uuid, field: "img", slot: "portrait", path: "v5.webp" }]);
  a.sync();
  assert.equal(r.restored, 1);
  assert.equal(S.source.img, "v4.webp");
});

for (const start of ["old array", "keyed"]) {
  test(`history: two pages applying at once both keep their entry (start: ${start})`, async () => {
    let flags = { [MOD]: { history: { portrait: legacyList.slice(0, 2) } } };
    if (start === "keyed") {
      const S0 = server({ img: "v3.webp", flags });
      const p = S0.page(); globalThis.fromUuid = async () => p;
      await H.applyWithHistory({ uuid: p.uuid }, "v4.webp");
      flags = S0.source.flags;
    }
    const S = server({ img: "v4.webp", flags });
    const a = S.page(), b = S.page();            // both copies taken before either write lands
    const order = [a, b];
    globalThis.fromUuid = async () => order.shift();
    await Promise.all([
      H.applyWithHistory({ uuid: a.uuid }, "fromA.webp", { source: "fast" }),
      H.applyWithHistory({ uuid: b.uuid }, "fromB.webp", { source: "batch", ref: "BB" })
    ]);
    assert.equal(S.writes.length, 2);
    a.sync(); b.sync();
    const list = H.historyOf(a, "portrait");
    // both pages replaced v4.webp: one entry per path is shown; the point is that neither write removed the other's
    // keys, so every entry the two pages kept is still stored
    const stored = Object.values(getP(S.source, `flags.${MOD}.${HISTORY_KEYED}.portrait`));
    assert.equal(stored.filter((e) => e.next === "fromA.webp").length, 1, "page A's entry stored");
    assert.equal(stored.filter((e) => e.next === "fromB.webp").length, 1, "page B's entry stored");
    assert.ok(list.some((e) => e.next === "fromA.webp" || e.next === "fromB.webp"));
    assert.ok(list.some((e) => e.path === "v2.webp"), "older entries kept");
  });
}

test("history: two pages applying to different slots / images at once: every entry shown", async () => {
  const S = server({ img: "p0.webp", prototypeToken: { texture: { src: "t0.webp" } }, flags: { [MOD]: { history: { portrait: legacyList } } } });
  const a = S.page(), b = S.page();
  const order = [a, b];
  globalThis.fromUuid = async () => order.shift();
  await Promise.all([
    H.applyWithHistory({ uuid: a.uuid, field: "img", slot: "portrait" }, "p1.webp"),
    H.applyWithHistory({ uuid: b.uuid, field: "prototypeToken.texture.src", slot: "token" }, "t1.webp")
  ]);
  a.sync();
  assert.deepEqual(H.historyOf(a, "portrait").map((e) => e.path), ["p0.webp", "v3.webp", "v2.webp", "v1.webp"]);
  assert.deepEqual(H.historyOf(a, "token").map((e) => e.path), ["t0.webp"]);
});

test("history: the whole-list write (before AIG-7) WOULD have lost one entry: the same race on the old shape", async () => {
  // control: proves the race above is real (both pages read the same list; a whole-array write keeps only the last)
  const S = server({ img: "v4.webp", flags: { [MOD]: { history: { portrait: [] } } } });
  const a = S.page(), b = S.page();
  const push = (d, next) => d.update({ [`flags.${MOD}.history.portrait`]: [{ path: "v4.webp", next, at: 1 }, ...(d.getFlag(MOD, "history.portrait") ?? [])] });
  await Promise.all([push(a, "fromA.webp"), push(b, "fromB.webp")]);
  assert.equal(getP(S.source, `flags.${MOD}.history.portrait`).length, 1);
});

// ---------- upscale job state ----------
const plan = { srcW: 100, srcH: 100, out: { width: 200, height: 200, scale: 2 }, R: 1, T: 50, O: 0, cols: [0, 1], rows: [0, 1], tiles: [0, 1, 2, 3].map((i) => ({ idx: i, name: `t${i}` })) };
const fresh = () => core.newJobState({ jobId: "job1", src: "s.webp", plan, cfg: { provider: "openai", model: "m" }, opts: {}, dir: "d/job1" });
const legacyJob = () => ({ ...fresh(), status: ["d", "p", "b", "f"], paths: ["d/t0.webp", "", "", ""], errors: ["", "", "", "boom"], spent: 0.3 });
const tgt = (doc) => ({ doc, flag: "upscale", field: "img", typeKey: "x", name: "A" });

test("upscale: old whole-object state reads the same (arrays, spent)", () => {
  const S = server({ flags: { [MOD]: { upscale: legacyJob() } } });
  const st = flowA.readState(tgt(S.page()));
  assert.deepEqual(st.status, ["d", "p", "b", "f"]);
  assert.deepEqual(st.paths, ["d/t0.webp", "", "", ""]);
  assert.deepEqual(st.errors, ["", "", "", "boom"]);
  assert.equal(st.spent, 0.3);
  assert.deepEqual(core.jobProgress(st), { total: 4, done: 1, failed: 1, pending: 1, batch: 1, complete: false });
});

test("upscale: a write on old state sends only the changed tile; old arrays stay as the fallback", async () => {
  const S = server({ flags: { [MOD]: { upscale: legacyJob() } } });
  const a = S.page();
  await flowA.updateState(tgt(a), (s) => core.withTile(s, 2, "d", { path: "d/t2.webp", cost: 0.1 }));
  const w = S.writes[0];
  assert.deepEqual(Object.keys(w).filter((k) => k.includes(".tiles")), [`flags.${MOD}.upscale.tiles.t2`]);
  assert.ok(!Object.keys(w).some((k) => /\.(status|paths|errors)$/.test(k)), "old arrays not rewritten");
  a.sync();
  const st = flowA.readState(tgt(a));
  assert.deepEqual(st.status, ["d", "p", "d", "f"]);
  assert.deepEqual(st.paths, ["d/t0.webp", "", "d/t2.webp", ""]);
  assert.equal(st.spent, 0.4);
  // a new job replaces it: no old array survives
  await flowA.updateState(tgt(a), () => null);
  await flowA.updateState(tgt(a), () => ({ ...fresh(), jobId: "job2" }));
  a.sync();
  const raw = getP(S.source, `flags.${MOD}.upscale`);
  assert.equal(raw.status, undefined);
  assert.equal(Object.keys(raw.tiles).length, 4);
  assert.deepEqual(flowA.readState(tgt(a)).status, ["p", "p", "p", "p"]);
});

for (const start of ["old object", "keyed"]) {
  test(`upscale: two pages finishing tiles at once both keep their tile and cost (start: ${start})`, async () => {
    let job = legacyJob();
    if (start === "keyed") {
      const S0 = server({});
      const p = S0.page();
      await flowA.updateState(tgt(p), () => fresh());
      job = S0.source.flags[MOD].upscale;
    }
    const S = server({ flags: { [MOD]: { upscale: job } } });
    const a = S.page(), b = S.page();   // stale copies: neither sees the other's write before its own
    await Promise.all([
      flowA.updateState(tgt(a), (s) => core.withTile(s, 1, "d", { path: "d/t1.webp", cost: 0.05 })),
      flowB.updateState(tgt(b), (s) => ({ ...core.withTile(s, 3, "d", { path: "d/t3.webp", cost: 0.07 }), batchId: "BX" }))
    ]);
    a.sync();
    const st = flowA.readState(tgt(a));
    assert.equal(st.status[1], "d", "page A's tile kept");
    assert.equal(st.status[3], "d", "page B's tile kept");
    assert.equal(st.paths[1], "d/t1.webp");
    assert.equal(st.paths[3], "d/t3.webp");
    assert.equal(st.errors[3], "");
    assert.equal(st.batchId, "BX");
    const base = start === "keyed" ? 0 : 0.3;
    assert.equal(st.spent, Math.round((base + 0.12) * 1e6) / 1e6, "both costs counted");
  });
}

test("upscale: job fields written by two pages at once both land (only changed keys travel)", async () => {
  const S0 = server({});
  const p = S0.page();
  await flowA.updateState(tgt(p), () => fresh());
  const S = server({ flags: S0.source.flags });
  const a = S.page(), b = S.page();
  await Promise.all([
    flowA.updateState(tgt(a), (s) => ({ ...s, result: "out.webp" })),
    flowB.updateState(tgt(b), (s) => core.withTile(s, 0, "f", { error: "x" }))
  ]);
  a.sync();
  const st = flowA.readState(tgt(a));
  assert.equal(st.result, "out.webp");
  assert.equal(st.status[0], "f");
  assert.equal(S.writes.every((w) => !(`flags.${MOD}.upscale` in w)), true, "no whole-object write");
});

test("upscale: stored shape round trip (toStoredJob / fromStoredJob)", () => {
  const st = core.withTile(core.withTile(fresh(), 1, "d", { path: "x", cost: 0.2 }), 2, "f", { error: "e" });
  const back = core.fromStoredJob(structuredClone(core.toStoredJob(st)));
  assert.deepEqual(back.status, st.status);
  assert.deepEqual(back.paths, st.paths);
  assert.deepEqual(back.errors, st.errors);
  assert.equal(back.spent, st.spent);
  assert.equal(back.jobId, "job1");
  assert.equal(core.fromStoredJob(null), null);
});

for (const [name, fn] of tests) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.log(`FAIL ${name}\n     ${e?.stack ?? e}`); process.exitCode = 1; }
}
console.log(`${passed} passed${process.exitCode ? `, ${tests.length - passed} failed` : ""}`);
