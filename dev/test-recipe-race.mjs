// Bughunt r5: the recipe store is ONE world setting written whole. Two GM clients writing at the same moment (each
// from its own older copy) must not erase each other's change. Two module instances = two clients; the fake
// "server" lands a write a few ms after it is sent. Run from the module folder: node dev/test-recipe-race.mjs
import assert from "node:assert/strict";

const store = new Map();
globalThis.Hooks = { callAll() {}, on() {}, off() {} };
class DataField { constructor(o = {}) { Object.assign(this, o); } }
globalThis.foundry = { data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField } },
  utils: { randomID: () => Math.random().toString(36).slice(2, 10), deepClone: structuredClone } };
globalThis.game = {
  user: { id: "gm", isGM: true }, i18n: { has: () => false, localize: (k) => k, format: (k) => k },
  settings: {
    register() {},
    get: (ns, k) => structuredClone(store.get(`${ns}.${k}`) ?? {}),
    set: async (ns, k, v) => { const copy = structuredClone(v); await new Promise((r) => setTimeout(r, 5)); store.set(`${ns}.${k}`, copy); return v; }
  }
};

const A = await import("../scripts/readiness/index.mjs");
const B = await import(`../scripts/readiness/index.mjs?clientB=${Date.now()}`);
const { normalizeStore, newRecipeId } = await import("../scripts/readiness/recipes.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const apiA = A.buildReadinessApi().recipes, apiB = B.buildReadinessApi().recipes;

await test("a change already in the store is a no-op for every write kind (the re-check never loops)", async () => {
  A.recipeTuning.verifyMs = 0;
  const s = normalizeStore(null);
  const base = s.list.find((r) => r.id === "npc");
  await apiA.save({ ...base, id: newRecipeId(s, "npc"), name: "NPC copy" });
  const { upsertRecipe, setDefault, removeRecipe } = await import("../scripts/readiness/recipes.mjs");
  const fresh = A.recipeStore();
  const r = fresh.list.find((x) => x.id === "npc-2");
  assert.ok(r, "saved");
  assert.equal(JSON.stringify(upsertRecipe(fresh, r)), JSON.stringify(fresh));
  const d = setDefault(fresh, "npc", "npc-2");
  assert.equal(JSON.stringify(setDefault(normalizeStore(d), "npc", "npc-2")), JSON.stringify(normalizeStore(d)));
  assert.equal(JSON.stringify(removeRecipe(fresh, "nope")), JSON.stringify(fresh));
});

await test("two GM clients writing at once: both changes survive", async () => {
  A.recipeTuning.verifyMs = 30; B.recipeTuning.verifyMs = 30;
  const s = A.recipeStore();
  const base = s.list.find((r) => r.id === "npc");
  await Promise.all([
    apiA.save({ ...base, id: "npc-race", name: "Race copy" }),
    apiB.setDefault("npc", "hero")
  ]);
  const end = A.recipeStore();
  assert.ok(end.list.some((r) => r.id === "npc-race"), "A's new recipe is kept");
  assert.equal(end.defaults.npc, "hero", "B's default is kept");
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
