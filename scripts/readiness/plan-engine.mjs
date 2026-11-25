// UX phase 4 part 2 (I-5): the PLAN ENGINE. Runs the "Gotowość" plans ("zrób wszystko i odejdź") in the GM's browser:
// when a parent lands, its children are re-planned (their real estimate now), checked against what is left of the
// approved ceiling AND ai-gen's limits, and handed to their owners' run() in the plan's mode, grouped across actors per
// column (all anchors in one partia, all strips in one ...). The decisions are runner.mjs (pure); this file stores the
// plans (world setting `plans`, so they survive a reload like batch records), watches the cells and lists the plans in
// Pracownia (job source "plans").
//
// One browser drives a plan: the active GM, holding a short lease in the store (two tabs of one GM never send twice).
// A job is marked sent and SAVED before its owner is called: a reload in between can lose a job (it then fails as
// "noEffect" and can be retried) but never pays for it twice.
import { MODULE_ID } from "../constants.mjs";
import { fmtMoney } from "../gen-rules.mjs";
import { limitStatus, limitMessage } from "../limits.mjs";
import { listBatches, SLOTS } from "../batch/record.mjs";
import { registerJobSource, jobsChanged } from "../workshop/registry.mjs";
import { plural } from "../ui-kit/index.mjs";
import { cellStatus, labelOf } from "./registry.mjs";
import { cleanSpec } from "./plan.mjs";
import { readinessRegistry } from "./index.mjs";
import * as R from "./runner.mjs";

const L = (k, d) => (d ? game.i18n.format(k, d) : game.i18n.localize(k));
const TICK_MS = 15_000;
const LEASE_MS = 60_000;
// this tab's id: kept across a reload of the same tab (sessionStorage is per tab), so an F5 does not wait for its own lease
const CLIENT = (() => {
  try {
    const k = `${MODULE_ID}.planClient`;
    const v = globalThis.sessionStorage?.getItem(k) || Math.random().toString(36).slice(2, 10);
    globalThis.sessionStorage?.setItem(k, v);
    return v;
  } catch { return Math.random().toString(36).slice(2, 10); }
})();
const me = () => `${game.user?.id ?? ""}:${CLIENT}`;

// ------------------------------------------------------------------------------------------------ store

export function registerPlanSetting() {
  game.settings.register(MODULE_ID, R.PLAN_SETTING, {
    scope: "world", config: false, type: Object, default: {},
    onChange: () => { Hooks.callAll("moinensAiGen.plansUpdate"); jobsChanged(); schedule(); }
  });
}

export const planStore = () => { try { return R.normalizePlans(game.settings.get(MODULE_ID, R.PLAN_SETTING)); } catch { return R.normalizePlans(null); } };
export const listPlans = () => planStore().list;
export const getPlan = (id) => planStore().list.find((p) => p.id === id) ?? null;

let chain = Promise.resolve();
/** Serialised read-change-write. `fn(store)` changes it and returns true to save (false = nothing to save). */
function mutate(fn) {
  const run = chain.then(async () => {
    if (!game.user?.isGM) throw new Error("Only a GM can change plans.");
    const store = planStore();
    const res = await fn(store);
    if (res === false) return store;
    const next = R.prunePlans(store);
    await game.settings.set(MODULE_ID, R.PLAN_SETTING, { v: R.PLAN_V, list: next.list, lease: store.lease ?? null });
    return next;
  });
  chain = run.catch(() => {});
  return run;
}
/** Change one plan (fn(plan) returns true to save). */
const withPlan = (id, fn) => mutate((s) => { const p = s.list.find((x) => x.id === id); return p ? fn(p, s) : false; });

// ------------------------------------------------------------------------------------------------ the GM's actions

/**
 * Start a plan from the board's orderPlan() jobs. `ceiling` = the approved top of the range; `recipes` = {actorUuid:
 * recipe} (a snapshot: the plan keeps the recipe the GM approved). Returns the plan id.
 */
export async function startPlan({ jobs, ceiling, recipes = {}, title = "" }) {
  const id = `p${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const plan = R.newPlan({ id, jobs, ceiling, recipes, title, by: game.user?.id ?? "" });
  if (!plan.jobs.length) throw new Error(L("AIIMG.Plan.Err.empty"));
  await mutate((s) => { s.list.push(plan); return true; });
  schedule(50);
  return id;
}

export const approveJob = (planId, jobId) => withPlan(planId, (p) => R.approve(p, jobId)).then(() => schedule(50));
export const retryJob = (planId, jobId) => withPlan(planId, (p) => R.retry(p, jobId)).then(() => schedule(50));
export const skipJob = (planId, jobId) => withPlan(planId, (p) => R.skipJob(p, jobId)).then(() => schedule(50));
export const cancelPlan = (planId) => withPlan(planId, (p) => R.cancelPlan(p));
/** Forget a finished / cancelled plan (Pracownia's history keeps nothing of it; the pictures it made stay). */
export const removePlan = (planId) => mutate((s) => { const n = s.list.length; s.list = s.list.filter((p) => p.id !== planId); return s.list.length !== n; });

// ------------------------------------------------------------------------------------------------ engine

let timer = null;
let interval = null;
let ticking = false;
let again = false;
let auto = true;   // node tests drive the ticks by hand (_testing.manual())

const isDriver = () => {
  if (!game.user?.isGM) return false;
  const active = game.users?.activeGM;
  return !active || active.id === game.user.id;
};

/** Run a tick soon (hooks call this; many calls in a row make one tick). */
export function schedule(ms = 400) {
  if (!auto || !isDriver()) return;
  clearTimeout(timer);
  timer = setTimeout(() => { tick().catch((e) => console.error(`${MODULE_ID} | plan tick`, e)); }, ms);
}

async function tick() {
  if (ticking) { again = true; return; }
  ticking = true;
  try { await step(); }
  finally {
    ticking = false;
    if (again) { again = false; schedule(); }
  }
}

/** The lease: this browser drives the plans for LEASE_MS; another tab of the same GM waits. */
async function takeLease() {
  const s = planStore();
  const l = s.lease;
  if (l && l.owner !== me() && l.until > Date.now()) return false;
  if (l?.owner === me() && l.until - Date.now() > LEASE_MS / 2) return true;
  await mutate((st) => { st.lease = { owner: me(), until: Date.now() + LEASE_MS }; return true; });
  return true;
}

const columnOf = (key) => readinessRegistry.get(key);
const actorOf = async (uuid) => { try { return await fromUuid(uuid); } catch { return null; } };

async function statusMap(plan, jobs) {
  const out = new Map();
  for (const j of jobs) {
    const entry = columnOf(j.column);
    const actor = await actorOf(j.actorUuid);
    if (!entry) { out.set(j.id, null); continue; }
    if (!actor) { out.set(j.id, { state: "error", title: L("AIIMG.Ready.Err.gone") }); continue; }
    out.set(j.id, await cellStatus(entry, actor, { recipe: plan.recipes?.[j.actorUuid] ?? null }));
  }
  return out;
}

async function step() {
  if (!isDriver()) return;
  const plans = planStore().list.filter(R.needsTicks);
  if (!plans.length) { stopInterval(); return; }
  if (!(await takeLease())) { ensureInterval(); return; }
  for (const p0 of plans) {
    // 1. what landed (or failed) since the last tick
    const watch = p0.jobs.filter((j) => j.state === "sent" || j.state === "pick");
    if (watch.length) {
      const sts = await statusMap(p0, watch);
      await withPlan(p0.id, (p) => R.observe(p, (j) => sts.get(j.id) ?? null).length > 0);
    }
    // a ceiling hold that fits in what is left again goes on by itself (the GM approved that much once)
    if (getPlan(p0.id)?.jobs.some((j) => j.state === "approval" && j.why === "ceiling")) {
      await withPlan(p0.id, (p) => R.resumeFitting(p).length > 0);
    }
    // 2. the jobs whose turn it is: re-planned, checked, sent per column. Again while that frees more (a skipped job or
    // a Teraz run done at once lets its children start in the same tick); a job that stays put stops the loop
    let last = "";
    for (let pass = 0; pass < 6; pass++) {
      const plan = getPlan(p0.id);
      if (!plan) break;
      const ready = R.startable(plan).filter((j) => j.note !== "slots" || pass === 0);
      const sig = ready.map((j) => j.id).join(",");
      if (!ready.length || sig === last) break;
      last = sig;
      await sendReady(plan, ready);
    }
  }
  if (planStore().list.some(R.needsTicks)) ensureInterval(); else stopInterval();
}

function ensureInterval() { if (auto && !interval) interval = setInterval(() => schedule(0), TICK_MS); }
function stopInterval() { if (interval) { clearInterval(interval); interval = null; } }

/** Re-plan one waiting job with the plan's recipe snapshot: the spec of its real estimate now, or null (nothing to do). */
async function replan(plan, job, entry, actor) {
  const recipe = plan.recipes?.[job.actorUuid] ?? null;
  const desc = job.params?.description;
  const out = await entry.plan(actor, recipe, { description: () => (desc ? desc : undefined), plan: plan.id });
  const list = (Array.isArray(out) ? out : []).map((raw) => cleanSpec(raw, { column: job.column, module: entry.module, actorUuid: job.actorUuid, actorName: actor.name })).filter(Boolean);
  const spec = list.find((s) => s.column === job.column) ?? null;
  if (spec) spec.id = job.id;
  return spec;
}

async function sendReady(plan, ready) {
  const cols = readinessRegistry.list();
  const order = new Map(cols.map((c, i) => [c.key, i]));
  const byCol = new Map();
  for (const j of ready) { const l = byCol.get(j.column) ?? []; l.push(j); byCol.set(j.column, l); }
  let free = R.freeSlots(listBatches(), SLOTS);
  for (const column of [...byCol.keys()].sort((a, b) => (order.get(a) ?? 99) - (order.get(b) ?? 99))) {
    // the plan as saved now: an earlier column of this tick is already in `used` (marked sent), and ai-gen counts its
    // partia as committed for the limits; only what THIS column lets through is added on top (no double count)
    const cur = getPlan(plan.id) ?? plan;
    let extra = 0, extraCount = 0;
    const entry = columnOf(column);
    const jobs = byCol.get(column);
    // decisions for this column (async re-plans first, then one save)
    const go = [], skip = [], fail = [], hold = [], slots = [];
    for (const job of jobs) {
      if (!entry?.run || !entry?.plan) { fail.push([job.id, L("AIIMG.Plan.Err.noOwner", { what: job.column })]); continue; }
      const actor = await actorOf(job.actorUuid);
      if (!actor) { fail.push([job.id, L("AIIMG.Ready.Err.gone")]); continue; }
      let spec;
      try { spec = await replan(plan, job, entry, actor); }
      catch (e) { fail.push([job.id, String(e?.message ?? e)]); continue; }
      if (!spec) { skip.push(job.id); continue; }
      if (spec.needs) { fail.push([job.id, spec.needs === "description" ? L("AIIMG.Ready.Block.description") : spec.needs]); continue; }
      go.push({ job, spec });
    }
    // the ceiling and the limits, job by job in plan order (what this tick already let through counts)
    const accepted = [];
    for (const g of go) {
      const a = R.admit(cur, g.spec.est.cost, extra);
      if (!a.ok) { hold.push([g.job.id, { why: "ceiling", need: a.need, cost: a.cost }]); continue; }
      const lim = g.spec.est.cost > 0 ? limitStatus(extra + g.spec.est.cost, { count: extraCount + Math.max(1, g.spec.count), batch: g.spec.mode === "batch" }) : null;
      if (lim) { hold.push([g.job.id, { why: "limit", cost: g.spec.est.cost, message: limitMessage(lim) }]); continue; }
      accepted.push(g);
      extra += g.spec.est.cost; extraCount += Math.max(1, g.spec.count);
    }
    // batch slots: one partia per tier of this column (the owners group the actors), the reserve stays free
    let send = accepted;
    const batchTiers = new Set(accepted.filter((g) => g.spec.mode === "batch" && g.spec.count > 0).map((g) => g.spec.tier));
    if (batchTiers.size && free - R.SLOT_RESERVE < batchTiers.size) {
      const fit = new Set([...batchTiers].slice(0, Math.max(0, free - R.SLOT_RESERVE)));
      send = accepted.filter((g) => g.spec.mode !== "batch" || !(g.spec.count > 0) || fit.has(g.spec.tier));
      for (const g of accepted) if (!send.includes(g)) { slots.push(g.job.id); extra -= g.spec.est.cost; }
      free -= fit.size;
    } else free -= batchTiers.size;
    const now = Date.now();
    await withPlan(plan.id, (p) => {
      for (const id of skip) R.markSkipped(p, id, now);
      for (const [id, err] of fail) R.markFailed(p, id, err, now);
      for (const [id, h] of hold) R.markApproval(p, id, h, now);
      for (const id of slots) R.markSlots(p, id, now);
      for (const g of send) R.markSent(p, g.job.id, { cost: g.spec.est.cost, now, spec: g.spec });
      return true;
    });
    if (!send.length) continue;
    // the owner's run: one call per column with every actor's spec
    let res;
    const specs = send.map((g) => ({ ...g.spec, id: g.job.id }));
    try {
      res = await entry.run(specs, {
        planId: plan.id, cast: true,
        recipeOf: (uuid) => plan.recipes?.[uuid] ?? null
      });
    } catch (e) {
      console.error(`${MODULE_ID} | plan ${plan.id}: run ${column}`, e);
      res = { ok: [], failed: specs.map((s) => ({ id: s.id, error: String(e?.message ?? e) })) };
    }
    const picks = new Set(res?.picks ?? []);
    const failed = new Map((res?.failed ?? []).map((f) => [f.id, f]));
    // the cells right after the run: a Teraz run may already be done
    const after = await statusMap(plan, specs.map((s) => ({ id: s.id, column, actorUuid: s.actorUuid })));
    await withPlan(plan.id, (p) => {
      const t = Date.now();
      for (const s of specs) {
        const f = failed.get(s.id);
        if (f && f.code === "limit") {
          // the owner's own limit check said no (the limits changed in between): a hold, not a failure; nothing was paid
          R.markSubmitFailed(p, s.id, f.error, t);
          const j = R.jobOf(p, s.id);
          if (j) { j.state = "waiting"; delete j.error; R.markApproval(p, s.id, { why: "limit", cost: j.est.cost, message: f.error }, t); }
          continue;
        }
        if (f && f.code === "slots") {
          // every batch slot was taken in between: nothing was paid; it waits for a free slot (next tick)
          R.markSubmitFailed(p, s.id, f.error, t);
          const j = R.jobOf(p, s.id);
          if (j) { j.state = "waiting"; delete j.error; R.markSlots(p, s.id, t); }
          continue;
        }
        if (f) { R.markSubmitFailed(p, s.id, f.error, t); continue; }
        if (picks.has(s.id)) R.markPick(p, s.id, t);
      }
      R.observe(p, (j) => (picks.has(j.id) ? null : after.get(j.id) ?? null), t);
      return true;
    });
  }
}

/** GM only, once at ready: the engine starts (plans left from before a reload go on). */
export function startPlanEngine() {
  if (!game.user?.isGM) return;
  for (const h of ["aiImageGen.batchUpdate", "moinensAiGen.jobsUpdate", "updateActor", "moinens-talking-heads.genProgress", "moinensAiGen.readinessUpdate"]) {
    Hooks.on(h, () => { if (planStore().list.some(R.needsTicks)) schedule(); });
  }
  registerPlansSource();
  schedule(1500);
}

// ------------------------------------------------------------------------------------------------ texts

const colLabel = (key) => { const c = columnOf(key); return c ? labelOf(c) : key; };
const money = (v) => fmtMoney(v);
const jobName = (j) => `${j.actorName} · ${colLabel(j.column)}`;

/** The error code / text of a failed job, for the GM. */
export function errorText(j) {
  if (j.error === "didNotArrive") return L("AIIMG.Plan.Err.didNotArrive") + (j.detail ? ` (${j.detail})` : "");
  if (j.error === "noEffect") return L("AIIMG.Plan.Err.noEffect");
  return String(j.error ?? "");
}

/** "Czeka na: Wzorzec", "Czeka na wybór: Portret", "Wstrzymane: błąd Wzorca" ... */
export function holdText(plan, j) {
  const h = R.holdOf(plan, j);
  if (!h) return j.state === "waiting" ? L("AIIMG.Plan.Hold.next") : "";
  if (h.kind === "slots") return L("AIIMG.Plan.Hold.slots");
  const root = h.root ?? h.job;
  const what = colLabel(root.column);
  if (root.state === "failed") return L("AIIMG.Plan.Hold.failed", { what });
  if (root.state === "approval") return L("AIIMG.Plan.Hold.approval", { what });
  if (root.state === "pick") return L("AIIMG.Plan.Hold.pick", { what });
  if (root.state === "cancelled") return L("AIIMG.Plan.Hold.cancelled", { what });
  return L("AIIMG.Plan.Hold.parent", { what: colLabel(h.job.column) });
}

/** One line for a failure: what is done, what failed, what is not done because of it. */
export function failureText(plan, id) {
  const r = R.failureReport(plan, id);
  if (!r) return "";
  const parts = [];
  if (r.done.length) parts.push(L("AIIMG.Plan.Fail.done", { list: r.done.map((j) => colLabel(j.column)).join(", ") }));
  parts.push(L("AIIMG.Plan.Fail.failed", { what: colLabel(r.job.column), error: errorText(r.job) }));
  const going = r.otherOpen.filter((j) => j.actorUuid === r.job.actorUuid && ["sent", "pick", "waiting", "approval"].includes(j.state));
  if (going.length) parts.push(L("AIIMG.Plan.Fail.open", { list: going.map((j) => colLabel(j.column)).join(", ") }));
  if (r.blocked.length) parts.push(L("AIIMG.Plan.Fail.notDone", { list: [...new Set(r.blocked.map((j) => (j.actorUuid === r.job.actorUuid ? colLabel(j.column) : jobName(j))))].join(", ") }));
  return parts.join(" ");
}

/** "3 z 14 gotowe · wydano do $0.80 z $2.90". */
export function progressText(plan) {
  const s = R.summary(plan);
  return [
    L("AIIMG.Plan.Progress", { done: s.finished, total: s.total }),
    L("AIIMG.Plan.Money", { used: money(s.used), ceiling: money(s.ceiling) })
  ].join(" · ");
}

// ------------------------------------------------------------------------------------------------ Pracownia

const STATE_ROW = { running: "running", approval: "approve", pick: "pick", failed: "error", done: "done", cancelled: "cancelled" };

function planRows() {
  const rows = [];
  for (const plan of listPlans()) {
    const s = R.summary(plan);
    const actors = new Set(plan.jobs.map((j) => j.actorUuid)).size;
    rows.push({
      id: `plan:${plan.id}`, caller: MODULE_ID, name: L("AIIMG.Plan.Group"), state: STATE_ROW[s.state] ?? "running",
      what: plural("AIIMG.Plan.What", actors, { one: "Plan for {n} character", other: "Plan for {n} characters" }),
      detail: [progressText(plan), s.approval ? plural("AIIMG.Plan.NeedsYou", s.approval, { one: "{n} to approve", other: "{n} to approve" }) : ""].filter(Boolean).join(" · "),
      at: plan.updatedAt, mode: plan.jobs.every((j) => j.mode === "fast") ? "now" : "batch",
      actionLabel: R.isFinished(plan) ? L("AIIMG.Plan.Act.forget") : L("AIIMG.Plan.Act.board"), attention: s.state === "approval"
    });
    for (const j of plan.jobs) {
      const base = { caller: MODULE_ID, uuid: j.actorUuid, name: j.actorName, at: j.failedAt ?? j.sentAt ?? plan.updatedAt, mode: j.mode === "fast" ? "now" : "batch", cost: j.est.cost };
      const what = `${colLabel(j.column)}${j.label ? ` · ${j.label}` : ""}`;
      if (j.state === "approval") {
        rows.push({ ...base, id: `job:${plan.id}:${j.id}`, state: "approve", what, attention: true, primary: true,
          detail: j.why === "limit" ? L("AIIMG.Plan.Approve.limit", { message: j.message }) : L("AIIMG.Plan.Approve.ceiling", { cost: money(j.cost), left: money(Math.max(0, R.remaining(plan))), need: money(R.needNow(plan, j)) }),
          actionLabel: L("AIIMG.Plan.Act.decide") });
      } else if (j.state === "failed") {
        rows.push({ ...base, id: `job:${plan.id}:${j.id}`, state: "error", what, detail: failureText(plan, j.id), actionLabel: L("AIIMG.Plan.Act.retry"), primary: true });
      } else if (j.state === "pick") {
        rows.push({ ...base, id: `job:${plan.id}:${j.id}`, state: "pick", what, detail: L("AIIMG.Plan.PickWait", { list: R.descendants(plan, j.id).map((d) => colLabel(R.jobOf(plan, d)?.column)).filter(Boolean).join(", ") || "—" }),
          actionLabel: L("AIIMG.Plan.Act.decide"), primary: true });
      } else if (j.state === "waiting" && !plan.cancelled) {
        rows.push({ ...base, id: `job:${plan.id}:${j.id}`, state: "waiting", what, detail: `⏳ ${holdText(plan, j)}`, actionLabel: L("AIIMG.Plan.Act.board") });
      }
    }
  }
  return rows;
}

const openBoard = () => import("./board-app.mjs").then((m) => m.ReadinessApp.open());

/** The decision on a "Do akceptacji" / failed / pick row: one dialog, the GM's options with their prices. */
async function decide(planId, jobId) {
  const plan = getPlan(planId);
  const j = plan ? R.jobOf(plan, jobId) : null;
  if (!j) return;
  const { DialogV2 } = foundry.applications.api;
  const esc = foundry.utils.escapeHTML;
  const after = R.descendants(plan, jobId).map((d) => R.jobOf(plan, d)).filter(Boolean);
  const afterLine = after.length ? `<p class="hint">${esc(L("AIIMG.Plan.Decide.after", { list: [...new Set(after.map(jobName))].join(", ") }))}</p>` : "";
  let text, buttons;
  if (j.state === "approval") {
    text = j.why === "limit" ? L("AIIMG.Plan.Approve.limit", { message: j.message })
      : L("AIIMG.Plan.Approve.ceiling", { cost: money(j.cost), left: money(Math.max(0, R.remaining(plan))), need: money(R.needNow(plan, j)) });
    buttons = [
      { action: "approve", label: j.why === "limit" ? L("AIIMG.Plan.Decide.again") : L("AIIMG.Plan.Decide.approve", { need: money(R.needNow(plan, j)) }), icon: "fa-solid fa-check", default: true },
      ...(j.why === "limit" ? [{ action: "limits", label: L("AIIMG.Pracownia.Act.limits"), icon: "fa-solid fa-sliders" }] : []),
      { action: "skip", label: L("AIIMG.Plan.Decide.skip"), icon: "fa-solid fa-forward" },
      { action: "cancel", label: L("AIIMG.Plan.Decide.cancel"), icon: "fa-solid fa-xmark" }
    ];
  } else if (j.state === "failed") {
    text = failureText(plan, jobId);
    buttons = [
      { action: "retry", label: L("AIIMG.Plan.Act.retry"), icon: "fa-solid fa-rotate-right", default: true },
      { action: "open", label: L("AIIMG.Plan.Decide.open"), icon: "fa-solid fa-up-right-from-square" },
      { action: "skip", label: L("AIIMG.Plan.Decide.skip"), icon: "fa-solid fa-forward" },
      { action: "cancel", label: L("AIIMG.Plan.Decide.cancel"), icon: "fa-solid fa-xmark" }
    ];
  } else if (j.state === "pick") {
    text = L("AIIMG.Plan.Decide.pick", { what: jobName(j) });
    buttons = [
      { action: "open", label: L("AIIMG.Plan.Decide.open"), icon: "fa-solid fa-up-right-from-square", default: true },
      { action: "retry", label: L("AIIMG.Plan.Decide.again"), icon: "fa-solid fa-rotate-right" },
      { action: "skip", label: L("AIIMG.Plan.Decide.skip"), icon: "fa-solid fa-forward" }
    ];
  } else return openBoard();
  const choice = await DialogV2.wait({
    window: { title: L("AIIMG.Plan.Decide.title", { what: jobName(j) }) },
    content: `<p>${esc(text)}</p>${afterLine}<p class="hint">${esc(progressText(plan))}</p>`,
    buttons, rejectClose: false, modal: true
  });
  if (choice === "approve") return approveJob(planId, jobId);
  if (choice === "retry") return retryJob(planId, jobId);
  if (choice === "skip") return skipJob(planId, jobId);
  if (choice === "cancel") return cancelPlan(planId);
  if (choice === "limits") return import("../limits.mjs").then((m) => m.openLimitSettings());
  if (choice === "open") {
    const entry = columnOf(j.column);
    const actor = await actorOf(j.actorUuid);
    if (entry && actor) return entry.open(actor, { focus: j.column });
  }
}

let sourceOff = null;
function registerPlansSource() {
  if (sourceOff) return;
  sourceOff = registerJobSource({
    id: "plans", title: L("AIIMG.Plan.Group"), list: planRows,
    act: (rowId) => {
      const [kind, planId, ...rest] = String(rowId).split(":");
      if (kind === "plan") {
        const p = getPlan(planId);
        if (p && R.isFinished(p)) return removePlan(planId);
        return openBoard();
      }
      if (kind === "job") return decide(planId, rest.join(":"));
    }
  });
}

/** For the board: the plan job that owns a cell (or null). */
export const planCell = (actorUuid, column) => R.cellJob(planStore(), actorUuid, column);
/** For the board's footer: plans still running / waiting for the GM. */
export const openPlans = () => listPlans().filter((p) => !R.isFinished(p));
export { R as runner, colLabel };
/** Node tests: no timers, one tick at a time. */
export const _testing = { manual() { auto = false; clearTimeout(timer); stopInterval(); }, tick: () => tick() };
