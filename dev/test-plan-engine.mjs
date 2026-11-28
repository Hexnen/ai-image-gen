// UX phase 4 part 2 (I-5): the plan ENGINE (scripts/readiness/plan-engine.mjs) with Foundry stubbed: a whole chained
// plan driven by fake owners. Parents "land" by flipping the fake cells; the engine re-plans the children, checks the
// remaining ceiling and the limits, groups each column's actors into ONE run call, survives a "reload" (a fresh module
// instance reading the same world setting), and pauses on a dearer stage, a limit, a failure and a pick.
// NO network, NO key. Run from the module folder: node dev/test-plan-engine.mjs
import assert from "node:assert/strict";
import { register } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fileUrl = (p) => pathToFileURL(path.join(ROOT, p)).href;
// three Foundry-bound modules -> stubs (the registry instance, the limits, the batch records)
const STUBS = {
  "readiness/index.mjs": `import { createRegistry } from ${JSON.stringify(fileUrl("scripts/readiness/registry.mjs"))}; export const readinessRegistry = globalThis.__reg ??= createRegistry();`,
  "scripts/limits.mjs": "export const limitStatus = (...a) => globalThis.__stub.limitStatus(...a); export const limitMessage = (i) => `limit ${i.which}`; export const openLimitSettings = () => true;",
  "batch/record.mjs": "export const SLOTS = 32; export const listBatches = () => globalThis.__stub.records;"
};
const hook = `
const STUBS = ${JSON.stringify(STUBS)};
export async function resolve(spec, ctx, next) {
  const r = await next(spec, ctx);
  for (const [end, src] of Object.entries(STUBS)) if (r.url.split("?")[0].endsWith(end)) return { url: "data:text/javascript," + encodeURIComponent(src), shortCircuit: true };
  return r;
}`;
register(`data:text/javascript,${encodeURIComponent(hook)}`, import.meta.url);

// ---------------------------------------------------------------- Foundry stubs
const settings = new Map();
const hooks = new Map();
globalThis.__stub = { limitStatus: () => null, records: [] };
const local = new Map();      // this browser's localStorage (p4fix R-06: the plans live here, not in a world setting)
globalThis.localStorage = { getItem: (k) => local.get(k) ?? null, setItem: (k, v) => local.set(k, String(v)), removeItem: (k) => local.delete(k) };
const tabStore = new Map();   // this "tab's" sessionStorage: survives the reload below
globalThis.sessionStorage = { getItem: (k) => tabStore.get(k) ?? null, setItem: (k, v) => tabStore.set(k, String(v)) };
globalThis.Hooks = { on: (n, fn) => { (hooks.get(n) ?? hooks.set(n, []).get(n)).push(fn); return 1; }, once() {}, off() {}, callAll() {} };
globalThis.ui = { notifications: { info() {}, warn() {}, error() {} } };
globalThis.foundry = { utils: { escapeHTML: (s) => String(s) }, applications: { api: {} } };
globalThis.game = {
  user: { id: "gm", isGM: true }, users: { activeGM: { id: "gm" } },
  i18n: { lang: "en", localize: (k) => k, format: (k, d) => `${k} ${JSON.stringify(d)}`, has: () => false },
  settings: {
    register() {},
    get: (m, k) => structuredClone(settings.get(`${m}.${k}`) ?? {}),
    set: async (m, k, v) => { settings.set(`${m}.${k}`, structuredClone(v)); return v; }
  }
};
const actors = new Map(["a", "b"].map((id) => [`Actor.${id}`, { uuid: `Actor.${id}`, id, name: id.toUpperCase(), type: "npc" }]));
globalThis.fromUuid = async (u) => actors.get(u) ?? null;

// ---------------------------------------------------------------- fake owners
const cells = new Map();      // "Actor.a|portrait" -> state
const runs = [];              // [{column, ids}]
const price = { portrait: 0.1, anchor: 0.2, expressions: 0.5, strip: 0.1 };
const behave = {};            // column -> (spec) => "ok" | "fail" | "limit" | "pick" | "slots"
const cell = (a, c) => cells.get(`${a}|${c}`) ?? "missing";
const column = (key, deps, mode = "batch") => ({
  key, module: "fake", label: key, deps,
  status: (actor) => ({ state: cell(actor.uuid, key) }),
  open() {},
  // __blindPlan: an owner whose plan() does not look at the cell (the engine must check it itself, p4fix R-03)
  plan: (actor) => (cell(actor.uuid, key) === "ready" && !globalThis.__blindPlan ? [] : [{ column: key, count: 1, mode, deps, label: key, est: { cost: price[key], low: price[key] }, params: { from: "replan" } }]),
  run: async (specs, ctx) => {
    runs.push({ column: key, ids: specs.map((s) => s.id), cast: ctx.cast, est: specs.map((s) => s.est.cost) });
    const out = { ok: [], failed: [], picks: [] };
    for (const s of specs) {
      const b = behave[key]?.(s) ?? "ok";
      if (b === "fail") out.failed.push({ id: s.id, error: "provider said no" });
      else if (b === "limit") out.failed.push({ id: s.id, error: "daily limit", code: "limit" });
      else if (b === "slots") out.failed.push({ id: s.id, error: "slots", code: "slots" });
      else { out.ok.push(s.id); if (b === "pick") out.picks.push(s.id); cells.set(`${s.actorUuid}|${key}`, mode === "fast" && b !== "pick" ? "ready" : "running"); }
    }
    return out;
  }
});

const { readinessRegistry: reg } = await import(fileUrl("scripts/readiness/index.mjs"));
reg.register(column("portrait", []));
reg.register(column("anchor", ["portrait"]));
reg.register(column("expressions", ["anchor"]));
reg.register(column("strip", ["anchor"], "fast"));
const { orderPlan, cleanSpec } = await import(fileUrl("scripts/readiness/plan.mjs"));

let E = await import(fileUrl("scripts/readiness/plan-engine.mjs"));
E._testing.manual();
const tick = () => E._testing.tick();
const plan = () => E.listPlans()[0];
const job = (id) => plan().jobs.find((j) => j.id === id);
const land = (...keys) => { for (const k of keys) cells.set(k, "ready"); };
const specsFor = (who) => who.flatMap((a) => ["portrait", "anchor", "expressions", "strip"].map((c) => cleanSpec({ column: c, module: "fake", actorUuid: `Actor.${a}`, actorName: a.toUpperCase(),
  deps: reg.get(c).deps, count: 1, mode: c === "strip" ? "fast" : "batch", est: { cost: price[c], low: price[c] * 0.8 } })));

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const reset = () => { settings.clear(); local.clear(); cells.clear(); runs.length = 0; for (const k of Object.keys(behave)) delete behave[k]; globalThis.__stub.limitStatus = () => null; globalThis.__stub.records = []; };

await test("a whole chain for two characters: one run call per column with both actors, children sent when parents land", async () => {
  reset();
  const jobs = orderPlan(specsFor(["a", "b"]), () => "missing").jobs;
  await E.startPlan({ jobs, ceiling: 1.8, recipes: { "Actor.a": { id: "npc" } } });
  await tick();
  assert.deepEqual(runs.map((r) => [r.column, r.ids.length, r.cast]), [["portrait", 2, true]]);
  assert.equal(job("Actor.a|portrait").state, "sent");
  assert.equal(job("Actor.a|portrait").seen, true, "the cell said running right after the run");
  assert.equal(job("Actor.a|anchor").state, "waiting");
  assert.equal(job("Actor.a|portrait").params.from, "replan", "re-planned at its turn");
  await tick();
  assert.equal(runs.length, 1, "nothing new until a parent lands");
  land("Actor.a|portrait", "Actor.b|portrait");
  await tick();
  assert.deepEqual(runs.map((r) => r.column), ["portrait", "anchor"]);
  assert.equal(runs[1].ids.length, 2, "both anchors in one call (one partia)");
  land("Actor.a|anchor");   // only a's anchor so far
  await tick();
  assert.deepEqual(runs.slice(2).map((r) => [r.column, r.ids]), [["expressions", ["Actor.a|expressions"]], ["strip", ["Actor.a|strip"]]]);
  assert.equal(job("Actor.a|strip").state, "done", "a Teraz run is done when its cell is ready right after");
  land("Actor.b|anchor", "Actor.a|expressions");
  await tick();
  land("Actor.b|expressions");
  await tick();
  assert.equal(E.runner.summary(plan()).state, "done");
  assert.equal(plan().used, 1.8);
});

await test("reload in the middle: a fresh engine reads the same browser store and goes on", async () => {
  reset();
  await E.startPlan({ jobs: orderPlan(specsFor(["a"]), () => "missing").jobs });
  await tick();
  land("Actor.a|portrait");
  // "F5": a new instance of the engine module (its memory is gone; the plan is in this browser's store)
  E = await import(`${fileUrl("scripts/readiness/plan-engine.mjs")}?reload=1`);
  E._testing.manual();
  await tick();
  assert.deepEqual(runs.map((r) => r.column), ["portrait", "anchor"]);
  assert.equal(job("Actor.a|anchor").state, "sent");
});

await test("a stage dearer than what is left pauses as Do akceptacji; approve sends it; a limit pauses too", async () => {
  reset();
  await E.startPlan({ jobs: orderPlan(specsFor(["a"]), () => "missing").jobs });   // ceiling 0.9
  await tick(); land("Actor.a|portrait"); await tick(); land("Actor.a|anchor");
  price.expressions = 0.65;   // the real estimate now (more keys / dearer model)
  await tick();
  price.expressions = 0.5;
  assert.equal(job("Actor.a|expressions").state, "approval");
  assert.equal(job("Actor.a|expressions").need, 0.05, "0.9 approved - 0.3 used = 0.6 left (expressions go before the strip)");
  assert.equal(job("Actor.a|strip").state, "done", "the strip fitted and went on");
  assert.ok(!runs.some((r) => r.column === "expressions"), "nothing over the ceiling was sent");
  await E.approveJob(plan().id, "Actor.a|expressions");
  price.expressions = 0.65;
  await tick();
  price.expressions = 0.5;
  assert.equal(job("Actor.a|expressions").state, "sent");
  assert.equal(plan().ceiling, 1.05, "raised so the stage fits now (the strip took 0.1 meanwhile)");
  // a limit at the plan's check
  reset();
  await E.startPlan({ jobs: orderPlan(specsFor(["b"]), () => "missing").jobs });
  globalThis.__stub.limitStatus = () => ({ which: "daily" });
  await tick();
  assert.equal(job("Actor.b|portrait").state, "approval");
  assert.equal(job("Actor.b|portrait").why, "limit");
  assert.equal(runs.length, 0);
  globalThis.__stub.limitStatus = () => null;
  await E.approveJob(plan().id, "Actor.b|portrait");
  await tick();
  assert.equal(job("Actor.b|portrait").state, "sent");
  // the owner's own limit check (limits changed in between): a hold, nothing reserved
  reset();
  behave.portrait = () => "limit";
  await E.startPlan({ jobs: orderPlan(specsFor(["a"]), () => "missing").jobs });
  await tick();
  assert.equal(job("Actor.a|portrait").state, "approval");
  assert.equal(plan().used, 0);
});

await test("failure mid-chain, then retry from the failed stage; a pick blocks the children; no slots = wait", async () => {
  reset();
  behave.anchor = () => "fail";
  await E.startPlan({ jobs: orderPlan(specsFor(["a"]), () => "missing").jobs });
  await tick(); land("Actor.a|portrait"); await tick();
  assert.equal(job("Actor.a|anchor").state, "failed");
  assert.equal(plan().used, 0.1, "the refused anchor's reservation came back");
  assert.match(E.failureText(plan(), "Actor.a|anchor"), /Fail\.done.*portrait.*Fail\.failed.*anchor.*Fail\.notDone.*(expressions|strip)/s);
  assert.equal(E.runner.summary(plan()).state, "failed");
  delete behave.anchor;
  await E.retryJob(plan().id, "Actor.a|anchor");
  await tick();
  assert.equal(job("Actor.a|anchor").state, "sent");
  // a pick
  reset();
  behave.portrait = () => "pick";
  await E.startPlan({ jobs: orderPlan(specsFor(["a"]), () => "missing").jobs });
  await tick();
  assert.equal(job("Actor.a|portrait").state, "pick");
  await tick();
  assert.equal(runs.length, 1, "the anchor waits for the pick");
  land("Actor.a|portrait");
  await tick();
  assert.deepEqual(runs.map((r) => r.column), ["portrait", "anchor"]);
  // batch slots: none free (only the reserve) -> the jobs wait, nothing fails; free again -> sent
  reset();
  globalThis.__stub.records = Array.from({ length: 31 }, () => ({ status: "pending" }));
  await E.startPlan({ jobs: orderPlan(specsFor(["a"]), () => "missing").jobs });
  await tick();
  assert.equal(job("Actor.a|portrait").state, "waiting");
  assert.equal(job("Actor.a|portrait").note, "slots");
  assert.equal(runs.length, 0);
  globalThis.__stub.records = [];
  await tick();
  assert.equal(job("Actor.a|portrait").state, "sent");
  // the owner hit the slot limit itself (another module took the last slot in between): waits, no failure
  reset();
  behave.portrait = () => "slots";
  await E.startPlan({ jobs: orderPlan(specsFor(["a"]), () => "missing").jobs });
  await tick();
  assert.equal(job("Actor.a|portrait").state, "waiting");
  assert.equal(job("Actor.a|portrait").note, "slots");
  assert.equal(plan().used, 0);
});

await test("re-plan says nothing to do (made elsewhere meanwhile): skipped; a cancelled plan sends nothing more", async () => {
  reset();
  await E.startPlan({ jobs: orderPlan(specsFor(["a"]), () => "missing").jobs });
  await tick(); land("Actor.a|portrait");
  cells.set("Actor.a|anchor", "ready");   // the GM made the anchor in the workshop meanwhile
  await tick();
  assert.equal(job("Actor.a|anchor").state, "skipped");
  assert.deepEqual(runs.slice(1).map((r) => r.column).sort(), ["expressions", "strip"]);
  reset();
  await E.startPlan({ jobs: orderPlan(specsFor(["b"]), () => "missing").jobs });
  await tick();
  await E.cancelPlan(plan().id);
  land("Actor.b|portrait");
  await tick();
  assert.equal(runs.length, 1);
  assert.equal(E.runner.isFinished(plan()), true);
});

await test("live-found: two columns of one stage at an exact ceiling are both sent, also when settings.get returns the live object", async () => {
  // Foundry's game.settings.get hands back the cached object, so the plan read at the start of a tick is the one the
  // engine's own saves change: an earlier column of the tick must not be counted twice (once in used, once as extra)
  const get = game.settings.get;
  game.settings.get = (m, k) => settings.get(`${m}.${k}`) ?? {};
  try {
    reset();
    const jobs = orderPlan(specsFor(["a", "b"]), () => "missing").jobs;
    await E.startPlan({ jobs, ceiling: 1.8 });
    await tick();
    land("Actor.a|portrait", "Actor.b|portrait");
    await tick();
    land("Actor.a|anchor", "Actor.b|anchor");
    await tick();
    assert.deepEqual(runs.slice(2).map((r) => [r.column, r.ids.length]), [["expressions", 2], ["strip", 2]], "both columns, both actors");
    assert.equal(plan().jobs.filter((j) => j.state === "approval").length, 0, "nothing paused: the plan is exactly within its ceiling");
    assert.equal(plan().used, 1.8);
  } finally { game.settings.get = get; }
});

await test("p4fix R-03: a cell made or started elsewhere in the meantime is not paid for again", async () => {
  globalThis.__blindPlan = true;
  try {
    reset();
    behave.anchor = () => "fail";
    await E.startPlan({ jobs: orderPlan(specsFor(["a"]), () => "missing").jobs });
    await tick(); land("Actor.a|portrait"); await tick();
    assert.equal(job("Actor.a|anchor").state, "failed");
    delete behave.anchor;
    await E.retryJob(plan().id, "Actor.a|anchor");   // the GM presses retry ...
    cells.set("Actor.a|anchor", "ready");            // ... but the anchor was made in the workshop meanwhile
    const before = runs.length;
    await tick();
    assert.equal(runs.slice(before).some((r) => r.column === "anchor"), false, "no anchor run");
    assert.equal(job("Actor.a|anchor").state, "skipped");
    // started elsewhere (the workshop's own partia is out): the plan waits for it, does not send a second one
    reset();
    await E.startPlan({ jobs: orderPlan(specsFor(["b"]), () => "missing").jobs });
    cells.set("Actor.b|portrait", "running");
    await tick();
    assert.equal(runs.length, 0);
    assert.equal(job("Actor.b|portrait").state, "waiting");
    assert.equal(job("Actor.b|portrait").note, "busy");
    land("Actor.b|portrait");
    await tick();
    assert.equal(job("Actor.b|portrait").state, "skipped", "made elsewhere: nothing to do, nothing paid");
    assert.deepEqual(runs.map((r) => r.column), ["anchor"], "and the plan goes on from it");
  } finally { delete globalThis.__blindPlan; }
});

await test("p4fix R-08/R-14: Pracownia rows: one row per failure (foldable into the owner's), stopped jobs not under way", async () => {
  reset();
  behave.portrait = (s) => (s.actorUuid === "Actor.a" ? "fail" : "ok");
  await E.startPlan({ jobs: orderPlan(specsFor(["a", "b"]), () => "missing").jobs });
  await tick();
  const rows = E._testing.rows();
  assert.equal(rows.filter((r) => r.id.startsWith("plan:")).length, 0, "the plan needs the GM: its failure row speaks, no extra summary row");
  const failed = rows.filter((r) => r.state === "error" || r.state === "refused");
  assert.equal(failed.length, 1);
  assert.equal(failed[0].fold.uuid, "Actor.a", "Pracownia folds the owner's own error row for this actor into it");
  assert.equal(failed[0].primary, true);
  const waiting = rows.filter((r) => r.state === "waiting").map((r) => r.id);
  assert.ok(waiting.every((id) => id.includes("Actor.b")), `a's stopped jobs are not listed as under way: ${waiting}`);
  assert.ok(waiting.length > 0, "b's chain is under way");
  // nothing needs the GM: one summary row only
  reset();
  await E.startPlan({ jobs: orderPlan(specsFor(["a"]), () => "missing").jobs });
  await tick();
  assert.equal(E._testing.rows().filter((r) => r.id.startsWith("plan:")).length, 1);
});

await test("p4fix R-06: the plan never goes to a world setting (every player would get it)", async () => {
  reset();
  await E.startPlan({ jobs: orderPlan(specsFor(["a"]), () => "missing").jobs });
  await tick(); land("Actor.a|portrait"); await tick();
  assert.equal([...settings.keys()].filter((k) => k.endsWith(".plans") && Object.keys(settings.get(k) ?? {}).length).length, 0);
  assert.ok([...local.keys()].some((k) => k.startsWith("moinens-ai-gen.plans.")), "it is in this browser's store");
});

await test("bugfix: planCell parses the store once per stored text (board render), and sees a change at once", async () => {
  reset();
  await E.startPlan({ jobs: orderPlan(specsFor(["a"]), () => "missing").jobs });
  const parse = JSON.parse;
  let n = 0;
  JSON.parse = (...a) => { n++; return parse(...a); };
  try {
    for (let i = 0; i < 200; i++) E.planCell("Actor.a", "anchor");
    assert.ok(n <= 1, `parsed ${n} times`);
  } finally { JSON.parse = parse; }
  assert.equal(E.planCell("Actor.a", "anchor")?.job.state, "waiting");
  assert.equal(E.planCell("Actor.b", "anchor"), null);
  await E.cancelPlan(plan().id);
  assert.equal(E.planCell("Actor.a", "anchor"), null, "a changed store is read again");
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
process.exit(process.exitCode ?? 0);
