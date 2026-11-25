// p4fix R-01 (from the review's node harness scratchpad/two-tabs.mjs): two clients drive the plan engine at once. At most
// ONE of them may submit a given stage: two tabs of one GM ticking together (with Web Locks, and without them through the
// storage mutex), a tab while another client holds a fresh lease, two browsers of one GM, two GMs, and the one-time move
// of phase-4 plans out of the world setting when two GM browsers load together. Also R-12: approving adds exactly what
// the dialog showed. Node only, no network, no key.
// Run from the module folder: node dev/test-plan-race.mjs   (AIGEN_ROOT=<folder> runs it against another copy, e.g.
// the pre-fix code: it must fail there)
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = process.env.AIGEN_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fileUrl = (p) => pathToFileURL(path.join(ROOT, p)).href;
const STUBS = {
  "readiness/index.mjs": `import { createRegistry } from ${JSON.stringify(fileUrl("scripts/readiness/registry.mjs"))}; export const readinessRegistry = globalThis.__reg ??= createRegistry();`,
  "scripts/limits.mjs": "export const limitStatus = () => null; export const limitMessage = () => 'x'; export const openLimitSettings = () => true;",
  "batch/record.mjs": "export const SLOTS = 32; export const listBatches = () => [];"
};
const hook = `const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(spec, ctx, next) { const r = await next(spec, ctx);
  for (const [end, src] of Object.entries(STUBS)) if (r.url.split("?")[0].endsWith(end)) return { url: "data:text/javascript," + encodeURIComponent(src), shortCircuit: true };
  return r; }`;
register(`data:text/javascript,${encodeURIComponent(hook)}`, import.meta.url);

// ---------------------------------------------------------------- Foundry + browser stubs
const settings = new Map();   // the world settings (server): shared by every client, 30 ms round trip
const local = new Map();      // this browser's localStorage: shared by its tabs
const storageOf = (m) => ({ getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) });
globalThis.localStorage = storageOf(local);
globalThis.Hooks = { on: () => 1, once() {}, off() {}, callAll() {} };
globalThis.ui = { notifications: { info() {}, warn() {}, error() {} } };
globalThis.foundry = { utils: { escapeHTML: (s) => String(s) }, applications: { api: {} } };
globalThis.game = {
  user: { id: "gm", isGM: true }, users: { activeGM: { id: "gm" } },
  i18n: { lang: "en", localize: (k) => k, format: (k, d) => `${k} ${JSON.stringify(d)}`, has: () => false },
  settings: { register() {}, get: (m, k) => structuredClone(settings.get(`${m}.${k}`) ?? {}),
    set: async (m, k, v) => { await new Promise((r) => setTimeout(r, 30)); settings.set(`${m}.${k}`, structuredClone(v)); return v; } }
};
/** Web Locks as a browser gives them to its tabs: one exclusive holder per name, the others queue. */
function webLocks() {
  const tails = new Map();
  return {
    request(name, opts, fn) {
      if (typeof opts === "function") fn = opts;
      const prev = tails.get(name) ?? Promise.resolve();
      let release;
      const mine = new Promise((r) => { release = r; });
      tails.set(name, prev.then(() => mine));
      return prev.then(async () => { try { return await fn({ name }); } finally { release(); } });
    }
  };
}
const setLocks = (on) => Object.defineProperty(globalThis, "navigator", { value: on ? { locks: webLocks() } : {}, configurable: true, writable: true });

const actor = { uuid: "Actor.a", id: "a", name: "A", type: "npc" };
globalThis.fromUuid = async (u) => (u === actor.uuid ? actor : null);
const runs = [];
const cells = new Map();
const { readinessRegistry: reg } = await import(fileUrl("scripts/readiness/index.mjs"));
// like ai-gen's portrait column: plan() always returns a spec (it never looks at the cell)
reg.register({ key: "portrait", module: "fake", label: "portrait", deps: [], status: () => ({ state: cells.get("portrait") ?? "missing" }), open() {},
  plan: () => [{ column: "portrait", count: 1, mode: "batch", deps: [], label: "p", est: { cost: 0.1, low: 0.1 } }],
  run: async (specs) => { runs.push(specs.map((s) => s.id)); await new Promise((r) => setTimeout(r, 50)); cells.set("portrait", "running"); return { ok: specs.map((s) => s.id), failed: [] }; } });
const { orderPlan, cleanSpec } = await import(fileUrl("scripts/readiness/plan.mjs"));

// a tab: its own module instance and its own sessionStorage (so its own client id)
let seq = 0;
const tab = async (name) => {
  const st = new Map();
  globalThis.sessionStorage = { getItem: (k) => st.get(k) ?? null, setItem: (k, v) => st.set(k, String(v)) };
  const E = await import(`${fileUrl("scripts/readiness/plan-engine.mjs")}?tab=${name}-${++seq}`);
  E._testing.manual();
  return E;
};
const jobs = () => orderPlan([cleanSpec({ column: "portrait", module: "fake", actorUuid: "Actor.a", actorName: "A", deps: [], count: 1, mode: "batch", est: { cost: 0.1, low: 0.1 } })], () => "missing").jobs;
const reset = () => { runs.length = 0; cells.clear(); settings.clear(); local.clear(); };
const PLAN_KEY = "moinens-ai-gen.plans";
/** The plans as this browser keeps them (any key of the plan store), or the world setting (the old place). */
const storedLease = () => {
  for (const [k, v] of local) if (k.startsWith(`${PLAN_KEY}.`) && !k.endsWith(".mutex")) { try { return JSON.parse(v).lease ?? null; } catch { /* junk */ } }
  return settings.get(PLAN_KEY)?.lease ?? null;
};

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

await test("normalizePlans keeps the lease (it used to drop it, so every tab always took it)", async () => {
  const A = await tab("n");
  const n = A.runner.normalizePlans({ list: [], lease: { owner: "x", until: Date.now() + 1e6 } });
  assert.ok(n.lease && n.lease.owner === "x", "the lease survives normalising");
});

for (const locks of [true, false]) {
  await test(`two tabs of one GM tick together (${locks ? "Web Locks" : "no Web Locks: storage mutex"}): the stage is paid ONCE`, async () => {
    reset(); setLocks(locks);
    const A = await tab("A"), B = await tab("B");
    await A.startPlan({ jobs: jobs(), ceiling: 0.1 });
    await Promise.all([A._testing.tick(), B._testing.tick()]);
    assert.equal(runs.length, 1, `run() calls: ${runs.length}`);
    const p = A.listPlans()[0];
    assert.equal(p.used, 0.1);
    assert.equal(p.jobs[0].state, "sent");
    assert.ok(storedLease()?.owner, "a lease is stored");
    // the other tab's later tick does not send it again either
    await B._testing.tick(); await A._testing.tick();
    assert.equal(runs.length, 1);
  });
}

await test("another client holds a fresh lease: this tab sends nothing", async () => {
  reset(); setLocks(true);
  const A = await tab("A2"), B = await tab("B2");
  await A.startPlan({ jobs: jobs(), ceiling: 0.1 });
  const lease = { owner: "gm:someoneElse", until: Date.now() + 60_000 };
  // wherever the plans are kept: the browser store (now) and the world setting (before the fix)
  for (const [k, v] of local) if (k.startsWith(`${PLAN_KEY}.`) && !k.endsWith(".mutex")) local.set(k, JSON.stringify({ ...JSON.parse(v), lease }));
  if (settings.get(PLAN_KEY)?.list) settings.set(PLAN_KEY, { ...settings.get(PLAN_KEY), lease });
  await B._testing.tick();
  assert.equal(runs.length, 0, `B sent anyway: run() calls = ${runs.length}`);
});

await test("a job another tab already marked sent is never run again (markSent must be ours)", async () => {
  reset(); setLocks(true);
  const A = await tab("A3"), B = await tab("B3");
  await A.startPlan({ jobs: jobs(), ceiling: 0.3 });
  await A._testing.tick();
  assert.equal(runs.length, 1);
  // B's lease turn comes (A's lease ran out), the job is sent and still out: B must not send it
  for (const [k, v] of local) if (k.startsWith(`${PLAN_KEY}.`) && !k.endsWith(".mutex")) local.set(k, JSON.stringify({ ...JSON.parse(v), lease: null }));
  if (settings.get(PLAN_KEY)?.list) settings.set(PLAN_KEY, { ...settings.get(PLAN_KEY), lease: null });
  await B._testing.tick();
  assert.equal(runs.length, 1);
});

await test("two browsers of one GM / two GMs: a plan runs only in the browser that started it", async () => {
  reset(); setLocks(true);
  const A = await tab("A4");
  await A.startPlan({ jobs: jobs(), ceiling: 0.1 });
  // the other browser: its own localStorage (the world settings are shared)
  const other = new Map();
  globalThis.localStorage = storageOf(other);
  const B = await tab("B4");
  await B._testing.tick();
  assert.equal(runs.length, 0, "the other browser does not see this browser's plan");
  // a second GM user in the other browser: the same
  const user = game.user;
  game.user = { id: "gm2", isGM: true };
  await B._testing.tick();
  assert.equal(runs.length, 0);
  game.user = user;
  globalThis.localStorage = storageOf(local);
  await A._testing.tick();
  assert.equal(runs.length, 1, "the starting browser sends it");
});

await test("phase-4 plans in the world setting move once: two GM browsers loading together, one takes them", async () => {
  reset(); setLocks(true);
  const A = await tab("M1"), B = await tab("M2");
  assert.equal(typeof A.migrateWorldPlans, "function", "the engine moves the old world-setting plans");
  const old = A.runner.newPlan({ id: "old1", jobs: jobs(), ceiling: 0.1 });
  settings.set(PLAN_KEY, { v: 1, list: [old], lease: null });
  // two browsers: separate stores, one world
  const sA = new Map(), sB = new Map();
  A._testing.useStorage(storageOf(sA));
  B._testing.useStorage(storageOf(sB));
  const both = await Promise.all([
    A.migrateWorldPlans({ settle: 120 }),
    (async () => { await new Promise((r) => setTimeout(r, 5)); return B.migrateWorldPlans({ settle: 120 }); })()
  ]);
  assert.deepEqual(both.filter(Boolean).length, 1, `exactly one browser took them: ${JSON.stringify(both)}`);
  assert.deepEqual(settings.get(PLAN_KEY) ?? {}, {}, "the world setting is empty afterwards (players see nothing)");
  const took = [...sA.values(), ...sB.values()].filter((v) => v.includes("old1"));
  assert.equal(took.length, 1, "the plan is in one browser store");
});

await test("R-12: approving adds what the dialog showed, not the stale need", async () => {
  const A = await tab("R12");
  const R = A.runner;
  const plan = R.newPlan({ id: "x", jobs: [
    { id: "j1", column: "c", actorUuid: "a", est: { cost: 0.05 } }, { id: "j2", column: "d", actorUuid: "a", est: { cost: 0.05 } }
  ], ceiling: 0.05 });
  R.markSent(plan, "j1", { cost: 0.05 });
  R.markApproval(plan, "j2", { why: "ceiling", need: 0.05, cost: 0.05 });
  R.markSubmitFailed(plan, "j1", "nope");
  plan.used = 0.01;   // a partial refund / cheaper re-price: 0.04 left
  const shown = R.needNow(plan, R.jobOf(plan, "j2"));
  assert.equal(shown, 0.01);
  R.approve(plan, "j2", Date.now(), shown);
  assert.equal(plan.ceiling, 0.06, `ceiling ${plan.ceiling}: +${Math.round((plan.ceiling - 0.05) * 1e6) / 1e6}`);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
process.exit(process.exitCode ?? 0);
