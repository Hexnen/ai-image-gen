// UX phase 4 part 2 (I-5): the PLAN ENGINE. Runs the "Gotowość" plans ("zrób wszystko i odejdź") in the GM's browser:
// when a parent lands, its children are re-planned (their real estimate now), checked against what is left of the
// approved ceiling AND ai-gen's limits, and handed to their owners' run() in the plan's mode, grouped across actors per
// column (all anchors in one partia, all strips in one ...). The decisions are runner.mjs (pure); this file stores the
// plans, watches the cells and lists the plans in Pracownia (job source "plans").
//
// p4fix (review R-01, R-02, R-06, R-11): WHERE plans live and WHO sends.
//  - A plan lives in THIS browser's storage (localStorage, per world and GM user), never in a world setting: a plan
//    carries the GM's descriptions and the actors being planned, and every world setting reaches every player (R-06).
//    So the plan runs in the browser that started it; any tab of it may drive it. Plans of phase 4 still in the old
//    world setting `plans` move here once (one GM browser claims them; the setting is emptied).
//  - Every change is a read-change-write under ONE lock shared by the tabs of this browser (Web Locks; without them a
//    storage mutex), and nothing is written when nothing changed (R-02: a batch out for hours costs no writes; a tick is
//    never started by its own write).
//  - Sending: the tab holding the lease (kept in the store, it survives normalising) marks the jobs sent under the lock,
//    and calls the owner's run() ONLY for the jobs that write marked as its own (R-01: two tabs never pay twice).
//    A job is marked sent and SAVED before its owner is called: a reload in between can lose a job (it then fails as
//    "noEffect" and can be retried) but never pays for it twice.
import { MODULE_ID } from "../constants.mjs";
import { settingGet, UNSET } from "../sync/settings.mjs";
import { fmtMoney } from "../gen-rules.mjs";
import { joinReason } from "../reason-text.mjs";
import { limitStatus, limitMessage } from "../limits.mjs";
import { listBatches, SLOTS } from "../batch/record.mjs";
import { registerJobSource, jobsChanged } from "../workshop/registry.mjs";
import { plural } from "../ui-kit/index.mjs";
import { cellStatus, labelOf } from "./registry.mjs";
import { cleanSpec, jobLabel } from "./plan.mjs";
import { readinessRegistry } from "./index.mjs";
import { descriptionOf } from "./descriptions.mjs";
import * as R from "./runner.mjs";
import { locf as L, sleep } from "../ui-kit/util.mjs";
import { serial as makeSerial } from "../sync/doc-write.mjs";
import { inFoundry, page } from "../sync/lib.mjs";

const TICK_MS = 15_000;
const LEASE_MS = 60_000;
// Stage 5 (2026-12-01, sync-primitives.md §14): in Foundry the lease owner is this PAGE (moinen-sync S1 page id), and a lease of a
// page of this user that is neither this page nor a live sibling (crashed, closed, frozen and declared gone) is free at once instead
// of after LEASE_MS. A plan still lives in ONE browser's storage, so the sender is any tab of that browser (not the user's acting
// page, which may be another browser). Node tests: this module instance's own id (sessionStorage), as before.
// this tab's id: kept across a reload of the same tab (sessionStorage is per tab), so an F5 does not wait for its own lease
const CLIENT = (() => {
  try {
    const k = `${MODULE_ID}.planClient`;
    const v = globalThis.sessionStorage?.getItem(k) || Math.random().toString(36).slice(2, 10);
    globalThis.sessionStorage?.setItem(k, v);
    return v;
  } catch { return Math.random().toString(36).slice(2, 10); }
})();
const pageId = () => (inFoundry() ? page.id ?? CLIENT : CLIENT);
const me = () => `${game.user?.id ?? ""}:${pageId()}`;
/** The lease owner's page still answers (another user's: cannot be pinged, its `until` decides; node: always). */
const ownerAlive = (owner) => {
  if (!inFoundry()) return true;
  const s = String(owner ?? ""), i = s.indexOf(":");
  if (s.slice(0, i) !== (game.user?.id ?? "")) return true;
  return page.liveSibling(s.slice(i + 1));
};

// ------------------------------------------------------------------------------------------------ store

/** The old world setting: registered so phase-4 plans can be read once and moved (nothing writes plans there any more). */
export function registerPlanSetting() {
  game.settings.register(MODULE_ID, R.PLAN_SETTING, { scope: "world", config: false, type: Object, default: {} });
}

let storageOverride = null;   // node tests: this instance's own "browser"
const storage = () => { try { return storageOverride ?? globalThis.localStorage ?? null; } catch { return null; } };
const storeKey = () => `${MODULE_ID}.plans.${game.world?.id ?? "world"}.${game.user?.id ?? ""}`;
const readRaw = () => { try { return JSON.parse(storage()?.getItem(storeKey()) ?? "null"); } catch { return null; } };
const listJSON = (raw) => JSON.stringify(Array.isArray(raw?.list) ? raw.list : []);

export const planStore = () => R.normalizePlans(readRaw());
export const listPlans = () => planStore().list;
export const getPlan = (id) => planStore().list.find((p) => p.id === id) ?? null;

/** Web Locks (every tab of this browser) when there are any. */
const webLocks = () => { try { const l = globalThis.navigator?.locks; return typeof l?.request === "function" ? l : null; } catch { return null; } };
const MUTEX_TTL = 8_000;
const MUTEX_SETTLE = 60;
/** Without Web Locks (an insecure http page): a storage mutex (write a token, let it settle, check it is still ours). */
async function storageMutex(fn) {
  const s = storage();
  if (!s) return fn();
  const key = `${storeKey()}.mutex`;
  const token = `${me()}:${Math.random().toString(36).slice(2, 8)}`;
  const read = () => { try { return JSON.parse(s.getItem(key) ?? "null"); } catch { return null; } };
  for (let i = 0; i < 200; i++) {
    const cur = read();
    if (!cur || !(cur.until > Date.now())) {
      s.setItem(key, JSON.stringify({ token, until: Date.now() + MUTEX_TTL }));
      await sleep(MUTEX_SETTLE);
      if (read()?.token === token) {
        try { return await fn(); }
        finally { try { if (read()?.token === token) s.removeItem(key); } catch { /* storage gone */ } }
      }
    }
    await sleep(15 + Math.random() * 45);
  }
  throw new Error("The plan store is busy (another tab holds it).");
}
const withLock = (fn) => { const l = webLocks(); return l ? l.request(`${storeKey()}.lock`, { mode: "exclusive" }, fn) : storageMutex(fn); };

// local announcements: Pracownia and the board re-render; the engine's own hook listeners ignore them (no self-driven tick)
let emitting = false;
function announce() {
  emitting = true;
  try { Hooks.callAll("moinensAiGen.plansUpdate"); jobsChanged(); }
  finally { emitting = false; }
}

const serial = makeSerial();   // C6: sync/doc-write.mjs
/**
 * Serialised read-change-write under the store lock. `fn(store)` changes the store and returns false (nothing to
 * save), true (save) or {save, value}. Resolves {store, value, saved}. Nothing is written when the data is the same.
 */
function mutate(fn) {
  const run = serial(() => withLock(async () => {
    if (!game.user?.isGM) throw new Error("Only a GM can change plans.");
    // the stored text before: the store's objects are changed in place, so only the text tells what really changed
    let textBefore = null;
    try { textBefore = storage()?.getItem(storeKey()) ?? null; } catch { textBefore = null; }
    let rawBefore = null;
    try { rawBefore = JSON.parse(textBefore ?? "null"); } catch { rawBefore = null; }
    const listBefore = listJSON(rawBefore);
    const store = R.normalizePlans(rawBefore);
    const res = await fn(store);
    const save = res && typeof res === "object" ? !!res.save : res !== false;
    const value = res && typeof res === "object" ? res.value : res;
    if (!save) return { store, value, saved: false };
    const next = R.prunePlans(store);
    const out = { v: R.PLAN_V, list: next.list, lease: store.lease ?? null };
    const json = JSON.stringify(out);
    if (json === textBefore) return { store: next, value, saved: false };
    storage()?.setItem(storeKey(), json);
    return { store: next, value, saved: true, listChanged: listJSON(out) !== listBefore };
  }));
  return run.then((r) => { if (r.listChanged) announce(); return r; });
}
/** Change one plan (fn(plan, store) returns false / true / {save, value}). */
const withPlan = (id, fn) => mutate((s) => { const p = s.list.find((x) => x.id === id); return p ? fn(p, s) : false; });

// another tab of this browser changed the plans: re-render here, and drive what it asked for (approve, retry ...)
let lastSeenList = null;
function onStorage(ev) {
  if (ev?.key !== storeKey()) return;
  const now = listJSON((() => { try { return JSON.parse(ev.newValue ?? "null"); } catch { return null; } })());
  if (now === lastSeenList) return;
  lastSeenList = now;
  announce();
  schedule();
}

/**
 * Phase-4 plans in the old world setting move into this browser, once. Two GM browsers loading together: each writes its
 * claim, waits until every write has landed, and only the one whose claim stands takes them (then the setting is emptied).
 */
const CLAIM_SETTLE_MS = 2_500;
export async function migrateWorldPlans({ settle = CLAIM_SETTLE_MS } = {}) {
  if (!game.user?.isGM) return false;
  const raw = settingGet(R.PLAN_SETTING, UNSET);
  if (raw === UNSET) return false;
  if (!Array.isArray(raw?.list) || !raw.list.length) return false;
  if (raw.claim && raw.claim.owner !== me() && Date.now() - (Number(raw.claim.at) || 0) < settle * 4) return false;
  const claim = { owner: me(), at: Date.now() };
  await game.settings.set(MODULE_ID, R.PLAN_SETTING, { ...raw, claim });
  await sleep(settle);
  const cur = settingGet(R.PLAN_SETTING, UNSET);
  if (cur === UNSET) return false;
  if (cur?.claim?.owner !== me() || !Array.isArray(cur?.list)) return false;
  const moved = R.normalizePlans(cur).list;
  await mutate((s) => {
    let n = 0;
    for (const p of moved) if (!s.list.some((x) => x.id === p.id)) { s.list.push(p); n++; }
    return n > 0;
  });
  await game.settings.set(MODULE_ID, R.PLAN_SETTING, {});
  console.info(`${MODULE_ID} | moved ${moved.length} plan(s) from the world setting into this browser`);
  schedule(50);
  return true;
}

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

/** `shown` = the extra the GM saw on the button (R-12: approving adds exactly that). */
export const approveJob = (planId, jobId, shown) => withPlan(planId, (p) => R.approve(p, jobId, Date.now(), shown)).then(() => schedule(50));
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

/** Run a tick soon (hooks call this; many calls in a row make one tick). */
export function schedule(ms = 400) {
  if (!auto || !game.user?.isGM) return;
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

/** The lease to SEND: this tab sends for LEASE_MS; another tab of this browser waits. Written only when taken / renewed. */
async function takeLease() {
  if (inFoundry()) await page.acting();   // the settle window: this tab knows its siblings before it judges a sibling's lease
  const r = await mutate((st) => {
    const c = R.leaseCheck(st.lease, me(), Date.now(), LEASE_MS, ownerAlive);
    if (!c.ok) return { save: false, value: false };
    if (!c.renew) return { save: false, value: true };
    st.lease = { owner: me(), until: Date.now() + LEASE_MS };
    return { save: true, value: true };
  });
  return r.value === true;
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

/**
 * A sent job of ANOTHER live tab (its Teraz run may still be going, and its "running" is in that tab's memory): this tab
 * reads only its final answers (ready / error / n-a), never "missing", so it cannot fail it as "did not arrive".
 */
const othersJob = (store, j) => j.state === "sent" && j.sentBy && j.sentBy !== me() && store.lease?.owner === j.sentBy && store.lease.until > Date.now() && ownerAlive(j.sentBy);
const finalOnly = (st) => (st && ["ready", "error", "n-a"].includes(st.state) ? st : null);

async function step() {
  if (!game.user?.isGM) return;
  const plans = planStore().list.filter(R.needsTicks);
  if (!plans.length) { stopInterval(); return; }
  for (const p0 of plans) {
    // 1. what landed (or failed, or was fixed elsewhere) since the last tick: written only when something changed
    const watch = p0.jobs.filter((j) => j.state === "sent" || j.state === "pick" || j.state === "failed");
    if (watch.length) {
      const sts = await statusMap(p0, watch);
      await withPlan(p0.id, (p, s) => R.observe(p, (j) => (othersJob(s, j) ? finalOnly(sts.get(j.id)) : sts.get(j.id) ?? null)).length > 0);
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
      const ready = R.startable(plan).filter((j) => !j.note || pass === 0);
      const sig = ready.map((j) => j.id).join(",");
      if (!ready.length || sig === last) break;
      last = sig;
      if (!(await takeLease())) break;   // another tab of this browser sends now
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
  // the description the GM keeps now (changed after a refusal: a retry uses the new one), else the one the plan started with
  const desc = descriptionOf(job.actorUuid) || job.params?.description;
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
    let extra = 0;
    const entry = columnOf(column);
    const jobs = byCol.get(column);
    // decisions for this column (async re-plans first, then one save)
    const go = [], skip = [], fail = [], hold = [], slots = [], busy = [];
    for (const job of jobs) {
      if (!entry?.run || !entry?.plan) { fail.push([job.id, L("AIIMG.Plan.Err.noOwner", { what: job.column })]); continue; }
      const actor = await actorOf(job.actorUuid);
      if (!actor) { fail.push([job.id, L("AIIMG.Ready.Err.gone")]); continue; }
      // p4fix R-03: the cell NOW, before anything is paid: made meanwhile (by hand, another plan, a retry elsewhere) =
      // nothing to do; being made elsewhere = wait for it. Only a gap is planned and sent.
      const now = await cellStatus(entry, actor, { recipe: plan.recipes?.[job.actorUuid] ?? null });
      if (now.state === "ready" || now.state === "n-a") { skip.push(job.id); continue; }
      if (now.state === "running") { busy.push(job.id); continue; }
      let spec;
      try { spec = await replan(plan, job, entry, actor); }
      catch (e) { fail.push([job.id, String(e?.message ?? e)]); continue; }
      if (!spec) { skip.push(job.id); continue; }
      if (spec.needs) { fail.push([job.id, spec.needs === "description" ? L("AIIMG.Ready.Block.description") : spec.needs]); continue; }
      go.push({ job, spec });
    }
    // the ceiling and the limits, job by job in plan order (what this tick already let through counts)
    // bugfix H-02: per image = this job's own price per picture; batch size = the partia this job joins (this column's
    // tier, across the actors; its depth maps are their own partia), never every image of the column or the plan
    const accepted = [];
    const partia = new Map();   // tier -> {main, depth} images already let through this tick
    for (const g of go) {
      const a = R.admit(cur, g.spec.est.cost, extra);
      if (!a.ok) { hold.push([g.job.id, { why: "ceiling", need: a.need, cost: a.cost }]); continue; }
      const n = Math.max(1, g.spec.count);
      const isBatch = g.spec.mode === "batch";
      const dn = R.depthCountOf(g.spec);
      const pt = partia.get(g.spec.tier) ?? { main: 0, depth: 0 };
      const size = isBatch ? Math.max(pt.main + Math.max(1, n - dn), pt.depth + dn) : n;
      const lim = g.spec.est.cost > 0 ? limitStatus(extra + g.spec.est.cost, { count: size, batch: isBatch, perRequest: g.spec.est.cost / n }) : null;
      if (lim) { hold.push([g.job.id, { why: "limit", cost: g.spec.est.cost, message: limitMessage(lim) }]); continue; }
      accepted.push(g);
      extra += g.spec.est.cost;
      if (isBatch) partia.set(g.spec.tier, { main: pt.main + Math.max(1, n - dn), depth: pt.depth + dn });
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
    const t0 = Date.now();
    const mark = inFoundry() ? page.loadMark() : null;   // this tab's load as its siblings see it (changes when declared gone)
    // one write: the decisions, and "sent" ONLY while this tab holds the lease; run() gets exactly the jobs this write
    // marked (a job another tab marked first is not waiting any more and is not ours)
    const marked = await withPlan(plan.id, (p, s) => {
      for (const id of skip) R.markSkipped(p, id, t0);
      for (const [id, err] of fail) R.markFailed(p, id, err, t0);
      for (const [id, h] of hold) R.markApproval(p, id, h, t0);
      for (const id of slots) R.markSlots(p, id, t0);
      for (const id of busy) R.markBusy(p, id, t0);
      const mine = [];
      if (R.leaseCheck(s.lease, me(), t0, LEASE_MS, ownerAlive).ok && s.lease?.owner === me()) {
        for (const g of send) if (R.markSent(p, g.job.id, { cost: g.spec.est.cost, now: t0, spec: g.spec, by: me() })) mine.push(g.job.id);
      }
      return { save: true, value: mine };
    });
    let ours = new Set(marked.value ?? []);
    if (ours.size && !(await stillSender(plan.id, mark))) {
      // stage 5 FENCE before the paid call: this tab was frozen (or cut off) after it marked the jobs and a sibling declared it
      // gone; the sibling may hold the lease now. Nothing was paid: the jobs go back to "waiting" for the lease holder to send.
      const back = [...ours];
      await withPlan(plan.id, (p) => back.map((id) => R.unsend(p, id)).some(Boolean));
      console.warn(`${MODULE_ID} | plan ${plan.id}: this tab paused before sending; ${back.length} job(s) left for the tab that sends now`);
      ours = new Set();
    }
    const goNow = send.filter((g) => ours.has(g.job.id));
    if (!goNow.length) continue;
    // the owner's run: one call per column with every actor's spec
    let res;
    const specs = goNow.map((g) => ({ ...g.spec, id: g.job.id }));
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
    const pickInfo = res?.pickInfo ?? {};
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
        if (picks.has(s.id)) R.markPick(p, s.id, t, pickInfo[s.id] ?? null);
      }
      R.observe(p, (j) => (picks.has(j.id) ? null : after.get(j.id) ?? null), t);
      return true;
    });
  }
}

/**
 * Stage 5 FENCE (Foundry): right before the owners' run() (the paid call). A round trip to this user's other pages first
 * (page.confirm: it also drains the events a frozen tab queued, e.g. a sibling's "gone" verdict), then: this tab's load is the one
 * that marked the jobs (not declared gone since) and the lease is still this tab's and live. Node tests: always.
 */
async function stillSender(planId, mark) {
  if (!inFoundry()) return true;
  await page.confirm();   // the answer (acting or not) does not matter here: the drain and the verdicts do
  if (page.loadMark() !== mark) return false;
  const st = planStore();
  return !!getPlan(planId) && st.lease?.owner === me() && st.lease.until > Date.now() && ownerAlive(me());
}

/** GM only, once at ready: the engine starts (plans left from before a reload go on). */
export function startPlanEngine() {
  if (!game.user?.isGM) return;
  for (const h of ["aiImageGen.batchUpdate", "moinensAiGen.jobsUpdate", "updateActor", "moinens-talking-heads.genProgress", "moinensAiGen.readinessUpdate"]) {
    Hooks.on(h, () => { if (!emitting && planStore().list.some(R.needsTicks)) schedule(); });
  }
  try { globalThis.addEventListener?.("storage", onStorage); } catch { /* no window (tests) */ }
  lastSeenList = listJSON(readRaw());
  registerPlansSource();
  migrateWorldPlans().catch((e) => console.error(`${MODULE_ID} | plans: moving the old world setting`, e));
  schedule(1500);
}

// ------------------------------------------------------------------------------------------------ texts

const colLabel = (key) => { const c = columnOf(key); return c ? labelOf(c) : key; };
const money = (v) => fmtMoney(v);
const jobName = (j) => `${j.actorName} · ${colLabel(j.column)}`;

/** The error code / text of a failed job, for the GM. */
export function errorText(j) {
  // error-text: the detail is a sentence after the message, never "(…)" around a text that has its own
  if (j.error === "didNotArrive") return joinReason(L("AIIMG.Plan.Err.didNotArrive"), j.detail);
  if (j.error === "noEffect") return L("AIIMG.Plan.Err.noEffect");
  return String(j.error ?? "");
}

/** "Czeka na: Wzorzec", "Czeka na wybór: Portret", "Wstrzymane: błąd Wzorca" ... */
export function holdText(plan, j) {
  const h = R.holdOf(plan, j);
  if (!h) return j.state === "waiting" ? L("AIIMG.Plan.Hold.next") : "";
  if (h.kind === "slots") return L("AIIMG.Plan.Hold.slots");
  if (h.kind === "busy") return L("AIIMG.Plan.Hold.busy");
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
  // error-text: "Nie udało się: Portret. <reason>." (was "Błąd: Portret (<reason>).", nesting the reason's own brackets)
  parts.push(joinReason(L("AIIMG.Plan.Fail.failed", { what: colLabel(r.job.column), error: "" }), errorText(r.job)));
  // R-13: "still under way" = really moving (sent, picking, or waiting with nothing stopped above it)
  const going = r.going.filter((j) => j.actorUuid === r.job.actorUuid);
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

/**
 * The plan's rows. R-08: each thing that needs the GM appears ONCE: the job rows (to approve, to pick, failed) are the
 * rows; the plan's own summary row shows only while nothing of it needs the GM. A failed job's row carries `fold`
 * (actor + since when), so Pracownia folds the owner's row of the same failure into it (jobs-model foldPlanFailures).
 * R-14: a job stopped by a failure, a skip, an approval or a pick has no row of its own (the row of what stops it lists
 * it); only jobs that really move are listed under W toku.
 */
/**
 * Bugfix H-07: the "Do akceptacji" text. A stage is priced again when its turn comes (made from what the earlier stages
 * made, with the latest measured prices); when that is above the price the plan was approved with, both prices are
 * said, so the stop is explained instead of looking like a planning error.
 */
function ceilingText(plan, j, need) {
  const d = { cost: money(j.cost), left: money(Math.max(0, R.remaining(plan))), need: money(need), planned: money(j.est?.cost ?? 0) };
  return L(Number(j.cost) > Number(j.est?.cost ?? 0) + 1e-6 ? "AIIMG.Plan.Approve.ceilingRepriced" : "AIIMG.Plan.Approve.ceiling", d);
}

function planRows() {
  const rows = [];
  for (const plan of listPlans()) {
    const s = R.summary(plan);
    const actors = new Set(plan.jobs.map((j) => j.actorUuid)).size;
    const needsGM = plan.jobs.some((j) => ["approval", "pick", "failed"].includes(j.state)) && !plan.cancelled;
    if (!needsGM) {
      rows.push({
        id: `plan:${plan.id}`, caller: MODULE_ID, name: L("AIIMG.Plan.Group"), state: s.state === "done" ? "done" : s.state === "cancelled" ? "cancelled" : "running",
        what: plural("AIIMG.Plan.What", actors, { one: "Plan for {n} character", other: "Plan for {n} characters" }),
        detail: progressText(plan),
        at: plan.updatedAt, mode: plan.jobs.every((j) => j.mode === "fast") ? "now" : "batch",
        actionLabel: R.isFinished(plan) ? L("AIIMG.Plan.Act.forget") : L("AIIMG.Plan.Act.board")
      });
    }
    for (const j of plan.jobs) {
      const base = { caller: MODULE_ID, uuid: j.actorUuid, name: j.actorName, at: j.failedAt ?? j.sentAt ?? plan.updatedAt, mode: j.mode === "fast" ? "now" : "batch", cost: j.est.cost };
      const lbl = jobLabel(j, game.i18n);
      const what = `${colLabel(j.column)}${lbl ? ` · ${lbl}` : ""}`;
      if (j.state === "approval") {
        rows.push({ ...base, id: `job:${plan.id}:${j.id}`, state: "approve", what, attention: true, primary: true,
          detail: j.why === "limit" ? L("AIIMG.Plan.Approve.limit", { message: j.message }) : ceilingText(plan, j, R.needNow(plan, j)),
          actionLabel: L("AIIMG.Plan.Act.decide") });
      } else if (j.state === "failed" && !plan.cancelled) {
        rows.push({ ...base, id: `job:${plan.id}:${j.id}`, state: j.code === "refused" ? "refused" : "error", what, detail: failureText(plan, j.id),
          actionLabel: L("AIIMG.Plan.Act.decide"), primary: true, fold: { uuid: j.actorUuid, since: j.sentAt ?? j.failedAt ?? 0 } });
      } else if (j.state === "pick") {
        rows.push({ ...base, id: `job:${plan.id}:${j.id}`, state: "pick", what, detail: L("AIIMG.Plan.PickWait", { list: R.descendants(plan, j.id).map((d) => colLabel(R.jobOf(plan, d)?.column)).filter(Boolean).join(", ") || "—" }),
          actionLabel: L("AIIMG.Plan.Act.decide"), primary: true });
      } else if (j.state === "waiting" && !plan.cancelled && R.moving(plan, j)) {
        rows.push({ ...base, id: `job:${plan.id}:${j.id}`, state: "waiting", what, detail: `⏳ ${holdText(plan, j)}`, actionLabel: L("AIIMG.Plan.Act.board") });
      }
    }
  }
  return rows;
}

const openBoard = () => import("./board-app.mjs").then((m) => m.ReadinessApp.open());

/** R-20: the preview of a plan's Teraz picture again, from the versions saved to disk (nothing is paid). */
async function reopenPick(j) {
  const paths = j.pick?.paths ?? [];
  const actor = await actorOf(j.actorUuid);
  if (!paths.length || !actor) return false;
  const [{ PickApp }, { resolveTargets }] = await Promise.all([import("../pick-app.mjs"), import("../history-core.mjs")]);
  const targets = resolveTargets(j.params?.target ?? (j.column === "token" ? "token" : "portrait"), { uuid: actor.uuid, documentName: "Actor" });
  const cost = Number(j.pick?.cost) || 0;
  const app = PickApp.open({ document: actor, source: "disk", targets, candidates: paths.map((p) => ({ path: p, cost: cost / paths.length })) });
  for (const ms of [60, 400]) setTimeout(() => { if (app?.rendered) app.bringToFront?.(); }, ms);   // R-15: on top of the board
  return true;
}

/** The decision on a "Do akceptacji" / failed / pick row: one dialog, the GM's options with their prices. */
async function decide(planId, jobId) {
  const plan = getPlan(planId);
  const j = plan ? R.jobOf(plan, jobId) : null;
  if (!j) return;
  const { DialogV2 } = foundry.applications.api;
  const esc = foundry.utils.escapeHTML;
  const after = R.descendants(plan, jobId).map((d) => R.jobOf(plan, d)).filter(Boolean);
  const afterLine = after.length ? `<p class="hint">${esc(L("AIIMG.Plan.Decide.after", { list: [...new Set(after.map(jobName))].join(", ") }))}</p>` : "";
  // a paid button says its price (phase 2 rule); the default (Enter) is never a paid one (R-08)
  const price = j.est?.cost > 0 ? L("AIIMG.Kit.UpTo", { usd: money(j.est.cost) }) : L("AIIMG.Ready.Free");
  const shownNeed = R.needNow(plan, j);
  let text, hint = "", buttons;
  if (j.state === "approval") {
    text = j.why === "limit" ? L("AIIMG.Plan.Approve.limit", { message: j.message })
      : ceilingText(plan, j, shownNeed);
    buttons = [
      { action: "approve", label: j.why === "limit" ? L("AIIMG.Plan.Decide.again") : L("AIIMG.Plan.Decide.approve", { need: money(shownNeed) }), icon: "fa-solid fa-check" },
      ...(j.why === "limit" ? [{ action: "limits", label: L("AIIMG.Pracownia.Act.limits"), icon: "fa-solid fa-sliders" }] : []),
      { action: "skip", label: L("AIIMG.Plan.Decide.skip"), icon: "fa-solid fa-forward" },
      { action: "cancel", label: L("AIIMG.Plan.Decide.cancel"), icon: "fa-solid fa-xmark" },
      { action: "close", label: L("AIIMG.Plan.Decide.later"), icon: "fa-solid fa-clock", default: true }
    ];
  } else if (j.state === "failed") {
    text = failureText(plan, jobId);
    const retry = { action: "retry", label: L("AIIMG.Plan.Decide.retryPrice", { price }), icon: "fa-solid fa-rotate-right" };
    const open = { action: "open", label: L("AIIMG.Plan.Decide.open"), icon: "fa-solid fa-up-right-from-square", default: true };
    if (j.code === "save") {
      // the picture is paid and kept at the provider: saving it again is free (the plan goes on once it is saved)
      hint = L("AIIMG.Plan.Decide.saveHint");
      buttons = [{ action: "saveAgain", label: L("AIIMG.Plan.Decide.saveAgain"), icon: "fa-solid fa-floppy-disk", default: true }, { ...open, default: false }, retry];
    } else if (j.code === "refused") {
      // the same prompt would most likely be refused again: change the description first (free), then retry
      hint = L("AIIMG.Plan.Decide.refusedHint");
      buttons = [{ ...open, label: L("AIIMG.Plan.Decide.fixDescription") }, retry];
    } else if (j.code === "unprocessed") {
      hint = L("AIIMG.Plan.Decide.unprocessedHint");
      buttons = [open, retry];
    } else buttons = [open, retry];
    buttons.push({ action: "skip", label: L("AIIMG.Plan.Decide.skip"), icon: "fa-solid fa-forward" },
      { action: "cancel", label: L("AIIMG.Plan.Decide.cancel"), icon: "fa-solid fa-xmark" });
  } else if (j.state === "pick") {
    text = L(j.pick?.paths?.length ? "AIIMG.Plan.Decide.pickSaved" : "AIIMG.Plan.Decide.pick", { what: jobName(j) });
    buttons = [
      { action: "open", label: L(j.pick?.paths?.length ? "AIIMG.Plan.Decide.openPick" : "AIIMG.Plan.Decide.open"), icon: "fa-solid fa-up-right-from-square", default: true },
      { action: "retry", label: L("AIIMG.Plan.Decide.againPrice", { price }), icon: "fa-solid fa-rotate-right" },
      { action: "skip", label: L("AIIMG.Plan.Decide.skip"), icon: "fa-solid fa-forward" }
    ];
  } else return openBoard();
  const choice = await DialogV2.wait({
    window: { title: L("AIIMG.Plan.Decide.title", { what: jobName(j) }) },
    content: `<p>${esc(text)}</p>${hint ? `<p class="hint">${esc(hint)}</p>` : ""}${afterLine}<p class="hint">${esc(progressText(plan))}</p>`,
    buttons, rejectClose: false, modal: true
  });
  if (choice === "approve") return approveJob(planId, jobId, j.why === "ceiling" ? shownNeed : undefined);
  if (choice === "retry") return retryJob(planId, jobId);
  if (choice === "skip") return skipJob(planId, jobId);
  if (choice === "cancel") return cancelPlan(planId);
  if (choice === "limits") return import("../limits.mjs").then((m) => m.openLimitSettings());
  if (choice === "saveAgain") return saveAgain(j);
  if (choice === "open") {
    if (j.state === "pick" && j.pick?.paths?.length) {
      // the preview of this very job, if it is still open; else again from the saved versions
      const open = [...(foundry.applications.instances?.values?.() ?? [])].find((a) => a?.constructor?.name === "PickApp" && a.doc?.uuid === j.actorUuid);
      if (open) return open.bringToFront?.();
      return reopenPick(j);
    }
    const entry = columnOf(j.column);
    const actor = await actorOf(j.actorUuid);
    if (entry && actor) return entry.open(actor, { focus: j.column });
  }
}

/** R-04: "Zapisz ponownie" for a plan's paid picture that did not save (the batch records' free retry of the save). */
async function saveAgain(j) {
  const [{ retryBatchSave, retryableItems }] = await Promise.all([import("../batch/index.mjs")]);
  const recs = listBatches().filter((r) => (r.items ?? []).some((it) => it?.target?.uuid === j.actorUuid || (it?.target?.also ?? []).some((a) => a?.uuid === j.actorUuid)));
  let saved = 0, failed = 0;
  for (const rec of recs) {
    let ids = [];
    try { ids = retryableItems(rec).map((i) => i.id ?? i); } catch { ids = []; }
    if (!ids.length) continue;
    try {
      const r = await retryBatchSave(rec.id);   // free: downloads the already-paid results again, no new generation
      saved += r.saved?.length ?? 0; failed += r.failed?.length ?? 0;
    } catch (e) { failed++; console.warn("moinens-ai-gen | plan: save again failed", e); }
  }
  if (saved) ui.notifications.info(L("AIIMG.Batches.RetrySaved", { n: saved }));
  if (failed || !saved) ui.notifications.warn(L("AIIMG.Plan.Decide.saveNone"));
  schedule(50);
}

let sourceOff = null;
function registerPlansSource() {
  if (sourceOff) return;
  sourceOff = registerJobSource({
    id: "plans", title: L("AIIMG.Plan.Group"), list: planRows, settled: () => R.settledFailures(listPlans()),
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
// bugfix: the board asks for every cell (twice) per render; parse the store once per distinct stored text, not per call.
// The cached store is read-only here (cellJob only looks); every other reader still gets a fresh planStore().
let cellMemo = { key: null, text: undefined, store: null };
const cellStore = () => {
  const key = storeKey();
  let text = null;
  try { text = storage()?.getItem(key) ?? null; } catch { text = null; }
  if (cellMemo.key !== key || cellMemo.text !== text) {
    let raw = null;
    try { raw = JSON.parse(text ?? "null"); } catch { raw = null; }
    cellMemo = { key, text, store: R.normalizePlans(raw) };
  }
  return cellMemo.store;
};
export const planCell = (actorUuid, column) => R.cellJob(cellStore(), actorUuid, column);
/** For the board's footer: plans still running / waiting for the GM. */
export const openPlans = () => listPlans().filter((p) => !R.isFinished(p));
export { R as runner, colLabel };
/** Node tests: no timers, one tick at a time; `me` = this module instance's client id. */
export const _testing = { rows: () => planRows(), manual() { auto = false; clearTimeout(timer); stopInterval(); }, tick: () => tick(), me: () => me(), storeKey: () => storeKey(), useStorage(s) { storageOverride = s; } };
