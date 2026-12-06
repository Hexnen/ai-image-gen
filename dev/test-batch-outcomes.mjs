// Phase 0 (F4/F25/I-2, N5/F20, F10, F18, F32, TH #6): pure rules of batch outcomes, log settling, pick window and
// budget chips; plus the call-log settling path through record.patchBatch with fake Foundry. No network.
// Run: node dev/test-batch-outcomes.mjs (from the module folder)
import assert from "node:assert/strict";
import { outcomeOf, attentionList, countStates, markSeen, diffOutcomes, timingOf, deadlineOf, describeItem, groupItems,
  subjectOf, shortDuration, reasonOf, HOUR, GEMINI_TTL_MS, LOCAL_ABANDON_MS, WARN_BEFORE_MS } from "../scripts/batch/outcome.mjs";
import { settlePlan, isStalePending, isPreflightRefusal, itemStatus } from "../scripts/batch/settle.mjs";
import { regenEstimate, paidOf, money, closeButtons, discardNoteKey, closePromptOf } from "../scripts/pick-logic.mjs";
import { budgetChips, pluralForm } from "../scripts/log-logic.mjs";

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok ${n} - ${name}`); };
const NOW = Date.UTC(2026, 10, 25, 12, 0, 0);

// ---------- outcomes ----------
await test("outcome states", () => {
  assert.equal(outcomeOf({ id: "a", status: "awaiting-pick", candidates: [{}] }, NOW).state, "pick");
  assert.equal(outcomeOf({ id: "a", status: "awaiting-pick", candidates: [] }, NOW).state, "done");
  assert.equal(outcomeOf({ id: "a", status: "done", failed: [{ id: "x", error: "e", retry: true }] }, NOW).state, "retry");
  assert.equal(outcomeOf({ id: "a", status: "done", failed: [{ id: "x", error: "Upload failed (gave up after 3 attempts)" }] }, NOW).state, "retry", "pre-W6-K record");
  assert.equal(outcomeOf({ id: "a", status: "done", failed: [{ id: "x", error: "blocked (SAFETY)" }] }, NOW).state, "partial");
  assert.equal(outcomeOf({ id: "a", status: "done" }, NOW).state, "done");
  assert.equal(outcomeOf({ id: "a", status: "error", error: "x" }, NOW).state, "error");
  assert.equal(outcomeOf({ id: "a", status: "cancelled" }, NOW).state, "cancelled");
  assert.equal(outcomeOf({ id: "a", status: "pending", provider: "openai", createdAt: NOW - HOUR }, NOW).state, "active");
  assert.equal(outcomeOf({ id: "a", status: "weird" }, NOW).state, null);
  assert.ok(outcomeOf({ id: "a", status: "awaiting-pick", candidates: [{}] }, NOW).action);
  assert.ok(!outcomeOf({ id: "a", status: "error" }, NOW).action);
});

await test("expiry: Gemini 48 h job TTL, local 72 h abandon, warn 12 h before", () => {
  const g = { id: "g", status: "pending", provider: "gemini", createdAt: NOW - 37 * HOUR };
  assert.deepEqual(deadlineOf(g), { at: g.createdAt + GEMINI_TTL_MS, kind: "gemini" });
  assert.equal(outcomeOf(g, NOW).state, "expiring", "11 h before Gemini drops it");
  assert.equal(outcomeOf({ ...g, createdAt: NOW - 35 * HOUR }, NOW).state, "active", "13 h before");
  const o = { id: "o", status: "pending", provider: "openai", createdAt: NOW - 61 * HOUR };
  assert.deepEqual(deadlineOf(o), { at: o.createdAt + LOCAL_ABANDON_MS, kind: "local" });
  assert.equal(outcomeOf(o, NOW).state, "expiring");
  assert.equal(outcomeOf({ ...o, createdAt: NOW - 59 * HOUR }, NOW).state, "active");
  assert.equal(deadlineOf({ id: "d", status: "done", createdAt: NOW }), null);
  assert.equal(WARN_BEFORE_MS, 12 * HOUR);
});

await test("attention list: action states always, info states until seen, old ones dropped", () => {
  const recs = [
    { id: "p", status: "awaiting-pick", candidates: [{}], completedAt: NOW - HOUR },
    { id: "e", status: "error", error: "x", completedAt: NOW - HOUR },
    { id: "d", status: "done", completedAt: NOW - 2 * HOUR },
    { id: "old", status: "done", completedAt: NOW - 8 * 24 * HOUR },
    { id: "run", status: "pending", provider: "openai", createdAt: NOW - HOUR }
  ];
  let list = attentionList(recs, {}, NOW);
  assert.deepEqual(list.map((x) => x.rec.id), ["p", "e", "d"], "ordered pick, error, done; old and running left out");
  assert.deepEqual(countStates(list), { counts: { pick: 1, error: 1, done: 1 }, total: 3 });
  const seen = markSeen(recs, {}, NOW);
  assert.deepEqual(seen, { e: "error", d: "done", old: "done" });
  list = attentionList(recs, seen, NOW);
  assert.deepEqual(list.map((x) => x.rec.id), ["p"], "after the window was opened only the pick stays");
  // the same batch reaching a NEW outcome is unseen again
  list = attentionList([{ id: "d", status: "done", failed: [{ id: "i", error: "e", retry: true }], completedAt: NOW }], seen, NOW);
  assert.equal(list[0].state, "retry");
  // markSeen keeps an earlier seen state of a record that is now an action state, drops ids no longer listed
  assert.deepEqual(markSeen([{ id: "e", status: "awaiting-pick", candidates: [{}] }], { e: "error", gone: "done" }, NOW), { e: "error" });
});

await test("live diff: only new non-active states", () => {
  const a = [{ id: "x", status: "pending", provider: "openai", createdAt: NOW - HOUR }];
  let d = diffOutcomes(a, {}, NOW);
  assert.equal(d.changed.length, 0);
  d = diffOutcomes([{ id: "x", status: "error", error: "boom" }], d.last, NOW);
  assert.deepEqual(d.changed.map((c) => c.state), ["error"]);
  d = diffOutcomes([{ id: "x", status: "error", error: "boom" }], d.last, NOW);
  assert.equal(d.changed.length, 0, "announced once");
});

await test("timing: submitted / expected by / overdue / finished", () => {
  const t = timingOf({ status: "pending", createdAt: NOW - 3 * HOUR }, NOW);
  assert.equal(t.ageMs, 3 * HOUR);
  assert.equal(t.expectedBy, NOW + 21 * HOUR);
  assert.equal(t.overdue, false);
  assert.equal(timingOf({ status: "pending", createdAt: NOW - 25 * HOUR }, NOW).overdue, true);
  const f = timingOf({ status: "done", createdAt: NOW - 5 * HOUR, completedAt: NOW - HOUR }, NOW);
  assert.equal(f.expectedBy, null);
  assert.equal(f.tookMs, 4 * HOUR);
  assert.equal(shortDuration(30_000), "<1 min");
  assert.equal(shortDuration(25 * 60_000), "25 min");
  assert.equal(shortDuration(3 * HOUR), "3 h");
  assert.equal(shortDuration(72 * HOUR), "3 d");
});

await test("items: actor name + kind instead of smile.p0a8de_raw, grouped", () => {
  const th = (key, r) => ({ id: `e_${r}`, target: {}, meta: { name: `${key}.${r}_raw`, caller: "moinens-talking-heads", apply: "moinens-talking-heads.expr",
    payload: { kind: "expr", key, actorUuid: "Actor.miny" } } });
  const h = { nameOf: (u) => (u === "Actor.miny" ? "Miny" : ""), kindLabel: (k, key) => `${k === "expr" ? "Mina" : k}${key ? `: ${key}` : ""}`, typeLabel: (t) => `T(${t})` };
  const d = describeItem(th("smile", "p0a8de"), h);
  assert.deepEqual(d, { name: "Miny", kind: "Mina: smile", uuid: "Actor.miny", caller: "moinens-talking-heads" });
  // actor gone: the item name is kept (never empty)
  assert.equal(describeItem(th("smile", "p0a8de"), { ...h, nameOf: () => "" }).name, "smile.p0a8de_raw");
  // a document batch with 3 versions: one group ×3, live document name, type label
  const doc = (i) => ({ id: `v${i}`, target: { uuid: "Actor.hero", field: "img" }, meta: { name: "Superhero", typeKey: "invincible.Actor.character", variant: i } });
  const g = groupItems([doc(1), doc(2), doc(3)], { nameOf: () => "Mark Grayson", typeLabel: (t) => `T(${t})` });
  assert.equal(g.length, 1);
  assert.equal(g[0].count, 3);
  assert.equal(g[0].name, "Mark Grayson");
  assert.equal(g[0].kind, "T(invincible.Actor.character)");
  assert.equal(subjectOf({ items: [th("smile", "a"), th("laugh", "b"), th("sad", "c"), th("angry", "d")] }, h), "Miny · Mina: smile, Miny · Mina: laugh, +2");
  // tile items
  assert.equal(describeItem({ id: "t", meta: { name: "Tile", tile: {} } }, {}).kind, "tile");
});

await test("reasons: record error first, then the first item error", () => {
  assert.equal(reasonOf({ error: "top", failed: [{ error: "item" }] }), "top");
  assert.equal(reasonOf({ failed: [{ id: "a" }, { error: "item" }] }), "item");
  assert.equal(reasonOf({}), "");
});

// ---------- settling (N5) ----------
const rec = (status, extra = {}) => ({ id: "B1", status, provider: "gemini", model: "m", createdAt: NOW - HOUR,
  items: [{ id: "i1", meta: { name: "A" } }, { id: "i2", meta: { name: "B" } }], ...extra });
const sub = (itemId, status = "pending") => ({ id: `s-${itemId}`, kind: "batch-submit", status, batchId: "B1", itemId, cost: 0.02, costKind: "estimated" });

await test("settle: a failed batch writes a result row per item and its submit rows stop being pending", () => {
  const plan = settlePlan(rec("error", { error: "Batch operation not found at Gemini" }), [sub("i1"), sub("i2"), { kind: "fast", id: "f" }]);
  assert.deepEqual(plan.results.map((r) => [r.itemId, r.status]), [["i1", "error"], ["i2", "error"]]);
  assert.match(plan.results[0].error, /not found at Gemini/);
  assert.deepEqual(plan.updates, [{ id: "s-i1", status: "error" }, { id: "s-i2", status: "error" }]);
});

await test("settle: cancelled / abandoned", () => {
  const plan = settlePlan(rec("cancelled", { error: "Abandoned locally." }), [sub("i1"), sub("i2")]);
  assert.deepEqual(plan.results.map((r) => r.status), ["cancelled", "cancelled"]);
  assert.deepEqual(plan.updates.map((u) => u.status), ["cancelled", "cancelled"]);
});

await test("settle: done batch with result rows only re-statuses the submit rows (ok / error per item)", () => {
  const rows = [sub("i1"), sub("i2"),
    { id: "r1", kind: "batch-result", status: "ok", batchId: "B1", itemId: "i1" },
    { id: "r2", kind: "batch-result", status: "error", batchId: "B1", itemId: "i2" }];
  const plan = settlePlan(rec("done", { failed: [{ id: "i2", error: "x" }] }), rows);
  assert.equal(plan.results.length, 0, "nothing duplicated");
  assert.deepEqual(plan.updates, [{ id: "s-i1", status: "ok" }, { id: "s-i2", status: "error" }]);
  // second run: idempotent (submit rows already settled)
  const settled = rows.map((r) => (r.kind === "batch-submit" ? { ...r, status: plan.updates.find((u) => u.id === r.id).status } : r));
  assert.deepEqual(settlePlan(rec("done"), settled), { results: [], updates: [] });
});

await test("settle: nothing while the batch is in flight; other batches untouched", () => {
  assert.deepEqual(settlePlan(rec("pending"), [sub("i1")]), { results: [], updates: [] });
  const plan = settlePlan(rec("error"), [{ ...sub("i1"), batchId: "OTHER" }]);
  assert.equal(plan.updates.length, 0);
  assert.equal(plan.results.length, 2);
  assert.equal(itemStatus(rec("awaiting-pick"), "i1", null), "ok");
});

await test("stale pending submit rows (record finished or gone) are recognised", () => {
  const recs = { A: { status: "pending" }, B: { status: "done" } };
  const of = (id) => recs[id] ?? null;
  assert.equal(isStalePending({ kind: "batch-submit", status: "pending", batchId: "A" }, of), false);
  assert.equal(isStalePending({ kind: "batch-submit", status: "pending", batchId: "B" }, of), true);
  assert.equal(isStalePending({ kind: "batch-submit", status: "pending", batchId: "C" }, of), true);
  assert.equal(isStalePending({ kind: "batch-submit", status: "ok", batchId: "C" }, of), false);
  assert.equal(isStalePending({ kind: "fast", status: "pending" }, of), false);
});

await test("F32: pre-flight refusals are not log rows; real errors and limit blocks are", () => {
  assert.ok(isPreflightRefusal({ status: "error", durationMs: 0, cost: 0, error: "No API key for OpenAI." }));
  assert.ok(isPreflightRefusal({ status: "error", durationMs: 0, error: "Empty prompt." }));
  assert.ok(isPreflightRefusal({ status: "error", durationMs: 0, error: "Too many reference images: 9 (max 8 for this model)." }));
  assert.ok(!isPreflightRefusal({ status: "error", durationMs: 812, error: "No API key for OpenAI." }), "took time: a real call");
  assert.ok(!isPreflightRefusal({ status: "blocked", durationMs: 0, error: "Daily limit" }));
  assert.ok(!isPreflightRefusal({ status: "error", durationMs: 0, error: "OpenAI HTTP 400: moderation_blocked" }));
});

// ---------- pick window (F10) ----------
await test("pick: regenerate estimate, paid, close buttons default to keep choosing", () => {
  assert.deepEqual(regenEstimate([{ cost: 0.05 }, { cost: 0.07 }]), { count: 2, cost: 0.12 });
  assert.deepEqual(regenEstimate([{ cost: 0.05 }, {}], { count: 4 }), { count: 4, cost: 0.2 });
  assert.deepEqual(regenEstimate([{}, {}]), { count: 2, cost: 0 });
  assert.deepEqual(regenEstimate([{ cost: 1 }], { count: 3, cost: 0.9 }), { count: 3, cost: 0.9 });
  assert.equal(paidOf([{ cost: 0.1 }, { cost: -1 }, {}, { cost: "0.2" }]).toFixed(2), "0.30");
  assert.equal(money(0.2104), "$0.21"); // p2fix R-14: the dialog's format (fmtMoney)
  assert.equal(money(0.0066), "$0.0066"); // 2026-12-06: under a cent four decimals (was $0.007)
  assert.equal(money(0.2104, 3), "$0.210");
  // p2fix R-4/R-7: the caller's count and estimate win, asked fresh (a function)
  let est = 0.007;
  const info = () => ({ count: 3, cost: est * 3 });
  assert.deepEqual(regenEstimate([{ cost: 0.006 }, { cost: 0.006 }], info), { count: 3, cost: 0.021 });
  est = 0.008;
  assert.equal(regenEstimate([{ cost: 0.006 }], info).cost, 0.024);
  assert.deepEqual(regenEstimate([{ cost: 0.05 }], () => { throw new Error("x"); }), { count: 1, cost: 0.05 });
  assert.equal(money(1.4), "$1.40");
  const b = closeButtons({});
  assert.equal(b.filter((x) => x.default).length, 1);
  assert.equal(b.find((x) => x.default).action, "cancel", "Enter keeps the window");
  assert.ok(!b.find((x) => x.action === "discard").default, "discard is never the default");
  assert.deepEqual(closeButtons({ handoff: true }).map((x) => x.action), ["cancel", "discard"]);
});

// ---------- budget chips (F20) ----------
await test("p4fix2 R-20: discard note says 'saved, stays' only when every version on screen is already on disk", async () => {
  const en = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../lang/en.json", import.meta.url), "utf8"));
  const pl = JSON.parse(await (await import("node:fs/promises")).readFile(new URL("../lang/pl.json", import.meta.url), "utf8"));
  assert.equal(discardNoteKey({ source: "disk", cands: [{ savedPath: "a.webp" }] }), "AIIMG.Pick.DiscardDiskNote");
  assert.equal(discardNoteKey({ source: "memory", cands: [{}] }), "AIIMG.Pick.DiscardMemoryNoteOne", "a plain Now preview: never saved");
  assert.equal(discardNoteKey({ source: "memory", cands: [{}, {}] }), "AIIMG.Pick.DiscardMemoryNote");
  assert.equal(discardNoteKey({ source: "memory", cands: [{ savedPath: "p/a.webp" }] }), "AIIMG.Pick.DiscardSavedNoteOne", "a plan's preview: on disk");
  assert.equal(discardNoteKey({ source: "memory", cands: [{ savedPath: "p/a.webp" }, { savedPath: "p/b.webp" }] }), "AIIMG.Pick.DiscardSavedNote");
  assert.equal(discardNoteKey({ source: "memory", cands: [{ savedPath: "p/a.webp" }, {}] }), "AIIMG.Pick.DiscardMemoryNote", "an 'Again' version is not on disk");
  assert.equal(discardNoteKey({ source: "memory", cands: [] }), "AIIMG.Pick.DiscardMemoryNote");
  for (const k of ["DiscardSavedNote", "DiscardSavedNoteOne", "DiscardMemoryNote", "DiscardMemoryNoteOne", "DiscardDiskNote"]) {
    assert.ok(en[`AIIMG.Pick.${k}`] && pl[`AIIMG.Pick.${k}`], `${k} in en + pl`);
  }
  assert.ok(!/never saved/i.test(en["AIIMG.Pick.DiscardSavedNote"]) && /saved/i.test(en["AIIMG.Pick.DiscardSavedNoteOne"]));
});

await test("X-close of a pick window: no 'Unsaved versions' prompt when every version is on disk (p4fix3)", async () => {
  const fs = await import("node:fs/promises");
  const en = JSON.parse(await fs.readFile(new URL("../lang/en.json", import.meta.url), "utf8"));
  const pl = JSON.parse(await fs.readFile(new URL("../lang/pl.json", import.meta.url), "utf8"));
  const saved = [{ savedPath: "p/a.webp" }, { savedPath: "p/b.webp" }];
  assert.deepEqual(closePromptOf({ source: "memory", cands: saved }), { mode: "saved", notice: "AIIMG.Pick.DiscardedKept" });
  assert.deepEqual(closePromptOf({ source: "memory", cands: [{ savedPath: "p/a.webp" }] }), { mode: "saved", notice: "AIIMG.Pick.ClosedSavedOne" });
  assert.equal(closePromptOf({ source: "memory", cands: [{ savedPath: "p/a.webp" }, {}] }).mode, "ask", "an 'Again' version is not on disk");
  assert.equal(closePromptOf({ source: "memory", cands: [{}] }).mode, "ask", "a plain Now preview still asks");
  assert.equal(closePromptOf({ source: "memory", handoff: true, cands: saved }).mode, "ask", "handoff keeps its prompt");
  assert.equal(closePromptOf({ source: "disk", cands: saved }).mode, "none");
  assert.equal(closePromptOf({ source: "memory", decided: true, cands: saved }).mode, "none");
  assert.equal(closePromptOf({ source: "memory", cands: [] }).mode, "none");
  for (const k of ["ClosedSavedOne", "DiscardedKept"]) assert.ok(en[`AIIMG.Pick.${k}`] && pl[`AIIMG.Pick.${k}`], `${k} in en + pl`);
  assert.ok(!/unsaved/i.test(en["AIIMG.Pick.ClosedSavedOne"]) && /stays saved/i.test(en["AIIMG.Pick.ClosedSavedOne"]));
});

await test("budget chips: spent + in-flight batches vs limits; 0 = no limit", () => {
  const [day, month] = budgetChips({ day: 0.4, month: 3, committed: 0.1, dailyLimit: 1, monthlyLimit: 0 });
  assert.equal(day.key, "day");
  assert.equal(day.pct, 50);
  assert.equal(Number(day.left.toFixed(2)), 0.5);
  assert.equal(day.level, "ok");
  assert.equal(month.level, "none");
  assert.equal(month.left, null);
  assert.equal(budgetChips({ day: 0.85, dailyLimit: 1 })[0].level, "near");
  const over = budgetChips({ day: 1.2, dailyLimit: 1 })[0];
  assert.equal(over.level, "over");
  assert.equal(over.pct, 100);
});

// ---------- call count word: Polish plural forms ----------
await test("call log count: Polish 1 / 2-4 / 5+ forms (wywołanie / wywołania / wywołań), English one/other", () => {
  const pl = (n) => ({ one: "wywołanie", few: "wywołania", many: "wywołań", other: "wywołania" })[pluralForm(n, "pl")];
  assert.deepEqual([0, 1, 2, 4, 5, 11, 12, 21, 22, 25, 112, 122].map(pl),
    ["wywołań", "wywołanie", "wywołania", "wywołania", "wywołań", "wywołań", "wywołań", "wywołań", "wywołania", "wywołań", "wywołań", "wywołania"]);
  assert.equal(pluralForm(1, "en"), "one"); assert.equal(pluralForm(5, "en"), "other");
  assert.equal(pluralForm(3, "pl", (f) => f !== "few"), "other", "a missing form falls back to other");
  assert.equal(pluralForm(2, "xx-not-a-lang"), "other");
});

// ---------- integration: patchBatch -> local hook -> settleBatchLog (fake Foundry) ----------
await test("integration: a batch that fails settles its log rows once", async () => {
  const store = new Map();
  const handlers = new Map();
  const files = new Map();
  let rid = 0;
  globalThis.ui = { notifications: { error() {}, warn() {}, info() {} } };
  globalThis.Hooks = {
    callAll: (name, ...a) => { for (const fn of handlers.get(name) ?? []) fn(...a); },
    on: (name, fn) => { if (!handlers.has(name)) handlers.set(name, []); handlers.get(name).push(fn); },
    off() {}
  };
  class DataField { constructor(o = {}) { Object.assign(this, o); } }
  globalThis.foundry = {
    data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField } },
    utils: { randomID: () => `id${++rid}`, getRoute: (p) => `/${p}`, escapeHTML: (s) => s, deepClone: structuredClone },
    applications: { apps: { FilePicker: { implementation: {
      async createDirectory() { throw new Error("EEXIST"); },
      async browse() { return { files: [...files.keys()] }; },
      async upload(source, dir, file) { files.set(`${dir}/${file.name}`, await file.text()); return { path: `${dir}/${file.name}`, status: "success" }; }
    } } } }
  };
  globalThis.fetch = async (url) => {
    const path = String(url).replace(/^\//, "").replace(/\?.*$/, "");
    if (!files.has(path)) return { ok: false, status: 404, text: async () => "" };
    return { ok: true, status: 200, text: async () => files.get(path) };
  };
  globalThis.game = {
    user: { id: "gm1", name: "GM", isGM: true, can: () => true },
    i18n: { has: () => false, format: (k) => k, localize: (k) => k },
    modules: new Map(),
    settings: {
      get: (ns, key) => (store.has(`${ns}.${key}`) ? structuredClone(store.get(`${ns}.${key}`)) : undefined),
      set: async (ns, key, v) => { store.set(`${ns}.${key}`, structuredClone(v)); return v; }
    }
  };
  const log = await import("../scripts/call-log.mjs");
  const record = await import("../scripts/batch/record.mjs");
  const { startSettler } = await import("../scripts/batch/index.mjs");
  log.logTuning.bakEveryMs = 0;
  await startSettler();
  const r = { id: "BX", status: "pending", provider: "gemini", model: "m", createdAt: Date.now() - 1000,
    items: [{ id: "a", target: { uuid: "Actor.1" }, meta: { name: "Hero" } }, { id: "b", target: { uuid: "Actor.1" }, meta: { name: "Hero" } }] };
  await record.putBatch(r);
  // the submit rows as batch/index.mjs writes them
  for (const id of ["a", "b"]) await log.logCall({ kind: "batch-submit", status: "pending", provider: "gemini", model: "m", batchId: "BX", itemId: id, cost: 0.02, costKind: "estimated", durationMs: 10 });
  // a pre-flight refusal reaching the log is dropped (F32)
  assert.equal(await log.logCall({ kind: "fast", status: "error", durationMs: 0, cost: 0, error: "No API key for OpenAI." }), null);
  await record.patchBatch("BX", { status: "error", error: "Batch operation not found at Gemini (expired, or the API key belongs to another project).", completedAt: Date.now() }, { onlyActive: true });
  await new Promise((res) => setTimeout(res, 30));
  await log.flushLog();
  let rows = await log.readLog();
  assert.equal(rows.length, 4, "2 submit rows + 2 result rows, no refusal row");
  assert.deepEqual(rows.filter((e) => e.kind === "batch-submit").map((e) => e.status).sort(), ["error", "error"]);
  const results = rows.filter((e) => e.kind === "batch-result");
  assert.equal(results.length, 2);
  assert.ok(results.every((e) => e.status === "error" && e.cost === 0 && e.costKind === "actual" && /not found at Gemini/.test(e.error)));
  // a later patch of the same (already settled) record does not settle again
  await record.patchBatch("BX", { note: 1 });
  await new Promise((res) => setTimeout(res, 30));
  assert.equal((await log.settleBatchLog(record.getBatch("BX"))).added, 0);
  rows = await log.readLog();
  assert.equal(rows.length, 4);
  // persisted to the month file
  const month = [...files.keys()].find((k) => /_log\/\d{4}-\d{2}\.json$/.test(k));
  assert.equal(JSON.parse(files.get(month)).length, 4);
});

console.log(`\n${n} tests passed`);
