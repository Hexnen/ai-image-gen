// UX phase 4 (I-3, I-4): the readiness registry, cell statuses, plan ordering, rows and recipes (pure parts of
// scripts/readiness/*). Node, no Foundry. Run from the module folder: node dev/test-readiness.mjs
import assert from "node:assert/strict";
import { createRegistry, cellStatus, cleanStatus, cleanEntry, isStale, GAP_STATES, KIT_OF, STATES } from "../scripts/readiness/registry.mjs";
import { cleanSpec, orderPlan, gapCells, selectable, rangeCells, toggleCells, priceRange, cellKey, splitCell, jobLabel, labelRef, planTextKeys } from "../scripts/readiness/plan.mjs";
import * as R from "../scripts/readiness/runner.mjs";
import {
  normalizeStore, normalizeRecipe, recipeFor, upsertRecipe, removeRecipe, setDefault, mergeCustom, getRecipe, wants, unwanted, tierOf, optionsOf,
  newRecipeId, STARTERS, CUSTOM_ID, TH_ID
} from "../scripts/readiness/recipes.mjs";
import { collapseRows, sortRows, plainText, sheetDescription } from "../scripts/readiness/rows.mjs";
import { slotActivity, portraitState, tokenState, depthState, parallaxState, realImage, withinApproved } from "../scripts/readiness/aigen-status.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const col = (key, extra = {}) => ({ key, module: "m", status: () => ({ state: "ready" }), open: () => {}, ...extra });

// ------------------------------------------------------------------------------------------------ registry

await test("registry: register validates, orders, replaces, unregisters only its own registration", () => {
  let emits = 0;
  const reg = createRegistry({ emit: () => emits++ });
  assert.throws(() => reg.register({ key: "Bad Key", status: () => {}, open: () => {} }), /bad column key/);
  assert.throws(() => reg.register({ key: "x" }), /needs status/);
  assert.throws(() => reg.register({ key: "x", status: () => {} }), /needs open/);
  reg.register(col("anchor", { order: 100 }));
  const offPortrait = reg.register(col("portrait", { order: 10 }));
  reg.register(col("token", { order: 20 }));
  assert.deepEqual(reg.list().map((c) => c.key), ["portrait", "token", "anchor"]);
  const offNew = reg.register(col("portrait", { order: 15, label: "P2" }));   // replaces
  assert.equal(reg.list().length, 3);
  offPortrait();   // the old registration's unregister does not remove the new one
  assert.equal(reg.get("portrait").label, "P2");
  offNew();
  assert.equal(reg.get("portrait"), null);
  assert.ok(emits >= 5);
});

await test("registry: entry cleaning (deps, manual has no plan/run, recipe options filtered)", () => {
  const e = cleanEntry(col("eyes", { manual: true, plan: () => [], run: () => {}, deps: ["anchor", "eyes", "BAD", "anchor"],
    recipe: { tiers: 1, options: [{ key: "levels", type: "levels" }, { key: "keyColor", type: "select" }, { key: "x", type: "nope" }, { key: "1bad", type: "select" }, null] } }));
  assert.equal(e.plan, null); assert.equal(e.run, null);
  assert.deepEqual(e.deps, ["anchor"]);
  assert.equal(e.recipe.tiers, true);
  assert.deepEqual(e.recipe.options.map((o) => o.key), ["levels", "keyColor"]);
  assert.equal(e.order, 500);
});

await test("registry: cellStatus never throws, n-a when not applicable, junk states cleaned", async () => {
  assert.equal((await cellStatus(cleanEntry(col("a", { applies: () => false })), {})).state, "n-a");
  const err = await cellStatus(cleanEntry(col("a", { status: () => { throw new Error("boom"); } })), {});
  assert.equal(err.state, "error"); assert.equal(err.title, "boom");
  const asy = await cellStatus(cleanEntry(col("a", { status: async () => ({ state: "stale", detail: "6/8" }) })), {});
  assert.deepEqual([asy.state, asy.detail], ["stale", "6/8"]);
  assert.equal(cleanStatus({ state: "weird" }).state, "error");
  assert.equal(cleanStatus({ state: "error", code: "refused" }).code, "refused");   // p4fix R-04
  assert.equal(cleanStatus({ state: "ready", code: "refused" }).code, undefined);
  assert.equal(cleanStatus({ state: "error", code: "<b>" }).code, undefined);
  assert.deepEqual(STATES.map((s) => KIT_OF[s]), ["ok", "missing", "running", "warn", "error", "none"]);
});

await test("isStale: newer base = stale; unknown times never", () => {
  assert.equal(isStale(100, 200), true);
  assert.equal(isStale(200, 100), false);
  assert.equal(isStale(0, 200), false);
  assert.equal(isStale(100, undefined), false);
});

// ------------------------------------------------------------------------------------------------ statuses

await test("aigen statuses: portrait / token / depth / parallax", () => {
  assert.equal(realImage("icons/svg/mystery-man.svg"), false);
  assert.equal(portraitState({ img: "icons/svg/mystery-man.svg" }).state, "missing");
  assert.equal(portraitState({ img: "a/p.webp" }).state, "ready");
  assert.deepEqual(tokenState({ img: "a/p.webp", tokenImg: "a/p.webp" }), { state: "ready", detail: "same" });
  assert.deepEqual(tokenState({ img: "a/p2.webp", tokenImg: "a/p.webp", portraitHistory: [{ path: "a/p.webp" }] }), { state: "stale", detail: "oldPortrait" });
  assert.equal(tokenState({ img: "a/p.webp", tokenImg: "a/t.webp" }).state, "ready");
  assert.equal(tokenState({ img: "a/p.webp", tokenImg: "" }).state, "missing");
  assert.deepEqual(depthState({ enabled: false, img: "a/p.webp" }), { state: "n-a", detail: "off" });
  assert.equal(depthState({ enabled: true, img: "a/p.webp", map: null }).state, "missing");
  assert.equal(depthState({ enabled: true, img: "a/p.webp", map: {}, imageAt: 50, mapAt: 100 }).state, "ready");
  assert.deepEqual(depthState({ enabled: true, img: "a/p.webp", map: {}, imageAt: 500, mapAt: 100 }), { state: "stale", detail: "older" });
  assert.equal(depthState({ enabled: true, img: "a/p.webp", map: {}, imageAt: 500 }).state, "ready", "an unknown time never makes stale");
  assert.deepEqual(parallaxState({ enabled: true, img: "a/p.webp", tokenImg: "a/t.webp", map: {}, imageAt: 500, mapAt: 100 }), { state: "stale", detail: "older" });
  assert.deepEqual(parallaxState({ enabled: false, img: "a/p.webp", tokenImg: "a/p.webp" }), { state: "n-a", detail: "off" });
  assert.deepEqual(parallaxState({ enabled: true, img: "a/p.webp", tokenImg: "a/p.webp" }), { state: "n-a", detail: "same" });
  assert.equal(parallaxState({ enabled: true, img: "a/p.webp", tokenImg: "a/t.webp", map: null }).state, "missing");
});

await test("slotActivity: now job, live batch item, awaiting pick, failed only while the field is unchanged", () => {
  const uuid = "Actor.a", field = "img";
  assert.deepEqual(slotActivity({ nowJobs: [{ uuid, typeKey: "x.Actor.hero" }], uuid, field }), { state: "running", detail: "now" });
  assert.equal(slotActivity({ nowJobs: [{ uuid, typeKey: "x.Actor.hero.token" }], uuid, field }), null);   // the token's job
  const item = { id: "i1", target: { uuid, field, expect: "old.webp" } };
  assert.equal(slotActivity({ records: [{ status: "pending", items: [item] }], uuid, field }).detail, "batch");
  assert.equal(slotActivity({ records: [{ status: "pending", items: [item], ingest: { ids: ["i1"] } }], uuid, field }), null);
  assert.equal(slotActivity({ records: [{ status: "awaiting-pick", items: [item] }], uuid, field }).detail, "pick");
  // bughunt r3: in a record parked for one changed item, the applied items are finished and the failed ones are errors
  const it2 = { id: "i2", target: { uuid: "Actor.b", field, expect: "old.webp" } }, it3 = { id: "i3", target: { uuid: "Actor.c", field, expect: "old.webp" } };
  const parked = { status: "awaiting-pick", createdAt: 7, items: [item, it2, it3], candidates: [{ id: "i1", path: "c.webp", parked: true }], failed: [{ id: "i3", error: "network down" }] };
  assert.equal(slotActivity({ records: [parked], uuid, field }).detail, "pick", "the parked item waits for a pick");
  assert.equal(slotActivity({ records: [parked], uuid: "Actor.b", field, current: "new.webp" }), null, "an applied item is finished");
  assert.equal(slotActivity({ records: [parked], uuid: "Actor.c", field, current: "old.webp" }).state, "error", "a failed item is an error");
  // still ingesting: the failures sit in ingest.failed
  const ingesting = { status: "done", createdAt: 5, items: [item], ingest: { failed: [{ id: "i1", error: "network down" }] } };
  assert.deepEqual(slotActivity({ records: [ingesting], uuid, field, current: "old.webp" }), { state: "error", title: "network down" });
  // p4fix R-04: the REAL finished record (batch/apply.mjs finishPatch) keeps them at the top level, ingest cleared
  const failed = { status: "done", createdAt: 5, items: [item], ingest: null, failed: [{ id: "i1", error: "network down" }] };
  assert.deepEqual(slotActivity({ records: [failed], uuid, field, current: "old.webp" }), { state: "error", title: "network down" });
  assert.equal(slotActivity({ records: [failed], uuid, field, current: "new.webp" }), null);   // changed since: no alarm
  // a refusal is told apart (so the plan offers "change the description", not "pay again")
  const refused = { ...failed, failed: [{ id: "i1", error: "Rejected by the safety system (moderation_blocked)" }] };
  const r = slotActivity({ records: [refused], uuid, field, current: "old.webp" });
  assert.equal(r.code, "refused"); assert.equal(r.detail, "refused");
  // a paid picture that did not save: free "save again"
  const unsaved = { ...failed, failed: [{ id: "i1", error: "upload failed", retry: true }] };
  assert.equal(slotActivity({ records: [unsaved], uuid, field, current: "old.webp" }).code, "save");
  // the code survives the registry's status cleaning
  assert.equal(portraitState({ img: "old.webp", activity: r }).code, "refused");
  const also = { status: "pending", items: [{ id: "i2", target: { uuid: "Actor.b", field: "img", also: [{ uuid, field }] } }] };
  assert.equal(slotActivity({ records: [also], uuid, field }).state, "running");
});

await test("p4fix R-18: a depth map runs without asking only within what was approved (rounding), never up to 1.5x", () => {
  assert.equal(withinApproved(0.0100, 0.01), true);
  assert.equal(withinApproved(0.0102, 0.01), true, "rounding");
  assert.equal(withinApproved(0.011, 0.01), false);
  assert.equal(withinApproved(0.0149, 0.01), false, "the old 1.5x slack is gone");
  assert.equal(withinApproved(0.001, 0), false, "nothing approved: ask");
});

// ------------------------------------------------------------------------------------------------ plan

const spec = (actor, column, deps = [], cost = 0.1, extra = {}) => ({ actorUuid: actor, actorName: actor, column, deps, est: { cost, low: cost / 2 }, count: 1, ...extra });

await test("cleanSpec: defaults, numbers, low never above cost, junk -> null", () => {
  assert.equal(cleanSpec(null), null);
  assert.equal(cleanSpec({ column: "x" }), null);
  const s = cleanSpec({ est: { cost: "0.5", low: 9 }, mode: "weird", tier: "best", needs: "description" }, { column: "portrait", module: "m", actorUuid: "A" });
  assert.equal(s.id, "A|portrait");
  assert.deepEqual([s.est.cost, s.est.low, s.mode, s.tier, s.needs, s.count], [0.5, 0.5, "batch", "best", "description", 1]);
  assert.deepEqual(splitCell(cellKey("Scene.x.Token.y.Actor.z", "anchor")), { actorUuid: "Scene.x.Token.y.Actor.z", column: "anchor" });
});

await test("orderPlan: stages by deps in the plan, satisfied deps, blocked reasons, sums", () => {
  const specs = [
    spec("A", "portrait", [], 0.2, { needs: undefined }),
    spec("A", "anchor", ["portrait"], 0.03),
    spec("A", "expressions", ["anchor"], 0.08),
    spec("B", "anchor", ["portrait"], 0.03),          // B's portrait is ready
    spec("C", "anchor", ["portrait"], 0.03),          // C's portrait is being made
    spec("D", "anchor", ["portrait"], 0.03),          // D has no portrait and none planned
    spec("E", "portrait", [], 0.2, { needs: "description" }),
    spec("E", "token", ["portrait"], 0.1)
  ].map((s) => cleanSpec(s));
  const status = { "B|portrait": "ready", "C|portrait": "running", "D|portrait": "missing", "A|portrait": "missing" };
  const p = orderPlan(specs, (u, c) => status[`${u}|${c}`]);
  const j = Object.fromEntries(p.jobs.map((x) => [x.id, x]));
  assert.equal(j["A|portrait"].stage, 1); assert.equal(j["A|portrait"].runnable, true);
  assert.equal(j["A|anchor"].stage, 2); assert.deepEqual(j["A|anchor"].waitsFor, ["A|portrait"]);
  assert.equal(j["A|expressions"].stage, 3);
  assert.equal(j["B|anchor"].runnable, true);
  assert.deepEqual(j["C|anchor"].blocked, [{ column: "portrait", reason: "running" }]);
  assert.deepEqual(j["D|anchor"].blocked, [{ column: "portrait", reason: "missing" }]);
  assert.deepEqual(j["E|portrait"].blocked, [{ column: "portrait", reason: "description" }]);
  assert.deepEqual(j["E|token"].blocked, [{ column: "portrait", reason: "blocked" }]);
  assert.deepEqual(p.stages.map((s) => s.stage), [1, 2, 3]);
  assert.deepEqual(p.runnable.ids.sort(), ["A|portrait", "B|anchor"]);
  assert.equal(p.runnable.cost, 0.23);
  assert.equal(p.total.cost, 0.7);
  assert.equal(p.total.low, 0.35);
  assert.deepEqual(p.waiting.sort(), ["A|anchor", "A|expressions"]);
  assert.deepEqual(p.blocked.sort(), ["C|anchor", "D|anchor", "E|portrait", "E|token"]);
  // stale counts as a usable source
  const q = orderPlan([cleanSpec(spec("F", "expressions", ["anchor"]))], () => "stale");
  assert.equal(q.jobs[0].runnable, true);
});

await test("orderPlan: a cycle is blocked, not an endless loop", () => {
  const p = orderPlan([cleanSpec(spec("A", "x", ["y"])), cleanSpec(spec("A", "y", ["x"]))], () => "missing");
  assert.ok(p.jobs.every((j) => !j.runnable));
  assert.ok(p.jobs.some((j) => j.blocked.some((b) => b.reason === "cycle" || b.reason === "blocked")));
});

await test("selection: only gap cells of planned columns; gaps follow the recipe; range and toggle", () => {
  const cols = [{ key: "portrait", plan: () => [] }, { key: "eyes", manual: true, plan: null }, { key: "depth", plan: () => [] }];
  assert.equal(selectable(cols[0], "missing"), true);
  assert.equal(selectable(cols[0], "stale"), true);
  assert.equal(selectable(cols[0], "ready"), false);
  assert.equal(selectable(cols[0], "running"), false);
  assert.equal(selectable(cols[0], "n-a"), false);
  assert.equal(selectable(cols[1], "missing"), false);
  assert.deepEqual(GAP_STATES, ["missing", "stale", "error"]);
  const rows = [{ actorUuid: "A" }, { actorUuid: "B" }];
  const st = { "A|portrait": "missing", "A|eyes": "missing", "A|depth": "ready", "B|portrait": "ready", "B|depth": "error" };
  assert.deepEqual(gapCells(rows, cols, (u, c) => st[`${u}|${c}`]), ["A|portrait", "B|depth"]);
  assert.deepEqual(gapCells(rows, cols, (u, c) => st[`${u}|${c}`], (r, c) => c.key !== "depth"), ["A|portrait"]);
  assert.deepEqual(rangeCells(["A", "B", "C"], ["p", "t", "d"], "A|t", "C|d"), ["A|t", "A|d", "B|t", "B|d", "C|t", "C|d"]);
  assert.deepEqual(rangeCells(["A"], ["p"], "A|p", "Z|p"), []);
  let sel = toggleCells(new Set(["A|p"]), ["A|p", "B|p"]);
  assert.deepEqual([...sel].sort(), ["A|p", "B|p"]);
  sel = toggleCells(sel, ["A|p", "B|p"]);
  assert.equal(sel.size, 0);
  assert.deepEqual(priceRange({ cost: 2.4, low: 1.9 }), { low: 1.9, high: 2.4, same: false });
  assert.equal(priceRange({ cost: 1, low: 0.995 }).same, true);
});

// ------------------------------------------------------------------------------------------------ rows

await test("rows: unlinked tokens of one actor collapse; sort; sheet description", () => {
  const rows = collapseRows([
    { actorId: "a", tokenId: "t1", actorLink: false }, { actorId: "a", tokenId: "t2", actorLink: false },
    { actorId: "b", tokenId: "t3", actorLink: true }, { actorId: "a", tokenId: "t4", actorLink: false }, { actorId: "c" }, {}
  ]);
  assert.deepEqual(rows, [{ actorId: "a", tokens: 3, unlinked: 3 }, { actorId: "b", tokens: 1, unlinked: 0 }, { actorId: "c", tokens: 0, unlinked: 0 }]);
  assert.deepEqual(sortRows([{ name: "Żbik" }, { name: "anna" }, { name: "Zenon" }], "pl").map((r) => r.name), ["anna", "Zenon", "Żbik"]);
  assert.equal(plainText("<p>A <b>tall</b>&nbsp;man</p><p>with @UUID[Actor.x]{a hat}</p>"), "A tall man with a hat");
  assert.deepEqual(sheetDescription({ biography: { value: "<p>A tall man in a grey coat.</p>" } }), { text: "A tall man in a grey coat.", path: "biography.value" });
  assert.deepEqual(sheetDescription({ notes: "short" }), { text: "", path: "" });
  const long = sheetDescription({ description: "One sentence here. ".repeat(60) }, { max: 100 });
  assert.ok(long.text.length <= 101 && long.text.endsWith("…"));
});

// ------------------------------------------------------------------------------------------------ recipes

await test("recipes: an empty store gets the starters once; a deleted starter stays deleted", () => {
  const s = normalizeStore(null);
  assert.deepEqual(s.list.map((r) => r.id), STARTERS.map((r) => r.id));
  assert.deepEqual(s.seeded, STARTERS.map((r) => r.id), "the starters offered (each once)");
  const without = removeRecipe(s, "extra");
  assert.equal(getRecipe(normalizeStore(without), "extra"), null);
  const v = getRecipe(s, "villain-vs");
  assert.equal(optionsOf(v, TH_ID).levels.angry, 3);
  assert.equal(optionsOf(v, TH_ID).levels.smile, 0);
  assert.equal(wants(v, "token"), false);
  assert.equal(tierOf(getRecipe(s, "hero"), "portrait"), "best");
  assert.equal(tierOf(getRecipe(s, "hero"), "nothing"), "type");
});

await test("recipes: normalize drops junk; defaults per actor type; fallback npc", () => {
  assert.equal(normalizeRecipe({ id: "Bad Id!" }), null);
  const r = normalizeRecipe({ id: "x", mode: "weird", assets: { portrait: { on: 1, tier: "ultra" }, "BAD": { on: true } }, options: { [TH_ID]: { a: { __proto__: 1, b: 2 } } } });
  assert.deepEqual(r.assets, { portrait: { on: true, tier: "type" } });
  assert.equal(r.mode, "batch");
  let s = upsertRecipe(normalizeStore(null), r);
  s = setDefault(s, "character", "x");
  s = setDefault(s, "npc", "nope");   // unknown recipe: no default
  assert.equal(recipeFor(s, "character").id, "x");
  assert.equal(recipeFor(s, "npc").id, "npc");
  assert.equal(recipeFor(s, undefined).id, "npc");
  s = removeRecipe(s, "x");
  assert.equal(s.defaults.character, undefined);
  assert.equal(newRecipeId(s, "npc"), "npc-2");
  assert.equal(newRecipeId(s, "Nowy przepis"), "nowy-przepis");
});

await test("bugfix H-14: a gap the row's recipe does not make is 'not in recipe', not 'Brak' / '0/8'", () => {
  const thing = recipeFor(normalizeStore(null), "challenge");
  const col = (key, o = {}) => ({ key, plan: true, ...o });
  assert.equal(unwanted(col("anchor"), thing, "missing"), true);
  assert.equal(unwanted(col("expressions"), thing, "stale"), true);
  assert.equal(unwanted(col("portrait"), thing, "missing"), false, "the recipe makes it: a real gap");
  assert.equal(unwanted(col("anchor"), thing, "ready"), false, "what exists shows as it is");
  assert.equal(unwanted(col("anchor"), thing, "error"), false, "a failure still shows");
  assert.equal(unwanted(col("notes", { manual: true, plan: false }), thing, "missing"), false, "manual columns are not the recipe's business");
  assert.equal(unwanted(col("anchor"), null, "missing"), false, "no recipe: as before");
});

await test("p4fix R-09: a challenge or a vehicle gets the thing recipe (no faces, strip or anchor), never NPC", () => {
  const s = normalizeStore(null);
  for (const type of ["challenge", "vehicle"]) {
    const r = recipeFor(s, type);
    assert.equal(r.id, "thing");
    for (const col of ["anchor", "expressions", "strip", "pose"]) assert.equal(wants(r, col), false, `${type} ${col}`);
    assert.equal(wants(r, "portrait"), true);
  }
  assert.equal(recipeFor(s, "npc").id, "npc");
  assert.equal(recipeFor(s, "superhero").id, "npc", "a person type without a default: as before");
  // the GM's own default wins; a deleted "thing" falls back to "extra" (portrait + token), never the faces
  assert.equal(recipeFor(setDefault(s, "challenge", "hero"), "challenge").id, "hero");
  const noThing = removeRecipe(s, "thing");
  assert.equal(recipeFor(normalizeStore(noThing), "vehicle").id, "extra");
  // an old store (seeded: true, the first four starters) gets the new starter once; deleted again, it stays deleted
  const old = { v: 1, seeded: true, list: s.list.filter((r) => r.id !== "thing"), defaults: {} };
  const up = normalizeStore(old);
  assert.ok(getRecipe(up, "thing"), "added to an old store");
  assert.equal(getRecipe(up, "extra")?.id, "extra");
  const old2 = { ...old, list: old.list.filter((r) => r.id !== "extra") };
  assert.equal(getRecipe(normalizeStore(old2), "extra"), null, "a first-release starter the GM deleted stays deleted");
  assert.equal(getRecipe(normalizeStore(removeRecipe(up, "thing")), "thing"), null, "the new starter, deleted, stays deleted");
});

await test("recipes migration: Własny from TH keeps the GM's ai-gen part, gets defaults the first time, never removable", () => {
  const th = { id: "whatever", name: "", mode: "fast", assets: { anchor: { on: true, tier: "type" }, expressions: { on: true, tier: "type" } },
    options: { [TH_ID]: { keyColor: "magenta", levels: { smile: 2 } } } };
  let s = mergeCustom(normalizeStore(null), th);
  const c = getRecipe(s, CUSTOM_ID);
  assert.equal(c.mode, "fast");
  assert.deepEqual(Object.keys(c.assets).sort(), ["anchor", "depth", "expressions", "portrait", "token"]);
  assert.equal(c.assets.portrait.tier, "type");
  // the GM turns the token off in the editor; the next TH sync keeps that
  s = upsertRecipe(s, { ...c, assets: { ...c.assets, token: { on: false, tier: "type" } } });
  s = mergeCustom(s, { ...th, options: { [TH_ID]: { keyColor: "green" } } });
  const c2 = getRecipe(s, CUSTOM_ID);
  assert.equal(c2.assets.token.on, false);
  assert.equal(c2.options[TH_ID].keyColor, "green");
  assert.equal(getRecipe(removeRecipe(s, CUSTOM_ID), CUSTOM_ID)?.id, CUSTOM_ID);
});

await test("bugfix L-4: a stored job label is rendered in the browser's language (key + data), falls back to the text", () => {
  const dicts = {
    en: { "MTH.Ready.Plan.anchor": "quality {q}", "AIIMG.Quality.medium": "Medium", "AIIMG.Ready.Plan.one": "1 picture" },
    pl: { "MTH.Ready.Plan.anchor": "jakość {q}", "AIIMG.Quality.medium": "Średnia", "AIIMG.Ready.Plan.one": "1 obraz" }
  };
  const i18n = (d) => ({ has: (k) => k in d, localize: (k) => d[k] ?? k, format: (k, data) => String(d[k] ?? k).replace(/\{(\w+)\}/g, (_, x) => String(data[x])) });
  // planned in Polish, stored, read back in English
  const spec = cleanSpec({ column: "anchor", actorUuid: "A", label: "jakość średnia", labelKey: "MTH.Ready.Plan.anchor",
    labelData: { q: { i18n: "AIIMG.Quality.medium", raw: "medium", lower: true }, bad: () => 1 } });
  assert.deepEqual(spec.labelData, { q: { i18n: "AIIMG.Quality.medium", raw: "medium", lower: true } }, "only JSON-safe data");
  const plan = JSON.parse(JSON.stringify(R.newPlan({ id: "p", jobs: orderPlan([spec], () => "missing").jobs })));
  const job = plan.jobs[0];
  assert.equal(job.label, "jakość średnia");
  assert.equal(jobLabel(job, i18n(dicts.en)), "quality medium");
  assert.equal(jobLabel(job, i18n(dicts.pl)), "jakość średnia");
  // an unknown quality word shows its raw id; an unknown label key keeps the stored text; no key = stored text
  assert.equal(jobLabel({ ...job, labelData: { q: { i18n: "AIIMG.Quality.zzz", raw: "zzz", lower: true } } }, i18n(dicts.en)), "quality zzz");
  assert.equal(jobLabel({ ...job, labelKey: "X.Missing" }, i18n(dicts.en)), "jakość średnia");
  assert.equal(jobLabel({ label: "old plan" }, i18n(dicts.en)), "old plan");
  assert.deepEqual(labelRef({ labelKey: "  " }), {});
  // markSent with the owner's fresh spec keeps the key
  R.markSent(plan, job.id, { cost: 0.1, spec: { label: "x", labelKey: "AIIMG.Ready.Plan.one", labelData: {} } });
  assert.equal(jobLabel(plan.jobs[0], i18n(dicts.pl)), "1 obraz");
});

await test("bugfix L-5: a one-stage plan is not announced as 'stage by stage'", () => {
  assert.deepEqual(planTextKeys(1), { confirm: "AIIMG.Plan.Confirm.TextOne", started: "AIIMG.Plan.StartedOne" });
  assert.deepEqual(planTextKeys(0), { confirm: "AIIMG.Plan.Confirm.TextOne", started: "AIIMG.Plan.StartedOne" });
  assert.deepEqual(planTextKeys(2), { confirm: "AIIMG.Plan.Confirm.Text", started: "AIIMG.Plan.Started" });
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
