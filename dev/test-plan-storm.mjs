// p4fix R-02 (from the review's node harness scratchpad/storm.mjs): while a plan's partia is out (hours, in real life) and
// nothing changes, the plan costs nothing: no world-setting writes (each one goes to every client and the database), no
// plan-store writes, no ticks driven by the engine's own writes or announcements, and no re-render announcements.
// One tab in auto mode, as in Foundry, with real hook dispatch (the engine's own `jobsChanged` -> moinensAiGen.jobsUpdate
// reaches its own listener, like in Foundry). Node only, no network, no key. ~7 s.
// Run from the module folder: node dev/test-plan-storm.mjs   (AIGEN_ROOT=<folder>: another copy; the pre-fix code fails)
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

const count = { world: 0, store: 0, status: 0, announce: 0 };
const settings = new Map();
const onChange = new Map();
const local = new Map();
globalThis.localStorage = {
  getItem: (k) => local.get(k) ?? null,
  setItem: (k, v) => { if (k.startsWith("moinens-ai-gen.plans") && !k.endsWith(".mutex")) count.store++; local.set(k, String(v)); },
  removeItem: (k) => local.delete(k)
};
globalThis.sessionStorage = { getItem: () => null, setItem() {} };
const hooks = new Map();
globalThis.Hooks = {
  on: (n, fn) => { (hooks.get(n) ?? hooks.set(n, []).get(n)).push(fn); return 1; }, once() {}, off() {},
  callAll: (n, ...a) => { if (n === "moinensAiGen.plansUpdate") count.announce++; for (const fn of hooks.get(n) ?? []) fn(...a); }
};
globalThis.ui = { notifications: { info() {}, warn() {}, error() {} } };
globalThis.foundry = { utils: { escapeHTML: (s) => String(s) }, applications: { api: {} } };
globalThis.game = {
  user: { id: "gm", isGM: true }, users: { activeGM: { id: "gm" } },
  i18n: { lang: "en", localize: (k) => k, format: (k, d) => `${k} ${JSON.stringify(d)}`, has: () => false },
  settings: {
    register(m, k, o) { if (o?.onChange) onChange.set(`${m}.${k}`, o.onChange); },
    get: (m, k) => structuredClone(settings.get(`${m}.${k}`) ?? {}),
    set: async (m, k, v) => {
      await new Promise((r) => setTimeout(r, 30));
      settings.set(`${m}.${k}`, structuredClone(v)); count.world++;
      try { onChange.get(`${m}.${k}`)?.(v); } catch { /* as Foundry: a listener error does not stop the write */ }
      return v;
    }
  }
};
const actor = { uuid: "Actor.a", id: "a", name: "A", type: "npc" };
globalThis.fromUuid = async (u) => (u === actor.uuid ? actor : null);
let cell = "missing";
const { readinessRegistry: reg } = await import(fileUrl("scripts/readiness/index.mjs"));
reg.register({ key: "portrait", module: "fake", label: "portrait", deps: [], status: () => { count.status++; return { state: cell }; }, open() {},
  plan: () => [{ column: "portrait", count: 1, mode: "batch", deps: [], label: "p", est: { cost: 0.1, low: 0.1 } }],
  run: async (specs) => { cell = "running"; return { ok: specs.map((s) => s.id), failed: [] }; } });
const { orderPlan, cleanSpec } = await import(fileUrl("scripts/readiness/plan.mjs"));

const E = await import(fileUrl("scripts/readiness/plan-engine.mjs"));
E.registerPlanSetting();
E.startPlanEngine();
await E.startPlan({ jobs: orderPlan([cleanSpec({ column: "portrait", module: "fake", actorUuid: "Actor.a", actorName: "A", deps: [], count: 1, mode: "batch", est: { cost: 0.1, low: 0.1 } })], () => "missing").jobs, ceiling: 0.1 });

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

await new Promise((r) => setTimeout(r, 2000));   // the partia goes out
await test("the plan sent its partia", () => assert.equal(E.listPlans()[0]?.jobs[0]?.state, "sent"));

const before = { ...count };
await new Promise((r) => setTimeout(r, 5000));   // the partia is out; nothing changes
const d = Object.fromEntries(Object.keys(count).map((k) => [k, count[k] - before[k]]));
await test(`nothing changes for 5 s: no writes, no self-driven ticks, no re-renders (${JSON.stringify(d)})`, () => {
  assert.equal(d.world, 0, "world-setting writes (each goes to every player and the database)");
  assert.equal(d.store, 0, "plan-store writes");
  assert.equal(d.announce, 0, "plansUpdate announcements (the board and Pracownia re-render)");
  assert.equal(d.status, 0, "status reads: no tick ran without a reason (the interval is 15 s)");
});

// a real change still gets through at once: the partia lands
cell = "ready";
Hooks.callAll("aiImageGen.batchUpdate", {});
await new Promise((r) => setTimeout(r, 1200));
await test("a real change (the partia landed) is seen and written once", () => {
  assert.equal(E.listPlans()[0]?.jobs[0]?.state, "done");
  assert.equal(count.world - before.world, 0, "still no world-setting write");
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
process.exit(process.exitCode ?? 0);
