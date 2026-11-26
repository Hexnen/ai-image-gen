// UX phase 4 part 2 (I-5, TH #1): the plan runner's state machine, the ceiling checks and the batch slot planning
// (scripts/readiness/runner.mjs, pure), plus the small part-1 leftovers (challenge "Opis z karty", Pracownia's plan rows).
// Node, no Foundry. Run from the module folder: node dev/test-plan-runner.mjs
import assert from "node:assert/strict";
import * as R from "../scripts/readiness/runner.mjs";
import { cleanSpec, orderPlan } from "../scripts/readiness/plan.mjs";
import { sheetDescription } from "../scripts/readiness/rows.mjs";
import { sourceRows, viewOf, STATES } from "../scripts/workshop/jobs-model.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const spec = (actor, column, deps, cost, extra = {}) => cleanSpec({ column, module: extra.module ?? "m", actorUuid: actor, actorName: actor.toUpperCase(), deps, count: 1, mode: "batch",
  est: { cost, low: cost * 0.8, source: "learned" }, ...extra });
/** A character: portrait -> anchor -> expressions + strip (all planned). */
const chainOf = (a, o = {}) => [spec(a, "portrait", [], 0.1), spec(a, "anchor", ["portrait"], 0.2, o.anchor), spec(a, "expressions", ["anchor"], 0.5, o.expr), spec(a, "strip", ["anchor"], 0.1, o.strip)];
const planOf = (specs, o = {}) => R.newPlan({ id: "p1", now: 1000, jobs: orderPlan(specs, () => "missing").jobs, ...o });
const st = (state, extra = {}) => ({ state, ...extra });

await test("newPlan: blocked jobs stay out, waitsFor only inside the plan, ceiling = the top of the range", () => {
  const specs = [...chainOf("a"), spec("b", "portrait", [], 0.1, { needs: "description" }), spec("b", "anchor", ["portrait"], 0.2)];
  const p = planOf(specs);
  assert.deepEqual(p.jobs.map((j) => j.id).sort(), ["a|anchor", "a|expressions", "a|portrait", "a|strip"]);
  assert.equal(p.ceiling, 0.9);
  assert.equal(p.approved, 0.9);
  assert.deepEqual(R.jobOf(p, "a|expressions").waitsFor, ["a|anchor"]);
  assert.ok(p.jobs.every((j) => j.state === "waiting" && j.reserved === 0));
  assert.equal(planOf(chainOf("a"), { ceiling: 2 }).ceiling, 2);
});

await test("chain: a parent landing makes its children startable; done when every cell is ready", () => {
  const p = planOf(chainOf("a"));
  assert.deepEqual(R.startable(p).map((j) => j.column), ["portrait"]);
  assert.equal(R.markSent(p, "a|portrait", { cost: 0.1, now: 2000 }), true);
  assert.equal(p.used, 0.1);
  assert.deepEqual(R.startable(p), []);
  assert.equal(R.holdOf(p, R.jobOf(p, "a|expressions")).root.column, "portrait", "the deepest open parent");
  // the partia is out: the cell says running, then ready
  assert.deepEqual(R.observe(p, () => st("running"), 3000), ["a|portrait"]);
  assert.equal(R.jobOf(p, "a|portrait").seen, true);
  assert.deepEqual(R.observe(p, () => st("running"), 3100), [], "no change, no save");
  R.observe(p, () => st("ready"), 4000);
  assert.equal(R.jobOf(p, "a|portrait").state, "done");
  assert.deepEqual(R.startable(p).map((j) => j.column), ["anchor"]);
  R.markSent(p, "a|anchor", { cost: 0.2 });
  R.observe(p, () => st("ready"));
  assert.deepEqual(R.startable(p).map((j) => j.column).sort(), ["expressions", "strip"]);
  for (const j of R.startable(p)) R.markSent(p, j.id, { cost: j.est.cost });
  assert.equal(R.summary(p).state, "running");
  R.observe(p, () => st("ready"));
  const s = R.summary(p);
  assert.equal(s.state, "done");
  assert.equal(s.finished, 4);
  assert.equal(R.isFinished(p), true);
  assert.equal(R.needsTicks(p), false);
});

await test("ceiling: a stage dearer than what is left pauses as Do akceptacji; approving adds exactly the extra", () => {
  const p = planOf(chainOf("a"));   // ceiling 0.9
  R.markSent(p, "a|portrait", { cost: 0.1 }); R.observe(p, () => st("ready"));
  R.markSent(p, "a|anchor", { cost: 0.2 }); R.observe(p, () => st("ready"));
  assert.equal(R.remaining(p), 0.6);
  // expressions re-priced at 0.65 (more keys, a dearer model): with the strip's 0.1 this tick, over the ceiling
  assert.deepEqual(R.admit(p, 0.1), { ok: true, cost: 0.1 });
  const h = R.admit(p, 0.65, 0.1);
  assert.equal(h.ok, false);
  assert.equal(h.hold, "ceiling");
  assert.equal(h.need, 0.15);
  R.markApproval(p, "a|expressions", { why: "ceiling", need: h.need, cost: h.cost });
  assert.equal(R.summary(p).state, "approval");
  assert.match(R.holdOf(p, R.jobOf(p, "a|strip")) === null ? "next" : "", /next/, "the strip is not held by it");
  R.markSent(p, "a|strip", { cost: 0.1 });
  assert.equal(R.approve(p, "a|expressions"), true);
  assert.equal(p.ceiling, 1.05);
  assert.equal(R.jobOf(p, "a|expressions").state, "waiting");
  assert.equal(R.admit(p, 0.65).ok, true, "now it fits: 1.05 - 0.4 = 0.65");
  // a limit hold does not touch the ceiling
  const q = planOf(chainOf("b"));
  R.markApproval(q, "b|portrait", { why: "limit", cost: 0.1, message: "daily" });
  R.approve(q, "b|portrait");
  assert.equal(q.ceiling, 0.9);
});

await test("failure mid-chain: says what is done and what is not; retry starts from the failed stage; a failed submit gives the money back", () => {
  const p = planOf([...chainOf("a"), ...chainOf("b")]);
  for (const id of ["a|portrait", "b|portrait"]) R.markSent(p, id, { cost: 0.1 });
  R.observe(p, () => st("ready"));
  R.markSent(p, "a|anchor", { cost: 0.2 });
  R.markSent(p, "b|anchor", { cost: 0.2 });
  assert.equal(p.used, 0.6);
  // a's anchor: refused by the owner before anything was paid; b's: it ran and came back without a result
  R.markSubmitFailed(p, "a|anchor", "no key");
  assert.equal(p.used, 0.4, "the reservation came back");
  R.observe(p, (j) => (j.id === "b|anchor" ? st("running") : null));
  R.observe(p, (j) => (j.id === "b|anchor" ? st("missing", { detail: "" }) : null));
  assert.equal(R.jobOf(p, "b|anchor").state, "failed");
  assert.equal(R.jobOf(p, "b|anchor").error, "didNotArrive");
  const rep = R.failureReport(p, "a|anchor");
  assert.deepEqual(rep.done.map((j) => j.column), ["portrait"]);
  assert.deepEqual(rep.blocked.map((j) => j.column).sort(), ["expressions", "strip"]);
  assert.ok(rep.otherOpen.some((j) => j.id === "b|expressions"));
  assert.equal(R.summary(p).state, "failed");
  assert.equal(R.isFinished(p), false, "a failed plan stays until retried or cancelled");
  assert.equal(R.holdOf(p, R.jobOf(p, "a|expressions")).root.state, "failed");
  assert.equal(R.retry(p, "a|anchor"), true);
  assert.deepEqual(R.startable(p).map((j) => j.id), ["a|anchor"]);
  assert.equal(R.jobOf(p, "a|expressions").state, "waiting");
});

await test("observe: error, never seen past the grace time, picks (only ready ends them), n-a = skipped", () => {
  const p = planOf([spec("a", "portrait", [], 0.1), spec("b", "portrait", [], 0.1), spec("c", "portrait", [], 0.1), spec("d", "portrait", [], 0.1), spec("e", "token", [], 0.1)]);
  for (const j of p.jobs) R.markSent(p, j.id, { cost: 0.1, now: 0 });
  R.markPick(p, "c|portrait");
  const by = { "a|portrait": st("error", { title: "HTTP 500" }), "b|portrait": st("missing"), "c|portrait": st("missing"), "d|portrait": st("missing"), "e|token": st("n-a") };
  R.observe(p, (j) => by[j.id], R.GRACE_MS - 1);
  assert.equal(R.jobOf(p, "a|portrait").error, "HTTP 500");
  assert.equal(R.jobOf(p, "b|portrait").state, "sent", "inside the grace time it may still show up");
  assert.equal(R.jobOf(p, "e|token").state, "skipped");
  R.observe(p, (j) => by[j.id], R.GRACE_MS + 1);
  assert.equal(R.jobOf(p, "b|portrait").error, "noEffect");
  assert.equal(R.jobOf(p, "c|portrait").state, "pick", "a pick waits for the GM, whatever the cell says");
  R.observe(p, () => st("ready"));
  assert.equal(R.jobOf(p, "c|portrait").state, "done");
  assert.equal(R.observe(p, () => null).length, 0, "unknown status: nothing changes");
});

await test("picks block children; skip cascades; cancel keeps what is out; slots note", () => {
  const p = planOf(chainOf("a"));
  R.markSent(p, "a|portrait", { cost: 0.1 });
  R.markPick(p, "a|portrait");
  assert.deepEqual(R.startable(p), []);
  assert.equal(R.holdOf(p, R.jobOf(p, "a|anchor")).job.state, "pick");
  assert.equal(R.summary(p).state, "pick");
  R.observe(p, () => st("ready"));
  assert.deepEqual(R.startable(p).map((j) => j.column), ["anchor"]);
  R.markSlots(p, "a|anchor");
  assert.equal(R.holdOf(p, R.jobOf(p, "a|anchor")).kind, "slots");
  assert.deepEqual(R.startable(p).map((j) => j.column), ["anchor"], "a slot wait is tried again on the next tick");
  R.markSent(p, "a|anchor", { cost: 0.2 });
  assert.equal(R.jobOf(p, "a|anchor").note, undefined);
  R.observe(p, () => st("ready"));
  assert.equal(R.skipJob(p, "a|expressions"), true);
  assert.equal(R.jobOf(p, "a|expressions").state, "cancelled");
  assert.equal(R.jobOf(p, "a|strip").state, "waiting", "a sibling goes on");
  R.markSent(p, "a|strip", { cost: 0.1 });
  R.cancelPlan(p);
  assert.equal(R.jobOf(p, "a|strip").state, "sent", "a partia at the provider is not touched");
  assert.equal(R.isFinished(p), false);
  R.observe(p, () => st("ready"));
  assert.equal(R.isFinished(p), true);
  // skipping cascades to grandchildren
  const q = planOf(chainOf("b"));
  R.skipJob(q, "b|portrait");
  assert.ok(q.jobs.every((j) => j.state === "cancelled"));
  assert.equal(R.summary(q).state, "cancelled");
});

await test("slot planning: the cast is grouped by stage and column, not stage x actor", () => {
  // 8 NPCs, each anchor -> expressions (+ depth maps through a batch) and anchor -> strip, all Batch
  const specs = [];
  for (const a of ["a", "b", "c", "d", "e", "f", "g", "h"]) {
    specs.push(spec(a, "anchor", [], 0.2, { params: { depthPerMap: 0.02 } }), spec(a, "expressions", ["anchor"], 0.5, { params: { depthPerMap: 0.02 } }), spec(a, "strip", ["anchor"], 0.1));
  }
  const jobs = orderPlan(specs, () => "missing").jobs;
  const sp = R.slotPlan(jobs);
  // stage 1: 1 anchors partia + 1 depth partia; stage 2: expressions + strip partie + 1 depth partia
  assert.equal(sp.total, 5);
  assert.equal(sp.peak, 3, "stage 2's two partie while stage 1's depth partia may still run");
  // the old way: 8 anchors + 8 strips + 8 expressions + 16 depth = 40 partie
  assert.ok(sp.total * 8 <= 40, "at least 8x fewer");
  // a tier is its own partia (another model / quality); Teraz and free work take no slot
  jobs.find((j) => j.id === "a|strip").tier = "best";
  jobs.find((j) => j.id === "b|strip").mode = "fast";
  assert.equal(R.slotPlan(jobs).total, 6);
  assert.deepEqual(R.slotPlan([spec("a", "depth", [], 0, { count: 0 })]), { total: 0, peak: 0 });
  // free slots: finished records are evicted, active and awaiting-pick ones are not
  const recs = [{ status: "pending" }, { status: "awaiting-pick" }, { status: "done" }, { status: "error" }, { status: "submitting" }];
  assert.equal(R.freeSlots(recs, 32), 29);
  assert.equal(R.slotVerdict(jobs, 29).fits, true);
  const tight = R.slotVerdict(jobs, 3);
  assert.equal(tight.fits, false, "peak 4 (the best-tier strips are their own partia) with one slot kept free");
  assert.equal(tight.peak, 4);
  assert.equal(R.slotVerdict(orderPlan(specs, () => "missing").jobs, 4).fits, true, "peak 3 fits 4 free slots minus the reserve");
  assert.equal(R.slotVerdict([], 0).none, true);
});

await test("store: prune keeps open and failed plans, the newest finished ones a while; cellJob finds the owning job", () => {
  const now = 10 * R.KEEP_FINISHED_MS;
  const fin = (id, at) => { const p = R.newPlan({ id, now: at, jobs: orderPlan([spec("x", "portrait", [], 0.1)], () => "missing").jobs }); p.jobs[0].state = "done"; p.updatedAt = at; return p; };
  const open = planOf(chainOf("a"));
  open.updatedAt = 1;
  const failed = planOf(chainOf("z"));
  failed.id = "pz"; failed.jobs[0].state = "failed"; failed.updatedAt = 2;
  const list = [open, failed, fin("old", now - R.KEEP_FINISHED_MS - 1), ...Array.from({ length: 8 }, (_, i) => fin(`f${i}`, now - i))];
  const kept = R.prunePlans({ v: 1, list }, now).list.map((p) => p.id);
  assert.ok(kept.includes("p1") && kept.includes("pz"));
  assert.ok(!kept.includes("old"));
  assert.equal(kept.filter((id) => id.startsWith("f")).length, R.KEEP_FINISHED);
  const store = R.normalizePlans({ list: [open, { junk: true }] });
  assert.equal(store.list.length, 1);
  assert.equal(R.cellJob(store, "a", "anchor").job.id, "a|anchor");
  assert.equal(R.cellJob(store, "a", "token"), null);
  open.jobs.forEach((j) => { j.state = "done"; });
  assert.equal(R.cellJob(store, "a", "anchor"), null, "a finished plan owns nothing");
});

await test("leftover: a challenge's \"Opis z karty\" never takes its rules text", () => {
  const rules = "<p>The heroes must reach the reactor before the countdown ends. Challenge Rating 3, Time Limit 4 rounds.</p>";
  assert.equal(sheetDescription({ biography: rules }, { type: "challenge" }).text, "");
  assert.equal(sheetDescription({ biography: rules, subtitle: "A burning chemical plant at night" }, { type: "challenge" }).path, "subtitle");
  assert.equal(sheetDescription({ biography: "<p>A tall man in a red coat, scarred face.</p>" }, { type: "npc" }).path, "biography");
});

await test("Pracownia: plan rows (Do akceptacji with a primary action sits with the picks; a waiting job with running work)", () => {
  assert.ok(STATES.includes("approve") && STATES.includes("waiting"));
  assert.equal(viewOf("approve"), "pick");
  assert.equal(viewOf("waiting"), "running");
  const rows = sourceRows("plans", [
    { id: "job:p1:a|anchor", uuid: "Actor.a", name: "A", what: "Wzorzec", state: "approve", detail: "x", actionLabel: "Zdecyduj…", primary: true, attention: true },
    { id: "job:p1:a|strip", uuid: "Actor.a", name: "A", what: "Pasek", state: "waiting", detail: "⏳ czeka na: Wzorzec", actionLabel: "Otwórz" }
  ]);
  assert.equal(rows[0].view, "pick");
  assert.equal(rows[0].ref.primary, true);
  assert.equal(rows[0].attention, true);
  assert.equal(rows[0].act, "source");
  assert.equal(rows[1].view, "running");
  assert.equal(rows[1].ref.primary, false);
});

await test("resumeFitting: ceiling holds that fit again go back to waiting in plan order; limit holds stay", () => {
  const p = planOf([...chainOf("a"), ...chainOf("b")]);   // ceiling 1.8
  for (const id of ["a|portrait", "b|portrait", "a|anchor", "b|anchor"]) { R.markSent(p, id, { cost: R.jobOf(p, id).est.cost }); }
  R.observe(p, () => st("ready"));
  R.markSent(p, "a|expressions", { cost: 0.5 });
  R.markApproval(p, "a|strip", { why: "ceiling", need: 0.05, cost: 0.1 });
  R.markApproval(p, "b|expressions", { why: "ceiling", need: 0.2, cost: 0.6 });
  R.markApproval(p, "b|strip", { why: "limit", cost: 0.1, message: "daily" });
  assert.equal(R.remaining(p), 0.7);
  // 0.1 fits, then 0.6 fits in the 0.6 left; the limit hold is the GM's call
  assert.deepEqual(R.resumeFitting(p), ["a|strip", "b|expressions"]);
  assert.equal(R.jobOf(p, "a|strip").state, "waiting");
  assert.equal(R.jobOf(p, "a|strip").why, undefined);
  assert.equal(R.jobOf(p, "b|strip").state, "approval");
  assert.equal(p.ceiling, 1.8, "nothing approved on the GM's behalf");
  // too dear: stays
  R.markApproval(p, "a|strip", { why: "ceiling", need: 0.5, cost: 1.2 });
  assert.deepEqual(R.resumeFitting(p), []);
});

await test("p4fix R-17: what the other open plans may still spend counts for a new plan's limit check", () => {
  const a = planOf(chainOf("a"));   // ceiling 0.9
  R.markSent(a, "a|portrait", { cost: 0.1 });
  const b = planOf(chainOf("b"));
  R.cancelPlan(b);                  // cancelled: sends nothing more
  const c = planOf([spec("c", "portrait", [], 0.1)]);
  R.markSent(c, "c|portrait", { cost: 0.1 });
  R.observe(c, () => st("ready"));  // finished
  assert.equal(R.openCeiling([a, b, c]), 0.8);
  assert.equal(R.openCeiling([]), 0);
});

await test("p4fix R-05: retrying a failed stage never brings back what the GM skipped", () => {
  const p = planOf(chainOf("a"));
  R.markSent(p, "a|portrait", { cost: 0.1 });
  R.observe(p, () => st("ready"));
  R.markSent(p, "a|anchor", { cost: 0.2 });
  R.markSubmitFailed(p, "a|anchor", "HTTP 500");
  assert.equal(R.skipJob(p, "a|strip"), true, "the GM skips the strip while the anchor is failed");
  assert.equal(R.retry(p, "a|anchor"), true);
  assert.equal(R.jobOf(p, "a|strip").state, "cancelled", "skipped by the GM: stays skipped");
  assert.equal(R.jobOf(p, "a|expressions").state, "waiting", "not skipped: comes back with the retry");
  // a stage skipped with everything under it: retrying that stage brings back only what ITS skip took
  const q = planOf(chainOf("b"));
  R.markSent(q, "b|portrait", { cost: 0.1 });
  R.observe(q, () => st("ready"));
  R.skipJob(q, "b|strip");
  R.skipJob(q, "b|anchor");
  assert.equal(R.jobOf(q, "b|expressions").state, "cancelled");
  R.retry(q, "b|anchor");
  assert.equal(R.jobOf(q, "b|expressions").state, "waiting", "taken by the anchor's skip: back");
  assert.equal(R.jobOf(q, "b|strip").state, "cancelled", "skipped on its own: stays");
  // a cancelled plan's jobs come back with a retry of their parent (the GM asked for it again)
  const c = planOf(chainOf("c"));
  R.markSent(c, "c|portrait", { cost: 0.1 });
  R.markSubmitFailed(c, "c|portrait", "x");
  R.cancelPlan(c);
  R.retry(c, "c|portrait");
  assert.ok(c.jobs.every((j) => j.state === "waiting"));
});

await test("p4fix R-13: the failure text lists as under way only what really moves", () => {
  const p = planOf([...chainOf("a"), ...chainOf("b"), ...chainOf("c")]);
  for (const a of ["a", "b", "c"]) R.markSent(p, `${a}|portrait`, { cost: 0.1 });
  R.markSubmitFailed(p, "a|portrait", "HTTP 500");
  R.markSubmitFailed(p, "c|portrait", "HTTP 500");
  const rep = R.failureReport(p, "a|portrait");
  assert.deepEqual(rep.going.map((j) => j.id).sort(), ["b|anchor", "b|expressions", "b|portrait", "b|strip"],
    "b is out (its children wait behind a sent job); c failed and its children are stopped: not under way");
  assert.ok(rep.otherOpen.some((j) => j.id === "c|anchor"), "still listed as not finished");
});

await test("p4fix R-04: a failed job whose cell turns ready (saved again for free, made by hand) ends done; the plan goes on", () => {
  const p = planOf(chainOf("a"));
  R.markSent(p, "a|portrait", { cost: 0.1 });
  R.observe(p, () => st("error", { title: "upload failed", code: "save" }));
  assert.equal(R.jobOf(p, "a|portrait").state, "failed");
  assert.equal(R.jobOf(p, "a|portrait").code, "save");
  assert.ok(R.needsTicks(p), "a failed job is watched");
  R.observe(p, () => st("ready"));
  assert.equal(R.jobOf(p, "a|portrait").state, "done");
  assert.equal(R.jobOf(p, "a|portrait").code, undefined);
  assert.deepEqual(R.startable(p).map((j) => j.column), ["anchor"]);
  assert.equal(p.used, 0.1, "nothing paid again");
});

await test("bugfix H-02: per-image and batch-size limits are per partia, never the whole plan", async () => {
  const { walletState } = await import("../scripts/ui-kit/wallet.mjs");
  // 4 NPCs: anchor (+1 depth), 8 expressions (+8 depth) and a strip for 3, a portrait for 1 = 58 images in 13 jobs
  const specs = [];
  for (const a of ["a", "b", "c"]) {
    specs.push(spec(a, "anchor", [], 0.05, { module: "th", count: 2, params: { depthPerMap: 0.01, depthN: 1 } }));
    specs.push(spec(a, "expressions", ["anchor"], 0.2, { module: "th", count: 16, params: { depthPerMap: 0.01, depthN: 8 } }));
    specs.push(spec(a, "strip", ["anchor"], 0.02, { module: "th" }));
  }
  specs.push(spec("d", "portrait", [], 0.04));
  const jobs = orderPlan(specs, () => "missing").jobs;
  assert.equal(jobs.reduce((s, j) => s + j.count, 0), 58);
  const req = R.planRequests(jobs);
  assert.equal(Math.max(...req.map((r) => r.count)), 24, "the biggest partia: 3 actors x 8 expressions");
  const limits = { batchSize: 50, monthly: 100, daily: 50, perRequest: 1 };
  const total = jobs.reduce((s, j) => s + j.est.cost, 0);
  assert.equal(walletState({ limits, order: { cost: total, count: 1, requests: req } }).block, null, "a 4-NPC cast fits a batch size of 50");
  const b = walletState({ limits: { ...limits, batchSize: 20 }, order: { cost: total, count: 1, requests: req } }).block;
  assert.equal(b.which, "batchSize");
  assert.equal(b.count, 24);
  // the daily limit still sees the whole plan
  assert.equal(walletState({ limits: { ...limits, daily: total - 0.01 }, order: { cost: total, count: 1, requests: req } }).block.which, "daily");
  // depth: older specs without depthN count half; Teraz jobs are their own requests
  assert.equal(R.depthCountOf({ count: 16, params: { depthPerMap: 0.01 } }), 8);
  assert.equal(R.depthCountOf({ count: 3, params: {} }), 0);
  const fast = R.planRequests([{ ...spec("x", "pose", [], 0.05), mode: "fast", stage: 1 }]);
  assert.deepEqual(fast, [{ cost: 0.05, count: 1, batch: false }]);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
