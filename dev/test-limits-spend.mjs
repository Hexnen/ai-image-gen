// Bughunt r3: the booked spend (limits.mjs recordCost / getUsage) must not lose costs when two GM clients (or two tabs)
// book at the same moment. Each page books into its own share on its user (a dotted flag key the server merges), and
// getUsage sums the shares plus the older world-setting total. Fake Foundry only, no network, no keys.
// Run from the module folder: node dev/test-limits-spend.mjs
import assert from "node:assert/strict";

const store = new Map();
globalThis.ui = { notifications: { error() {}, warn() {}, info() {} } };
globalThis.Hooks = { callAll() {}, on() {}, off() {}, once() {} };
let rid = 0;
class DataField { constructor(o = {}) { Object.assign(this, o); } }
class ForcedDeletion { static create() { return new ForcedDeletion(); } }
globalThis.foundry = {
  data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField }, operators: { ForcedDeletion } },
  utils: { randomID: () => `page${++rid}`, getRoute: (p) => `/${p}`, escapeHTML: (s) => s, deepClone: structuredClone },
  applications: { apps: { FilePicker: { implementation: null } } },
};

/** A user document whose update lands on the "server" a tick later, merging dotted keys like Foundry does. */
function fakeUser(id, isGM = true) {
  const u = {
    id, isGM, flags: {},
    async update(changes) {
      await new Promise((r) => setTimeout(r, 5));
      for (const [path, v] of Object.entries(changes)) {
        const parts = path.split(".");
        let last = parts.pop();
        let cur = u;
        for (const p of parts) cur = cur[p] ??= {};
        if (last.startsWith("-=")) { delete cur[last.slice(2)]; continue; }
        if (v instanceof ForcedDeletion) delete cur[last];
        else cur[last] = structuredClone(v);
      }
      return u;
    }
  };
  return u;
}
const gm1 = fakeUser("gm1"), gm2 = fakeUser("gm2"), pl = fakeUser("pl1", false);
globalThis.game = {
  user: gm1,
  users: [gm1, gm2, pl],
  i18n: { has: () => false, format: (k) => k, localize: (k) => k },
  modules: new Map(),
  settings: {
    get: (ns, key) => (store.has(`${ns}.${key}`) ? structuredClone(store.get(`${ns}.${key}`)) : undefined),
    set: async (ns, key, v) => { store.set(`${ns}.${key}`, structuredClone(v)); return v; },
  },
};

const { MODULE_ID } = await import("../scripts/constants.mjs");
let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const p2 = (n) => String(n).padStart(2, "0");
const now = new Date();
const month = `${now.getFullYear()}-${p2(now.getMonth() + 1)}`;
const day = `${month}-${p2(now.getDate())}`;
const near = (a, b) => Math.abs(a - b) < 1e-9;

// two pages: this tab and another tab of the same GM (same user document), each its own module instance
const tabA = await import("../scripts/limits.mjs");
const tabB = await import(`../scripts/limits.mjs?tabB=${Date.now()}`);

await test("the older world-setting total still counts (no reset on upgrade)", async () => {
  store.set(`${MODULE_ID}.usage`, { day, dayCost: 1, month, monthCost: 3 });
  const u = tabA.getUsage();
  assert.ok(near(u.day, 1) && near(u.month, 3), JSON.stringify(u));
});

await test("two tabs of one GM booking at the same moment: no cost is lost", async () => {
  await Promise.all([tabA.recordCost(0.2), tabB.recordCost(0.3)]);
  const u = tabA.getUsage();
  assert.ok(near(u.day, 1.5), `day ${u.day}`);
  assert.ok(near(u.month, 3.5), `month ${u.month}`);
  await Promise.all([tabA.recordCost(0.1), tabB.recordCost(0.1), tabA.recordCost(0.1)]);
  assert.ok(near(tabB.getUsage().day, 1.8), `day ${tabB.getUsage().day}`);
});

await test("a second GM user books into its own share; a player's flag is never counted", async () => {
  game.user = gm2;
  await tabA.recordCost(0.5);
  game.user = gm1;
  pl.flags[MODULE_ID] = { spend: { x: { day, dayCost: 100, month, monthCost: 100 } } };
  const u = tabA.getUsage();
  assert.ok(near(u.day, 2.3), `day ${u.day}`);
});

await test("shares of earlier months on the booking user are removed; this month's other shares stay", async () => {
  gm1.flags[MODULE_ID].spend.old = { day: "2001-01-01", dayCost: 9, month: "2001-01", monthCost: 9 };
  const before = Object.keys(gm1.flags[MODULE_ID].spend).length;
  await tabA.recordCost(0.01);
  const keys = Object.keys(gm1.flags[MODULE_ID].spend);
  assert.ok(!keys.includes("old"));
  assert.equal(keys.length, before - 1);
});

await test("a non-GM never books", async () => {
  game.user = pl;
  const before = JSON.stringify(pl.flags);
  await tabA.recordCost(1);
  assert.equal(JSON.stringify(pl.flags), before);
  game.user = gm1;
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
