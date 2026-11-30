// node dev/test-sync-seams.mjs — C6 (2026-11-30): the module's one-place seams for the later moinen-sync primitives
// (scripts/sync/: settings S9, bus S4, doc-write S5 queue + del, scope S10). Fake Hooks / game; no Foundry.
import assert from "node:assert/strict";

let n = 0;
const test = async (name, fn) => { await fn(); n++; console.log(`ok   ${name}`); };

// ---- fake Hooks (ids, on/off by id) ----
const reg = new Map(); let nextId = 1;
globalThis.Hooks = {
  on(h, fn) { const id = nextId++; reg.set(id, { h, fn }); return id; },
  off(h, id) { const e = reg.get(id); if (e && e.h === h) reg.delete(id); },
  call(h, ...a) { for (const e of [...reg.values()]) if (e.h === h) e.fn(...a); }
};
const count = (h) => [...reg.values()].filter((e) => e.h === h).length;

const { settingGet, watchSettings, UNSET } = await import("../scripts/sync/settings.mjs");
const { busOn, busEmit } = await import("../scripts/sync/bus.mjs");
const { serial, dropKey } = await import("../scripts/sync/doc-write.mjs");
const { scope } = await import("../scripts/sync/scope.mjs");

await test("settingGet: value as stored, fallback only when get throws", () => {
  delete globalThis.game;
  assert.equal(settingGet("x", 7), 7);                                   // no game
  globalThis.game = { settings: { get: (ns, k) => { if (k === "boom") throw new Error("not registered"); return k === "nil" ? null : `${ns}/${k}`; } } };
  assert.equal(settingGet("a"), "moinens-ai-gen/a");
  assert.equal(settingGet("a", 1, "other"), "other/a");
  assert.equal(settingGet("nil", 5), null);                              // null is a value, not "missing"
  assert.equal(settingGet("boom", 5), 5);
  assert.equal(settingGet("boom", UNSET), UNSET);
  const g = { settings: { get: () => "injected" } };
  assert.equal(settingGet("a", 0, "moinens-ai-gen", g), "injected");
});

await test("watchSettings: world = update+create, client = clientSettingChanged, off() drops all", () => {
  const seen = [];
  const off = watchSettings((k) => k.startsWith("moinens-ai-gen."), (k, info) => seen.push([k, info.scope, info.value]));
  Hooks.call("updateSetting", { key: "moinens-ai-gen.limit.day" });
  Hooks.call("createSetting", { key: "other.x" });
  Hooks.call("createSetting", {});
  Hooks.call("clientSettingChanged", "moinens-ai-gen.c", 3);
  assert.deepEqual(seen, [["moinens-ai-gen.limit.day", "world", undefined], ["moinens-ai-gen.c", "client", 3]]);
  const offW = watchSettings(() => true, () => {}, { client: false });
  const offC = watchSettings(() => true, () => {}, { world: false });
  assert.equal(count("clientSettingChanged"), 2);
  assert.equal(count("updateSetting"), 2);
  off(); offW(); offC();
  assert.equal(reg.size, 0);
});

await test("bus: one socket listener, routed by type, (msg, senderId) as given; emit keeps {type, ...body}", () => {
  const sent = []; const listeners = [];
  globalThis.game = {
    socket: { on: (ch, fn) => listeners.push([ch, fn]), emit: (...a) => sent.push(a) },
    users: [{ id: "g1", isGM: true, active: true }, { id: "g2", isGM: true, active: false }, { id: "p", isGM: false, active: true }]
  };
  const got = [];
  busOn("t1", (m, s) => got.push(["t1", m, s]));
  busOn("t2", (m, s) => got.push(["t2", m, s]));
  assert.equal(listeners.length, 1);
  assert.equal(listeners[0][0], "module.moinens-ai-gen");
  listeners[0][1]({ type: "t1", a: 1 }, "u9");
  listeners[0][1]({ type: "nope" }, "u9");
  listeners[0][1](null, "u9");
  assert.deepEqual(got, [["t1", { type: "t1", a: 1 }, "u9"]]);
  assert.equal(busEmit("t1", {}, { to: "gms" }), true);
  assert.deepEqual(sent.at(-1), ["module.moinens-ai-gen", { type: "t1" }, { recipients: ["g1"] }]);
  busEmit("t2", { x: 2 });
  assert.deepEqual(sent.at(-1), ["module.moinens-ai-gen", { type: "t2", x: 2 }]);
  game.users = [];
  assert.equal(busEmit("t1", {}, { to: "gms" }), false);
  assert.equal(sent.length, 2);
});

await test("serial: one at a time, own value/rejection, a rejection never blocks the next", async () => {
  const q = serial(); const log = [];
  const slow = (id, ms, fail) => q(async () => { log.push(`+${id}`); await new Promise((r) => setTimeout(r, ms)); log.push(`-${id}`); if (fail) throw new Error(id); return id; });
  const a = slow("a", 20), b = slow("b", 1, true), c = slow("c", 1);
  assert.equal(await a, "a");
  await assert.rejects(b, /b/);
  assert.equal(await c, "c");
  assert.deepEqual(log, ["+a", "-a", "+b", "-b", "+c", "-c"]);
  assert.equal(await q(() => 5), 5);                                     // sync fn
});

await test("dropKey: ForcedDeletion on v14, legacy -= otherwise", () => {
  delete globalThis.foundry;
  assert.deepEqual(dropKey("flags.m.spend.abc"), ["flags.m.spend.-=abc", null]);
  globalThis.foundry = { data: { operators: { ForcedDeletion: { create: () => "FD" } } } };
  assert.deepEqual(dropKey("flags.m.spend.abc"), ["flags.m.spend.abc", "FD"]);
  delete globalThis.foundry;
});

await test("scope: on() registers, dispose() turns all off once, can be filled again", () => {
  const sc = scope(); let hits = 0;
  sc.on("x", () => hits++); sc.on("y", () => hits++);
  assert.equal(sc.size, 2);
  Hooks.call("x"); Hooks.call("y");
  sc.dispose(); sc.dispose();
  Hooks.call("x");
  assert.equal(hits, 2);
  assert.equal(sc.size, 0);
  sc.on("x", () => hits++); Hooks.call("x");
  assert.equal(hits, 3);
  sc.dispose();
  assert.equal(reg.size, 0);
});

console.log(`\n${n} passed`);
