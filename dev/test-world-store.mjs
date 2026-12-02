// node dev/test-world-store.mjs — cleanup AIG-4: the world settings written as ops of one writer (scripts/sync/world-store.mjs).
// The ops are pure (fresh value + args -> next), idempotent, and merge one change over the CURRENT value; without Foundry the
// callers' old local path runs. The live path (the library's worldStore + rpc) is checked on a lane with two tabs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const store = new Map();
const sets = [];
globalThis.game = {
  user: { id: "gm1", isGM: true }, userId: "gm1",
  settings: {
    get: (ns, k) => (store.has(`${ns}.${k}`) ? JSON.parse(JSON.stringify(store.get(`${ns}.${k}`))) : undefined),
    set: async (ns, k, v) => { sets.push(k); store.set(`${ns}.${k}`, JSON.parse(JSON.stringify(v))); return v; }
  }
};
const W = await import("../scripts/sync/world-store.mjs");
const { mergeIndexBatch, cleanIndex } = await import("../scripts/depth/depth-index.mjs");
const { normalizeStore } = await import("../scripts/readiness/recipes.mjs");

let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); }
  catch (e) { process.exitCode = 1; console.error(`FAIL - ${name}\n`, e); }
}
const twice = (fn, v, a) => fn(JSON.parse(JSON.stringify(fn(v, a) ?? null)), a);

await test("imageTypes: set / del / patch touch one type, keep the others; idempotent; no-op returns the same value", () => {
  const T = W.OPS.imageTypes;
  const cur = { "a|b": { x: 1 }, c: { y: 2 } };
  assert.deepEqual(T.set(cur, { k: "c", value: { y: 3 } }), { "a|b": { x: 1 }, c: { y: 3 } });
  assert.deepEqual(T.set(undefined, { k: "c", value: 1 }), { c: 1 });
  assert.deepEqual(T.del(cur, { k: "a|b" }), { c: { y: 2 } });
  assert.equal(T.del(cur, { k: "zz" }), cur, "deleting a missing type writes nothing");
  assert.deepEqual(T.patch(cur, { k: "c", patch: { z: 9 } }), { "a|b": { x: 1 }, c: { y: 2, z: 9 } });
  assert.equal(T.patch(cur, { k: "nope", patch: { z: 9 } }), cur, "a type with nothing saved is skipped");
  assert.deepEqual(cur, { "a|b": { x: 1 }, c: { y: 2 } }, "the input is not mutated");
  assert.deepEqual(twice(T.set, cur, { k: "c", value: { y: 3 } }), T.set(cur, { k: "c", value: { y: 3 } }));
  assert.deepEqual(twice(T.del, cur, { k: "c" }), { "a|b": { x: 1 } });
});

await test("two pages' saves of different types, in any order at the writer: both kept (the lost update of a whole write)", () => {
  const T = W.OPS.imageTypes;
  const start = { a: { v: 0 }, b: { v: 0 } };
  // before: each page wrote {...itsCopy, [k]: value} -> the second write dropped the first
  const lost = { ...start, b: { v: 2 } };   // page B's whole write over the stale copy
  assert.equal(lost.a.v, 0);
  const one = T.set(T.set(start, { k: "a", value: { v: 1 } }), { k: "b", value: { v: 2 } });
  const two = T.set(T.set(start, { k: "b", value: { v: 2 } }), { k: "a", value: { v: 1 } });
  assert.deepEqual(one, { a: { v: 1 }, b: { v: 2 } });
  assert.deepEqual(two, one);
});

await test("tiers: edits apply only the changed fields over the stored overrides; another GM's override survives; clear / replace", () => {
  const T = W.OPS.tiers;
  // another GM changed portrait.draft meanwhile (the hub shows the old value), this GM set item.best
  const stored = { openai: { portrait: { draft: { model: "gpt-image-2.6-sunburst" } } } };
  const shown = { "tier.openai.portrait.draft.model": "gpt-image-2.5-flare", "tier.openai.item.best.model": "" };
  const now = { "tier.openai.portrait.draft.model": "gpt-image-2.5-flare", "tier.openai.item.best.model": "gpt-image-2.6-sunburst" };
  const next = T.edits(stored, { shown, now });
  assert.equal(next.openai?.item?.best?.model, "gpt-image-2.6-sunburst");
  assert.equal(next.openai?.portrait?.draft?.model, "gpt-image-2.6-sunburst", "an override saved elsewhere is kept");
  const same = T.edits(stored, { shown: now, now });
  assert.equal(same, stored, "nothing changed: the stored value itself (nothing written)");
  assert.deepEqual(T.clear(stored, {}), {});
  assert.deepEqual(twice(T.edits, stored, { shown, now }), next, "idempotent");
});

await test("recipes: ops are the store helpers over the normalized CURRENT store; throws cross as the op's error", () => {
  const R = W.OPS.recipes;
  const s0 = normalizeStore(null);
  const id = s0.list[0].id;
  const s1 = R.setDefault(null, { type: "npc", id });
  assert.equal(s1.defaults.npc, id);
  assert.deepEqual(R.setDefault(s1, { type: "npc", id }), s1, "idempotent");
  assert.throws(() => R.save(s1, { recipe: { nope: true } }), /recipe: invalid/);
  const rm = R.remove(s1, { id: "does-not-exist" });
  assert.deepEqual(rm, normalizeStore(s1));
});

await test("depthIndex: the writer merges a page's queued entries into the index stored then; unchanged -> raw (no write)", () => {
  const e = (d, t = 1) => ({ d, f: "png16", m: "", s: 0, r: 1, t });
  const raw = { v: 1, list: [{ k: "img/a.webp", ...e("img/a_depth.png") }] };
  const batch = [["img/b.webp", { e: e("img/b_depth.png", 2) }], ["img/a.webp", { e: null, ifD: "img/a_depth.png" }]];
  const out = mergeIndexBatch(raw, batch);
  const maps = cleanIndex(out).maps;
  assert.ok(Object.hasOwn(maps, "img/b.webp")); assert.ok(!Object.hasOwn(maps, "img/a.webp"));
  // another page's entry written meanwhile is kept; a soft backfill never replaces it; ifD guards a delete
  const other = { v: 1, list: [{ k: "img/c.webp", ...e("img/c_depth.png") }] };
  const m2 = cleanIndex(mergeIndexBatch(other, batch)).maps;
  assert.ok(Object.hasOwn(m2, "img/c.webp") && Object.hasOwn(m2, "img/b.webp"));
  assert.equal(mergeIndexBatch(other, [["img/c.webp", { e: e("x", 5), soft: true }]]), other, "soft backfill over an entry: nothing");
  assert.equal(mergeIndexBatch(other, [["img/c.webp", { e: null, ifD: "img/old.png" }]]), other, "delete only of the entry it saw");
  assert.equal(mergeIndexBatch(raw, []), raw);
  const ser = JSON.parse(JSON.stringify(batch));   // the batch as it crosses the wire (ifD undefined -> missing)
  assert.deepEqual(cleanIndex(mergeIndexBatch(raw, ser)).maps, maps);
});

await test("worldOp without Foundry: the caller's local path runs; no local -> fresh read, op, set (only when changed)", async () => {
  let ran = 0;
  assert.equal(await W.worldOp("imageTypes", "set", { k: "a", value: 1 }, { local: () => { ran++; return "local"; } }), "local");
  assert.equal(ran, 1);
  store.set("moinens-ai-gen.imageTypes", { b: 2 });
  sets.length = 0;
  const r = await W.worldOp("imageTypes", "set", { k: "a", value: 1 });
  assert.deepEqual(r, { b: 2, a: 1 }); assert.deepEqual(store.get("moinens-ai-gen.imageTypes"), { b: 2, a: 1 });
  await W.worldOp("imageTypes", "del", { k: "zz" });
  assert.deepEqual(sets, ["imageTypes"], "a no-op writes nothing");
  await assert.rejects(W.worldOp("imageTypes", "drop", {}), /unknown world op/);
  assert.equal(W.mountWorldStores(), false, "node: nothing mounted");
});

await test("wiring: every writer of these settings goes through worldOp; the stores are mounted in init", () => {
  const read = (f) => readFileSync(new URL(`../scripts/${f}`, import.meta.url), "utf8");
  const cs = read("config-store.mjs");
  assert.equal((cs.match(/typesOp\("(set|del|patch)"/g) ?? []).length, 3);
  assert.match(cs, /import\("\.\/sync\/world-store\.mjs"\)/, "loaded on demand (TH imports config-store)");
  assert.match(read("depth/depth-index.mjs"), /apply: \(batch\) => timedWrite\(import\("\.\.\/sync\/world-store\.mjs"\)/);
  const ri = read("readiness/index.mjs");
  for (const op of ["save", "remove", "setDefault", "saveCustom"]) assert.match(ri, new RegExp(`recipeOp\\("${op}"`));
  const hub = read("hub-app.mjs");
  assert.match(hub, /worldOp\(TIER_SETTING, "clear"/); assert.match(hub, /worldOp\(TIER_SETTING, "edits"/);
  assert.match(read("module.mjs"), /mountWorldStores\(\)/);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
