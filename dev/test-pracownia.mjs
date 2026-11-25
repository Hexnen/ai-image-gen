// UX phase 3 (I-1, I-14): the job registry behind Pracownia (batch records, Now runs, call log, registered sources ->
// one row shape, grouped by target, four views) and the adaptive batch poller plan. Pure; no Foundry, no network.
// Run from the module folder: node dev/test-pracownia.mjs
import assert from "node:assert/strict";
import { batchRows, nowRows, logRows, sourceRows, groupRows, viewCounts, defaultView, targetKind, groupKeyOf, viewOf,
  historySummary, ERROR_WINDOW_MS, HOUR } from "../scripts/workshop/jobs-model.mjs";
import { nextPollDelay, FAST_MS, SLOW_MS, FAST_WINDOW_MS } from "../scripts/batch/poll-plan.mjs";
import { startNowJob, listNowJobs, registerJobSource, ownedCallers, jobSource } from "../scripts/workshop/registry.mjs";

let n = 0;
const test = (name, fn) => { fn(); n++; console.log(`ok ${n} - ${name}`); };
const NOW = Date.UTC(2026, 10, 25, 12, 0, 0);
const MIN = 60_000;

const names = { "Actor.a1": "Omni-Man", "Actor.a2": "Battle Beast", "Actor.a1.Item.i1": "Miecz", "Scene.s1": "Port" };
const h = {
  nameOf: (u) => names[u] ?? "",
  imgOf: (u) => (u.startsWith("Actor.a1") ? "omni.webp" : ""),
  kindLabel: (kind, key) => (key ? `${kind}: ${key}` : kind),
  typeLabel: (k) => ({ "actor.character": "Portret", "item.weapon": "Ikona broni" }[k] ?? k)
};
const docItem = (id, uuid, typeKey = "actor.character") => ({ id, target: { uuid, field: "img" }, meta: { name: names[uuid], typeKey } });
const thItem = (id, actorUuid, kind, key) => ({ id, meta: { apply: "moinens-talking-heads", caller: "moinens-talking-heads", name: "x", payload: { actorUuid, kind, key } } });

// ---------- kinds and keys ----------
test("targetKind reads the last document of a uuid", () => {
  assert.equal(targetKind("Actor.a1"), "actor");
  assert.equal(targetKind("Actor.a1.Item.i1"), "item");
  assert.equal(targetKind("Item.x"), "item");
  assert.equal(targetKind("Scene.s1.Token.t1"), "token");
  assert.equal(targetKind("Scene.s1", { tile: true }), "tile");
  assert.equal(targetKind("Macro.m"), "macro");
  assert.equal(targetKind(""), "");
  assert.equal(targetKind("Compendium.x.y.Actor.a"), "actor");
  assert.equal(groupKeyOf({ uuid: "Actor.a1" }), "doc:Actor.a1");
  assert.equal(groupKeyOf({ caller: "moinens-talking-heads" }), "caller:moinens-talking-heads");
  assert.equal(groupKeyOf({}), "other");
  assert.equal(viewOf("expiring"), "running");
  assert.equal(viewOf("refused"), "errors");
  assert.equal(viewOf("cancelled"), "history");
});

// ---------- batch records ----------
test("pending batch: one row per target, running, check action, estimated share of the cost", () => {
  const rec = { id: "b1", status: "pending", provider: "openai", model: "gpt-image-2.5-flare", createdAt: NOW - 10 * MIN, estimatedCost: 0.3,
    items: [docItem("i1", "Actor.a1"), docItem("i2", "Actor.a1"), docItem("i3", "Actor.a2")] };
  const rows = batchRows([rec], h, NOW);
  assert.equal(rows.length, 2);
  const omni = rows.find((r) => r.group.uuid === "Actor.a1");
  assert.equal(omni.state, "running");
  assert.equal(omni.view, "running");
  assert.equal(omni.act, "check");
  assert.equal(omni.group.name, "Omni-Man");
  assert.equal(omni.group.img, "omni.webp");
  assert.equal(omni.group.kind, "actor");
  assert.equal(omni.what, "Portret");
  assert.equal(omni.count, 2);   // versions of the same image
  assert.ok(Math.abs(omni.cost - 0.2) < 1e-9);
  assert.equal(omni.costEstimated, true);
  assert.equal(omni.at, NOW - 10 * MIN);
  assert.equal(omni.timing.mode, "batch");
  assert.deepEqual(omni.ref.itemIds, ["i1", "i2"]);
});

test("awaiting pick: pick view and action, attention", () => {
  const rec = { id: "b2", status: "awaiting-pick", candidates: [{ path: "a" }, { path: "b" }], createdAt: NOW - HOUR, completedAt: NOW - 5 * MIN, cost: 0.12,
    items: [docItem("i1", "Actor.a1"), docItem("i2", "Actor.a1")] };
  const [r] = batchRows([rec], h, NOW);
  assert.equal(r.state, "pick");
  assert.equal(r.view, "pick");
  assert.equal(r.act, "pick");
  assert.equal(r.attention, true);
  assert.equal(r.costEstimated, false);
});

test("done batch with one failed target: that target is an error (or refused), the other done with undo", () => {
  const rec = { id: "b3", status: "done", createdAt: NOW - 2 * HOUR, completedAt: NOW - HOUR, cost: 0.2,
    items: [docItem("i1", "Actor.a1"), docItem("i2", "Actor.a2")], failed: [{ id: "i2", error: "Rejected by the safety system (moderation)" }] };
  const rows = batchRows([rec], { ...h, canUndo: () => true }, NOW);
  const ok = rows.find((r) => r.group.uuid === "Actor.a1");
  const bad = rows.find((r) => r.group.uuid === "Actor.a2");
  assert.equal(ok.state, "done");
  assert.equal(ok.view, "history");
  assert.equal(ok.act, "undo");
  assert.equal(bad.state, "refused");
  assert.equal(bad.view, "errors");
  assert.equal(bad.act, "retry");
  assert.match(bad.detail, /moderation/);
  assert.equal(bad.attention, true);
  // seen: the failure stays in Błędy but no longer counts for attention
  const seen = batchRows([rec], { ...h, seen: { b3: "partial" } }, NOW).find((r) => r.group.uuid === "Actor.a2");
  assert.equal(seen.attention, false);
  assert.equal(seen.view, "errors");
});

test("record error / cancelled / retry save / expiring", () => {
  const base = { createdAt: NOW - 2 * HOUR, completedAt: NOW - HOUR, items: [docItem("i1", "Actor.a1")] };
  assert.equal(batchRows([{ ...base, id: "e", status: "error", error: "expired" }], h, NOW)[0].state, "error");
  assert.equal(batchRows([{ ...base, id: "c", status: "cancelled" }], h, NOW)[0].view, "history");
  const retry = batchRows([{ ...base, id: "r", status: "done", failed: [{ id: "i1", stage: "save", error: "Upload failed" }] }], { ...h, retryableIds: () => ["i1"] }, NOW)[0];
  assert.equal(retry.state, "retry");
  assert.equal(retry.act, "retrySave");
  const exp = batchRows([{ id: "x", status: "pending", provider: "gemini", createdAt: NOW - 40 * HOUR, items: [docItem("i1", "Actor.a1")] }], h, NOW)[0];
  assert.equal(exp.state, "expiring");
  assert.equal(exp.view, "running");
  assert.equal(exp.attention, true);
});

test("Talking Heads batch items group under the actor, AI Tile under its scene", () => {
  const rec = { id: "t", status: "pending", createdAt: NOW, items: [thItem("e1", "Actor.a2", "expr", "smile"), thItem("e2", "Actor.a2", "expr", "sad")] };
  const [r] = batchRows([rec], h, NOW);
  assert.equal(r.group.name, "Battle Beast");
  assert.equal(r.caller, "moinens-talking-heads");
  assert.equal(r.what, "expr: smile, expr: sad");
  const tile = { id: "tl", status: "pending", createdAt: NOW, items: [{ id: "x", target: { uuid: "Scene.s1", field: "tile" }, meta: { name: "Dach", tile: { sceneId: "s1" } } }] };
  const [t] = batchRows([tile], h, NOW);
  assert.equal(t.group.kind, "tile");
  assert.equal(t.what, "tile");
});

test("submitting records show as running; records with no items still get a row", () => {
  const rows = batchRows([{ id: "s", status: "submitting", createdAt: NOW, items: [] }], h, NOW);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, "running");
  assert.equal(rows[0].group.key, "other");
});

// ---------- Now ----------
test("Now runs are running rows; a caller with its own source is not listed twice", () => {
  const jobs = [{ id: "n1", uuid: "Actor.a1", name: "Omni-Man", typeKey: "actor.character", count: 3, estimate: 0.12, startedAt: NOW - 20_000 },
    { id: "n2", caller: "moinens-talking-heads", typeKey: "moinens-talking-heads.expr", startedAt: NOW }];
  const rows = nowRows(jobs, { ownedCallers: new Set(["moinens-talking-heads"]) });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].view, "running");
  assert.equal(rows[0].count, 3);
  assert.equal(rows[0].costEstimated, true);
  assert.equal(rows[0].act, "open");
  assert.equal(nowRows(jobs).length, 2);
  assert.equal(nowRows(jobs)[1].act, null);
});

// ---------- call log ----------
const iso = (t) => new Date(t).toISOString();
test("log: versions of one Now run are one row; batch results of listed records are skipped; old rows are out", () => {
  const ts = iso(NOW - HOUR);
  const entries = [
    { id: "l1", kind: "fast", status: "ok", ts, docUuid: "Actor.a1", docName: "Omni-Man", typeKey: "actor.character", cost: 0.04, provider: "openai", model: "m", durationMs: 30000 },
    { id: "l2", kind: "fast", status: "ok", ts, docUuid: "Actor.a1", docName: "Omni-Man", typeKey: "actor.character", cost: 0.04 },
    { id: "l3", kind: "batch-result", status: "ok", ts: iso(NOW - 2 * HOUR), batchId: "b1", docUuid: "Actor.a2", cost: 0.02 },
    { id: "l4", kind: "batch-result", status: "ok", ts: iso(NOW - 2 * HOUR), batchId: "gone", docUuid: "Actor.a2", cost: 0.02 },
    { id: "l5", kind: "batch-submit", status: "pending", ts, docUuid: "Actor.a2" },
    { id: "l6", kind: "build", status: "ok", ts },
    { id: "l7", kind: "fast", status: "ok", ts: iso(NOW - 9 * 24 * HOUR), docUuid: "Actor.a1" }
  ];
  const rows = logRows(entries, { now: NOW, listedBatchIds: new Set(["b1"]), typeLabel: h.typeLabel, nameOf: h.nameOf });
  assert.equal(rows.length, 2);
  const run = rows.find((r) => r.group.uuid === "Actor.a1");
  assert.equal(run.count, 2);
  assert.ok(Math.abs(run.cost - 0.08) < 1e-9);
  assert.equal(run.what, "Portret");
  assert.equal(run.view, "history");
  assert.equal(run.act, "history");
  assert.deepEqual(run.ref.logIds, ["l1", "l2"]);
  assert.equal(rows.find((r) => r.group.uuid === "Actor.a2").timing.mode, "batch");
  assert.equal(historySummary(rows).runs, 2);
});

test("log: a recent Now failure is in Błędy until a later success resolves it; old ones go to Historia", () => {
  const fail = { id: "f", kind: "fast", status: "error", ts: iso(NOW - HOUR), docUuid: "Actor.a1", typeKey: "actor.character", error: "HTTP 500" };
  let [r] = logRows([fail], { now: NOW });
  assert.equal(r.view, "errors");
  assert.equal(r.act, "retry");
  assert.equal(r.detail, "HTTP 500");
  const ok = { id: "o", kind: "fast", status: "ok", ts: iso(NOW - 30 * MIN), docUuid: "Actor.a1", typeKey: "actor.character" };
  const rows = logRows([ok, fail], { now: NOW });
  r = rows.find((x) => x.id.includes(fail.ts));
  assert.equal(r.state, "error");
  assert.equal(r.view, "history");
  [r] = logRows([{ ...fail, ts: iso(NOW - ERROR_WINDOW_MS - MIN) }], { now: NOW });
  assert.equal(r.view, "history");
  [r] = logRows([{ ...fail, error: "Your request was rejected by the safety system" }], { now: NOW });
  assert.equal(r.state, "refused");
  // a module that reports its own failures (TH source) does not get them twice
  [r] = logRows([{ ...fail, docUuid: undefined, caller: "moinens-talking-heads" }], { now: NOW, ownedCallers: new Set(["moinens-talking-heads"]) });
  assert.equal(r.view, "history");
  assert.equal(r.group.key, "caller:moinens-talking-heads");
});

test("log: cap on runs", () => {
  const entries = Array.from({ length: 30 }, (_, i) => ({ id: `x${i}`, kind: "fast", status: "ok", ts: iso(NOW - i * MIN), docUuid: `Actor.z${i}` }));
  assert.equal(logRows(entries, { now: NOW, cap: 10 }).length, 10);
});

// ---------- registered sources ----------
test("source rows: states clamp, the action stays the source's own, errors draw attention", () => {
  const rows = sourceRows("moinens-talking-heads", [
    { id: "a|smile", uuid: "Actor.a2", name: "Battle Beast", what: "Mina: Uśmiech", state: "processing", actionLabel: "Otwórz pracownię" },
    { id: "a|sad", uuid: "Actor.a2", what: "Mina: Smutek", state: "refused" },
    { id: "a|x", what: "?", state: "weird", busy: true },
    null
  ]);
  assert.equal(rows.length, 3);
  assert.equal(rows[0].view, "running");
  assert.equal(rows[0].act, "source");
  assert.equal(rows[0].ref.actionLabel, "Otwórz pracownię");
  assert.equal(rows[1].view, "errors");
  assert.equal(rows[1].attention, true);
  assert.equal(rows[1].act, null);
  assert.equal(rows[2].state, "processing");
  assert.deepEqual(sourceRows("x", "nope"), []);
});

// ---------- board ----------
test("grouping: by target, groups that need the GM first, chips count rows per view", () => {
  const rows = [
    ...batchRows([{ id: "p", status: "pending", createdAt: NOW - MIN, items: [docItem("i", "Actor.a2")] }], h, NOW),
    ...batchRows([{ id: "k", status: "awaiting-pick", candidates: [{}], createdAt: NOW - HOUR, completedAt: NOW - 2 * HOUR, items: [docItem("i", "Actor.a1")] }], h, NOW),
    ...logRows([{ id: "l", kind: "fast", status: "ok", ts: iso(NOW - 3 * HOUR), docUuid: "Actor.a1", typeKey: "actor.character" }], { now: NOW })
  ];
  const all = groupRows(rows);
  assert.deepEqual(all.map((g) => g.uuid), ["Actor.a1", "Actor.a2"]);
  assert.equal(all[0].rows[0].view, "pick");
  assert.equal(all[0].rows.length, 2);
  const counts = viewCounts(rows);
  assert.deepEqual(counts, { pick: 1, running: 1, errors: 0, history: 1 });
  assert.equal(defaultView(counts), "pick");
  assert.equal(defaultView({ pick: 0, errors: 0, running: 0, history: 3 }), "history");
  assert.equal(groupRows(rows, "running").length, 1);
  assert.equal(groupRows(rows, null, { query: "omni" }).length, 1);
});

// ---------- poller ----------
test("adaptive poller: fast while a young batch is out, slow otherwise; kick starts a fast window", () => {
  assert.equal(nextPollDelay([], NOW), SLOW_MS);
  assert.equal(nextPollDelay([{ status: "pending", createdAt: NOW - 5 * MIN }], NOW), FAST_MS);
  assert.equal(nextPollDelay([{ status: "pending", createdAt: NOW - FAST_WINDOW_MS - MIN }], NOW), SLOW_MS);
  assert.equal(nextPollDelay([{ status: "cancelling", createdAt: NOW - 5 * HOUR }], NOW), FAST_MS);
  assert.equal(nextPollDelay([{ status: "done", createdAt: NOW }], NOW), SLOW_MS);
  assert.equal(nextPollDelay([{ status: "pending", createdAt: NOW - 5 * HOUR }], NOW, { kickedAt: NOW - MIN }), FAST_MS);
  assert.equal(nextPollDelay([], NOW, { kickedAt: NOW }), SLOW_MS);   // nothing out: nothing to ask about
  assert.ok(FAST_MS === 30_000 && SLOW_MS === 300_000);
});

// ---------- registry ----------
test("registry: Now jobs come and go; sources register, validate and unregister", () => {
  const end = startNowJob({ uuid: "Actor.a1", typeKey: "t", estimate: 0.1 });
  assert.equal(listNowJobs().length, 1);
  end(); end();
  assert.equal(listNowJobs().length, 0);
  assert.throws(() => registerJobSource({ id: "bad id!", list: () => [] }));
  assert.throws(() => registerJobSource({ id: "ok" }));
  const off = registerJobSource({ id: "moinens-talking-heads", list: () => [], ownsNow: true });
  assert.ok(ownedCallers().has("moinens-talking-heads"));
  assert.ok(jobSource("moinens-talking-heads"));
  off();
  assert.equal(jobSource("moinens-talking-heads"), null);
});

console.log(`\n${n} tests passed`);
