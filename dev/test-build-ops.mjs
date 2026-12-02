// T6: Invincible in-place writer (plan / apply / undo / undoStatus), replace -> ops, partial selection, journal, plus-ultra bridge.
// Node, no Foundry, no network. A fake Actor/Item layer below behaves like Foundry embedded documents (createEmbeddedDocuments with
// keepId, updateEmbeddedDocuments with dotted paths and "-=" deletion, deleteEmbeddedDocuments, actor.update, prepared derived max).
// Fixtures: dev/fixtures/invincible-sheets.mjs (invented names only, no book text).
// Run: node dev/test-build-ops.mjs
import assert from "node:assert/strict";
import { createWriter, selectOps, levelFlips, normRef, JOURNAL_PATH, LOCK_PATH } from "../scripts/systems/invincible/writer.mjs";
import { toOps } from "../scripts/systems/invincible/replace.mjs";
import { createBridge } from "../scripts/systems/invincible/pu-bridge.mjs";
import { fingerprint, pruneJournal, laterTouches, UNDO_TTL, UNDO_RUNS } from "../scripts/systems/invincible/undo.mjs";
import { buildCatalog } from "../scripts/systems/invincible/catalog.mjs";
import { chargenStateFromActor, getPath, readActor } from "../scripts/systems/invincible/reader.mjs";
import { typicalHero, bigNpc, CATALOG_ROWS, item as fxItem, idGen } from "./fixtures/invincible-sheets.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const clone = (x) => JSON.parse(JSON.stringify(x));

/* ================================================================ fake Foundry documents */
let idSeq = idGen(4242);
function setDotted(obj, path, value) {
  const parts = path.split(".");
  const last = parts.pop();
  let cur = obj;
  for (const k of parts) cur = (cur[k] && typeof cur[k] === "object") ? cur[k] : (cur[k] = {});
  if (last.startsWith("-=")) delete cur[last.slice(2)];
  else if (value && typeof value === "object" && !Array.isArray(value) && cur[last] && typeof cur[last] === "object" && !Array.isArray(cur[last])) mergeInto(cur[last], value);
  else cur[last] = expand(value);
}
/** Foundry's update expands dotted keys at ANY depth, inside arrays too (foundry.utils.expandObject): a journal entry keyed by
    "system.attributes.x.value" is stored nested. The fake does the same so the writer cannot rely on dotted keys surviving. */
function expand(v) {
  if (Array.isArray(v)) return v.map(expand);
  if (!v || typeof v !== "object") return clone(v);
  const o = {};
  for (const [k, x] of Object.entries(v)) { if (k.includes(".")) setDotted(o, k, x); else o[k] = expand(x); }
  return o;
}
function mergeInto(target, src) {
  for (const [k, v] of Object.entries(src)) {
    if (k.includes(".")) { setDotted(target, k, v); continue; }
    if (k.startsWith("-=")) { delete target[k.slice(2)]; continue; }
    if (v && typeof v === "object" && !Array.isArray(v) && target[k] && typeof target[k] === "object" && !Array.isArray(target[k])) mergeInto(target[k], v);
    else target[k] = expand(v);
  }
}
let clock = 1_000_000;
class FakeItem {
  constructor(src, parent) { this._source = src; this.parent = parent; this.documentName = "Item"; }
  get id() { return this._source._id; } get name() { return this._source.name; } get type() { return this._source.type; }
  get system() { return this._source.system; } get effects() { return this._source.effects ?? []; }
  get uuid() { return this.parent ? `${this.parent.uuid}.Item.${this.id}` : `Item.${this.id}`; }
  get _stats() { return this._source._stats; }
  toObject() { return clone(this._source); }
  async update(data) { this.parent?._maybeFail("itemUpdate"); mergeInto(this._source, data); this._source._stats = { modifiedTime: ++clock }; this.updates = (this.updates ?? 0) + 1; return this; }
  async delete() { this.deleted = true; return this; }
}
class Collection extends Map {
  filter(fn) { return [...this.values()].filter(fn); }
  map(fn) { return [...this.values()].map(fn); }
  find(fn) { return [...this.values()].find(fn); }
  [Symbol.iterator]() { return this.values(); }
}
class FakeActor {
  constructor(fx) {
    this.documentName = "Actor";
    this._source = clone(fx._source); delete this._source.items;
    this.items = new Collection();
    for (const i of fx.items) { const s = clone(i._source); s._stats = { modifiedTime: 1 }; this.items.set(s._id, new FakeItem(s, this)); }
    this.effects = clone(fx.effects ?? []);
    this.isOwner = true; this.calls = []; this.failOn = null;
  }
  get id() { return this._source._id; } get name() { return this._source.name; } get type() { return this._source.type; }
  get uuid() { return `Actor.${this.id}`; }
  get system() {
    const s = clone(this._source.system);
    const a = (k) => Number(s.attributes?.[k]?.value) || 0;
    s.derived ??= {};
    for (const [k, list] of Object.entries({ health: ["fighting", "agility", "strength"], resolve: ["reason", "intuition", "presence"] })) {
      s.derived[k] = { ...(s.derived[k] ?? {}), max: Math.ceil(list.reduce((t, x) => t + a(x), 0) / 2) };
    }
    return s;
  }
  _maybeFail(what) { if (this.failOn === what) { this.failOn = null; throw new Error(`injected failure in ${what}`); } }
  async update(data) { this.calls.push(["update", Object.keys(data)]); this._maybeFail("update"); mergeInto(this._source, data); return this; }
  async createEmbeddedDocuments(type, data, { keepId = false } = {}) {
    this.calls.push(["create", data.length, keepId]); this._maybeFail("create");
    // serverOrder (W3-1, F0): like the v14 server, documents WITHOUT keepId are inserted and returned in completion order (here
    // reversed); WITH keepId the server keeps the given order, but the returned array is still shuffled (rotated) so a caller
    // that maps it by index breaks. ignoreKeepId: the server assigns its own ids anyway.
    let order = data.map((_, i) => i);
    if (this.serverOrder && !keepId) order = order.reverse();
    const out = [];
    for (const d of order.map((i) => data[i])) {
      const s = clone(d);
      if (keepId && s._id && !this.ignoreKeepId) { if (this.items.has(s._id)) throw new Error(`id ${s._id} exists`); }
      else s._id = idSeq();
      s._stats = { modifiedTime: ++clock };
      s.effects ??= []; s.flags ??= {};
      const it = new FakeItem(s, this);
      this.items.set(s._id, it); out.push(it);
    }
    return this.serverOrder && out.length > 1 ? [...out.slice(1), out[0]] : out;
  }
  async updateEmbeddedDocuments(type, rows) {
    this.calls.push(["updateItems", rows.length]); this._maybeFail("updateItems");
    for (const r of rows) {
      const it = this.items.get(r._id);
      if (!it) throw new Error(`no item ${r._id}`);
      const { _id, ...rest } = r;
      for (const [k, v] of Object.entries(rest)) setDotted(it._source, k, v);
      it._source._stats = { modifiedTime: ++clock };
    }
    return rows.map((r) => this.items.get(r._id));
  }
  async deleteEmbeddedDocuments(type, ids) {
    this.calls.push(["delete", ids.length]); this._maybeFail("delete");
    for (const id of ids) { if (!this.items.has(id)) throw new Error(`no item ${id}`); this.items.delete(id); }
    return ids;
  }
}
const itemFps = (a) => Object.fromEntries([...a.items.values()].map((i) => [i.id, fingerprint(i._source)]));
const byName = (a, n) => [...a.items.values()].find((i) => i.name === n);

/* ================================================================ fake catalogue (from the fixture rows) */
const TYPE = { "power-sources": "powerSource", powers: "power", boosts: "boost", limits: "limit", talents: "talent", drawbacks: "drawback" };
function fakeSource() {
  const folders = {};
  const packs = {};
  for (const [pack, rows] of Object.entries(CATALOG_ROWS)) {
    const fl = new Map();
    packs[pack] = rows.map((r) => {
      let folder = null;
      if (r.folder) { if (!fl.has(r.folder)) fl.set(r.folder, { id: `f${fl.size}${pack.length}`, name: r.folder, parent: null }); folder = fl.get(r.folder).id; }
      return { _id: r._id, name: r.name, type: r.type ?? TYPE[pack], folder, system: clone(r.system), _stats: { modifiedTime: 1 } };
    });
    folders[pack] = [...fl.values()];
  }
  return {
    has: (p) => !!packs[p],
    async index(p) { return clone(packs[p] ?? []); },
    folders: (p) => folders[p] ?? [],
    async document(p, id) { const d = packs[p]?.find((x) => x._id === id); return d ? clone(d) : null; },
    async page() { return null; },
    packs
  };
}
const SRC = fakeSource();
const cat = await buildCatalog(SRC, { feedRules: false });
const refOf = (kind, name, power = null) => cat.findByName(kind, name, { power })?.ref;
async function fetchData(uuid) {
  const m = /^Compendium\.invincible-core\.([^.]+)\.Item\.(.+)$/.exec(uuid);
  if (!m) return null;
  const d = SRC.packs[m[1]]?.find((x) => x._id === m[2]);
  return d ? { ...clone(d), effects: [], flags: { core: { sourceId: "x" } } } : null;
}

function mkWriter(over = {}) {
  let n = 0;
  return createWriter({
    getCatalog: async () => cat, fetchData, toOps,
    isGM: () => true, userId: () => "gm1", userName: () => "Gamemaster",
    liveForm: () => null, validate: null,
    randomID: () => `rid${String(++n).padStart(13, "0")}`,
    now: () => clock, sleep: async () => {}, lockSettle: 0,
    log: { warn() {}, error() {} },
    ...over
  });
}
const W = mkWriter();
const hero = () => new FakeActor(typicalHero());

/* ================================================================ tests */
await test("catalogue fixture: split power, boosts by folder, refs", () => {
  const ih = cat.findByName("power", "Iron Hide");
  assert.ok(ih.split && ih.levelDocs.basic && ih.levelDocs.major);
  assert.ok(refOf("boost", "Wider Arc", "Spark Bolt"));
  assert.equal(normRef("power-sources:abc"), "sources:abc");
});

await test("plan: per-op detail, projection, expect; writes nothing", async () => {
  const a = hero();
  const before = { src: JSON.stringify(a._source), items: itemFps(a) };
  const src = byName(a, "Strange Meteor"), bolt = byName(a, "Spark Bolt"), street = byName(a, "Streetwise");
  const p = await W.plan(a, { mode: "ops", ops: [
    { opId: "a1", kind: "addItem", ref: refOf("power", "Quick Step"), sourceItemId: src.id },
    { opId: "a2", kind: "addItem", ref: refOf("boost", "Wider Arc", "Spark Bolt"), powerItemId: bolt.id },
    { opId: "u1", kind: "updateItem", itemId: bolt.id, set: { level: "basic" } },
    { opId: "r1", kind: "removeItem", itemId: street.id },
    { opId: "x1", kind: "updateActor", set: { "system.attributes.fighting.value": 7, appearance: "A <b>new</b> look" } }
  ] });
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.equal(JSON.stringify(a._source), before.src); assert.deepEqual(itemFps(a), before.items);
  assert.equal(a.calls.length, 0);
  assert.deepEqual(p.ops.map((o) => [o.opId, o.action]), [["a1", "add"], ["a2", "add"], ["u1", "update"], ["r1", "remove"], ["x1", "actor"]]);
  assert.equal(p.creates.find((c) => c.opId === "a1").source, "Strange Meteor");
  assert.equal(p.creates.find((c) => c.opId === "a2").power, "Spark Bolt");
  const u = p.updates[0];
  assert.ok(u.changes.some((c) => c.path === "system.level" && c.from === "major" && c.to === "basic"));
  assert.ok(u.changes.some((c) => /showAsSelection$/.test(c.path)));
  assert.equal(p.deletes.length, 1); assert.equal(p.destructive, true);
  assert.equal(p.keeps.length, a.items.size - 2);
  assert.deepEqual(Object.keys(p.expect.items).sort(), [bolt.id, street.id].sort());
  assert.deepEqual(p.expect.deletes, [street.id]);
  assert.equal(p.expect.actor["system.attributes.fighting.value"], 6);
  // projection: reader-compatible, links to placeholders, removed item gone
  assert.equal(p.projected.items.length, a.items.size + 2 - 1);
  const pb = p.projected.items.find((i) => i.id === "+a2");
  assert.equal(pb._source.system.power, bolt.id);
  const model = readActor(p.projected);
  assert.ok(model.items.some((i) => i.id === "+a1" && i.sourceId === src.id));
  assert.equal(p.projected._source.system.attributes.fighting.value, 7);
  assert.ok(p.counts.create === 2 && p.counts.update === 1 && p.counts.delete === 1 && p.counts.fields === 2);
});

await test("apply: in place, untouched and edited items keep ids, links and levels right, journal written", async () => {
  const a = hero();
  const keepIds = [...a.items.keys()];
  const src = byName(a, "Strange Meteor"), bolt = byName(a, "Spark Bolt"), street = byName(a, "Streetwise"), wings = byName(a, "Glide Wings");
  const proposal = { mode: "ops", ops: [
    { opId: "s1", kind: "addItem", ref: refOf("powerSource", "Tinkerer Genius") },
    { opId: "a1", kind: "addItem", ref: refOf("power", "Quick Step"), sourceOpId: "s1", level: "major" },
    { opId: "a2", kind: "addItem", ref: refOf("boost", "Wider Arc", "Spark Bolt"), powerItemId: bolt.id },
    { opId: "a3", kind: "addItem", ref: refOf("drawback", "Haunted"), note: "by the pier" },
    { opId: "u1", kind: "updateItem", itemId: bolt.id, set: { level: "basic" } },
    { opId: "u2", kind: "updateItem", itemId: wings.id, set: { powerSourceOpId: "s1" } },
    { opId: "r1", kind: "removeItem", itemId: street.id },
    { opId: "x1", kind: "updateActor", set: { name: "Amber Kestrel II", "system.resources": 4 } }
  ] };
  const p = await W.plan(a, proposal);
  const r = await W.apply(a, proposal, { confirmed: true, expect: p.expect });
  assert.equal(r.ok, true, r.message);
  for (const id of keepIds) if (id !== street.id) assert.ok(a.items.has(id), `kept id ${id}`);
  assert.ok(!a.items.has(street.id));
  const newSrc = a.items.get(r.idMap.s1), newPow = a.items.get(r.idMap.a1), newBoost = a.items.get(r.idMap.a2), hd = a.items.get(r.idMap.a3);
  assert.equal(newPow.system.powerSource, newSrc.id);
  assert.equal(newPow.system.level, "major");
  assert.equal(newBoost.system.power, bolt.id);
  assert.equal(hd.name, "Haunted (by the pier)");
  assert.equal(a.items.get(wings.id).system.powerSource, newSrc.id);
  assert.equal(a.items.get(bolt.id).system.level, "basic");
  const autos = Object.values(a.items.get(bolt.id).system.automations);
  assert.equal(autos.find((x) => /^Basic/.test(x.name)).showAsSelection, true);
  assert.equal(autos.find((x) => /^Major/.test(x.name)).showAsSelection, false, "plus-ultra rule: only the chosen level (and basic attacks)");
  assert.equal(a.name, "Amber Kestrel II"); assert.equal(a._source.system.resources, 4);
  assert.ok(!getPath(newPow._source, "flags.core.sourceId"), "pack sourceId flag not copied");
  // write order: creates by phase, then updates, delete, actor, journal; no pack copies of _id
  const kinds = a.calls.map((c) => c[0]);
  assert.deepEqual(kinds.slice(0, 1), ["update"]);   // lock
  const creates = a.calls.filter((c) => c[0] === "create").map((c) => c[1]);
  assert.deepEqual(creates, [1, 1, 1, 1]);   // source, power, boost, drawback phases
  const j = getPath(a._source, JOURNAL_PATH);
  assert.equal(j.runs.length, 1); assert.equal(j.runs[0].runId, r.runId);
  assert.ok(j.runs[0].ops.every((e) => e.kind === "remove" || e.kind === "actor" || typeof e.after === "string"));
  assert.equal(getPath(a._source, LOCK_PATH) ?? null, null, "lock released");
  // the journal never holds conversation text, only game data
  assert.ok(!JSON.stringify(j).includes("rationale"));
});

await test("cascade: removing a power with boosts needs cascade; cascade removes them; confirm required", async () => {
  const a = hero();
  const wings = byName(a, "Glide Wings"), silent = byName(a, "Silent Flight");
  const bad = await W.plan(a, { ops: [{ opId: "r", kind: "removeItem", itemId: wings.id }] });
  assert.equal(bad.ok, false);
  assert.equal(bad.errors[0].code, "remove.dependants"); assert.deepEqual(bad.errors[0].names, ["Silent Flight"]);
  const prop = { ops: [{ opId: "r", kind: "removeItem", itemId: wings.id, cascade: true }] };
  const p = await W.plan(a, prop);
  assert.equal(p.ok, true);
  assert.deepEqual(p.ops[0].cascade.map((c) => c.name), ["Silent Flight"]);
  assert.equal(p.deletes.find((d) => d.cascadeOf === "r").id, silent.id);
  const nc = await W.apply(a, prop, { expect: p.expect });
  assert.equal(nc.ok, false); assert.equal(nc.needsConfirm, true); assert.ok(a.items.has(wings.id));
  const r = await W.apply(a, prop, { expect: p.expect, confirmed: true });
  assert.equal(r.ok, true); assert.ok(!a.items.has(wings.id) && !a.items.has(silent.id));
  // source removal cascades through powers to their boosts/limits
  const b = hero();
  const src = byName(b, "Strange Meteor");
  const p2 = await W.plan(b, { ops: [{ opId: "r", kind: "removeItem", itemId: src.id, cascade: true }] });
  assert.deepEqual(p2.ops[0].cascade.map((c) => c.name).sort(), ["Echo Sense", "Glide Wings", "Needs Charging", "Silent Flight", "Spark Bolt"]);
});

await test("re-point instead of cascade: new source + powers moved, old source removed without cascade", async () => {
  const a = hero();
  const old = byName(a, "Strange Meteor");
  const powers = [...a.items.values()].filter((i) => i.type === "power");
  const ops = [{ opId: "s", kind: "addItem", ref: refOf("powerSource", "Ancient Bloodline") },
    ...powers.map((pw, i) => ({ opId: `m${i}`, kind: "updateItem", itemId: pw.id, set: { powerSourceOpId: "s" } })),
    { opId: "r", kind: "removeItem", itemId: old.id }];
  const p = await W.plan(a, { ops });
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  const r = await W.apply(a, { ops }, { confirmed: true });
  assert.equal(r.ok, true);
  for (const pw of powers) assert.equal(a.items.get(pw.id).system.powerSource, r.idMap.s);
  // a link to an item the same list removes is refused
  const b = hero();
  const bad = await W.plan(b, { ops: [{ opId: "r", kind: "removeItem", itemId: byName(b, "Spark Bolt").id, cascade: true }, { opId: "a", kind: "addItem", ref: refOf("boost", "Wider Arc", "Spark Bolt"), powerItemId: byName(b, "Spark Bolt").id }] });
  assert.ok(bad.errors.some((e) => e.code === "link.removed"));
});

await test("split-level power: level change swaps the document under the SAME id, source and boost links kept; undo swaps back", async () => {
  const fx = typicalHero();
  const nid = idGen(9);
  const src = fx.items.find((i) => i.type === "powerSource");
  const ihRow = CATALOG_ROWS.powers.find((r) => r.name === "Iron Hide" && r.system.level === "basic");
  const ih = fxItem(nid(), "power", "Iron Hide (dented)", { ...clone(ihRow.system), powerSource: src.id });
  const bst = fxItem(nid(), "boost", "Plating", { power: ih.id, description: "<p>own boost</p>" });
  fx.items.push(ih, bst);
  const a = new FakeActor(fx);
  const prop = { ops: [{ opId: "lv", kind: "updateItem", itemId: ih.id, set: { level: "major" } }] };
  const p = await W.plan(a, prop);
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.equal(p.ops[0].action, "swap"); assert.equal(p.swaps[0].from, "basic"); assert.equal(p.swaps[0].to, "major");
  assert.equal(p.destructive, true);
  const r = await W.apply(a, prop, { confirmed: true, expect: p.expect });
  assert.equal(r.ok, true, r.message);
  const now = a.items.get(ih.id);
  assert.ok(now, "same id");
  assert.equal(now.system.level, "major"); assert.equal(now.system.powerSource, src.id);
  assert.equal(now.name, "Iron Hide (dented)");
  const majorRow = CATALOG_ROWS.powers.find((x) => x.name === "Iron Hide" && x.system.level === "major");
  assert.equal(now.system.description, majorRow.system.description);
  assert.equal(a.items.get(bst.id).system.power, ih.id, "boost link intact without re-pointing");
  assert.ok(a.calls.some((c) => c[0] === "create" && c[2] === true), "keepId create");
  const u = await W.undo(a, r.runId);
  assert.equal(u.ok, true, u.message);
  assert.equal(a.items.get(ih.id).system.level, "basic");
  assert.equal(a.items.get(ih.id).system.description, ihRow.system.description);
});

await test("stale: an item changed since the preview -> the whole write is refused, naming it", async () => {
  const a = hero();
  const bolt = byName(a, "Spark Bolt"), quick = byName(a, "Quick Wits");
  const prop = { ops: [{ opId: "u", kind: "updateItem", itemId: bolt.id, set: { level: "basic" } }, { opId: "r", kind: "removeItem", itemId: quick.id }] };
  const p = await W.plan(a, prop);
  await a.updateEmbeddedDocuments("Item", [{ _id: bolt.id, "system.description": "<p>edited by hand</p>" }]);
  const snap = itemFps(a);
  const r = await W.apply(a, prop, { confirmed: true, expect: p.expect });
  assert.equal(r.ok, false); assert.ok(r.stale?.length);
  assert.match(r.message, /Spark Bolt/);
  assert.deepEqual(itemFps(a), snap, "nothing written");
  // a deleted item named by an op
  const b = hero();
  const q = byName(b, "Quick Wits");
  const p2 = await W.plan(b, { ops: [{ opId: "r", kind: "removeItem", itemId: q.id }] });
  await b.deleteEmbeddedDocuments("Item", [q.id]);
  const r2 = await W.apply(b, { ops: [{ opId: "r", kind: "removeItem", itemId: q.id }] }, { confirmed: true, expect: p2.expect });
  assert.equal(r2.ok, false); assert.match(r2.message, /Quick Wits|not on this sheet/);
  // plan touching more than the preview showed
  const c = hero();
  const p3 = await W.plan(c, { ops: [{ opId: "r", kind: "removeItem", itemId: byName(c, "Glide Wings").id, cascade: true }] });
  const expectNarrow = { ...p3.expect, items: { [byName(c, "Glide Wings").id]: p3.expect.items[byName(c, "Glide Wings").id] }, deletes: [byName(c, "Glide Wings").id] };
  const r3 = await W.apply(c, { ops: [{ opId: "r", kind: "removeItem", itemId: byName(c, "Glide Wings").id, cascade: true }] }, { confirmed: true, expect: expectNarrow });
  assert.equal(r3.ok, false); assert.match(r3.message, /Silent Flight/);
});

await test("unsaved sheet input: plan flags it, apply and undo refuse until saved", async () => {
  const a = hero();
  let live = { "system.appearance": "typed but not saved" };
  const w = mkWriter({ liveForm: () => live });
  const prop = { ops: [{ opId: "x", kind: "updateActor", set: { "system.resources": 5 } }] };
  const p = await w.plan(a, prop);
  assert.equal(p.unsaved.length, 1); assert.ok(p.warnings.some((x) => x.code === "sheet.unsaved"));
  const r = await w.apply(a, prop, { expect: p.expect });
  assert.equal(r.ok, false); assert.equal(r.errors[0].code, "sheet.unsaved"); assert.equal(a.calls.length, 0);
  live = null;
  const r2 = await w.apply(a, prop, { expect: p.expect });
  assert.equal(r2.ok, true);
  live = { "system.civilianName": "x" };
  const u = await w.undo(a, r2.runId);
  assert.equal(u.ok, false); assert.equal(u.errors[0].code, "sheet.unsaved");
});

await test("undo one item: a removed talent returns with its OLD id; the rest of the run stays; then undo all", async () => {
  const a = hero();
  const origin = itemFps(a);
  const originSrc = JSON.stringify({ ...a._source, flags: {} });
  const street = byName(a, "Streetwise"), wings = byName(a, "Glide Wings");
  const prop = { ops: [
    { opId: "t", kind: "removeItem", itemId: street.id },
    { opId: "p", kind: "addItem", ref: refOf("power", "Mind Static"), sourceItemId: byName(a, "Strange Meteor").id },
    { opId: "w", kind: "removeItem", itemId: wings.id, cascade: true },
    { opId: "f", kind: "updateActor", set: { "system.attributes.presence.value": 4 } }
  ] };
  const r = await W.apply(a, prop, { confirmed: true });
  assert.equal(r.ok, true, r.message);
  const st = W.undoStatus(a);
  assert.equal(st.available, true); assert.equal(st.runId, r.runId); assert.equal(st.clean, true);
  // presence 5 -> 4 lowers the Resolve max below the current value: the run re-clamps it (own journal entry)
  assert.deepEqual(st.runs[0].ops.map((o) => o.opId).sort(), ["_clamp", "f", "p", "t", "w", "w"].sort());
  const u1 = await W.undo(a, r.runId, { opIds: ["t"] });
  assert.equal(u1.ok, true, u1.message);
  assert.ok(a.items.has(street.id), "old id back"); assert.equal(a.items.get(street.id).name, "Streetwise");
  assert.ok(a.items.has(r.idMap.p), "other ops untouched");
  // undoing the cascade root restores the cascade with it, links intact
  const u2 = await W.undo(a, r.runId, { opIds: ["w"] });
  assert.equal(u2.ok, true);
  assert.equal(a.items.get(byName(a, "Silent Flight").id).system.power, wings.id);
  const st2 = W.undoStatus(a);
  assert.deepEqual(st2.runs[0].ops.map((o) => o.opId).sort(), ["_clamp", "f", "p"]);
  const u3 = await W.undo(a);
  assert.equal(u3.ok, true);
  assert.deepEqual(Object.keys(itemFps(a)).sort(), Object.keys(origin).sort(), "same item ids as before the run");
  for (const [id, fp] of Object.entries(origin)) assert.equal(fingerprint(a.items.get(id)._source), fp, `item ${a.items.get(id).name} identical`);
  assert.equal(JSON.stringify({ ...a._source, flags: {} }), originSrc);
  assert.equal(W.undoStatus(a).available, false);
});

await test("undo of an added power takes the boosts added under it (group), and of a source the powers added under it", async () => {
  const a = hero();
  const prop = { ops: [
    { opId: "s", kind: "addItem", ref: refOf("powerSource", "Tinkerer Genius") },
    { opId: "p", kind: "addItem", ref: refOf("power", "Spark Bolt"), sourceOpId: "s", note: "second" },
    { opId: "b", kind: "addItem", ref: refOf("boost", "Wider Arc", "Spark Bolt"), powerOpId: "p" },
    { opId: "t", kind: "addItem", ref: refOf("talent", "Tough Skin") }
  ] };
  const r = await W.apply(a, prop);
  assert.equal(r.ok, true, r.message);
  assert.equal(a.items.get(r.idMap.b).system.power, r.idMap.p);
  const u = await W.undo(a, r.runId, { opIds: ["s"] });
  assert.equal(u.ok, true);
  assert.ok(!a.items.has(r.idMap.s) && !a.items.has(r.idMap.p) && !a.items.has(r.idMap.b));
  assert.ok(a.items.has(r.idMap.t));
});

await test("undo drift: an item edited after apply needs confirmation", async () => {
  const a = hero();
  const r = await W.apply(a, { ops: [{ opId: "t", kind: "addItem", ref: refOf("talent", "Tough Skin") }, { opId: "x", kind: "updateActor", set: { "system.resources": 2 } }] });
  await a.updateEmbeddedDocuments("Item", [{ _id: r.idMap.t, name: "Tough Skin (renamed)" }]);
  const st = W.undoStatus(a);
  assert.equal(st.clean, false); assert.deepEqual(st.drift.map((d) => d.why), ["edited"]);
  const u = await W.undo(a, r.runId);
  assert.equal(u.ok, false); assert.equal(u.needsConfirm, true); assert.ok(a.items.has(r.idMap.t));
  const u2 = await W.undo(a, r.runId, { confirmDrift: true });
  assert.equal(u2.ok, true); assert.ok(!a.items.has(r.idMap.t)); assert.equal(a._source.system.resources, 3);
});

await test("rollback: a failure mid-write restores the actor exactly (ids and data)", async () => {
  for (const failAt of ["create", "updateItems", "delete", "update"]) {
    const a = hero();
    const origin = itemFps(a);
    const srcBefore = JSON.stringify(a._source.system);
    const prop = { ops: [
      { opId: "p", kind: "addItem", ref: refOf("power", "Quick Step"), sourceItemId: byName(a, "Strange Meteor").id },
      { opId: "u", kind: "updateItem", itemId: byName(a, "Spark Bolt").id, set: { level: "basic" } },
      { opId: "r", kind: "removeItem", itemId: byName(a, "Glide Wings").id, cascade: true },
      { opId: "f", kind: "updateActor", set: { "system.attributes.agility.value": 3 } }
    ] };
    let armed = false;
    const orig = a._maybeFail.bind(a);
    a._maybeFail = (what) => { if (armed && what === failAt) { armed = false; throw new Error(`boom ${what}`); } return orig(what); };
    // the lock write is an actor update: arm after it
    const realUpdate = a.update.bind(a);
    let n = 0;
    a.update = async (d) => { n++; if (n === 1) { const x = await realUpdate(d); armed = true; return x; } return realUpdate(d); };
    const r = await W.apply(a, prop, { confirmed: true });
    assert.equal(r.ok, false, failAt); assert.equal(r.rolledBack, true, `${failAt}: ${r.message}`);
    assert.deepEqual(Object.keys(itemFps(a)).sort(), Object.keys(origin).sort(), `${failAt}: ids`);
    for (const [id, fp] of Object.entries(origin)) assert.equal(fingerprint(a.items.get(id)._source), fp, `${failAt}: ${a.items.get(id).name}`);
    assert.equal(JSON.stringify(a._source.system), srcBefore, `${failAt}: actor fields`);
  }
});

await test("GM only, read-only documents, busy lock (ours and plus-ultra's)", async () => {
  const a = hero();
  const prop = { ops: [{ opId: "x", kind: "updateActor", set: { "system.resources": 5 } }] };
  const r = await mkWriter({ isGM: () => false }).apply(a, prop);
  assert.equal(r.ok, false); assert.equal(r.errors[0].code, "user.notGM"); assert.equal(a.calls.length, 0);
  const u = await mkWriter({ isGM: () => false }).undo(a);
  assert.equal(u.errors[0].code, "user.notGM");
  a.isOwner = false;
  assert.equal((await W.apply(a, prop)).errors[0].code, "doc.readOnly");
  a.isOwner = true;
  a._source.flags["invincible-plus-ultra"] = { chargenLock: { runId: "pu", userId: "u2", at: clock } };
  const b1 = await W.apply(a, prop);
  assert.equal(b1.busy, true);
  a._source.flags["invincible-plus-ultra"].chargenLock.at = clock - 100_000;
  assert.equal((await W.apply(a, prop)).ok, true, "stale lock ignored");
  // two applies at once in one client: the second is busy
  const slow = mkWriter({ sleep: () => new Promise((res) => setTimeout(res, 20)), lockSettle: 5 });
  const b = hero();
  const [x, y] = await Promise.all([slow.apply(b, prop), slow.apply(b, prop)]);
  assert.equal([x, y].filter((z) => z.busy).length, 1);
});

await test("whitelist: guarded actor fields, flags, custom only for gear/source, safe text, one rollAttack automation", async () => {
  const a = hero();
  const p = await W.plan(a, { ops: [
    { opId: "k", kind: "updateActor", set: { "system.karma": 3, "flags.x": 1, img: "evil.png", "system.derived.health.max": 99 } },
    { opId: "c", kind: "addItem", custom: { type: "power", name: "Homebrew" } },
    { opId: "g", kind: "addItem", custom: { type: "gear", name: "Hook", extraConfiguration: "alert(1)" } },
    { opId: "u", kind: "updateItem", itemId: byName(a, "Spark Bolt").id, set: { "system.automations": {} } },
    { opId: "n", kind: "updateItem", itemId: byName(a, "Echo Sense").id, set: { name: "Renamed" } }
  ] });
  const codes = p.errors.map((e) => e.code);
  for (const c of ["actor.field", "op.add.custom", "op.add.custom.field", "set.field", "set.name.type"]) assert.ok(codes.includes(c), `${c} in ${codes}`);
  assert.equal(p.errors.filter((e) => e.code === "actor.field").length, 3);
  // karma / current Health / Resolve: allowed (the GM's click is the gate) but flagged in the preview (O25)
  const vit = await W.plan(a, { ops: [{ op: "updateActor", opId: "k", set: { karma: 3, health: 5 } }] });
  assert.equal(vit.ok, true); assert.equal(vit.warnings.filter((w) => w.code === "field.sensitive").length, 2);
  assert.deepEqual(vit.fields.map((f) => f.path).sort(), ["system.derived.health.value", "system.karma"]);
  assert.equal((await W.plan(a, { ops: [{ opId: "k", kind: "updateActor", set: { "system.karma": 3 } }] }, { allowVitals: true })).warnings.length, 0);
  const prop = { ops: [{ opId: "g", kind: "addItem", custom: { type: "gear", name: "Hook‮ gun", description: "Fires @UUID[Actor.x]{boom} and [[/r 1d6]] <script>x</script>", cost: 2, restricted: true, attack: { bonus: 1, damage: 2, minRange: 0, maxRange: 3, attribute: ["agility", "evil"] } } }] };
  const r = await W.apply(a, prop);
  assert.equal(r.ok, true, r.message);
  const g = a.items.get(r.idMap.g);
  assert.equal(g.name, "Hook gun");
  assert.ok(!g.system.description.includes("<script>")); assert.ok(g.system.description.includes("&lt;script&gt;"));
  assert.ok(!/@UUID\[/.test(g.system.description) && !g.system.description.includes("[[/r"));
  const autos = Object.values(g.system.automations);
  assert.equal(autos.length, 1); assert.equal(autos[0].type, "rollAttack");
  assert.deepEqual(Object.keys(autos[0]).sort(), ["_id", "actualDamage", "attribute", "baseDamage", "bypassArmor", "maxRange", "minRange", "name", "open", "origin", "rollBonus", "showAsSelection", "type"]);
  assert.deepEqual(autos[0].attribute, ["agility"]);
  assert.equal(g.img, undefined); assert.deepEqual(g._source.flags, {}); assert.deepEqual(g._source.effects, []);
  // gear edit in place: cost, attack on the existing automation, renamed, description appended; id kept
  const baton = byName(a, "Stun Baton");
  const r2 = await W.apply(a, { ops: [{ opId: "e", kind: "updateItem", itemId: baton.id, set: { name: "Shock Baton", descriptionAppend: "Upgraded.", gear: { cost: 3, attack: { damage: 4 } } } }] });
  assert.equal(r2.ok, true, r2.message);
  const b = a.items.get(baton.id);
  assert.equal(b.name, "Shock Baton"); assert.equal(b.system.cost, 3); assert.ok(b.system.description.endsWith("<p>Upgraded.</p>"));
  assert.equal(Object.values(b.system.automations)[0].baseDamage, 4); assert.equal(Object.values(b.system.automations)[0].rollBonus, 1);
  // undo removes an automation the run added (gear without one)
  const line = byName(a, "Grapple Line");
  const r3 = await W.apply(a, { ops: [{ opId: "e", kind: "updateItem", itemId: line.id, set: { gear: { attack: { damage: 1 } } } }] });
  assert.equal(Object.keys(a.items.get(line.id).system.automations).length, 1);
  await W.undo(a, r3.runId);
  assert.equal(Object.keys(a.items.get(line.id).system.automations).length, 0);
});

await test("Health/Resolve: re-clamped only when the new max is lower; undo restores", async () => {
  const a = hero();
  a._source.system.derived.health.value = 9;
  const r = await W.apply(a, { ops: [{ opId: "f", kind: "updateActor", set: { "system.attributes.fighting.value": 2 } }] });
  assert.equal(r.ok, true);
  assert.equal(a.system.derived.health.max, 7); assert.equal(a._source.system.derived.health.value, 7);
  assert.equal(a._source.system.derived.resolve.value, 8, "resolve untouched");
  await W.undo(a, r.runId);
  assert.equal(a._source.system.derived.health.value, 9); assert.equal(a._source.system.attributes.fighting.value, 6);
});

await test("validation hook: apply re-runs the pack validator and refuses on its errors", async () => {
  const a = hero();
  let seen = null;
  const w = mkWriter({ validate: async (doc, proposal, opts) => { seen = opts; return { ok: false, errors: [{ code: "attr.unspent", message: "3 points unspent" }] }; } });
  const r = await w.apply(a, { ops: [{ opId: "x", kind: "updateActor", set: { "system.resources": 5 } }] }, { profile: "in-play" });
  assert.equal(r.ok, false); assert.equal(r.errors[0].code, "attr.unspent"); assert.equal(seen.profile, "in-play");
  assert.equal(a._source.system.resources, 3);
});

await test("partial selection: dependants of an unticked op are dropped with it", async () => {
  const ops = [{ opId: "s", kind: "addItem", ref: "x" }, { opId: "p", kind: "addItem", ref: "y", sourceOpId: "s" }, { opId: "b", kind: "addItem", ref: "z", powerOpId: "p" }, { opId: "t", kind: "addItem", ref: "w" }];
  const r = selectOps(ops, ["p", "b", "t"]);
  assert.deepEqual(r.ops.map((o) => o.opId), ["t"]);
  assert.deepEqual(r.dropped.map((d) => [d.opId, d.because]), [["s", "unticked"], ["p", "s"], ["b", "p"]]);
  const a = hero();
  const p = await W.plan(a, { ops: [{ opId: "s", kind: "addItem", ref: refOf("powerSource", "Tinkerer Genius") }, { opId: "p", kind: "addItem", ref: refOf("power", "Echo Sense"), sourceOpId: "s" }, { opId: "t", kind: "addItem", ref: refOf("talent", "Tough Skin") }] }, { only: ["p", "t"] });
  assert.equal(p.ok, true); assert.deepEqual(p.creates.map((c) => c.opId), ["t"]); assert.equal(p.dropped.length, 2);
});

await test("replace -> ops: same build = nothing written; changed build keeps every matching item id", async () => {
  const a = hero();
  const st = chargenStateFromActor(a, {});
  // the state's names resolve to refs (as the model would send them)
  const withRefs = clone(st);
  for (const s of withRefs.sources) s.ref = refOf("powerSource", s.name);
  for (const pw of withRefs.powers) { pw.ref = refOf("power", pw.name); for (const b of pw.boosts) b.ref = refOf("boost", b.name, pw.name); for (const l of pw.limits) l.ref = refOf("limit", l.name, pw.name); }
  const conv = toOps(a, withRefs, cat);
  assert.deepEqual(conv.errors, []);
  assert.deepEqual(conv.ops.filter((o) => o.kind !== "updateActor"), [], JSON.stringify(conv.ops));
  // change: drop Echo Sense, add Quick Step at major, Spark Bolt to basic, new drawback
  const ids = new Map([...a.items.values()].map((i) => [i.name, i.id]));
  withRefs.powers = withRefs.powers.filter((pw) => pw.name !== "Echo Sense");
  withRefs.powers.find((pw) => pw.name === "Spark Bolt").level = 0;
  withRefs.powers.push({ key: "p9", name: "Quick Step", ref: refOf("power", "Quick Step"), level: 1, sourceKey: withRefs.sources[0].key, boosts: [], limits: [] });
  withRefs.drawbacks.push({ name: "Haunted", ref: refOf("drawback", "Haunted"), note: "ghost" });
  withRefs.attrs.fighting = 5;
  const p = await W.plan(a, { mode: "replace", proposal: withRefs });
  assert.equal(p.ok, true, JSON.stringify(p.errors)); assert.equal(p.derived, true);
  assert.deepEqual(p.deletes.map((d) => d.name), ["Echo Sense"]);
  assert.deepEqual(p.creates.map((c) => c.name).sort(), ["Haunted (ghost)", "Quick Step"]);
  assert.deepEqual(p.updates.map((u) => u.name), ["Spark Bolt"]);
  const r = await W.apply(a, { mode: "replace", proposal: withRefs }, { confirmed: true, expect: p.expect });
  assert.equal(r.ok, true, r.message);
  for (const [n, id] of ids) if (n !== "Echo Sense") assert.equal(a.items.get(id)?.name, n, `${n} kept its id`);
  assert.equal(a.items.get(ids.get("Spark Bolt")).system.level, "basic");
  // gear / injuries never touched by a replace
  for (const n of ["Grapple Line", "Stun Baton", "Pocket Camera"]) assert.ok(a.items.has(ids.get(n)));
});

await test("replace -> ops for an NPC (structure only), special abilities appended, gear kept", async () => {
  const a = new FakeActor(bigNpc(202, { customGear: 2, descLen: 100 }));
  const before = new Map([...a.items.values()].map((i) => [i.id, i.name]));
  const prop = {
    name: "The Clockmaster", attributes: { fighting: 5, agility: 4, strength: 6, reason: 9, intuition: 7, presence: 6 },
    sources: [{ key: "blood", ref: refOf("powerSource", "Ancient Bloodline") }],
    powers: [{ key: "bolt", ref: refOf("power", "Spark Bolt"), level: "major", source: "blood" }, { key: "hide", ref: refOf("power", "Iron Hide"), level: "major", source: "blood" }],
    boosts: [{ ref: refOf("boost", "Wider Arc", "Spark Bolt"), power: "bolt" }], limits: [],
    talents: [{ name: "Quick Wits" }], drawbacks: [], texts: { personality: "Patient, Vain" }, specialAbilities: "Rewinds a second once per scene."
  };
  const p = await W.plan(a, { mode: "replace", proposal: prop });
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  const kept = [...before].filter(([id]) => p.keeps.some((k) => k.id === id) || p.updates.some((u) => u.itemId === id)).map(([, n]) => n);
  for (const n of ["Ancient Bloodline", "Spark Bolt", "Quick Wits", "Cracked Mainspring", "Contraption A"]) assert.ok(kept.includes(n), `${n} kept`);
  assert.ok(p.fields.some((f) => f.path === "system.biography" && f.to.includes("Rewinds a second")));
  assert.ok(p.deletes.some((d) => d.name === "Gearwright"));
});

await test("item drawer (gear): in-place edit with whitelist, undo; newItem creates a world item", async () => {
  const src = { _id: "gearAAAAAAAAAAAA", name: "Grapple Line", type: "gear", system: { description: "<p>old</p>", cost: 1, restricted: false, singleUse: false, automations: {} }, flags: {}, effects: [] };
  const it = new FakeItem(clone(src), null);
  it.isOwner = true;
  const p = await W.plan(it, { proposal: { name: "Grapple Line Mk II", description: "New line.", cost: 2, attack: { damage: 1, maxRange: 2 } } });
  assert.equal(p.ok, true, JSON.stringify(p.errors)); assert.equal(p.mode, "item");
  assert.ok(p.fields.some((f) => f.path === "system.cost" && f.to === 2));
  const r = await W.apply(it, { proposal: { name: "Grapple Line Mk II", description: "New line.", cost: 2, attack: { damage: 1, maxRange: 2 } } }, { expect: p.expect });
  assert.equal(r.ok, true, r.message);
  assert.equal(it.name, "Grapple Line Mk II"); assert.equal(Object.keys(it.system.automations).length, 1);
  assert.equal(W.undoStatus(it).available, true);
  const u = await W.undo(it, r.runId);
  assert.equal(u.ok, true, u.message);
  assert.equal(it.name, "Grapple Line"); assert.equal(it.system.cost, 1); assert.equal(it.system.description, "<p>old</p>");
  assert.equal(Object.keys(it.system.automations).length, 0);
  const bad = await W.plan(it, { proposal: { name: "x", effects: [{}] } });
  assert.equal(bad.ok, false);
  // newItem
  const made = [];
  const w = mkWriter({ createWorldItem: async (data) => { const d = new FakeItem({ ...clone(data), _id: "worldIIIIIIIIIII" }, null); made.push(d); return d; }, fromUuid: async (uuid) => made.find((m) => m.uuid === uuid) ?? null });
  const r2 = await w.apply(it, { target: "newItem", proposal: { name: "Spare Hook", cost: 1, description: "Spare." } });
  assert.equal(r2.ok, true, r2.message); assert.equal(made[0].name, "Spare Hook"); assert.equal(made[0].type, "gear");
  const u2 = await w.undo(it, r2.runId);
  assert.equal(u2.ok, true); assert.equal(made[0].deleted, true);
  assert.equal(made[0]._source.flags["moinens-ai-gen"].builtByRun, r2.runId);
});

await test("security: a forged 'world' undo entry (player-written journal) never deletes another document", async () => {
  const victim = new FakeItem({ _id: "victimVVVVVVVVVV", name: "GM Relic", type: "gear", system: {}, flags: {} }, null);
  const stamped = new FakeItem({ _id: "otherRunOOOOOOOO", name: "Other", type: "gear", system: {}, flags: { "moinens-ai-gen": { builtByRun: "someOtherRun" } } }, null);
  const docs = [victim, stamped];
  const w = mkWriter({ fromUuid: async (uuid) => docs.find((d) => d.uuid === uuid) ?? null });
  const it = new FakeItem({ _id: "gearFFFFFFFFFFFF", name: "Owned", type: "gear", system: { description: "", cost: 0, restricted: false, singleUse: false, automations: {} }, effects: [],
    flags: { "moinens-ai-gen": { undo: { v: 1, runs: [{ runId: "forged", at: clock, ops: [
      { opId: "w1", kind: "world", itemId: victim.id, uuid: victim.uuid, name: "x", before: null, after: null },
      { opId: "w2", kind: "world", itemId: stamped.id, uuid: stamped.uuid, name: "y", before: null, after: null }] }] } } } }, null);
  it.isOwner = true;
  const u = await w.undo(it, "forged", { confirmDrift: true });
  assert.equal(victim.deleted, undefined); assert.equal(stamped.deleted, undefined);
  assert.equal(u.ok, true, u.message);
});

await test("security: a forged 'actor' undo entry (ownership or another non-writer path) is never written by the GM", async () => {
  const a = hero();
  a._source.ownership = { default: 0, gm1: 3 };
  const real = await W.apply(a, { ops: [{ opId: "x", kind: "updateActor", set: { "system.resources": 5 } }] });
  assert.equal(real.ok, true, real.message);
  const runs = clone(a._source.flags["moinens-ai-gen"].undo.runs);
  // newest run, `after` equal to what is stored now (no drift prompt)
  runs.push({ runId: "forged", at: clock + 1, by: "gm1", ops: [
    { opId: "f1", kind: "actor", itemId: null, type: "actor", name: a.name, paths: ["ownership"], before: { ownership: { default: 3 } }, after: { ownership: clone(a._source.ownership) } }] });
  runs.push({ runId: "forged2", at: clock + 2, by: "gm1", ops: [
    { opId: "f2", kind: "actor", itemId: null, type: "actor", name: a.name, paths: ["system.resources", "flags.core.sheetClass"], before: { "system.resources": 0, "flags.core.sheetClass": "evil" }, after: { "system.resources": 5, "flags.core.sheetClass": null } }] });
  a._source.flags["moinens-ai-gen"].undo.runs = runs;
  const st = W.undoStatus(a);
  assert.equal(st.runId, real.runId, "the forged runs are not offered");
  for (const id of ["forged", "forged2"]) {
    const u = await W.undo(a, id, { confirmDrift: true });
    assert.equal(u.ok, false); assert.equal(u.errors[0].code, "undo.none");
  }
  assert.deepEqual(a._source.ownership, { default: 0, gm1: 3 });
  assert.equal(a._source.flags.core?.sheetClass, undefined);
  assert.equal(a._source.system.resources, 5);
  // the GM's own run still undoes
  const u = await W.undo(a);
  assert.equal(u.ok, true, u.message);
  assert.notEqual(a._source.system.resources, 5);
});

await test("journal: newest 10 runs, 24 h TTL, size cap keeps the newest", () => {
  const runs = Array.from({ length: 13 }, (_, i) => ({ runId: `r${i}`, at: 1_000 + i, ops: [{ opId: "x", kind: "add", itemId: "a" }] }));
  const { journal } = pruneJournal({ runs }, 2_000);
  assert.equal(journal.runs.length, UNDO_RUNS); assert.equal(journal.runs.at(-1).runId, "r12");
  const { journal: j2 } = pruneJournal({ runs }, 1_012 + UNDO_TTL + 1);
  assert.equal(j2.runs.length, 0);
  const big = [{ runId: "old", at: 5, ops: [{ opId: "x", kind: "remove", before: { d: "x".repeat(300_000) } }] }, { runId: "new", at: 6, ops: [{ opId: "y", kind: "remove", before: { d: "y".repeat(300_000) } }] }];
  const { journal: j3, dropped } = pruneJournal({ runs: big }, 10);
  assert.deepEqual(j3.runs.map((r) => r.runId), ["new"]); assert.deepEqual(dropped, ["old"]);
});

await test("expired run: undo refuses, status not available", async () => {
  let t = clock;
  const w = mkWriter({ now: () => t });
  const a = hero();
  const r = await w.apply(a, { ops: [{ opId: "x", kind: "updateActor", set: { "system.resources": 5 } }] });
  assert.equal(r.ok, true);
  t += UNDO_TTL + 10;
  assert.equal(w.undoStatus(a).available, false);
  const u = await w.undo(a, r.runId);
  assert.equal(u.ok, false); assert.equal(u.errors[0].code, "undo.expired");
});

await test("levelFlips follows plus-ultra's level rule", () => {
  const sys = { automations: { a: { _id: "a", name: "Basic Bolt", type: "rollAttack", showAsSelection: true }, b: { _id: "b", name: "Major Bolt", type: "rollAttack", showAsSelection: false }, c: { _id: "c", name: "Basic", type: "usePower", showAsSelection: true }, d: { _id: "d", name: "Major", type: "usePower", showAsSelection: false } } };
  const f = levelFlips(sys, "major", true);
  assert.deepEqual(f.map((x) => x.id).sort(), ["b", "c", "d"]);
  assert.equal(sys.automations.a.showAsSelection, true); assert.equal(sys.automations.c.showAsSelection, false);
});

/* ---------------------------------------------------------------- plus-ultra bridge */
await test("bridge without plus-ultra: everything degrades, nothing throws", async () => {
  const game = { modules: new Map(), user: { isGM: true } };
  const b = createBridge({ game: () => game, getCatalog: async () => cat, refToUuid: () => null, hooks: () => null });
  assert.equal(b.status().usable, false);
  assert.equal((await b.selfTest()).ok, false);
  const r = await b.fullRebuild.apply({ type: "superhero" }, {});
  assert.equal(r.ok, false); assert.equal(r.unavailable, true);
  assert.deepEqual(await b.lists("archetype"), []);
  assert.equal(b.canOpenWizard({ type: "superhero" }), false);
  assert.equal(await b.openWizard({ type: "superhero" }), null);
  assert.equal(typeof b.installWizardButton(() => {}), "function");
  assert.equal(b.fullRebuild.undoStatus({}).available, false);
});

await test("bridge with a fake plus-ultra: self-test, refs -> packUuid, full rebuild delegates, lists, wizard", async () => {
  const calls = [];
  const chargen = {
    apply: {
      async plan(actor, state) { calls.push(["plan", actor.type, state]); return actor.type !== "superhero" ? { ok: false, errors: [{ code: "WrongType" }] } : { ok: true, deletes: [] }; },
      async apply(actor, state, o) { calls.push(["apply", state, o]); return { ok: true, runId: "pu1" }; },
      async undo(actor, o) { calls.push(["undo", o]); return { ok: true }; },
      undoStatus() { return { available: true }; }
    },
    catalog: {}, provider: () => ({ list: async (k) => (k === "archetypes" ? [{ name: "Speedster" }, { name: "" }] : [{ name: "Courier", data: { resources: 3 } }]) }),
    open: async (actor, o) => { calls.push(["open", o]); return { id: "w" }; }, canUse: () => true
  };
  const game = { modules: new Map([["invincible-plus-ultra", { active: true, version: "0.20.2", api: { chargen } }]]), user: { isGM: true } };
  const { refToUuid } = await import("../scripts/systems/invincible/catalog.mjs");
  const b = createBridge({ game: () => game, getCatalog: async () => cat, refToUuid, hooks: () => null });
  assert.equal((await b.selfTest()).ok, true);
  assert.equal(b.status().usable, true);
  const state = { rank: "global", sources: [{ key: "s1", ref: refOf("powerSource", "Strange Meteor") }], powers: [{ key: "p1", ref: refOf("power", "Iron Hide"), level: 1, sourceKey: "s1", boosts: [], limits: [] }], heroTalent: { ref: refOf("talent", "Quick Wits") }, drawbacks: [] };
  const r = await b.fullRebuild.apply({ type: "superhero" }, { proposal: state }, { confirmed: true });
  assert.equal(r.ok, true);
  const sent = calls.find((c) => c[0] === "apply")[1];
  assert.match(sent.sources[0].packUuid, /^Compendium\.invincible-core\.power-sources\.Item\./);
  assert.equal(sent.sources[0].name, "Strange Meteor");
  const majorId = cat.findByName("power", "Iron Hide").levelDocs.major;
  assert.equal(sent.powers[0].packUuid, `Compendium.invincible-core.powers.Item.${majorId}`);
  assert.equal(sent.heroTalent.name, "Quick Wits"); assert.ok(!("ref" in sent.heroTalent));
  assert.ok(sent.locks && typeof sent.locks === "object" && sent.seed, "UI fields filled from createState");
  assert.deepEqual(await b.lists("archetype"), [{ name: "Speedster" }]);
  assert.deepEqual(await b.lists("occupations"), [{ name: "Courier", data: { resources: 3 } }]);
  assert.equal(b.canOpenWizard({ type: "superhero" }), true); assert.equal(b.canOpenWizard({ type: "npc" }), false);
  await b.openWizard({ type: "superhero" }, state);
  assert.ok(calls.find((c) => c[0] === "open")[1].state.powers[0].packUuid);
  // a plus-ultra whose plan no longer answers as expected switches the extras off
  chargen.apply.plan = async () => ({ ok: true });
  assert.equal((await b.selfTest()).ok, false); assert.equal(b.status().usable, false);
  assert.equal((await b.fullRebuild.apply({ type: "superhero" }, { proposal: state })).unavailable, true);
});

/* ---------------------------------------------------------------- the validator's format (T5, proposal.mjs / validate.mjs) */
const T5 = await import("../scripts/systems/invincible/validate.mjs").catch(() => null);
const T5P = await import("../scripts/systems/invincible/proposal.mjs").catch(() => null);
await test("validator format: `op` key, structured updateActor set, boost re-point, deselect", async () => {
  const a = hero();
  const bolt = byName(a, "Spark Bolt"), silent = byName(a, "Silent Flight");
  const prop = { target: "this", mode: "ops", rationale: "x", ops: [
    { op: "updateActor", opId: "a", set: { attributes: { fighting: 7 }, texts: { drive: "Protect the pier" }, resources: 4 } },
    { op: "updateItem", opId: "b", itemId: silent.id, set: { powerItemId: bolt.id } },
    { op: "addItem", opId: "c", ref: refOf("talent", "Tough Skin") }
  ] };
  const p = await W.plan(a, prop, { deselect: ["c"] });
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.deepEqual(p.fields.map((f) => f.path).sort(), ["system.attributes.fighting.value", "system.drive", "system.resources"]);
  assert.deepEqual(p.dropped.map((d) => d.opId), ["c"]);
  const r = await W.apply(a, prop, { deselect: ["c"] });
  assert.equal(r.ok, true, r.message);
  assert.equal(a.items.get(silent.id).system.power, bolt.id);
  assert.equal(a._source.system.drive, "Protect the pier");
  assert.equal(Object.keys(r.idMap).length, 0);
});
await test("validator replaceToOps output plans and applies in place (ids kept)", async () => {
  if (!T5P?.replaceToOps) { console.log("     (skipped: proposal.mjs not present)"); return; }
  const a = hero();
  const ids = new Map([...a.items.values()].map((i) => [i.name, i.id]));
  const src = byName(a, "Strange Meteor");
  const P = {
    name: "Amber Kestrel", attributes: { fighting: 6, agility: 7, strength: 5, reason: 5, intuition: 5, presence: 5 },
    sources: [{ key: "s", ref: refOf("powerSource", "Strange Meteor") }],
    powers: [{ ref: refOf("power", "Glide Wings"), level: "basic", source: "s", boosts: [{ ref: refOf("boost", "Silent Flight", "Glide Wings") }] },
      { ref: refOf("power", "Spark Bolt"), level: "basic", source: "s", limits: [{ ref: refOf("limit", "Needs Charging", "Spark Bolt"), grants: "boost" }] },
      { ref: refOf("power", "Quick Step"), level: "basic", source: "s" }],
    talents: [{ ref: refOf("talent", "Quick Wits") }, { ref: refOf("talent", "Streetwise") }], drawbacks: [{ ref: refOf("drawback", "Lean Times") }]
  };
  const conv = T5P.replaceToOps(a, P, { catalog: cat });
  assert.deepEqual(conv.errors, []);
  const w = mkWriter({ toOps: (doc, prop, c) => T5P.replaceToOps(doc, prop, { catalog: c }) });
  const p = await w.plan(a, { mode: "replace", proposal: P });
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.deepEqual(p.deletes.map((d) => d.name), ["Echo Sense"]);
  assert.deepEqual(p.creates.map((c) => c.name), ["Quick Step"]);
  const r = await w.apply(a, { mode: "replace", proposal: P }, { confirmed: true, expect: p.expect });
  assert.equal(r.ok, true, r.message);
  for (const [n, id] of ids) if (n !== "Echo Sense") assert.ok(a.items.has(id), `${n} kept`);
  assert.equal(a.items.get(r.idMap[p.creates[0].opId]).system.powerSource, src.id);
});
await test("validator pipeline (T5 validateProposal) calls this writer's plan as its L3 dry run", async () => {
  if (!T5?.validateProposal) { console.log("     (skipped: validate.mjs not present)"); return; }
  const { makeLookup } = await import("./fixtures/invincible-sheets.mjs");
  const a = hero();
  const calls = [];
  const plan = async (doc, prop, o) => { calls.push(o); return W.plan(doc, prop, o); };
  const input = { target: "this", mode: "ops", rationale: "test", ops: [{ op: "addItem", opId: "c", ref: refOf("boost", "Wider Arc", "Spark Bolt"), powerItemId: byName(a, "Spark Bolt").id }] };
  const res = await T5.validateProposal(a, input, { catalog: cat, lookup: makeLookup(), plan, profile: "in-play" });
  assert.equal(calls.length, 1, `writer plan called (layer ${res.layer}, errors ${JSON.stringify(res.errors)})`);
  assert.ok(res.plan?.creates?.length === 1 || res.layer !== "L4", JSON.stringify(res.errors));
  // a writer-only error comes back through the validator
  const bad = { ...input, ops: [{ op: "removeItem", opId: "r", itemId: byName(a, "Glide Wings").id }] };
  const res2 = await T5.validateProposal(a, bad, { catalog: cat, lookup: makeLookup(), plan, profile: "in-play" });
  assert.equal(res2.ok, false);
});

/* ---------------------------------------------------------------- pack contract */
await test("pack.mjs: writer group complete, selfTest hook, contract valid", async () => {
  const { validatePack } = await import("../scripts/build/registry.mjs");
  const pack = (await import("../scripts/systems/invincible/pack.mjs")).default;
  const v = validatePack(pack);
  assert.equal(v.ok, true, v.errors.join("; "));
  assert.equal(v.capabilities.writer, true);
  assert.equal(typeof pack.selfTest, "function");
  pack.init({ game: { modules: new Map(), system: { id: "invincible" }, user: { isGM: true } } });
  assert.deepEqual(await pack.selfTest(), { ok: true, skipped: true, plusUltra: pack.plusUltra.status() });
  assert.equal(typeof pack.plusUltra.fullRebuild.apply, "function");
});

await test("live regressions (lane 20): nested _stats ignored by the fingerprint; actor journal survives Foundry's key expansion", async () => {
  const a = { name: "X", type: "drawback", system: { description: "d" }, effects: [{ _id: "e1", name: "fx", _stats: { createdTime: 1 } }], _stats: { createdTime: 1 } };
  const b = { ...JSON.parse(JSON.stringify(a)), effects: [{ _id: "e1", name: "fx", _stats: { createdTime: 2 } }], _stats: { createdTime: 2 }, sort: 5 };
  assert.equal(fingerprint(a), fingerprint(b), "re-created item (keepId) is not drift");
  assert.notEqual(fingerprint(a), fingerprint({ ...b, name: "Y" }));
  // apply an updateActor, then a whole-run undo: the attribute must come back (the stored entry is nested by the fake's expand)
  const act = hero();
  const before = act.system.attributes.fighting.value;
  const r = await W.apply(act, { ops: [{ opId: "x", kind: "updateActor", set: { attributes: { fighting: before === 6 ? 5 : 6 } } }] }, { confirmed: true });
  assert.equal(r.ok, true, r.message);
  const stored = act._source.flags["moinens-ai-gen"].undo.runs[0].ops[0];
  assert.ok(stored.after.system, "stored nested (as Foundry does)");
  assert.equal(W.undoStatus(act).clean, true, "no false drift");
  const u = await W.undo(act, r.runId);
  assert.equal(u.ok, true, u.message);
  assert.equal(act.system.attributes.fighting.value, before);
});

/* ---------------------------------------------------------------- fixes 2 (analysis-1 P1-D, P1-F, P1-G) */
await test("P1-D: the writer writes notes without brackets, cut at a word boundary; nested names keep their base", async () => {
  const a = hero();
  const long = "Kingpin (Wilson Fisk) and an invented long tail of extra words here";
  const r = await W.apply(a, { ops: [{ opId: "d", kind: "addItem", ref: refOf("drawback", "Haunted"), note: long }] });
  assert.equal(r.ok, true, r.message);
  const made = a.items.get(r.idMap.d);
  assert.equal(made.name, "Haunted (Kingpin, Wilson Fisk and an invented long tail of extra)");
  // an item already named with nested brackets: a note update replaces the whole note (balanced match), base name kept
  made._source.name = "Haunted (Boss (Big))";
  const u = await W.apply(a, { ops: [{ opId: "u", kind: "updateItem", itemId: made.id, set: { note: "Rival (Small)" } }] });
  assert.equal(u.ok, true, u.message);
  assert.equal(a.items.get(made.id).name, "Haunted (Rival, Small)");
  // the validator's projection and the writer agree on the name
  const T5v = await import("../scripts/systems/invincible/validate.mjs");
  const { makeLookup } = await import("./fixtures/invincible-sheets.mjs");
  const v = await T5v.validateProposal(hero(), { target: "this", mode: "ops", rationale: "x", ops: [{ op: "addItem", opId: "d", ref: refOf("drawback", "Haunted"), note: long }] }, { catalog: cat, lookup: makeLookup(), itemCheck: () => null, profile: "in-play" });
  assert.equal(v.opInfo.d.name, made.name.replace("Rival, Small", "Kingpin, Wilson Fisk and an invented long tail of extra"));
});
await test("P1-F/P1-G: writer group passes rank + profile to the replace conversion (reputation default); apply without rank warns", async () => {
  const { writerGroup } = await import("../scripts/systems/invincible/writer-group.mjs");
  const T5v = await import("../scripts/systems/invincible/validate.mjs");
  const { makeLookup, actor: mkActor } = await import("./fixtures/invincible-sheets.mjs");
  let n = 0;
  const g = writerGroup(() => ({ validate: (doc, p, o) => T5v.validateProposal(doc, p, { catalog: cat, lookup: makeLookup(), itemCheck: () => null, ...o }) }), {
    getCatalog: async () => cat, fetchData, isGM: () => true, userId: () => "gm1", userName: () => "Gamemaster", liveForm: () => null,
    randomID: () => `rig${String(++n).padStart(13, "0")}`, now: () => clock, sleep: async () => {}, lockSettle: 0, log: { warn() {}, error() {} }
  });
  const blank = () => new FakeActor(mkActor({ id: "blankWriter00001", name: "Blank", attrs: { fighting: 2, agility: 2, strength: 2, reason: 2, intuition: 2, presence: 2 }, items: [] }));
  const P = {
    name: "Street Hero", attributes: { fighting: 6, agility: 6, strength: 3, reason: 4, intuition: 5, presence: 3 }, resources: 3,
    texts: { civilianName: "Invented Name", occupation: "Courier", personality: "Calm, Stern", drive: "Invented drive", flaw: "Invented flaw", team: "Invented team", relationships: "NPC: Tomas Rel (mentor)" },
    sources: [{ key: "s", ref: refOf("powerSource", "Strange Meteor") }],
    powers: [{ ref: refOf("power", "Echo Sense"), source: "s" }, { ref: refOf("power", "Quick Step"), source: "s" }, { ref: refOf("power", "Glide Wings"), source: "s" }],
    talents: [{ ref: refOf("talent", "Quick Wits") }, { ref: refOf("talent", "Streetwise") }], drawbacks: [{ ref: refOf("drawback", "Lean Times"), note: "Boss (Big)" }]
  };
  const prop = { target: "this", mode: "replace", rationale: "x", proposal: P };
  const a = blank();
  const r = await g.apply(a, prop, { rank: "street", profile: "creation" });
  assert.equal(r.ok, true, `${r.message} ${JSON.stringify(r.errors)}`);
  assert.equal(a._source.system.reputation, 1, "street rank's reputation written although the proposal left it out");
  assert.ok([...a.items.values()].some((i) => i.name === "Lean Times (Boss, Big)"));
  assert.ok(!r.warnings.some((w) => w.code === "rank.defaulted"));
  // no rank: validated as Global (the 27 points do not fit 32+) -> refused, and never silently
  const b = blank();
  const r2 = await g.apply(b, prop, {});
  assert.equal(r2.ok, false);
  assert.ok(r2.warnings.some((w) => w.code === "rank.defaulted"), "concise result (W2-7) carries the validation's warnings");
  const r2v = await g.apply(blank(), prop, { verbose: true });
  assert.ok(r2v.validation.warnings.some((w) => w.code === "rank.defaulted"));
  // no rank but a proposal that fits Global: written; W5-B-2: rank.defaulted is then a quiet info of the validation, not a
  // warning of the result (it stays a warning only on a refusal, above, or when the proposal names another rank)
  const PG = { ...P, attributes: { fighting: 7, agility: 7, strength: 4, reason: 4, intuition: 6, presence: 5 }, powers: [...P.powers, { ref: refOf("power", "Mind Static"), source: "s" }] };
  const c = blank();
  const r3 = await g.apply(c, { ...prop, proposal: PG }, {});
  assert.equal(r3.ok, true, `${r3.message} ${JSON.stringify(r3.errors)}`);
  assert.ok(!r3.warnings.some((w) => w.code === "rank.defaulted"));
  assert.equal(c._source.system.reputation, 2);
});

await test("W2-7: pack apply returns a concise result (run id, per-op outcome, budget, warnings); { verbose: true } = full plan", async () => {
  const { writerGroup, conciseApplyResult } = await import("../scripts/systems/invincible/writer-group.mjs");
  const T5v = await import("../scripts/systems/invincible/validate.mjs");
  const { makeLookup } = await import("./fixtures/invincible-sheets.mjs");
  let n = 0;
  const mk = (validate) => writerGroup(() => ({ validate }), {
    getCatalog: async () => cat, fetchData, isGM: () => true, userId: () => "gm1", userName: () => "Gamemaster", liveForm: () => null,
    randomID: () => `ric${String(++n).padStart(13, "0")}`, now: () => clock, sleep: async () => {}, lockSettle: 0, log: { warn() {}, error() {} }
  });
  const g = mk((doc, p, o) => T5v.validateProposal(doc, p, { catalog: cat, lookup: makeLookup(), itemCheck: () => null, ...o }));
  const a = hero();
  const street = byName(a, "Silent Flight");
  const prop = { target: "this", mode: "ops", rationale: "x", ops: [
    { op: "addItem", opId: "d1", ref: refOf("drawback", "Haunted"), note: "by the pier" },
    { op: "removeItem", opId: "r1", itemId: street.id }
  ] };
  // removal without confirmed: refused, the result names what confirmed:true would allow
  const nc = await g.apply(a, prop, { rank: "global", profile: "in-play" });
  assert.equal(nc.ok, false); assert.equal(nc.needsConfirm, true, JSON.stringify(nc));
  assert.deepEqual(nc.confirm, [{ opId: "r1", action: "remove", name: "Silent Flight" }]);
  assert.ok(nc.ops.every((o) => o.outcome === "not written"));
  assert.ok(a.items.has(street.id), "nothing written");
  const r = await g.apply(a, prop, { rank: "global", profile: "in-play", confirmed: true });
  assert.equal(r.ok, true, `${r.message} ${JSON.stringify(r.errors)}`);
  assert.match(r.runId, /^ric/);
  assert.ok(!("plan" in r) && !("projected" in r) && !("validation" in r), "no plan / projection");
  const d1 = r.ops.find((o) => o.opId === "d1"), r1 = r.ops.find((o) => o.opId === "r1");
  assert.equal(d1.action, "add"); assert.equal(d1.outcome, "written"); assert.equal(d1.itemId, r.idMap.d1); assert.ok(a.items.has(d1.itemId));
  assert.equal(r1.action, "remove"); assert.equal(r1.itemId, street.id); assert.equal(r1.outcome, "written");
  assert.ok(r.budget?.before && r.budget?.after, JSON.stringify(r.budget));
  assert.ok(Number.isFinite(r.budget.before.points) && Number.isFinite(r.budget.after.points));
  assert.ok(!("perOp" in r.budget));
  assert.ok(Array.isArray(r.warnings) && r.warnings.every((w) => typeof w.message === "string"));
  assert.deepEqual(r.deleted, [street.id]);
  // verbose: the writer's full result (plan with projected)
  const b = hero();
  const rv = await g.apply(b, { ...prop, ops: [prop.ops[0]] }, { rank: "global", profile: "in-play", verbose: true });
  assert.equal(rv.ok, true); assert.ok(rv.plan?.projected?.items?.length > 0);
  const short = JSON.stringify(conciseApplyResult(rv)).length, full = JSON.stringify(rv).length;
  assert.ok(short * 5 < full, `concise ${short} vs full ${full}`);
  // failures keep their flags; a non-object passes through
  assert.equal(conciseApplyResult(null), null);
  const f = conciseApplyResult({ ok: false, runId: null, plan: null, errors: [{ code: "sheet.unsaved", message: "m", extra: 1 }], warnings: [], created: [], updated: [], deleted: [], idMap: {}, message: "m", unsaved: [{ path: "name" }] });
  assert.deepEqual(f.errors, [{ code: "sheet.unsaved", message: "m" }]); assert.deepEqual(f.unsaved, [{ path: "name" }]); assert.deepEqual(f.ops, []); assert.equal(f.budget, null);
  // without a validator: no budget, still concise
  const g0 = mk(null);
  const c = hero();
  const r0 = await g0.apply(c, { ops: [{ opId: "t", kind: "addItem", ref: refOf("talent", "Tough Skin") }] });
  assert.equal(r0.ok, true); assert.equal(r0.budget, null); assert.equal(r0.ops[0].outcome, "written");
});

await test("W2-7: pack.ranks() = the vendored rank table with book names (same names as the rules digest); api.build.ranks()", async () => {
  const { ranks, RANK_NAMES } = await import("../scripts/systems/invincible/pack.mjs");
  const rules = await import("../scripts/systems/invincible/vendor/chargen/rules.mjs");
  const { rulesDigest } = await import("../scripts/systems/invincible/rules-digest.mjs");
  const rs = ranks();
  assert.deepEqual(rs.map((r) => r.key), rules.RANK_ORDER);
  for (const r of rs) {
    const v = rules.RANKS[r.key];
    assert.deepEqual([r.points, r.cap, r.powers, r.reputation, r.upgrades], [v.points, v.cap, v.powers, v.reputation, v.upgrades]);
    assert.equal(r.maxLevel, rules.levelCap(r.key));
    assert.equal(r.isDefault, r.key === rules.DEFAULT_RANK);
    assert.equal(r.name, RANK_NAMES[r.key]);
  }
  const digest = String(await rulesDigest());
  for (const r of rs) assert.ok(digest.includes(`${r.key}|${r.name}|${r.points}|${r.cap}|${r.powers}|${r.reputation}|`), `digest row for ${r.key}`);
  rs[0].points = 999;
  assert.notEqual(ranks()[0].points, 999, "fresh objects each call");
  // builder-api wiring: api.build.ranks() asks the active pack
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../scripts/build/builder-api.mjs", import.meta.url), "utf8");
  assert.match(src, /ranks: \(\) => \{ try \{ const p = api\.build\?\.registry\?\.getPack\?\.\(\); return typeof p\?\.ranks === "function" \? p\.ranks\(\) : \[\]; \}/);
});

/* ================================================================ wave 3, group A (W3-1, W3-2, W3-3) */
const { actor: mkBlankFx } = await import("./fixtures/invincible-sheets.mjs");
const { serializeSheet } = await import("../scripts/systems/invincible/snapshot.mjs");
const { talentRolesOf } = await import("../scripts/systems/invincible/reader.mjs");
let blankSeq = 0;
const blankActor = ({ health = 2, resolve = 2 } = {}) => {
  const a = new FakeActor(mkBlankFx({ id: `blankW3a${String(++blankSeq).padStart(8, "0")}`, name: "Blank", attrs: { fighting: 6, agility: 5, strength: 3, reason: 4, intuition: 5, presence: 3 }, items: [] }));
  a._source.system.derived.health.value = health; a._source.system.derived.resolve.value = resolve;
  return a;
};
const BUILD_OPS = () => [
  { opId: "s1", kind: "addItem", ref: refOf("powerSource", "Strange Meteor") },
  { opId: "p1", kind: "addItem", ref: refOf("power", "Spark Bolt"), sourceOpId: "s1" },
  { opId: "p2", kind: "addItem", ref: refOf("power", "Glide Wings"), sourceOpId: "s1" },
  { opId: "b1", kind: "addItem", ref: refOf("boost", "Silent Flight", "Glide Wings"), powerOpId: "p2" },
  { opId: "l1", kind: "addItem", ref: refOf("limit", "Needs Charging", "Spark Bolt"), powerOpId: "p1" },
  { opId: "t1", kind: "addItem", ref: refOf("talent", "Steady Hands") },
  { opId: "t2", kind: "addItem", ref: refOf("talent", "Quick Wits") },
  { opId: "t3", kind: "addItem", ref: refOf("talent", "Tough Skin") },
  { opId: "d1", kind: "addItem", ref: refOf("drawback", "Lean Times"), note: "rent" },
  { opId: "d2", kind: "addItem", ref: refOf("drawback", "Haunted") },
  { opId: "x1", kind: "updateActor", set: { name: "Volt Moth", "system.occupation": "Courier" } }
];
const EXPECT_NAME = { s1: "Strange Meteor", p1: "Spark Bolt", p2: "Glide Wings", b1: "Silent Flight", l1: "Needs Charging", t1: "Steady Hands", t2: "Quick Wits", t3: "Tough Skin", d1: "Lean Times (rent)", d2: "Haunted" };

await test("W3-1 (F0): server returns created items shuffled -> idMap, journal, links, talent order and roles still right", async () => {
  // the old index mapping fails on this fake: prove the fake really shuffles
  const probe = blankActor(); probe.serverOrder = true;
  const ret = await probe.createEmbeddedDocuments("Item", [{ name: "A", type: "talent", _id: "aaaaaaaaaaaaaaaa" }, { name: "B", type: "talent", _id: "bbbbbbbbbbbbbbbb" }], { keepId: true });
  assert.deepEqual(ret.map((d) => d.name), ["B", "A"], "returned array shuffled");
  assert.deepEqual([...probe.items.values()].map((d) => d.name), ["A", "B"], "keepId keeps the insertion order");
  const p0 = blankActor(); p0.serverOrder = true;
  await p0.createEmbeddedDocuments("Item", [{ name: "A", type: "talent" }, { name: "B", type: "talent" }]);
  assert.deepEqual([...p0.items.values()].map((d) => d.name), ["B", "A"], "without keepId: completion order");

  const a = blankActor(); a.serverOrder = true;
  const r = await W.apply(a, { mode: "ops", ops: BUILD_OPS() });
  assert.equal(r.ok, true, r.message);
  for (const [opId, name] of Object.entries(EXPECT_NAME)) assert.equal(a.items.get(r.idMap[opId])?.name, name, `idMap.${opId}`);
  assert.ok(a.calls.filter((c) => c[0] === "create").every((c) => c[2] === true), "every create with keepId");
  assert.deepEqual(r.created, ["s1", "p1", "p2", "b1", "l1", "t1", "t2", "t3", "d1", "d2"].map((o) => r.idMap[o]), "created in op order");
  // links
  const it = (o) => a.items.get(r.idMap[o]);
  assert.equal(it("p1").system.powerSource, r.idMap.s1); assert.equal(it("p2").system.powerSource, r.idMap.s1);
  assert.equal(it("b1").system.power, r.idMap.p2, "boost on its own power"); assert.equal(it("l1").system.power, r.idMap.p1, "limit on its own power");
  // talent collection order = op order, so roles hero / occupation / extra
  const { roles, items } = talentRolesOf(a);
  assert.deepEqual(items.map((t) => t.name), ["Steady Hands", "Quick Wits", "Tough Skin"]);
  assert.deepEqual(["t1", "t2", "t3"].map((o) => roles.get(r.idMap[o])), ["hero", "occupation", "extra"]);
  // the sheet block: src= and pow= point to the right items, role= on the talent lines
  const text = serializeSheet(readActor(a)).text ?? String(serializeSheet(readActor(a)));
  const line = (o) => text.split("\n").find((l) => l.includes(` ${r.idMap[o]} `)) ?? "";
  assert.match(line("b1"), new RegExp(`pow=${r.idMap.p2}\\b`)); assert.match(line("l1"), new RegExp(`pow=${r.idMap.p1}\\b`));
  assert.match(line("p2"), new RegExp(`src=${r.idMap.s1}\\b`));
  assert.match(line("t1"), /role=hero/); assert.match(line("t2"), /role=occupation/); assert.match(line("t3"), /role=extra/);
  // undo journal: one add entry per op with ITS item
  const j = getPath(a._source, JOURNAL_PATH).runs[0];
  for (const e of j.ops.filter((x) => x.kind === "add")) { assert.equal(e.itemId, r.idMap[e.opId], `journal ${e.opId}`); assert.equal(e.name, EXPECT_NAME[e.opId]); }
  // per-item undo of p2 takes its boost (dependsOn) and nothing else
  const u = await W.undo(a, r.runId, { opIds: ["p2"] });
  assert.equal(u.ok, true, u.message);
  assert.ok(!a.items.has(r.idMap.p2) && !a.items.has(r.idMap.b1)); assert.ok(a.items.has(r.idMap.p1) && a.items.has(r.idMap.l1));
});

await test("W3-1: same through the writer group's replace path (talents in proposal order, concise ops itemIds = actor items)", async () => {
  const { writerGroup } = await import("../scripts/systems/invincible/writer-group.mjs");
  let n = 0;
  const g = writerGroup(() => ({ validate: null }), {
    getCatalog: async () => cat, fetchData, toOps, isGM: () => true, userId: () => "gm1", userName: () => "Gamemaster", liveForm: () => null,
    randomID: () => `rw3${String(++n).padStart(13, "0")}`, now: () => clock, sleep: async () => {}, lockSettle: 0, log: { warn() {}, error() {} }
  });
  const a = blankActor(); a.serverOrder = true;
  const r = await g.apply(a, { mode: "ops", ops: BUILD_OPS() });
  assert.equal(r.ok, true, r.message);
  for (const o of r.ops.filter((x) => x.action === "add")) { assert.equal(a.items.get(o.itemId)?.name, EXPECT_NAME[o.opId], o.opId); assert.equal(o.itemId, r.idMap[o.opId]); }
  assert.equal(r.ops.find((o) => o.opId === "x1").name, "Volt Moth", "W3-2: the actor op carries the new name");
});

await test("W3-1: server ignoring keepId -> refused and rolled back, nothing left behind", async () => {
  const a = blankActor(); a.ignoreKeepId = true;
  const r = await W.apply(a, { mode: "ops", ops: BUILD_OPS().slice(0, 3) });
  assert.equal(r.ok, false); assert.equal(r.rolledBack, true, r.message); assert.equal(r.errors[0].code, "write.failed");
  assert.equal(a.items.size, 0, "the foreign-id item is removed by the rollback");
});

await test("W3-3 (D-1): a build sets current Health / Resolve to max (journal, message); undo restores; in-play and edits do not", async () => {
  const a = blankActor();
  const p = await W.plan(a, { mode: "ops", ops: BUILD_OPS() });
  assert.equal(p.build, true); assert.ok(p.info.some((i) => i.code === "vitals.build"));
  const r = await W.apply(a, { mode: "ops", ops: BUILD_OPS() });
  assert.equal(r.ok, true, r.message);
  const hMax = a.system.derived.health.max, rMax = a.system.derived.resolve.max;
  assert.ok(hMax > 2 && rMax > 2);
  assert.equal(a._source.system.derived.health.value, hMax); assert.equal(a._source.system.derived.resolve.value, rMax);
  assert.deepEqual(r.vitals, { health: { from: 2, to: hMax }, resolve: { from: 2, to: rMax } });
  assert.match(r.message, new RegExp(`New build: current Health 2 -> ${hMax}, Resolve 2 -> ${rMax} \\(max\\)`));
  const j = getPath(a._source, JOURNAL_PATH).runs[0];
  assert.ok(j.ops.some((e) => e.opId === "_vitals" && e.kind === "actor"));
  const u = await W.undo(a, r.runId);
  assert.equal(u.ok, true, u.message);
  assert.equal(a._source.system.derived.health.value, 2); assert.equal(a._source.system.derived.resolve.value, 2); assert.equal(a.items.size, 0);
  // in-play profile: no build
  const b = blankActor();
  const rb = await W.apply(b, { mode: "ops", ops: BUILD_OPS() }, { profile: "in-play" });
  assert.equal(rb.ok, true); assert.equal(b._source.system.derived.health.value, 2); assert.equal(rb.vitals, undefined);
  // an edit of an existing hero (creation items survive): no build, O25
  const h = hero(); h._source.system.derived.health.value = 1;
  const rh = await W.apply(h, { ops: [{ opId: "t", kind: "addItem", ref: refOf("talent", "Steady Hands") }] });
  assert.equal(rh.ok, true); assert.equal(h._source.system.derived.health.value, 1); assert.equal(rh.vitals, undefined);
  // emptied: every creation item removed and new ones added in the same run = a build
  const e = hero(); e._source.system.derived.health.value = 1;
  const ops = [...e.items.values()].filter((i) => !["gear", "vehicleWeapon"].includes(i.type)).map((i, k) => ({ opId: `r${k}`, kind: "removeItem", itemId: i.id, cascade: true }));
  const re = await W.apply(e, { ops: [...ops, ...BUILD_OPS().slice(0, 3)] }, { confirmed: true });
  assert.equal(re.ok, true, re.message); assert.equal(e._source.system.derived.health.value, e.system.derived.health.max);
  // an explicit current Health written by the GM's request wins over the build rule
  const c = blankActor();
  const rc = await W.apply(c, { ops: [...BUILD_OPS().slice(0, 3), { opId: "v", kind: "updateActor", set: { health: 3 } }] }, { allowVitals: true });
  assert.equal(rc.ok, true, rc.message); assert.equal(c._source.system.derived.health.value, 3); assert.equal(c._source.system.derived.resolve.value, c.system.derived.resolve.max);
});

await test("W3-2: the actor op names the new name; validator warnings reach a successful (concise) result once each", async () => {
  const p = await W.plan(hero(), { ops: [{ opId: "x", kind: "updateActor", set: { name: "New Name", "system.resources": 4 } }] });
  assert.equal(p.ops[0].name, "New Name");
  const p2 = await W.plan(hero(), { ops: [{ opId: "x", kind: "updateActor", set: { "system.resources": 4 } }] });
  assert.equal(p2.ops[0].name, "Amber Kestrel");
  const { writerGroup } = await import("../scripts/systems/invincible/writer-group.mjs");
  const vw = [{ code: "rank.defaulted", message: "No rank." }, { code: "npc.name.blank", message: "no NPC relationship", opId: "x", gm: "gm only" }, { code: "rank.defaulted", message: "No rank." }];
  let n = 0;
  const g = writerGroup(() => ({ validate: async () => ({ ok: true, errors: [], warnings: vw }) }), {
    getCatalog: async () => cat, fetchData, toOps, isGM: () => true, userId: () => "gm1", userName: () => "Gamemaster", liveForm: () => null,
    randomID: () => `rw2${String(++n).padStart(13, "0")}`, now: () => clock, sleep: async () => {}, lockSettle: 0, log: { warn() {}, error() {} }
  });
  const a = hero();
  const r = await g.apply(a, { ops: [{ opId: "x", kind: "updateActor", set: { name: "New Name" } }] });
  assert.equal(r.ok, true, r.message);
  assert.equal(r.warnings.filter((w) => w.code === "rank.defaulted").length, 1);
  assert.deepEqual(r.warnings.find((w) => w.code === "npc.name.blank"), { code: "npc.name.blank", message: "no NPC relationship", opId: "x" }, "gm field stays out of the concise result");
  assert.equal(r.ops[0].name, "New Name");
});

/* ---------------------------------------------------------------- wave 4, group A1 */
await test("W4-A-4 (D-13): the writer fills bonus.[attribute] from the note (EN/PL); no match stays open; values kept; undo removes", async () => {
  // Steady Hands carries an invented open-choice effect in this test (v14 system.changes) and Haunted an older-shape one
  const PH = { "Steady Hands": [{ name: "Pick", system: { changes: [{ key: "bonus.[attribute]", type: "add", value: "2" }, { key: "system.initiativeSize", type: "add", value: "1" }] } }],
    Haunted: [{ name: "Old", changes: [{ key: "bonus.[Attribute]", mode: 2, value: "-1" }, { key: "bonus.[skill]", mode: 2, value: "1" }] }] };
  const fd = async (uuid) => { const d = await fetchData(uuid); if (d && PH[d.name]) d.effects = clone(PH[d.name]); return d; };
  const w = mkWriter({ fetchData: fd });
  const keys = (it) => it.effects.flatMap((e) => (e.system?.changes ?? e.changes ?? []).map((c) => `${c.key}=${c.value}`));
  const a = hero();
  const add = (opId, name, note) => ({ opId, kind: "addItem", ref: refOf(name === "Haunted" ? "drawback" : "talent", name), ...(note ? { note } : {}) });
  const p = await w.plan(a, { ops: [add("t", "Steady Hands", "+2 do Rozumu")] });
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.deepEqual(p.info.find((i) => i.code === "effect.filled").filled, [{ from: "bonus.[attribute]", to: "bonus.reason" }]);
  assert.deepEqual(keys(p.projected.items.find((i) => i.id === "+t")._source), ["bonus.reason=2", "system.initiativeSize=1"], "projection = what is written");
  const r = await w.apply(a, { ops: [add("t", "Steady Hands", "+2 do Rozumu")] });
  assert.equal(r.ok, true, r.message);
  const made = a.items.get(r.idMap.t);
  assert.equal(made.name, "Steady Hands (+2 do Rozumu)");
  assert.deepEqual(keys(made._source), ["bonus.reason=2", "system.initiativeSize=1"], "only the placeholder key changes, value as in the entry");
  // the catalogue document itself is untouched (the next add starts from the placeholder again)
  const r2 = await w.apply(a, { ops: [add("t2", "Haunted", "Presence")] });
  assert.equal(r2.ok, true, r2.message);
  assert.deepEqual(keys(a.items.get(r2.idMap.t2)._source), ["bonus.presence=-1", "bonus.[skill]=1"], "older `changes` shape, any case of [attribute]; other placeholders stay");
  // no single attribute in the note, or no note: the key stays as it is
  const b = hero();
  const r3 = await w.apply(b, { ops: [add("x", "Steady Hands", "Szybkość"), add("y", "Haunted")] });
  assert.equal(r3.ok, true, r3.message);
  assert.deepEqual(keys(b.items.get(r3.idMap.x)._source), ["bonus.[attribute]=2", "system.initiativeSize=1"]);
  assert.deepEqual(keys(b.items.get(r3.idMap.y)._source), ["bonus.[Attribute]=-1", "bonus.[skill]=1"]);
  assert.equal(r3.plan.info.some((i) => i.code === "effect.filled"), false);
  // undo: the filled item goes with its run
  const u = await w.undo(a, r.runId);
  assert.equal(u.ok, true, u.message);
  assert.equal(a.items.has(r.idMap.t), false);
});

await test("W4-A-3: replace with a gear list (catalogue ref + custom) writes gear in the same run; no gear list = gear untouched; undo", async () => {
  const T5P = await import("../scripts/systems/invincible/proposal.mjs");
  const conv = (doc, prop, c) => T5P.replaceToOps(doc, prop, { catalog: c });
  const w = mkWriter({ toOps: conv });
  const a = hero();
  const keep = byName(a, "Stun Baton"), line = byName(a, "Grapple Line"), cam = byName(a, "Pocket Camera");
  const base = {
    name: "Amber Kestrel", attributes: { fighting: 6, agility: 7, strength: 5, reason: 5, intuition: 5, presence: 5 },
    sources: [{ key: "s", ref: refOf("powerSource", "Strange Meteor") }],
    powers: [{ ref: refOf("power", "Glide Wings"), level: "basic", source: "s", boosts: [{ ref: refOf("boost", "Silent Flight", "Glide Wings") }] },
      { ref: refOf("power", "Spark Bolt"), level: "major", source: "s", limits: [{ ref: refOf("limit", "Needs Charging", "Spark Bolt") }] },
      { ref: refOf("power", "Echo Sense"), level: "basic", source: "s" }],
    talents: [{ ref: refOf("talent", "Quick Wits") }, { ref: refOf("talent", "Streetwise") }], drawbacks: [{ ref: refOf("drawback", "Lean Times") }]
  };
  // without gear: same build -> nothing to do, gear untouched (as before)
  assert.deepEqual(conv(a, base, cat).ops, []);
  const P = { ...base, gear: [{ ref: refOf("gear", "Stun Baton") }, { custom: { type: "gear", name: "Smoke Pellets", description: "Invented grey pellets.", cost: 1, singleUse: true } }, { custom: { type: "gear", name: "Pocket Camera", cost: 3 } }] };
  const c = conv(a, P, cat);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.ops.map((o) => [o.op, o.opId, o.itemId ?? o.ref ?? o.custom?.name]), [
    ["addItem", "ge1", "Smoke Pellets"], ["updateItem", "ge2", cam.id], ["removeItem", "rm3", line.id]]);
  assert.deepEqual(c.ops[1].set, { gear: { cost: 3 } }, "a kept custom item: changed numbers only");
  assert.deepEqual(c.src.ge1, { path: "proposal.gear[1]", name: "Smoke Pellets" });
  assert.equal(c.srcItems[keep.id].path, "proposal.gear[0]");
  const p = await w.plan(a, { mode: "replace", proposal: P });
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  const r = await w.apply(a, { mode: "replace", proposal: P }, { confirmed: true, expect: p.expect });
  assert.equal(r.ok, true, r.message);
  assert.ok(a.items.has(keep.id), "same name kept with its id"); assert.ok(!a.items.has(line.id), "leftover gear removed");
  assert.equal(a.items.get(cam.id).system.cost, 3);
  const smoke = a.items.get(r.idMap.ge1);
  assert.equal(smoke.name, "Smoke Pellets"); assert.equal(smoke.system.singleUse, true); assert.equal(smoke.system.cost, 1);
  const u = await w.undo(a, r.runId);
  assert.equal(u.ok, true, u.message);
  assert.ok(a.items.has(line.id) && !a.items.has(r.idMap.ge1)); assert.equal(a.items.get(cam.id).system.cost, 1);
  // gear: [] = remove all gear (an explicit empty list)
  assert.deepEqual(conv(hero(), { ...base, gear: [] }, cat).ops.map((o) => o.op), ["removeItem", "removeItem", "removeItem"]);
});

/* ---------------------------------------------------------------- wave 5, group A (W5-A-1 vitals, W5-A-2 undo order, W5-A-3 replace order) */
const { restoreTarget, movePlan } = await import("../scripts/systems/invincible/undo.mjs");
const { talentOrderOf } = await import("../scripts/systems/invincible/writer.mjs");
const ids = (a) => [...a.items.keys()];
const talentNames = (a) => talentRolesOf(a).items.map((t) => t.name);
const rolesByName = (a) => { const { roles, items } = talentRolesOf(a); return Object.fromEntries(items.map((t) => [t.name, roles.get(String(t.id))])); };
const sources = (a) => ids(a).map((id) => fingerprint(a.items.get(id)._source));
const T5Pw5 = await import("../scripts/systems/invincible/proposal.mjs");
const convW5 = (doc, prop, c) => T5Pw5.replaceToOps(doc, prop, { catalog: c });
/** the typical hero restated as a replace proposal (converts to no ops on hero()) */
const heroReplace = (over = {}) => ({
  name: "Amber Kestrel", attributes: { fighting: 6, agility: 7, strength: 5, reason: 5, intuition: 5, presence: 5 },
  sources: [{ key: "s", ref: refOf("powerSource", "Strange Meteor") }],
  powers: [{ ref: refOf("power", "Glide Wings"), level: "basic", source: "s", boosts: [{ ref: refOf("boost", "Silent Flight", "Glide Wings") }] },
    { ref: refOf("power", "Spark Bolt"), level: "major", source: "s", limits: [{ ref: refOf("limit", "Needs Charging", "Spark Bolt") }] },
    { ref: refOf("power", "Echo Sense"), level: "basic", source: "s" }],
  talents: [{ ref: refOf("talent", "Quick Wits") }, { ref: refOf("talent", "Streetwise") }], drawbacks: [{ ref: refOf("drawback", "Lean Times") }],
  ...over
});

await test("W5-A-2 pure: restoreTarget (whole run / per item) and movePlan (minimal tail, deterministic)", () => {
  // whole run: pre-run items back in their order, items from later runs after them, pending ones placed
  assert.deepEqual(restoreTarget(["a", "c", "x", "b"], ["a", "b", "c", "d"], ["d"], true), ["a", "b", "c", "d", "x"]);
  // per item: only the pending one goes back next to its old predecessor; the rest stays as it is
  assert.deepEqual(restoreTarget(["a", "c", "x"], ["a", "b", "c"], ["b"], false), ["a", "b", "c", "x"]);
  assert.deepEqual(restoreTarget(["c", "a"], ["b", "c", "a"], ["b"], false), ["b", "c", "a"], "no predecessor: first");
  assert.deepEqual(restoreTarget(["a"], ["a"], [], false), ["a"]);
  assert.deepEqual(movePlan(["a", "c", "x", "b"], ["a", "b", "c", "x"]), { keep: ["a", "b"], move: ["c", "x"] }, "items between kept ones move");
  assert.deepEqual(movePlan(["a", "b"], ["a", "b"]).move, []);
  assert.deepEqual(movePlan(["b", "a"], ["a", "b", "n"]), { keep: ["a"], move: ["b", "n"] }, "a pending (absent) id always moves");
  // talent order from the validator's conversion: kept item wins over its note-update op; ops by path index
  assert.deepEqual(talentOrderOf({ src: { ta1: { path: "proposal.talents[0]" }, ta2: { path: "proposal.talents[1]" }, act1: { path: "proposal" } }, srcItems: { K: { path: "proposal.talents[1]" } } }), [{ opId: "ta1" }, { itemId: "K" }]);
  assert.equal(talentOrderOf({ src: {}, srcItems: {} }), null);
  assert.deepEqual(talentOrderOf({ talentOrder: [{ opId: "tal-1" }] }), [{ opId: "tal-1" }]);
});

await test("W5-A-2: undo restores the item order after remove + re-add of the hero talent (dry6 run mcOZl9j2q53tpEtI); roles back", async () => {
  for (const serverOrder of [false, true]) {
    const a = hero(); a.serverOrder = serverOrder;
    const before = ids(a), fps = sources(a), roles0 = rolesByName(a);
    const quick = byName(a, "Quick Wits");
    const r = await W.apply(a, { ops: [{ opId: "r", kind: "removeItem", itemId: quick.id }, { opId: "t", kind: "addItem", ref: refOf("talent", "Quick Wits") }] }, { confirmed: true });
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(rolesByName(a), { Streetwise: "hero", "Quick Wits": "occupation" }, "the shift the run really made (ops mode: no reorder)");
    assert.deepEqual(getPath(a._source, JOURNAL_PATH).runs[0].order, before, "pre-run order journaled");
    const u = await W.undo(a, r.runId);
    assert.equal(u.ok, true, u.message);
    assert.deepEqual(ids(a), before, `same ids in the same order (serverOrder ${serverOrder})`);
    assert.deepEqual(sources(a), fps, "same sources"); assert.deepEqual(rolesByName(a), roles0);
    assert.ok(a.calls.filter((c) => c[0] === "create").every((c) => c[2] === true), "keepId everywhere");
  }
});

await test("W5-A-2: undo of a split-power level swap puts the power back in place; an older run then shows no drift", async () => {
  const a = hero();
  const r1 = await W.apply(a, { ops: [{ opId: "p", kind: "addItem", ref: refOf("power", "Iron Hide"), level: "basic", sourceItemId: byName(a, "Strange Meteor").id }, { opId: "t", kind: "addItem", ref: refOf("talent", "Steady Hands") }] });
  assert.equal(r1.ok, true, r1.message);
  const mid = ids(a), fps = sources(a);
  const r2 = await W.apply(a, { ops: [{ opId: "u", kind: "updateItem", itemId: r1.idMap.p, set: { level: "major" } }] }, { confirmed: true });
  assert.equal(r2.ok, true, r2.message);
  assert.equal(ids(a).at(-1), r1.idMap.p, "the swap re-created the power last");
  const u = await W.undo(a, r2.runId);
  assert.equal(u.ok, true, u.message);
  assert.deepEqual(ids(a), mid); assert.deepEqual(sources(a), fps);
  const st = W.undoStatus(a);
  assert.equal(st.runId, r1.runId); assert.equal(st.clean, true, JSON.stringify(st.drift));
  // drift detection still works on the re-created items
  a.items.get(r1.idMap.t)._source.name = "Steady Hands (hand edit)";
  assert.deepEqual(W.undoStatus(a).drift.map((d) => d.why), ["edited"]);
});

await test("W6-R4 dry7-nc: drift made by a LATER journalled run carries laterRun (message says so); a hand edit does not", async () => {
  const a = hero();
  const r1 = await W.apply(a, { ops: [{ opId: "p", kind: "addItem", ref: refOf("power", "Iron Hide"), level: "basic", sourceItemId: byName(a, "Strange Meteor").id }, { opId: "t", kind: "addItem", ref: refOf("talent", "Steady Hands") }] });
  assert.equal(r1.ok, true, r1.message);
  const r2 = await W.apply(a, { ops: [{ opId: "u", kind: "updateItem", itemId: r1.idMap.p, set: { level: "major" } }] }, { confirmed: true });
  assert.equal(r2.ok, true, r2.message);
  a.items.get(r1.idMap.t)._source.name = "Steady Hands (hand edit)";
  const u = await W.undo(a, r1.runId);
  assert.equal(u.ok, false); assert.equal(u.needsConfirm, true);
  const byId = Object.fromEntries(u.drift.map((d) => [d.itemId, d]));
  assert.equal(byId[r1.idMap.p].laterRun, r2.runId, "the swap of the later run");
  assert.equal(byId[r1.idMap.p].why, "edited");
  assert.equal(byId[r1.idMap.t].laterRun, undefined, "a hand edit stays plain 'edited'");
  assert.match(u.message, /Iron Hide: edited by a later builder run/);
  assert.match(u.message, /Steady Hands \(hand edit\): edited(?! by)/);
  // the later run undone first: its entries no longer count
  const u2 = await W.undo(a, r2.runId);
  assert.equal(u2.ok, true, u2.message);
  a.items.get(r1.idMap.t)._source.name = "Steady Hands";
  assert.equal(W.undoStatus(a).clean, true, JSON.stringify(W.undoStatus(a).drift));
  // pure helper
  const j = { runs: [{ runId: "A", ops: [] }, { runId: "B", ops: [{ kind: "update", itemId: "i1" }, { kind: "actor", paths: ["system.x"] }, { kind: "remove", itemId: "i2", undone: true }] }] };
  const lt = laterTouches(j, { runId: "A" });
  assert.deepEqual([[...lt.items], [...lt.paths]], [[["i1", "B"]], [["system.x", "B"]]]);
  assert.equal(laterTouches(j, { runId: "B" }).items.size, 0, "nothing after the newest run");
});

await test("W5-A-2: per-item undo puts the restored item back at its old place and leaves the rest of the run alone", async () => {
  const a = hero();
  const before = ids(a);
  const street = byName(a, "Streetwise"), lean = byName(a, "Lean Times");
  const r = await W.apply(a, { ops: [{ opId: "r1", kind: "removeItem", itemId: street.id }, { opId: "r2", kind: "removeItem", itemId: lean.id }, { opId: "t", kind: "addItem", ref: refOf("talent", "Tough Skin") }] }, { confirmed: true });
  assert.equal(r.ok, true, r.message);
  const u = await W.undo(a, r.runId, { opIds: ["r1"] });
  assert.equal(u.ok, true, u.message);
  assert.deepEqual(ids(a), [...before.filter((id) => id !== lean.id), r.idMap.t], "Streetwise between Quick Wits and the gear, Lean Times still gone, the add stays last");
  assert.deepEqual(rolesByName(a), { "Quick Wits": "hero", Streetwise: "occupation", "Tough Skin": "extra" });
  const u2 = await W.undo(a, r.runId);   // the rest of the run = whole-run order
  assert.equal(u2.ok, true, u2.message);
  assert.deepEqual(ids(a), before);
});

await test("W5-A-2: a failed apply rolls back to the pre-run order (removal + add written, failure in the actor phase)", async () => {
  const a = hero();
  const before = ids(a), fps = sources(a);
  const upd = a.update.bind(a);
  let armed = true;   // one failure: the rollback writes the attribute back through the same call
  a.update = async (data) => { if (armed && Object.keys(data).some((k) => k.startsWith("system.attributes"))) { armed = false; throw new Error("injected actor failure"); } return upd(data); };
  const r = await W.apply(a, { ops: [{ opId: "r", kind: "removeItem", itemId: byName(a, "Quick Wits").id }, { opId: "t", kind: "addItem", ref: refOf("talent", "Quick Wits") }, { opId: "x", kind: "updateActor", set: { "system.attributes.fighting.value": 5 } }] }, { confirmed: true });
  assert.equal(r.ok, false); assert.equal(r.rolledBack, true, r.message);
  assert.deepEqual(ids(a), before); assert.deepEqual(sources(a), fps);
});

await test("W5-A-2: a run journaled before W5-A (no `order`) still undoes (restored items at the end)", async () => {
  const a = hero();
  const quick = byName(a, "Quick Wits");
  const r = await W.apply(a, { ops: [{ opId: "r", kind: "removeItem", itemId: quick.id }] }, { confirmed: true });
  assert.equal(r.ok, true, r.message);
  delete getPath(a._source, JOURNAL_PATH).runs[0].order;
  const u = await W.undo(a, r.runId);
  assert.equal(u.ok, true, u.message);
  assert.equal(ids(a).at(-1), quick.id);
});

await test("W5-A-3: replace writes the proposal's talent order (kept talents re-created with their ids); confirm names the role change; undo", async () => {
  const w = mkWriter({ toOps: convW5 });
  for (const serverOrder of [false, true]) {
    const a = hero(); a.serverOrder = serverOrder;
    const before = ids(a), fps = sources(a);
    const quick = byName(a, "Quick Wits"), street = byName(a, "Streetwise");
    const P = heroReplace({ talents: [{ ref: refOf("talent", "Streetwise") }, { ref: refOf("talent", "Quick Wits") }] });
    assert.deepEqual(convW5(a, P, cat).ops, [], "no item op: only the order differs");
    const p = await w.plan(a, { mode: "replace", proposal: P });
    assert.equal(p.ok, true, JSON.stringify(p.errors));
    assert.deepEqual(p.reorders, [{ id: quick.id, opId: null, name: "Quick Wits", from: "hero", to: "occupation", roleChange: true }]);
    assert.equal(p.destructive, true); assert.ok(p.info.some((i) => i.code === "talent.order"));
    assert.deepEqual(p.projected.items.filter((i) => i.type === "talent").map((i) => i.name), ["Streetwise", "Quick Wits"], "projection in the written order");
    const r0 = await w.apply(a, { mode: "replace", proposal: P });
    assert.equal(r0.needsConfirm, true); assert.deepEqual(ids(a), before, "nothing written without confirmation");
    const r = await w.apply(a, { mode: "replace", proposal: P }, { confirmed: true, expect: p.expect });
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(talentNames(a), ["Streetwise", "Quick Wits"]); assert.deepEqual(rolesByName(a), { Streetwise: "hero", "Quick Wits": "occupation" });
    assert.ok(a.items.has(quick.id) && a.items.has(street.id), "ids kept");
    assert.equal(fingerprint(a.items.get(quick.id)._source), fps[before.indexOf(quick.id)], "same source");
    assert.deepEqual(r.reordered, [{ itemId: quick.id, name: "Quick Wits", from: "hero", to: "occupation" }]);
    assert.match(r.message, /Talents in the proposal's order \("Quick Wits" hero -> occupation; same ids\)/);
    const j = getPath(a._source, JOURNAL_PATH).runs.at(-1);
    assert.deepEqual(j.ops.find((e) => e.kind === "order"), { opId: "_order", kind: "order", itemId: null, type: "talent", name: "talent order", ids: [quick.id], before: null, after: null }, "no sources in the journal");
    assert.equal(W.undoStatus(a).clean, true);
    // the same proposal again: the order is right, nothing to re-create
    const again = await w.plan(a, { mode: "replace", proposal: P });
    assert.deepEqual(again.reorders, []); assert.equal(again.destructive, false);
    const u = await w.undo(a, r.runId);
    assert.equal(u.ok, true, u.message);
    assert.deepEqual(ids(a), before); assert.deepEqual(sources(a), fps);
  }
});

await test("W5-A-3: dry6 case through the writer group: new hero talent + kept one -> proposal order, talent.role.shift dropped, concise confirm", async () => {
  const { writerGroup } = await import("../scripts/systems/invincible/writer-group.mjs");
  let n = 0;
  const shift = { code: "talent.role.shift", message: "\"Streetwise\" would become the hero talent", path: "items.x" };
  const g = writerGroup(() => ({ validate: async () => ({ ok: true, errors: [], warnings: [shift, { code: "other.w", message: "kept" }] }) }), {
    getCatalog: async () => cat, fetchData, isGM: () => true, userId: () => "gm1", userName: () => "Gamemaster", liveForm: () => null,
    randomID: () => `rw5${String(++n).padStart(13, "0")}`, now: () => clock, sleep: async () => {}, lockSettle: 0, log: { warn() {}, error() {} }
  });
  const a = hero(); a.serverOrder = true; a._source.system.derived.health.value = 3;
  const before = ids(a);
  const quick = byName(a, "Quick Wits"), street = byName(a, "Streetwise");
  // like the vampire: [Menacing (new), Compelling (kept)], Mighty removed -> here [Steady Hands (new), Streetwise (kept)], Quick Wits removed
  const P = heroReplace({ talents: [{ ref: refOf("talent", "Steady Hands") }, { ref: refOf("talent", "Streetwise") }] });
  const r0 = await g.apply(a, { mode: "replace", proposal: P }, { rank: "global" });
  assert.equal(r0.needsConfirm, true);
  assert.deepEqual(r0.confirm.map((c) => [c.action, c.name, c.from, c.to]), [["remove", "Quick Wits", undefined, undefined]], "Streetwise is re-created but stays occupation: not named");
  assert.deepEqual(r0.reorders.map((x) => [x.name, x.from, x.to, x.roleChange]), [["Streetwise", "occupation", "occupation", false]]);
  const r = await g.apply(a, { mode: "replace", proposal: P }, { rank: "global", confirmed: true });
  assert.equal(r.ok, true, r.message);
  assert.deepEqual(talentNames(a), ["Steady Hands", "Streetwise"]); assert.deepEqual(rolesByName(a), { "Steady Hands": "hero", Streetwise: "occupation" });
  assert.ok(a.items.has(street.id) && !a.items.has(quick.id));
  assert.equal(r.warnings.some((w) => w.code === "talent.role.shift"), false, "the shift the validator projected does not happen");
  assert.ok(r.warnings.some((w) => w.code === "other.w"));
  assert.equal(a.items.get(r.idMap[r.ops.find((o) => o.action === "add" && o.name === "Steady Hands").opId])?.name, "Steady Hands", "idMap right after the re-creation");
  // W5-A-1: replace in creation = build: the replaced hero does not start wounded
  assert.equal(a._source.system.derived.health.value, a.system.derived.health.max);
  assert.deepEqual(r.vitals.health, { from: 3, to: a.system.derived.health.max });
  const u = await g.undo(a, r.runId);
  assert.equal(u.ok, true, u.message);
  assert.deepEqual(ids(a), before); assert.equal(a._source.system.derived.health.value, 3);
});

await test("W5-A-V1/V2: the validator's replace result agrees with the writer: no talent.role.shift, 'reorder' confirms = plan.reorders with roleChange", async () => {
  if (!T5?.validateProposal) { console.log("     (skipped: validate.mjs not present)"); return; }
  const { makeLookup } = await import("./fixtures/invincible-sheets.mjs");
  const w = mkWriter({ toOps: convW5 });
  const lists = [["Streetwise", "Quick Wits"], ["Quick Wits", "Streetwise"], ["Steady Hands", "Streetwise"], ["Steady Hands", "Quick Wits"], ["Streetwise", "Steady Hands", "Quick Wits"]];
  let named = 0;
  for (const names of lists) {
    const a = hero();
    const P = heroReplace({ talents: names.map((n) => ({ ref: refOf("talent", n) })) });
    const v = await T5.validateProposal(a, { target: "this", mode: "replace", rationale: "x", proposal: P }, { catalog: cat, lookup: makeLookup(), itemCheck: () => null, profile: "in-play", rank: "global" });
    assert.equal(v.warnings.some((x) => x.code === "talent.role.shift"), false, `${names}: no shift warning in a replace`);
    const p = await w.plan(a, { mode: "replace", proposal: P });
    assert.equal(p.ok, true, JSON.stringify(p.errors));
    const want = (p.reorders ?? []).filter((r) => r.roleChange).map((r) => `reorder talent "${r.name}" ${r.from} -> ${r.to}`);
    assert.equal(v.ok, true, `${names}: ${JSON.stringify(v.errors)}`);
    assert.deepEqual((v.applyConfirm ?? []).filter((s) => s.startsWith("reorder")), want, names.join(", "));
    if (want.length) named++;
  }
  assert.ok(named >= 2, `role changes covered: ${named}`);
});

await test("W5-A-3: ops mode never re-orders; the chargen-state replace (replace.mjs) carries talentOrder too", async () => {
  const p = await W.plan(hero(), { ops: [{ opId: "r", kind: "removeItem", itemId: byName(hero(), "Quick Wits")?.id ?? "x" }] });
  assert.deepEqual(p.reorders ?? [], []);
  const a = hero();
  const conv = toOps(a, { heroTalent: { ref: refOf("talent", "Steady Hands") }, occTalent: { ref: refOf("talent", "Quick Wits") } }, cat);
  assert.deepEqual(conv.talentOrder, [{ opId: "tal-1" }, { itemId: byName(a, "Quick Wits").id }]);
});

await test("W5-A-1: replace in the creation profile sets current Health/Resolve to max also with removals; in-play replace and ops edits do not", async () => {
  const w = mkWriter({ toOps: convW5 });
  const mk = () => { const a = hero(); a._source.system.derived.health.value = 2; a._source.system.derived.resolve.value = 1; return a; };
  const P = heroReplace({ attributes: { fighting: 8, agility: 7, strength: 7, reason: 5, intuition: 5, presence: 5 }, talents: [{ ref: refOf("talent", "Quick Wits") }, { ref: refOf("talent", "Tough Skin") }] });
  const a = mk();
  const p = await w.plan(a, { mode: "replace", proposal: P });
  assert.equal(p.build, true); assert.match(p.info.find((i) => i.code === "vitals.build").message, /Replace in the creation profile is a build/);
  assert.ok(p.deletes.length > 0, "the run removes an old item");
  const r = await w.apply(a, { mode: "replace", proposal: P }, { confirmed: true });
  assert.equal(r.ok, true, r.message);
  const hMax = a.system.derived.health.max, rMax = a.system.derived.resolve.max;
  assert.deepEqual(r.vitals, { health: { from: 2, to: hMax }, resolve: { from: 1, to: rMax } });
  assert.match(r.message, new RegExp(`New build: current Health 2 -> ${hMax}, Resolve 1 -> ${rMax} \\(max\\)`));
  const u = await w.undo(a, r.runId);
  assert.equal(u.ok, true, u.message);
  assert.equal(a._source.system.derived.health.value, 2); assert.equal(a._source.system.derived.resolve.value, 1);
  // in-play replace: O25, values stay
  const b = mk();
  const rb = await w.apply(b, { mode: "replace", proposal: P }, { confirmed: true, profile: "in-play" });
  assert.equal(rb.ok, true, rb.message); assert.equal(rb.vitals, undefined); assert.equal(b._source.system.derived.health.value, 2);
  // ops edit with a removal on a hero that keeps creation items: O25, values stay
  const c = mk();
  const rc = await W.apply(c, { ops: [{ opId: "r", kind: "removeItem", itemId: byName(c, "Streetwise").id }, { opId: "t", kind: "addItem", ref: refOf("talent", "Tough Skin") }] }, { confirmed: true });
  assert.equal(rc.ok, true, rc.message); assert.equal(rc.vitals, undefined); assert.equal(c._source.system.derived.health.value, 2);
});

await test("W5-B 6d: an updateItem op carries the new name (note change, gear rename); unchanged name stays", async () => {
  const a = hero();
  const lean = byName(a, "Lean Times"), cam = byName(a, "Pocket Camera"), bolt = byName(a, "Spark Bolt");
  const p = await W.plan(a, { ops: [{ opId: "n", kind: "updateItem", itemId: lean.id, set: { note: "rent" } }, { opId: "g", kind: "updateItem", itemId: cam.id, set: { name: "Tiny Camera" } }, { opId: "l", kind: "updateItem", itemId: bolt.id, set: { level: "basic" } }] });
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.deepEqual(p.ops.map((o) => o.name), ["Lean Times (rent)", "Tiny Camera", "Spark Bolt"]);
  assert.deepEqual(p.updates.map((u) => u.name), ["Lean Times (rent)", "Tiny Camera", "Spark Bolt"]);
});

await test("W5-C (W5-B-6 after W5-A): written ops name the new name also for a level swap with a note and in the concise apply result", async () => {
  const { conciseApplyResult } = await import("../scripts/systems/invincible/writer-group.mjs");
  const a = hero();
  const r1 = await W.apply(a, { ops: [{ opId: "p", kind: "addItem", ref: refOf("power", "Iron Hide"), level: "basic", sourceItemId: byName(a, "Strange Meteor").id }] });
  assert.equal(r1.ok, true, r1.message);
  const lean = byName(a, "Lean Times");
  const r = await W.apply(a, { ops: [{ opId: "u", kind: "updateItem", itemId: r1.idMap.p, set: { level: "major", note: "skin of steel" } }, { opId: "n", kind: "updateItem", itemId: lean.id, set: { note: "rent" } }] }, { confirmed: true });
  assert.equal(r.ok, true, r.message);
  const c = conciseApplyResult(r);
  const byOp = Object.fromEntries(c.ops.map((o) => [o.opId, o]));
  assert.equal(byOp.u.action, "swap"); assert.equal(byOp.u.name, a.items.get(r1.idMap.p).name, "swap op = the name on the sheet after the write");
  assert.match(byOp.u.name, /skin of steel/);
  assert.equal(byOp.n.name, "Lean Times (rent)"); assert.equal(a.items.get(lean.id).name, "Lean Times (rent)");
});

/* ================================================================ W6-C: the biography (texts.biography -> system.biography) */
const OLD_BIO = "<p>Invented old first paragraph.</p><p>Invented old second paragraph.</p>";
const NEW_BIO = "Invented new first paragraph about a <b>harbor</b> night.\nInvented new second paragraph, @UUID[x] stays text.";

await test("W6-C: texts.biography writes two escaped <p> paragraphs, is an overwrite in the plan, and undo restores the old bio", async () => {
  const a = hero();
  a._source.system.biography = OLD_BIO;
  const prop = { mode: "ops", ops: [{ opId: "b1", kind: "updateActor", set: { texts: { biography: NEW_BIO } } }] };
  const p = await W.plan(a, prop);
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  assert.equal(p.ops[0].action, "actor");
  assert.deepEqual(p.fields.map((f) => f.path), ["system.biography"]);
  assert.equal(p.fields[0].from, OLD_BIO);
  assert.ok(p.overwrites.some((o) => o.path === "system.biography"), "a rewritten non-empty bio is an overwrite the GM sees");
  assert.ok(!p.fields.some((f) => "overwrite" in f) && !p.ops[0].changes.some((c) => "overwrite" in c), "the internal flag does not leak");
  const r = await W.apply(a, prop, { expect: p.expect });
  assert.equal(r.ok, true, r.message);
  const bio = a._source.system.biography;
  assert.equal((bio.match(/<p>/g) ?? []).length, 2, bio);
  assert.match(bio, /&lt;b&gt;harbor&lt;\/b&gt;/, "HTML from the model is escaped");
  assert.ok(!/@UUID\[/.test(bio), "enrichers are defused");
  const u = await W.undo(a, r.runId);
  assert.equal(u.ok, true, u.message);
  assert.equal(a._source.system.biography, OLD_BIO, "undo restores the old biography byte for byte");
});

await test("W6-C: an in-place edit that does not name the biography leaves it untouched; the same bio again is no change", async () => {
  const a = hero();
  a._source.system.biography = OLD_BIO;
  const r = await W.apply(a, { mode: "ops", ops: [{ opId: "x1", kind: "updateActor", set: { texts: { drive: "Invented new drive" } } }] });
  assert.equal(r.ok, true, r.message);
  assert.equal(a._source.system.drive, "Invented new drive");
  assert.equal(a._source.system.biography, OLD_BIO);
  const same = await W.plan(a, { mode: "ops", ops: [{ opId: "s1", kind: "updateActor", set: { texts: { biography: "Invented old first paragraph.\nInvented old second paragraph." } } }] });
  assert.equal(same.ops[0].action, "noop");
  assert.equal(same.fields.length, 0);
  // the empty bio is never blanked; the bio and biographyAppend in one op conflict (one field)
  const blank = await W.plan(a, { mode: "ops", ops: [{ opId: "e1", kind: "updateActor", set: { texts: { biography: "" } } }] });
  assert.ok(blank.warnings.some((w) => w.code === "actor.blank"));
  const both = await W.plan(a, { mode: "ops", ops: [{ opId: "c1", kind: "updateActor", set: { texts: { biography: NEW_BIO }, biographyAppend: "x" } }] });
  assert.ok(both.errors.some((e) => e.code === "op.conflict"), JSON.stringify(both.errors));
});

await test("W6-C: a flat replace with texts.biography writes the bio (replace.mjs fallback converter); the same bio is no op", async () => {
  const a = hero();
  const conv = toOps(a, { name: a.name, attributes: {}, texts: { biography: NEW_BIO } }, cat);
  const act = conv.ops.find((o) => o.kind === "updateActor");
  assert.equal(act?.set["system.biography"], NEW_BIO);
  a._source.system.biography = (await W.plan(a, { mode: "ops", ops: [{ opId: "b1", kind: "updateActor", set: { texts: { biography: NEW_BIO } } }] })).fields[0].to;   // as written (escaped, defused)
  const again = toOps(a, { name: a.name, attributes: {}, texts: { biography: NEW_BIO } }, cat);
  assert.ok(!again.ops.some((o) => o.kind === "updateActor" && "system.biography" in o.set), JSON.stringify(again.ops));
});

await test("bughunt r3: a newItem (world gear) proposal from an ACTOR drawer applies, and undo deletes the world item", async () => {
  const a = hero();
  const itemsBefore = a.items.size;
  const made = [];
  const w = mkWriter({ createWorldItem: async (data) => { const d = new FakeItem({ ...clone(data), _id: "worldAAAAAAAAAAA" }, null); made.push(d); return d; }, fromUuid: async (uuid) => made.find((m) => m.uuid === uuid) ?? null });
  const prop = { target: "newItem", proposal: { name: "Hero's Spare Gun", cost: 1, description: "A spare." } };
  const p = await w.plan(a, prop);
  assert.equal(p.ok, true, JSON.stringify(p.errors));
  const r = await w.apply(a, prop, { expect: p.expect });
  assert.equal(r.ok, true, r.message);
  assert.equal(made.length, 1); assert.equal(made[0].name, "Hero's Spare Gun");
  assert.equal(a.items.size, itemsBefore, "the actor's own items are untouched");
  assert.equal(w.undoStatus(a).available, true);
  const u = await w.undo(a, r.runId);
  assert.equal(u.ok, true, u.message); assert.equal(made[0].deleted, true);
});

await test("bughunt r3: a malformed owner-written undo journal never blocks undoStatus or a later apply", async () => {
  const a = hero();
  a._source.flags["moinens-ai-gen"] = { ...(a._source.flags["moinens-ai-gen"] ?? {}), undo: { v: 1, runs: [{ runId: "x", at: Date.now(), ops: [null, 7, [1], { kind: "actor", paths: [5, null], before: {}, after: {} }] }] } };
  assert.doesNotThrow(() => W.undoStatus(a));
  const r = await W.apply(a, { mode: "ops", ops: [{ opId: "j1", kind: "updateActor", set: { texts: { drive: "Invented drive after junk" } } }] });
  assert.equal(r.ok, true, r.message);
  assert.equal(a._source.system.drive, "Invented drive after junk");
});

await test("bughunt r4: a run id copied into another document's journal cannot delete the world item built for someone else", async () => {
  const made = [];
  const w = mkWriter({ createWorldItem: async (data) => { const d = new FakeItem({ ...clone(data), _id: "worldBBBBBBBBBBB" }, null); made.push(d); return d; }, fromUuid: async (uuid) => made.find((m) => m.uuid === uuid) ?? null });
  const g = new FakeItem({ _id: "gearGGGGGGGGGGGG", name: "Source Gear", type: "gear", system: { description: "", cost: 0, restricted: false, singleUse: false, automations: {} }, flags: {}, effects: [] }, null);
  g.isOwner = true;
  const r = await w.apply(g, { target: "newItem", proposal: { name: "Built Hook", cost: 1, description: "Hook." } });
  assert.equal(r.ok, true, r.message);
  const W1 = made[0];
  assert.equal(W1._source.flags["moinens-ai-gen"].builtFor, g.uuid, "stamped with the document whose journal records it");
  // a player copies the real run id, uuid and fingerprint into his own item's journal
  const realRun = g._source.flags["moinens-ai-gen"].undo.runs.at(-1);
  const mine = new FakeItem({ _id: "gearMMMMMMMMMMMM", name: "Mine", type: "gear", system: { description: "", cost: 0, restricted: false, singleUse: false, automations: {} }, effects: [],
    flags: { "moinens-ai-gen": { undo: { v: 1, runs: [clone(realRun)] } } } }, null);
  mine.isOwner = true;
  await w.undo(mine, realRun.runId, { confirmDrift: true });
  assert.equal(W1.deleted, undefined, "not deleted from another document's journal");
  // the real owner can still undo it
  const u = await w.undo(g, realRun.runId);
  assert.equal(u.ok, true, u.message);
  assert.equal(W1.deleted, true);
});

await test("bughunt r5: plus-ultra's lock landing during our settle wait -> busy, nothing written, our lock released; bridge refuses while the writer holds the hero", async () => {
  const a = hero();
  const prop = { ops: [{ opId: "x", kind: "updateActor", set: { "system.resources": 5 } }] };
  const Wr = mkWriter({ lockSettle: 1, sleep: async () => { a._source.flags["invincible-plus-ultra"] = { chargenLock: { runId: "pu", userId: "u2", at: clock } }; } });
  const r = await Wr.apply(a, prop);
  assert.equal(r.busy, true);
  assert.notEqual(a._source.system.resources, 5, "nothing written");
  assert.equal(getPath(a._source, LOCK_PATH) ?? null, null, "our lock released");
  // the bridge: a fresh writer lock blocks plus-ultra's apply / undo; a stale one does not
  const calls = [];
  const chargen = { apply: { plan: async (ac) => (ac.type !== "superhero" ? { ok: false, errors: [{ code: "WrongType" }] } : { ok: true }), apply: async () => { calls.push("apply"); return { ok: true }; }, undo: async () => { calls.push("undo"); return { ok: true }; }, undoStatus: () => ({ available: true }) } };
  const game = { modules: new Map([["invincible-plus-ultra", { active: true, version: "0.20.2", api: { chargen } }]]), user: { isGM: true }, users: new Map([["gm2", { name: "GM Two" }]]) };
  const b = createBridge({ game: () => game, getCatalog: async () => cat, refToUuid: () => null, hooks: () => null });
  assert.equal((await b.selfTest()).ok, true);
  const actor = { type: "superhero", name: "X", _source: { flags: { "moinens-ai-gen": { lock: { runId: "w", userId: "gm2", at: Date.now() } } } } };
  const busy = await b.fullRebuild.apply(actor, { proposal: {} }, { confirmed: true });
  assert.equal(busy.busy, true); assert.match(busy.message, /GM Two/);
  assert.equal((await b.fullRebuild.undo(actor)).busy, true);
  assert.deepEqual(calls, []);
  actor._source.flags["moinens-ai-gen"].lock.at = Date.now() - 100_000;
  assert.equal((await b.fullRebuild.undo(actor)).ok, true, "a stale writer lock is ignored");
});

await test("cleanup AIG-2: the writer's lock is an S7 lease; a live sibling lease blocks, a dead one does not; plus-ultra's lock read in both shapes on its own clock; the bridge reads the lease", async () => {
  const { leaseFactory } = await import("../scripts/sync/lib.mjs");
  const { lockHolder, puClock } = await import("../scripts/systems/invincible/write-lock.mjs");
  const prop = { ops: [{ opId: "x", kind: "updateActor", set: { "system.resources": 5 } }] };
  // the lease shape while the run holds it
  const a = hero();
  let seen = null;
  const Wa = mkWriter({ lockSettle: 1, sleep: async () => { seen = clone(getPath(a._source, LOCK_PATH)); } });
  const r = await Wa.apply(a, prop);
  assert.equal(r.ok, true, r.message);
  assert.equal(typeof seen?.page, "string"); assert.ok("user" in seen, "S7 record (node: no user)"); assert.ok(seen.until > 0 && seen.gen >= 1, JSON.stringify(seen));
  assert.equal(getPath(a._source, LOCK_PATH) ?? null, null, "released");
  // another page holds the hero: busy; that page gone -> free
  const other = leaseFactory();
  const b = hero();
  assert.equal(await other(b, LOCK_PATH, { ttl: 60_000, settleMs: 0 }).claim(), true);
  const r2 = await mkWriter().apply(b, prop);
  assert.equal(r2.busy, true); assert.notEqual(b._source.system.resources, 5);
  assert.ok(lockHolder(b, LOCK_PATH, { ttl: 60_000 }), "the bridge's reader sees the live lease");
  other.kill();
  assert.equal(lockHolder(b, LOCK_PATH, { ttl: 60_000 }), null, "a dead page's lease is free");
  const r3 = await mkWriter().apply(b, prop);
  assert.equal(r3.ok, true, r3.message);
  // plus-ultra in the S7 shape: live blocks, expired does not
  const pu = leaseFactory();
  const c = hero();
  await pu(c, "flags.invincible-plus-ultra.chargenLock", { ttl: 60_000, settleMs: 0 }).claim();
  assert.equal((await mkWriter().apply(c, prop)).busy, true);
  c._source.flags["invincible-plus-ultra"].chargenLock.until = Date.now() - 1;
  assert.equal((await mkWriter().apply(c, prop)).ok, true, "an expired plus-ultra lease does not block");
  pu.kill();
  // plus-ultra's old shape is judged on ITS clock (world uptime), not ours (the bug: Date.now() - uptime never < ttl)
  const old = globalThis.game;
  globalThis.game = { time: { serverTime: 5000 } };
  try {
    assert.equal(puClock(), 5000);
    const d = hero();
    d._source.flags["invincible-plus-ultra"] = { chargenLock: { runId: "pu", userId: "u2", at: 4000 } };
    assert.equal((await mkWriter({ now: () => Date.now() }).apply(d, prop)).busy, true, "a fresh plus-ultra lock blocks");
  } finally { globalThis.game = old; }
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
