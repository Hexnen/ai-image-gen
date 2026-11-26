// UX phase 3 (I-1, I-14): the job registry behind Pracownia (batch records, Now runs, call log, registered sources ->
// one row shape, grouped by target, four views) and the adaptive batch poller plan. Pure; no Foundry, no network.
// Run from the module folder: node dev/test-pracownia.mjs
import assert from "node:assert/strict";
import { batchRows, nowRows, logRows, sourceRows, foldPlanFailures, row, groupRows, viewCounts, defaultView, targetKind, groupKeyOf, viewOf,
  historySummary, historyFrom, historyFromDate, ERROR_WINDOW_MS, HOUR } from "../scripts/workshop/jobs-model.mjs";
import { spentOf } from "../scripts/log-logic.mjs";
import { nextPollDelay, FAST_MS, SLOW_MS, FAST_WINDOW_MS } from "../scripts/batch/poll-plan.mjs";
import { startNowJob, listNowJobs, registerJobSource, ownedCallers, jobSource, cancelNowJob } from "../scripts/workshop/registry.mjs";
import * as R from "../scripts/readiness/runner.mjs";
import { orderPlan, cleanSpec } from "../scripts/readiness/plan.mjs";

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

test("bugfix H-01: a failed Teraz token run keeps its slot and placed token on the row", () => {
  const fail = { id: "f", kind: "fast", status: "error", ts: iso(NOW - HOUR), docUuid: "Actor.a1", typeKey: "sys.Actor.npc.token", target: "token", tokenUuid: "Scene.s.Token.t", error: "moderation_blocked" };
  const [r] = logRows([fail], { now: NOW });
  assert.equal(r.act, "retry");
  assert.equal(r.ref.target, "token");
  assert.equal(r.ref.tokenUuid, "Scene.s.Token.t");
  assert.equal(r.ref.typeKey, "sys.Actor.npc.token");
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

test("p4fix R-08: a plan's failure and the owner's own row for it are ONE row; the free save stays as a second button", () => {
  const since = NOW - 10 * MIN;
  const plan = sourceRows("moinens-ai-gen.plans", [
    { id: "job:p:a|portrait", uuid: "Actor.a", what: "Portrait", state: "error", detail: "failed", actionLabel: "Decide…", primary: true, fold: { uuid: "Actor.a", since } }
  ]);
  const owner = row({ id: "batch:B1:Actor.a", source: "batch", state: "retry", uuid: "Actor.a", at: since + MIN, ref: { batchId: "B1" } });
  const nowFail = row({ id: "log:x", source: "log", state: "error", uuid: "Actor.a", at: since + 2 * MIN });
  const older = row({ id: "log:old", source: "log", state: "error", uuid: "Actor.a", at: since - 3 * 60 * MIN });   // a failure of its own, long before
  const other = row({ id: "log:b", source: "log", state: "error", uuid: "Actor.b", at: since + MIN });
  const running = row({ id: "batch:B2:Actor.a", source: "batch", state: "running", uuid: "Actor.a", at: since + MIN });
  const rows = [owner, nowFail, older, other, running, ...plan];
  Object.defineProperty(rows, "logEntries", { value: [1], enumerable: false });
  const out = foldPlanFailures(rows);
  assert.equal(out, rows, "in place (keeps logEntries)");
  assert.deepEqual(out.map((r) => r.id).sort(), ["batch:B2:Actor.a", "log:b", "log:old", "src:moinens-ai-gen.plans:job:p:a|portrait"]);
  const p = out.find((r) => r.ref.fold);
  assert.deepEqual(p.ref.alt, { act: "retrySave", batchId: "B1" });
  assert.equal(p.act, "source", "the plan's decision is the row's action (its retry shows the price, never the default)");
  // no plan failure: nothing changes
  const plain = [row({ id: "log:z", source: "log", state: "error", uuid: "Actor.a", at: NOW })];
  assert.equal(foldPlanFailures(plain).length, 1);
});

// ---------- board ----------
test("bugfix H-05: a failure the GM decided in a plan (paid again / skipped) never comes back in Błędy", () => {


  const sp = (a, col, deps) => cleanSpec({ column: col, module: "th", actorUuid: a, actorName: a, deps, count: 1, mode: "batch", est: { cost: 0.1, low: 0.1, source: "learned" } });
  const plan = R.newPlan({ id: "p", now: NOW - 3 * HOUR, jobs: orderPlan([sp("Actor.a", "anchor", []), sp("Actor.b", "anchor", [])], () => "missing").jobs });
  const sent = NOW - 2 * HOUR;
  for (const id of ["Actor.a|anchor", "Actor.b|anchor"]) { R.markSent(plan, id, { cost: 0.1, now: sent }); R.markFailed(plan, id, "failed", sent + 30 * MIN); }
  // the owner's failure rows (the TH partia record), one per actor
  const owner = (u) => row({ id: `batch:B1:${u}`, source: "batch", state: "error", uuid: u, at: sent + 20 * MIN, act: "retry", attention: true, ref: { batchId: "B1" } });
  R.retry(plan, "Actor.a|anchor", NOW - HOUR);          // Zapłać ponownie i spróbuj
  R.skipJob(plan, "Actor.b|anchor", NOW - HOUR);        // Pomiń to
  R.markSent(plan, "Actor.a|anchor", { cost: 0.1, now: NOW - HOUR + MIN });
  R.observe(plan, () => ({ state: "ready" }), NOW - 30 * MIN);   // the new anchor landed: the job is done, no fold any more
  const settled = R.settledFailures([plan]);
  assert.equal(settled.length, 2);
  const rows = foldPlanFailures([owner("Actor.a"), owner("Actor.b"), row({ id: "log:new", source: "log", state: "error", uuid: "Actor.a", at: NOW - 5 * MIN })], settled);
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  assert.equal(by["batch:B1:Actor.a"].view, "history", "paid again: the old row is settled");
  assert.equal(by["batch:B1:Actor.b"].view, "history", "skipped: the old row is settled");
  assert.equal(by["batch:B1:Actor.a"].attention, false);
  assert.equal(by["log:new"].view, "errors", "a NEW failure after the decision still shows");
  assert.equal(viewCounts(rows).errors, 1);
  // cancelling the rest settles too; a job that never failed settles nothing
  const p2 = R.newPlan({ id: "q", now: NOW, jobs: orderPlan([sp("Actor.c", "anchor", [])], () => "missing").jobs });
  R.cancelPlan(p2, NOW);
  assert.equal(R.settledFailures([p2]).length, 0);
});

test("bugfix H-11: one refused picture of a TH partia is ONE Błędy row, named by the item, timed as a partia", () => {
  const rec = { id: "BX", status: "done", createdAt: NOW - HOUR, completedAt: NOW - 30 * MIN, cost: 0.2,
    items: [thItem("u", "Actor.a1", "expr", "Uśmiech"), thItem("z", "Actor.a1", "expr", "Złość")],
    failed: [{ id: "z", error: "moderation_blocked" }] };
  const batch = batchRows([rec], h, NOW);
  assert.equal(batch.length, 1);
  assert.equal(batch[0].state, "partial");
  assert.ok(!/Uśmiech/.test(batch[0].what), `the partia row names only what failed: ${batch[0].what}`);
  // TH's own row for the refused key (jobs-source thJobRows with progressFrom)
  const src = sourceRows("moinens-talking-heads", [{ id: "Actor.a1|Złość", uuid: "Actor.a1", name: "Omni-Man", kind: "actor", what: "Mina: Złość",
    state: "refused", detail: "Odrzucona", actionLabel: "Otwórz miny", mode: "batch", at: NOW - 30 * MIN,
    fold: { uuid: "Actor.a1", since: NOW - 30 * MIN, batchId: "BX" } }]);
  assert.equal(src[0].timing.mode, "batch", "a partia, not teraz");
  // another partia's failure for the same actor and a Now failure stay
  const other = batchRows([{ ...rec, id: "BY", failed: [{ id: "u", error: "HTTP 500" }, { id: "z", error: "HTTP 500" }] }], h, NOW);
  const rows = foldPlanFailures([...batch, ...src, ...other], []);
  const errors = rows.filter((r) => r.view === "errors");
  assert.deepEqual(errors.map((r) => r.id).sort(), ["batch:BY:Actor.a1", "src:moinens-talking-heads:Actor.a1|Złość"].sort());
  // a plan's fold still absorbs the owner's row (one failure, the plan's decision)
  const planRow = row({ id: "plan:p:Actor.a1|anchor", source: "readiness", state: "error", uuid: "Actor.a1", at: NOW - 10 * MIN, act: "source",
    ref: { fold: { uuid: "Actor.a1", since: NOW - 2 * HOUR } } });
  const rows2 = foldPlanFailures([planRow, ...batchRows([rec], h, NOW), ...sourceRows("moinens-talking-heads", [{ id: "k", uuid: "Actor.a1", what: "Mina: Złość", state: "refused",
    mode: "batch", at: NOW - 30 * MIN, fold: { uuid: "Actor.a1", since: NOW - 30 * MIN, batchId: "BX" } }])], []);
  assert.deepEqual(rows2.filter((r) => r.view === "errors").map((r) => r.id), ["plan:p:Actor.a1|anchor"]);
});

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

// ---------- phase 3 review fixes (p3fix) ----------
test("R-01: undo is asked per target (the row's own items), not for the whole record", () => {
  const rec = { id: "u1", status: "done", createdAt: NOW - 2 * HOUR, completedAt: NOW - HOUR, cost: 0.2,
    items: [docItem("i1", "Actor.a1"), docItem("i2", "Actor.a2")] };
  const asked = [];
  // only Actor.a1's item can still be undone
  const rows = batchRows([rec], { ...h, canUndo: (r, ids) => { asked.push(ids); return ids.includes("i1"); } }, NOW);
  assert.deepEqual(asked.map((x) => x.join()).sort(), ["i1", "i2"]);
  assert.equal(rows.find((r) => r.group.uuid === "Actor.a1").act, "undo");
  assert.equal(rows.find((r) => r.group.uuid === "Actor.a2").act, "history");
  assert.deepEqual(rows.find((r) => r.group.uuid === "Actor.a1").ref.itemIds, ["i1"]);
});

test("R-02: cancelled / failed batches never show their reserved estimate as spend; running work shows it as an estimate", () => {
  const base = { createdAt: NOW - 3 * HOUR, completedAt: NOW - 2 * HOUR, estimatedCost: 0.5, items: [docItem("i1", "Actor.a1")] };
  const [c] = batchRows([{ ...base, id: "c1", status: "cancelled" }], h, NOW);
  assert.equal(c.cost, 0);
  assert.equal(c.spent, 0);
  assert.equal(c.charge, "none");
  assert.equal(c.act, "retry");   // R-12: the natural next step
  const [e] = batchRows([{ ...base, id: "e1", status: "error", error: "boom" }], h, NOW);
  assert.equal(e.spent, 0);
  assert.equal(e.charge, "none");
  // a failed batch whose ingest booked something costs exactly that
  const [e2] = batchRows([{ ...base, id: "e2", status: "error", ingest: { cost: 0.03 } }], h, NOW);
  assert.ok(Math.abs(e2.spent - 0.03) < 1e-9);
  assert.equal(e2.charge, "spent");
  const [p] = batchRows([{ ...base, id: "p1", status: "pending", completedAt: undefined, createdAt: NOW - 5 * MIN }], h, NOW);
  assert.equal(p.charge, "estimate");
  assert.equal(p.cost, 0.5);
  assert.equal(p.spent, 0);
  const sum = historySummary([c, e, e2, p]);
  assert.equal(sum.runs, 1);   // only the cancelled one is history
  assert.equal(sum.cost, 0);
  // groups add spend, not reservations
  const [g] = groupRows([c, e2].map((r) => ({ ...r, view: "history" })), "history");
  assert.ok(Math.abs(g.cost - 0.03) < 1e-9);
});

test("R-03: limit-blocked attempts are 'stopped by a limit' in Historia, cost nothing, and offer the limits", () => {
  const ts = iso(NOW - 10 * MIN);
  const log = [
    { id: "x1", kind: "limit-blocked", status: "blocked", ts, docUuid: "Actor.a1", typeKey: "actor.character", cost: 0.4, costKind: "estimated", error: "Monthly limit" },
    { id: "x2", kind: "fast", status: "cancelled", ts: iso(NOW - 20 * MIN), docUuid: "Actor.a2", typeKey: "actor.character", cost: 0.04, costKind: "estimated", error: "Cancelled." },
    { id: "x3", kind: "fast", status: "error", ts: iso(NOW - 30 * MIN), docUuid: "Actor.a2", typeKey: "item.weapon", cost: 0.01, costKind: "actual", error: "no image" },
    { id: "x4", kind: "fast", status: "ok", ts: iso(NOW - 40 * MIN), docUuid: "Actor.a1", typeKey: "item.weapon", cost: 0.05, costKind: "estimated" },
    { id: "x5", kind: "batch-submit", status: "pending", ts, docUuid: "Actor.a1", cost: 0.3, costKind: "estimated" }
  ];
  const rows = logRows(log, { now: NOW, typeLabel: h.typeLabel });
  const blocked = rows.find((r) => r.ref.logIds.includes("x1"));
  assert.equal(blocked.state, "blocked");
  assert.equal(blocked.view, "history");
  assert.equal(blocked.act, "limits");
  assert.equal(blocked.spent, 0);
  assert.equal(blocked.charge, "none");
  const cancelled = rows.find((r) => r.ref.logIds.includes("x2"));
  assert.equal(cancelled.state, "cancelled");
  assert.equal(cancelled.spent, 0);
  assert.equal(cancelled.act, "retry");
  assert.ok(Math.abs(cancelled.ref.held - 0.04) < 1e-9);   // the limits' precaution, said in the tooltip
  const failed = rows.find((r) => r.ref.logIds.includes("x3"));
  assert.equal(failed.view, "errors");
  assert.ok(Math.abs(failed.spent - 0.01) < 1e-9);         // a real charge the provider reported
  const priced = rows.find((r) => r.ref.logIds.includes("x4"));
  assert.equal(priced.costEstimated, true);                  // delivered, priced from the table: spend, marked ~
  assert.ok(Math.abs(priced.spent - 0.05) < 1e-9);
  assert.ok(!rows.some((r) => r.ref.logIds.includes("x5")));
  // the summary uses the log's own rule: 0.01 + 0.05, never the block, the cancel estimate or the submit
  assert.ok(Math.abs(historySummary(rows, { entries: log, now: NOW }).cost - 0.06) < 1e-9);
  assert.equal(log.reduce((s, e) => s + spentOf(e), 0).toFixed(4), "0.0600");
});

test("spentOf: the one spend rule of the call log and Pracownia", () => {
  assert.equal(spentOf({ kind: "fast", status: "ok", cost: 0.04, costKind: "actual" }), 0.04);
  assert.equal(spentOf({ kind: "fast", status: "ok", cost: 0.04, costKind: "estimated" }), 0.04);
  assert.equal(spentOf({ kind: "fast", status: "error", cost: 0.04, costKind: "estimated" }), 0);
  assert.equal(spentOf({ kind: "fast", status: "error", cost: 0.02, costKind: "actual" }), 0.02);
  assert.equal(spentOf({ kind: "fast", status: "cancelled", cost: 0.04, costKind: "estimated" }), 0);
  assert.equal(spentOf({ kind: "limit-blocked", status: "blocked", cost: 0.4, costKind: "estimated" }), 0);
  assert.equal(spentOf({ kind: "build", status: "blocked", cost: 0.4, costKind: "estimated" }), 0);
  assert.equal(spentOf({ kind: "batch-submit", status: "ok", cost: 0.3, costKind: "estimated" }), 0);
  assert.equal(spentOf({ kind: "batch-result", status: "ok", cost: 0.015, costKind: "actual" }), 0.015);
  assert.equal(spentOf({ kind: "batch-result", status: "pending", cost: 0.015, costKind: "actual" }), 0);
  assert.equal(spentOf(null), 0);
});

test("R-11: Historia and its sum cover the same days (local midnight 6 days ago); older settled records are out", () => {
  const from = historyFrom(NOW);
  const d = new Date(from);
  assert.equal(d.getHours(), 0);
  assert.ok(NOW - from >= 6 * 24 * HOUR && NOW - from < 7 * 24 * HOUR);
  assert.match(historyFromDate(NOW), /^\d{4}-\d{2}-\d{2}$/);
  const old = { id: "o1", status: "done", createdAt: from - 2 * HOUR, completedAt: from - HOUR, cost: 0.4, items: [docItem("i1", "Actor.a1")] };
  const fresh = { ...old, id: "o2", completedAt: from + HOUR };
  const rows = batchRows([old, fresh], h, NOW);
  assert.deepEqual(rows.map((r) => r.ref.batchId), ["o2"]);
  // an old record that still needs the GM (pick) stays listed whatever its age
  const pick = { ...old, id: "o3", status: "awaiting-pick", candidates: [{ path: "a" }, { path: "b" }] };
  assert.equal(batchRows([pick], h, NOW).length, 1);
  const entries = [{ kind: "fast", status: "ok", ts: iso(from - MIN), cost: 1 }, { kind: "fast", status: "ok", ts: iso(from + MIN), cost: 0.5 }];
  assert.equal(historySummary([], { entries, now: NOW }).cost, 0.5);
});

test("R-12: a Now run with a cancel is cancellable from its row; cancelling calls it once", () => {
  let calls = 0;
  const end = startNowJob({ uuid: "Actor.a1", typeKey: "t", estimate: 0.1, cancel: () => calls++ });
  const [job] = listNowJobs();
  const [row] = nowRows([job]);
  assert.equal(row.act, "cancel");
  assert.equal(row.ref.uuid, "Actor.a1");
  assert.equal(cancelNowJob(job.id), true);
  assert.equal(cancelNowJob(job.id), false);
  assert.equal(calls, 1);
  assert.equal(nowRows(listNowJobs())[0].act, "open");   // while it winds down: back to its window
  end();
  assert.equal(cancelNowJob(job.id), false);
  const endB = startNowJob({ uuid: "Actor.a1" });
  assert.equal(nowRows(listNowJobs())[0].act, "open");   // no cancel handed over: no Anuluj
  endB();
});

console.log(`\n${n} tests passed`);
