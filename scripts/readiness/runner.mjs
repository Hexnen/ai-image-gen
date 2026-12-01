// UX phase 4 part 2 (I-5): the PLAN RUNNER's state machine, "zrób wszystko i odejdź". Pure: no Foundry imports (node
// tests: dev/test-plan-runner.mjs). The Foundry side (plan-engine.mjs) stores plans in the starting GM's browser
// (localStorage, per world and user: p4fix R-06, a world setting went to every player), reads the cells' statuses,
// re-plans and checks the limits, and calls the owners' run(); every decision is made here. One tab of that browser
// sends at a time (the store's `lease`, p4fix R-01).
//
// A plan is the "Gotowość" selection turned into a small dependency graph of JobSpecs (plan.mjs) with ONE approved
// cost ceiling (the top of the range the GM saw). Its jobs move through these states:
//
//   waiting   not sent yet: its parents (waitsFor) are not all done, or it is next in line (note: "slots" = no free
//             batch slot right now, tried again on the next tick)
//   approval  "Do akceptacji": the stage's real estimate would pass the remaining ceiling (why "ceiling", `need` = the
//             extra), or a limit (why "limit"); the plan never spends past what the GM approved
//   sent      handed to the owner (a partia is out, or a Teraz run finished); watched through the cell's status
//   pick      the owner made versions the GM picks from (a Teraz preview): children wait for the pick
//   done      the cell turned ready          skipped   nothing left to do when its turn came (made elsewhere)
//   failed    the owner refused, or the result did not arrive: retry starts again FROM THIS job (children still wait)
//   cancelled the GM skipped it (cancel.by "gm"), a skip above took it (cancel.by = that job's id), or the plan was
//             cancelled (cancel.by "plan"); a retry brings back only what its own skip / the plan's cancel took (R-05)
//
// Money: `used` = the estimates of every attempt sent (what the plan may have spent); a job may start when
// used + its estimate <= ceiling. A submit that failed outright gives its reservation back (nothing was paid).

import { labelRef } from "./plan.mjs";
import { holdsRetry } from "../batch/outcome.mjs";

export const PLAN_SETTING = "plans";
export const PLAN_V = 1;
export const JOB_STATES = Object.freeze(["waiting", "approval", "sent", "pick", "done", "skipped", "failed", "cancelled"]);
export const FINAL = Object.freeze(["done", "skipped", "failed", "cancelled"]);
/** A sent job whose cell never showed it running and is not ready after this long did not take (fast runs finish inside). */
export const GRACE_MS = 2 * 60_000;
/** Batch slots kept free for the owners' own follow-ups (Talking Heads' depth batch after a partia). */
export const SLOT_RESERVE = 1;
/** Finished plans kept for the record (Pracownia shows them a while). */
export const KEEP_FINISHED = 6;
export const KEEP_FINISHED_MS = 3 * 24 * 3_600_000;
const EPS = 1e-6;
const r6 = (v) => Math.round((Number(v) || 0) * 1e6) / 1e6;
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);

// ------------------------------------------------------------------------------------------------ creation

/**
 * A new plan from orderPlan() jobs. Blocked jobs (no description, no source) never enter it: the board says so.
 * @param {{id:string, now?:number, by?:string, jobs:object[], ceiling?:number, recipes?:object, title?:string}} o
 */
export function newPlan({ id, now = Date.now(), by = "", jobs = [], ceiling, recipes = {}, title = "" } = {}) {
  const live = jobs.filter((j) => j && !(j.blocked?.length));
  const ids = new Set(live.map((j) => j.id));
  const list = live.map((j) => ({
    id: String(j.id), column: String(j.column), module: String(j.module ?? ""), actorUuid: String(j.actorUuid), actorName: String(j.actorName ?? ""),
    label: String(j.label ?? ""), count: Math.max(0, Math.floor(num(j.count))), mode: j.mode === "fast" ? "fast" : "batch", tier: String(j.tier ?? "type"),
    deps: [...(j.deps ?? [])].map(String), waitsFor: [...(j.waitsFor ?? [])].map(String).filter((w) => ids.has(w)), stage: Math.max(1, num(j.stage) || 1),
    est: { cost: r6(j.est?.cost), low: r6(j.est?.low ?? j.est?.cost), source: j.est?.source === "learned" ? "learned" : "table" },
    params: j.params && typeof j.params === "object" ? j.params : {},
    ...labelRef(j),
    state: "waiting", reserved: 0, attempts: 0
  }));
  const top = r6(list.reduce((a, j) => a + j.est.cost, 0));
  const c = Number.isFinite(Number(ceiling)) ? r6(Math.max(Number(ceiling), 0)) : top;
  return { id: String(id), v: PLAN_V, createdAt: now, updatedAt: now, by: String(by), title: String(title), ceiling: c, approved: c, used: 0, recipes, cancelled: false, jobs: list };
}

// ------------------------------------------------------------------------------------------------ reading

export const jobOf = (plan, id) => plan?.jobs?.find((j) => j.id === id) ?? null;
const parents = (plan, job) => job.waitsFor.map((w) => jobOf(plan, w)).filter(Boolean);
const okDone = (j) => j.state === "done" || j.state === "skipped";

/** Every job that (directly or not) waits for `id`. */
export function descendants(plan, id) {
  const out = new Set();
  const walk = (pid) => { for (const j of plan.jobs) if (j.waitsFor.includes(pid) && !out.has(j.id)) { out.add(j.id); walk(j.id); } };
  walk(id);
  return [...out];
}

/** A waiting job whose parents are all done (or skipped): its turn. */
export const canStart = (plan, job) => job.state === "waiting" && parents(plan, job).every(okDone);

/** The jobs whose turn it is, earlier stages first. */
export const startable = (plan) => (plan?.cancelled ? [] : plan.jobs.filter((j) => canStart(plan, j)).sort((a, b) => a.stage - b.stage));

/**
 * What holds a waiting job: {kind: "parent", job} (the first parent not done yet; its state says why: waiting, sent,
 * pick, approval, failed, cancelled), {kind: "slots"}, or null (its turn).
 */
export function holdOf(plan, job) {
  if (job.state !== "waiting") return null;
  const p = parents(plan, job).find((x) => !okDone(x));
  if (p) {
    // the deepest reason: a parent that itself waits shows what IT waits for
    let cur = p;
    for (let i = 0; i < 20 && cur.state === "waiting"; i++) { const n = parents(plan, cur).find((x) => !okDone(x)); if (!n) break; cur = n; }
    return { kind: "parent", job: p, root: cur };
  }
  return job.note === "slots" ? { kind: "slots" } : job.note === "busy" ? { kind: "busy" } : null;
}

export const remaining = (plan) => r6(plan.ceiling - plan.used);

/**
 * p4fix R-17: what the open plans may still spend (approved, not yet used). A new plan is checked against the limits
 * together with this, so "refused up front, not half-built" holds with two plans too. Cancelled plans send nothing more.
 */
export const openCeiling = (plans = []) => r6(plans.reduce((a, p) => a + (p && !p.cancelled && !isFinished(p) ? Math.max(0, remaining(p)) : 0), 0));

/** Counts and the plan's state: running | approval | pick | failed | done | cancelled. */
export function summary(plan) {
  const n = Object.fromEntries(JOB_STATES.map((s) => [s, 0]));
  for (const j of plan.jobs) n[j.state] = (n[j.state] ?? 0) + 1;
  const total = plan.jobs.length;
  const moving = n.sent + plan.jobs.filter((j) => canStart(plan, j)).length;
  let state;
  if (n.approval) state = "approval";
  else if (n.pick && !moving) state = "pick";
  else if (n.failed && !moving) state = "failed";
  else if (plan.cancelled && !n.sent && !n.pick) state = "cancelled";
  else if (plan.jobs.every((j) => FINAL.includes(j.state))) state = n.failed ? "failed" : n.cancelled && !n.done && !n.skipped ? "cancelled" : "done";
  else if (!moving && !n.pick && plan.jobs.some((j) => j.state === "waiting")) state = plan.cancelled ? "cancelled" : "failed";   // stuck behind a failure
  else state = "running";
  return { ...n, total, finished: n.done + n.skipped, state, used: r6(plan.used), ceiling: r6(plan.ceiling), remaining: remaining(plan) };
}

/** Nothing left here: every job done / skipped / cancelled, or the plan was cancelled and nothing of it is still out.
 *  A plan with a failed job is NOT finished: it waits for "Ponów" or "Anuluj resztę". */
export const isFinished = (plan) => {
  const open = plan.jobs.some((j) => j.state === "sent" || j.state === "pick");
  if (plan.cancelled && !open) return true;
  return plan.jobs.every((j) => ["done", "skipped", "cancelled"].includes(j.state));
};

/** Work this browser must drive now (sent / picking jobs to watch, or jobs whose turn it is). */
export const needsTicks = (plan) => !isFinished(plan) && plan.jobs.some((j) => j.state === "sent" || j.state === "pick" || canStart(plan, j)
  || (j.state === "failed" && !plan.cancelled));   // a failure fixed elsewhere lets the plan go on (observe)

/**
 * What is done and what is not, around a failed job (the row has to say it exactly): `done` = the actor's finished
 * jobs, `failed` = this one, `notDone` = everything else of the plan that has not finished (its children first).
 */
export function failureReport(plan, id) {
  const job = jobOf(plan, id);
  if (!job) return null;
  const mine = plan.jobs.filter((j) => j.actorUuid === job.actorUuid);
  const after = new Set(descendants(plan, id));
  return {
    job,
    done: mine.filter(okDone),
    blocked: plan.jobs.filter((j) => after.has(j.id) && !FINAL.includes(j.state)),
    otherOpen: plan.jobs.filter((j) => j.id !== id && !after.has(j.id) && !FINAL.includes(j.state)),
    // p4fix R-13: what is really still going; jobs stopped by another failure, a skip or an approval are not "under way"
    going: plan.jobs.filter((j) => j.id !== id && !after.has(j.id) && moving(plan, j))
  };
}

/** A job that is really moving: out (sent / pick), or waiting with nothing failed / skipped / held above it. */
export function moving(plan, j) {
  if (j.state === "sent" || j.state === "pick") return true;
  if (j.state !== "waiting") return false;
  const h = holdOf(plan, j);
  if (!h || h.kind !== "parent") return true;
  const root = h.root ?? h.job;
  return !["failed", "cancelled", "approval", "pick"].includes(root.state);
}

// ------------------------------------------------------------------------------------------------ transitions
// Every function changes the plan in place and returns true when something changed (the caller saves it).

const touch = (plan, now) => { plan.updatedAt = now ?? Date.now(); return true; };

/**
 * May `job` start at `cost` now? {ok} or {hold: "ceiling", need, cost} (the extra over what is left of the ceiling).
 * The limits are the caller's (they need Foundry); `extra` = what this tick already let through before this job.
 */
export function admit(plan, cost, extra = 0) {
  const c = r6(cost);
  const left = r6(plan.ceiling - plan.used - extra);
  if (c <= left + EPS) return { ok: true, cost: c };
  return { ok: false, hold: "ceiling", cost: c, need: r6(c - Math.max(0, left)) };
}

export function markSent(plan, id, { cost = 0, now = Date.now(), spec = null, by = "" } = {}) {
  const j = jobOf(plan, id);
  if (!j || j.state !== "waiting") return false;
  if (by) j.sentBy = String(by).slice(0, 80);
  if (spec) { j.label = spec.label ?? j.label; Object.assign(j, labelRef(spec)); j.count = spec.count ?? j.count; j.est = spec.est ?? j.est; j.params = spec.params ?? j.params; j.mode = spec.mode ?? j.mode; }
  j.state = "sent"; j.reserved = r6(cost); j.attempts++; j.sentAt = now; j.seen = false;
  delete j.note; delete j.error; delete j.why; delete j.need; delete j.message; delete j.code; delete j.pick;
  plan.used = r6(plan.used + j.reserved);
  return touch(plan, now);
}

/**
 * Stage 5: a job this tab marked "sent" but did NOT hand to its owner (the tab was frozen between the mark and the call and a
 * sibling took the lease meanwhile): back to "waiting", the reservation comes back, the attempt is not counted. Nothing was paid;
 * the tab holding the lease sends it.
 */
export function unsend(plan, id, now = Date.now()) {
  const j = jobOf(plan, id);
  if (!j || j.state !== "sent") return false;
  plan.used = r6(Math.max(0, plan.used - (j.reserved ?? 0)));
  j.reserved = 0;
  j.state = "waiting";
  j.attempts = Math.max(0, (j.attempts ?? 1) - 1);
  delete j.sentAt; delete j.sentBy; delete j.seen;
  return touch(plan, now);
}

/** The owner refused before anything was paid: the reservation comes back. */
export function markSubmitFailed(plan, id, error, now = Date.now()) {
  const j = jobOf(plan, id);
  if (!j || j.state !== "sent") return false;
  plan.used = r6(Math.max(0, plan.used - j.reserved));
  j.reserved = 0;
  j.state = "failed"; j.error = String(error ?? "").slice(0, 400); j.failedAt = now;
  return touch(plan, now);
}

export function markFailed(plan, id, error, now = Date.now()) {
  const j = jobOf(plan, id);
  if (!j || FINAL.includes(j.state)) return false;
  j.state = "failed"; j.error = String(error ?? "").slice(0, 400); j.failedAt = now;
  return touch(plan, now);
}

export function markPick(plan, id, now = Date.now(), pick = null) {
  const j = jobOf(plan, id);
  if (!j || j.state !== "sent") return false;
  j.state = "pick";
  // p4fix R-20: the versions were saved to disk: after a reload the preview opens again from them, nothing is paid again
  if (pick && Array.isArray(pick.paths) && pick.paths.length) j.pick = { paths: pick.paths.map(String).slice(0, 8), cost: r6(pick.cost) };
  return touch(plan, now);
}

export function markSkipped(plan, id, now = Date.now()) {
  const j = jobOf(plan, id);
  if (!j || j.state !== "waiting") return false;
  j.state = "skipped"; j.doneAt = now;
  return touch(plan, now);
}

/** Do akceptacji: why "ceiling" (need = the extra USD) or "limit" (message = the limit's own text). */
export function markApproval(plan, id, { why = "ceiling", need = 0, cost = 0, message = "" } = {}, now = Date.now()) {
  const j = jobOf(plan, id);
  if (!j || j.state !== "waiting") return false;
  j.state = "approval"; j.why = why === "limit" ? "limit" : "ceiling"; j.need = r6(need); j.cost = r6(cost); j.message = String(message).slice(0, 400);
  delete j.note;
  return touch(plan, now);
}

/** No free batch slot: stays waiting, tried again on the next tick. */
export function markSlots(plan, id, now = Date.now()) {
  const j = jobOf(plan, id);
  if (!j || j.state !== "waiting" || j.note === "slots") return false;
  j.note = "slots";
  return touch(plan, now);
}

/** p4fix R-03: the cell is being made elsewhere right now (another window, a partia sent by hand): wait, never pay twice. */
export function markBusy(plan, id, now = Date.now()) {
  const j = jobOf(plan, id);
  if (!j || j.state !== "waiting" || j.note === "busy") return false;
  j.note = "busy";
  return touch(plan, now);
}

/**
 * The cell statuses of sent / picking jobs -> done / failed. `statusOf(job)` = the cell's status {state, title} or null
 * (unknown: nothing changes). Returns the ids that changed.
 */
export function observe(plan, statusOf, now = Date.now()) {
  const changed = [];
  for (const j of plan.jobs) {
    if (j.state === "failed") {
      // p4fix R-04/R-08: a failure fixed outside the plan (the owner's free "save again", a picture made by hand, the
      // owner's own retry) ends the job: the plan goes on from there without paying again
      const sf = statusOf(j);
      if (sf?.state === "ready" || sf?.state === "n-a") { j.state = sf.state === "ready" ? "done" : "skipped"; j.doneAt = now; delete j.error; delete j.code; changed.push(j.id); }
      continue;
    }
    if (j.state !== "sent" && j.state !== "pick") continue;
    const st = statusOf(j);
    if (!st?.state) continue;
    if (st.state === "ready") { j.state = "done"; j.doneAt = now; changed.push(j.id); continue; }
    if (st.state === "n-a") { j.state = "skipped"; j.doneAt = now; changed.push(j.id); continue; }
    if (j.state === "pick") continue;   // the GM's pick: ready ends it, nothing else
    if (st.state === "running") { if (!j.seen) { j.seen = true; changed.push(j.id); } continue; }
    if (st.state === "error") {
      j.state = "failed"; j.error = String(st.title || st.detail || "error").slice(0, 400); j.failedAt = now;
      if (st.code) j.code = String(st.code).slice(0, 20); else delete j.code;   // "refused" | "save" | "unprocessed": the free way out
      changed.push(j.id); continue;
    }
    // missing / stale: it was on its way and is gone without a result, or it never showed up at all
    if (j.seen || now - (j.sentAt ?? now) > GRACE_MS) {
      j.state = "failed"; j.error = j.seen ? "didNotArrive" : "noEffect"; j.detail = String(st.detail ?? "").slice(0, 40); j.failedAt = now; changed.push(j.id);
    }
  }
  if (changed.length) touch(plan, now);
  return changed;
}

/** The extra a held job needs NOW (other jobs may have been sent since it was held). */
export const needNow = (plan, j) => r6(Math.max(0, (j.cost ?? j.est?.cost ?? 0) - remaining(plan)));

/**
 * "Zgódź się": a ceiling hold raises the ceiling by what the GM was SHOWN (`shown` = the dialog's needNow; default: the
 * need now), never by the stale `need` of when it was held (p4fix R-12: a refund in between made that too big and let
 * other jobs through unasked). If the job no longer fits after that (more was sent meanwhile) it is held and asks again.
 * A limit hold is checked again.
 */
export function approve(plan, id, now = Date.now(), shown) {
  const j = jobOf(plan, id);
  if (!j || j.state !== "approval") return false;
  if (j.why === "ceiling") {
    const add = shown !== undefined && shown !== null && Number.isFinite(Number(shown)) ? Math.max(0, Number(shown)) : needNow(plan, j);
    plan.ceiling = r6(plan.ceiling + add);
  }
  j.state = "waiting";
  delete j.why; delete j.need; delete j.cost; delete j.message;
  return touch(plan, now);
}

/**
 * Ceiling holds that fit again (a sibling was skipped or cancelled, or came out cheaper): back to waiting, in plan order,
 * each counted against what is left. They are re-priced and admitted again before they are sent. Limit holds stay (a
 * limit is the GM's call). -> the ids released.
 */
export function resumeFitting(plan, now = Date.now()) {
  const out = [];
  let acc = 0;
  for (const j of plan.jobs) {
    if (j.state !== "approval" || j.why !== "ceiling") continue;
    if (!admit(plan, j.cost ?? 0, acc).ok) continue;
    acc += Number(j.cost) || 0;
    j.state = "waiting";
    delete j.why; delete j.need; delete j.cost; delete j.message;
    out.push(j.id);
  }
  if (out.length) touch(plan, now);
  return out;
}

/**
 * "Ponów od tego etapu": a failed (or skipped / cancelled) job waits again, and so does what it held. A child the GM
 * skipped itself, or one held by ANOTHER skipped job, stays skipped (p4fix R-05). `cancel.by` says why a job was
 * cancelled: "gm" = the GM's own Pomiń on it, "plan" = Anuluj resztę, a job id = it waited for that skipped job.
 */
export function retry(plan, id, now = Date.now()) {
  const j = jobOf(plan, id);
  if (!j || !["failed", "cancelled", "pick"].includes(j.state)) return false;
  settle(j, now);
  j.state = "waiting";
  delete j.error; delete j.detail; delete j.note; delete j.code; delete j.cancel; delete j.pick;
  for (const d of descendants(plan, id)) {
    const x = jobOf(plan, d);
    if (x?.state !== "cancelled") continue;
    const by = x.cancel?.by;
    // old plans (no `cancel`) keep the old rule only for jobs held by this one
    if (by === id || by === "plan" || !x.cancel) { x.state = "waiting"; delete x.cancel; }
  }
  plan.cancelled = false;
  return touch(plan, now);
}

/** "Pomiń": this job and everything after it are not made; the rest of the plan goes on. */
export function skipJob(plan, id, now = Date.now()) {
  const j = jobOf(plan, id);
  if (!j || ["done", "skipped", "sent"].includes(j.state)) return false;
  settle(j, now);
  j.state = "cancelled"; j.cancel = { by: "gm" };
  for (const d of descendants(plan, id)) {
    const x = jobOf(plan, d);
    if (x && ["waiting", "approval", "failed"].includes(x.state)) { settle(x, now); x.state = "cancelled"; x.cancel = { by: id }; }
  }
  return touch(plan, now);
}

/** Settled failures kept per job (the newest), so Pracownia knows which owner failure rows the GM already decided. */
export const SETTLED_MAX = 5;

/**
 * Bugfix H-05: the GM decided a failed job (Zapłać ponownie / Pomiń / Anuluj resztę): the owner's failure rows of that
 * attempt (from when it was sent until now) are settled and leave Błędy for good, whatever the job does next.
 */
function settle(j, now) {
  if (j.state !== "failed") return;
  const since = Number(j.sentAt ?? j.failedAt) || 0;
  j.settled = [...(Array.isArray(j.settled) ? j.settled : []), { since, until: now }].slice(-SETTLED_MAX);
}

/**
 * Bugfix H-05: every settled failure of the plans: [{uuid, since, until}] (the actor, from when the failed attempt was
 * sent until the GM decided). Pracownia's foldPlanFailures moves the owner's failure rows of those windows to Historia.
 */
export function settledFailures(plans = []) {
  const out = [];
  for (const p of plans ?? []) for (const j of p?.jobs ?? []) {
    for (const s of Array.isArray(j.settled) ? j.settled : []) {
      if (j.actorUuid && Number.isFinite(Number(s?.until))) out.push({ uuid: String(j.actorUuid), since: Number(s.since) || 0, until: Number(s.until) });
    }
  }
  return out;
}

/** Cancel the rest: nothing more is sent. What is already out (a partia at the provider, a pick) is not touched. */
export function cancelPlan(plan, now = Date.now()) {
  let n = 0;
  for (const j of plan.jobs) if (["waiting", "approval", "failed"].includes(j.state)) { settle(j, now); j.state = "cancelled"; j.cancel = { by: "plan" }; n++; }
  plan.cancelled = true;
  return touch(plan, now) && n >= 0;
}

// ------------------------------------------------------------------------------------------------ store

/**
 * The stored list, cleaned (junk dropped). The driving lease survives (p4fix R-01: it was dropped here, so every tab
 * always took it): {owner, until} with an owner and a finite end, else null.
 */
export function normalizePlans(raw) {
  const list = Array.isArray(raw?.list) ? raw.list : [];
  const l = raw?.lease;
  const lease = l && typeof l.owner === "string" && l.owner && Number.isFinite(Number(l.until)) ? { owner: l.owner, until: Number(l.until) } : null;
  return { v: PLAN_V, list: list.filter((p) => p && typeof p.id === "string" && Array.isArray(p.jobs)), lease };
}

/**
 * The lease rule (pure): may `me` send now? {ok, renew} (renew = write a fresh lease). Another client's live lease
 * wins; one's own is renewed when less than half of it is left. Stage 5: `alive(owner)` (default: yes) = the owner's page
 * still answers (moinen-sync S1, plan-engine.mjs): a crashed or frozen tab's lease is free before `until`.
 */
export function leaseCheck(lease, me, now = Date.now(), ms = 60_000, alive = () => true) {
  if (lease && lease.owner !== me && lease.until > now && alive(lease.owner)) return { ok: false, renew: false };
  if (lease?.owner === me && lease.until - now > ms / 2) return { ok: true, renew: false };
  return { ok: true, renew: true };
}

/** Old finished plans leave the store (the newest KEEP_FINISHED stay a while). */
export function prunePlans(store, now = Date.now()) {
  const keep = [];
  let fin = 0;
  for (const p of [...store.list].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0))) {
    if (!isFinished(p)) { keep.push(p); continue; }
    if (fin < KEEP_FINISHED && now - (p.updatedAt ?? 0) < KEEP_FINISHED_MS) { keep.push(p); fin++; }
  }
  return { ...store, list: keep };
}

/** The job of a plan that still owns a cell (open or failed): the board shows it and does not let it be selected again. */
export function cellJob(store, actorUuid, column) {
  for (const p of store?.list ?? []) {
    if (isFinished(p)) continue;
    const j = p.jobs.find((x) => x.actorUuid === actorUuid && x.column === column && ["waiting", "approval", "sent", "pick", "failed"].includes(x.state));
    if (j) return { plan: p, job: j };
  }
  return null;
}

// ------------------------------------------------------------------------------------------------ batch slots (TH #1)

/**
 * How many batch slots a plan will take. Work is grouped by stage and column across the actors (all anchors in one
 * partia, all strips in one ...); a tier makes its own partia (another model / quality). A group whose jobs also order
 * depth maps through a batch (params.depthPerMap) adds one depth partia after it. `peak` = the most at once (one stage's
 * partie plus the previous stage's depth partie, still running).
 * @param {object[]} jobs  orderPlan jobs (or a plan's jobs)
 */
export function slotPlan(jobs = []) {
  const stages = new Map();   // stage -> {groups:Set, depth:Set}
  for (const j of jobs) {
    if (j.blocked?.length || j.mode !== "batch" || !(j.count > 0)) continue;
    const s = stages.get(j.stage ?? 1) ?? { groups: new Set(), depth: new Set() };
    const g = `${j.module}|${j.column}|${j.tier}`;
    s.groups.add(g);
    if (num(j.params?.depthPerMap) > 0) s.depth.add(g);
    stages.set(j.stage ?? 1, s);
  }
  const order = [...stages.keys()].sort((a, b) => a - b);
  let total = 0, peak = 0, prevDepth = 0;
  for (const k of order) {
    const s = stages.get(k);
    total += s.groups.size + s.depth.size;
    peak = Math.max(peak, s.groups.size + prevDepth, s.depth.size);
    prevDepth = s.depth.size;
  }
  return { total, peak };
}

/**
 * Bugfix H-02: how many of a job's images are depth maps ordered through their own partia after it (Talking Heads:
 * `params.depthN`; older specs: half the count when `depthPerMap` is set, one map per picture).
 */
export function depthCountOf(j) {
  if (!(num(j?.params?.depthPerMap) > 0)) return 0;
  const n = Math.floor(num(j.params.depthN));
  const count = Math.max(0, Math.floor(num(j.count)));
  return n > 0 ? Math.min(n, count) : Math.floor(count / 2);
}

/**
 * Bugfix H-02: the requests a plan really sends, for the per-image and batch-size limits (which are per request / per
 * partia, never the whole plan). Batch jobs are grouped like slotPlan: stage + module + column + tier = one partia
 * across the actors, its depth maps one more partia; every Teraz job is its own request(s) (cost / count per image).
 * The daily and monthly limits stay on the whole plan (the caller passes the whole cost).
 * @returns {{cost:number, count:number, batch:boolean}[]}
 */
export function planRequests(jobs = []) {
  const groups = new Map();
  const out = [];
  for (const j of jobs) {
    if (!j || j.blocked?.length || !(num(j.est?.cost) > 0) || !(j.count > 0)) continue;
    const count = Math.max(1, Math.floor(num(j.count)));
    const dn = depthCountOf(j);
    const depthCost = Math.min(num(j.est.cost), num(j.params?.depthPerMap) * dn);
    if (j.mode !== "batch") { out.push({ cost: r6(num(j.est.cost)), count, batch: false }); continue; }
    const key = `${j.stage ?? 1}|${j.module}|${j.column}|${j.tier}`;
    const add = (k, cost, n) => {
      if (!(n > 0)) return;
      const g = groups.get(k) ?? { cost: 0, count: 0, batch: true };
      g.cost = r6(g.cost + cost); g.count += n;
      groups.set(k, g);
    };
    add(key, num(j.est.cost) - depthCost, count - dn);
    add(`${key}|depth`, depthCost, dn);
  }
  return [...out, ...groups.values()];
}

/** Free batch slots: empty or finished records (finished ones are evicted for a new partia; never active or awaiting a pick). */
export function freeSlots(records = [], slots = 32) {
  // bughunt r4: a finished record with results waiting for "Ponów zapis" keeps its slot (record.mjs never evicts it)
  const busy = records.filter((r) => r && (!["done", "error", "cancelled"].includes(r.status) || holdsRetry(r))).length;
  return Math.max(0, slots - busy);
}

/** The slot verdict of the confirm: fits (peak within the free slots, keeping the reserve) or "waits" (split). */
export function slotVerdict(jobs, free) {
  const { total, peak } = slotPlan(jobs);
  const usable = Math.max(0, free - SLOT_RESERVE);
  return { total, peak, free, fits: peak <= usable, none: total === 0 };
}
