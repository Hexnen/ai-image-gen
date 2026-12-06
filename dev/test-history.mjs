// UX phase 1: image history + undo (I-8), batch clobber check (F1 / owner decision A), portrait/token targets (F3),
// preview rules of the pick window (F2 / owner decision B, F30). Pure rules + history.mjs and batch/apply.mjs on a fake
// Foundry (documents with dotted-path updates, FilePicker in memory). No network, no keys.
// Run from the module folder: node dev/test-history.mjs
import assert from "node:assert/strict";
import {
  HISTORY_MAX, pushHistory, restorePlan, findUndo, undoState, changedSince, samePath, normPath, getProp,
  targetChoices, defaultTarget, resolveTargets, configKeyFor, tokenKeyOf, isTokenKey, portraitKeyOf, deriveTokenConfig,
  TOKEN_EDGE, TOKEN_OUT_EDGE, TOKEN_OUT_QUALITY, TOKEN_PROMPT_HINT, FIELD, retryTarget, targetOfList, inFolder
} from "../scripts/history-core.mjs";
import { isPreview, currentCards } from "../scripts/pick-logic.mjs";
import { runOutcome } from "../scripts/gen-rules.mjs";

let passed = 0;
const tests = [];
const test = (name, fn) => tests.push([name, fn]);

// ---------- fake Foundry (only what history.mjs and batch/apply.mjs touch) ----------
const store = new Map();
const toasts = [];
globalThis.ui = { notifications: {
  notify: (m, type, o) => { const n = { id: toasts.length + 1, message: m, type, permanent: !!o?.permanent }; toasts.push(n); return n; },
  info: (m) => toasts.push({ type: "info", message: m }), warn: (m) => toasts.push({ type: "warn", message: m }),
  error: (m) => toasts.push({ type: "error", message: m }), remove() {}
} };
globalThis.Hooks = { callAll() {}, on() {}, off() {} };
class DataField { constructor(o = {}) { Object.assign(this, o); } }
const setProp = (obj, path, v) => {
  const ks = path.split(".");
  let o = obj;
  for (const k of ks.slice(0, -1)) o = o[k] ??= {};
  o[ks.at(-1)] = v;
};
globalThis.foundry = {
  data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField } },
  utils: { randomID: () => Math.random().toString(36).slice(2, 10), getRoute: (p) => `/${p}`, escapeHTML: (s) => String(s), deepClone: structuredClone, fromUuidSync: (u) => docs.get(u) ?? null },
  applications: { apps: { FilePicker: { implementation: null } } }
};
globalThis.game = {
  user: { id: "gm", isGM: true, can: () => true },
  i18n: { has: () => false, format: (k) => k, localize: (k) => k },
  modules: new Map(),
  settings: { get: (ns, k) => (k === "optimizeImages" ? false : store.get(`${ns}.${k}`)), set: async (ns, k, v) => store.set(`${ns}.${k}`, v) }
};
const uploads = [];
foundry.applications.apps.FilePicker.implementation = {
  async createDirectory() { throw new Error("EEXIST"); },
  async browse() { return { files: [] }; },
  async upload(source, dir, file) { uploads.push(`${dir}/${file.name}`); return { path: `${dir}/${file.name}` }; }
};
const docs = new Map();
/** A document whose update() understands dotted keys (like Foundry) and keeps `_source` in step. */
function mkDoc(uuid, data) {
  const d = {
    uuid, name: data.name ?? uuid, _source: structuredClone(data), updates: [],
    getFlag(scope, key) { return getProp(this._source.flags?.[scope], key); },
    async update(p) { this.updates.push(p); for (const [k, v] of Object.entries(p)) setProp(this._source, k, structuredClone(v)); return this; }
  };
  docs.set(uuid, d);
  return d;
}
globalThis.fromUuid = async (u) => docs.get(u) ?? null;

const H = await import("../scripts/history.mjs");
const { applyBatchItem, finishPatch, keepPicked, candidateDir } = await import("../scripts/batch/apply.mjs");

// ---------- history list rules ----------
test("push keeps the replaced image first, newest first", () => {
  let l = [];
  l = pushHistory(l, { path: "a.webp", next: "b.webp", at: 1 });
  l = pushHistory(l, { path: "b.webp", next: "c.webp", at: 2, source: "fast" });
  assert.deepEqual(l.map((e) => e.path), ["b.webp", "a.webp"]);
  assert.equal(l[0].next, "c.webp");
  assert.equal(l[0].source, "fast");
});

test("push trims to the last 5 and never duplicates a path", () => {
  let l = [];
  for (let i = 1; i <= 8; i++) l = pushHistory(l, { path: `v${i}.webp`, next: `v${i + 1}.webp`, at: i });
  assert.equal(l.length, HISTORY_MAX);
  assert.deepEqual(l.map((e) => e.path), ["v8.webp", "v7.webp", "v6.webp", "v5.webp", "v4.webp"]);
  l = pushHistory(l, { path: "v6.webp", next: "x.webp" });
  assert.equal(l.length, HISTORY_MAX);
  assert.deepEqual(l.map((e) => e.path).slice(0, 3), ["v6.webp", "v8.webp", "v7.webp"]);
});

test("push ignores an empty image and a no-op apply (same path)", () => {
  assert.deepEqual(pushHistory([], { path: "", next: "a.webp" }), []);
  assert.deepEqual(pushHistory([], { path: "a.webp", next: "/a.webp" }), []);
});

test("paths compare without origin, query, leading slash, URI escapes", () => {
  assert.ok(samePath("ai-image-gen/x y.webp", "/ai-image-gen/x%20y.webp?123"));
  assert.ok(samePath("http://127.0.0.11:30001/a/b.png", "a/b.png"));
  assert.equal(normPath(null), "");
  assert.ok(!samePath("a.webp", "b.webp"));
});

test("restore: the entry comes back, the current image goes to the front (restorable again)", () => {
  const l = [{ path: "b.webp", next: "c.webp", at: 2 }, { path: "a.webp", next: "b.webp", at: 1 }];
  const plan = restorePlan(l, 1, "c.webp", { at: 3 });
  assert.equal(plan.path, "a.webp");
  assert.deepEqual(plan.list.map((e) => e.path), ["c.webp", "b.webp"]);
  assert.equal(plan.list[0].next, "a.webp");
  assert.equal(restorePlan(l, 9, "c.webp"), null);
});

test("undo finds the entry of this apply and refuses when the image changed since", () => {
  const l = [{ path: "old.webp", next: "new.webp", ref: "B1" }];
  assert.equal(findUndo(l, { next: "new.webp" }), 0);
  assert.equal(findUndo(l, { ref: "B2" }), -1);
  assert.deepEqual(undoState(l, "new.webp", { ref: "B1" }), { ok: true, index: 0 });
  assert.equal(undoState(l, "gm-edit.webp", { ref: "B1" }).why, "changed");
  assert.equal(undoState([], "x", { next: "y" }).why, "none");
});

test("clobber detection: changed since submission; no snapshot = no information", () => {
  assert.equal(changedSince("a.webp", "a.webp"), false);
  assert.equal(changedSince("a.webp", "/a.webp"), false);
  assert.equal(changedSince("a.webp", "b.webp"), true);
  assert.equal(changedSince("", "b.webp"), true, "an empty image that got one meanwhile changed");
  assert.equal(changedSince(undefined, "b.webp"), false, "old records without `expect` apply as before");
});

// ---------- targets ----------
test("target choices and defaults", () => {
  assert.deepEqual(targetChoices("Actor"), ["portrait", "token", "both"]);
  assert.deepEqual(targetChoices("Item"), ["portrait"]);
  assert.equal(defaultTarget("Actor"), "portrait");
  assert.equal(defaultTarget("Actor", { fromToken: true }), "token");
  assert.equal(defaultTarget("Item", { fromToken: true }), "portrait");
});

test("resolveTargets: portrait / token (+ a placed token) / both", () => {
  const base = { uuid: "Actor.a", documentName: "Actor" };
  assert.deepEqual(resolveTargets("portrait", base), [{ uuid: "Actor.a", field: "img", slot: "portrait" }]);
  assert.deepEqual(resolveTargets("token", base), [{ uuid: "Actor.a", field: FIELD.token, slot: "token" }]);
  assert.deepEqual(resolveTargets("token", { ...base, tokenUuid: "Scene.s.Token.t" }).map((t) => t.field), [FIELD.token, "texture.src"]);
  assert.deepEqual(resolveTargets("both", { ...base, tokenUuid: "Scene.s.Token.t" }).map((t) => t.slot), ["portrait", "token", "token"]);
  assert.deepEqual(resolveTargets("token", { uuid: "Item.i", documentName: "Item" }).map((t) => t.field), ["img"], "items only have an image");
});

test("token type keys and the derived token config", () => {
  assert.equal(tokenKeyOf("invincible.Actor.npc"), "invincible.Actor.npc.token");
  assert.equal(tokenKeyOf("invincible.Item.power"), null);
  assert.equal(tokenKeyOf("core.Macro"), null);
  assert.ok(isTokenKey("invincible.Actor.npc.token"));
  assert.ok(!isTokenKey("invincible.Actor.npc"));
  assert.ok(!isTokenKey("my-mod.token"), "a module's virtual type is not a token sub-type");
  assert.equal(portraitKeyOf("invincible.Actor.npc.token"), "invincible.Actor.npc");
  assert.equal(configKeyFor("invincible.Actor.npc", "token"), "invincible.Actor.npc.token");
  assert.equal(configKeyFor("invincible.Actor.npc", "both"), "invincible.Actor.npc", "both = one image with the portrait settings");
  const d = deriveTokenConfig({ width: 1024, height: 1536, outMaxEdge: 1024, promptTemplate: "Comic portrait of {description}" });
  assert.equal(d.width, TOKEN_EDGE);
  assert.equal(d.height, TOKEN_EDGE);
  assert.equal(d.outMaxEdge, TOKEN_OUT_EDGE);
  assert.ok(d.promptTemplate.startsWith("Comic portrait of {description}") && d.promptTemplate.endsWith(TOKEN_PROMPT_HINT));
  assert.equal(deriveTokenConfig({ outMaxEdge: 256 }).outMaxEdge, 256, "never larger than the portrait's limit");
  assert.equal(deriveTokenConfig({ outMaxEdge: 0 }).outMaxEdge, TOKEN_OUT_EDGE);
  // 2026-12-06 (owner: soft tokens): 1024 px at quality >= 0.95
  assert.equal(TOKEN_OUT_EDGE, 1024);
  assert.equal(deriveTokenConfig({ outQuality: 0.85 }).outQuality, TOKEN_OUT_QUALITY);
  assert.equal(deriveTokenConfig({}).outQuality, TOKEN_OUT_QUALITY);
  assert.equal(deriveTokenConfig({ outQuality: 1 }).outQuality, 1, "a higher portrait quality stays");
  assert.equal(deriveTokenConfig(d).promptTemplate, d.promptTemplate, "the hint is added once");
});

// ---------- preview / outcome (owner decision B, F29, F30) ----------
test("Teraz with one version is a preview; batch results and module handoffs keep the picker", () => {
  assert.ok(isPreview({ source: "memory", count: 1 }));
  assert.ok(!isPreview({ source: "memory", count: 2 }));
  assert.ok(!isPreview({ source: "disk", count: 1 }));
  assert.ok(!isPreview({ source: "memory", handoff: true, count: 1 }), "Talking Heads' pick handoff is unchanged");
  assert.equal(runOutcome("fast", 1), "previewNow");
  assert.equal(runOutcome("batch", 1), "applyLater");
});

test("current-image cards: one per slot, in target order", () => {
  const t = resolveTargets("both", { uuid: "Actor.a", documentName: "Actor", tokenUuid: "Scene.s.Token.t" });
  const cards = currentCards(t, (x) => `${x.uuid}:${x.field}`);
  assert.deepEqual(cards, [{ slot: "portrait", path: "Actor.a:img" }, { slot: "token", path: `Actor.a:${FIELD.token}` }]);
  assert.deepEqual(currentCards([], () => "x"), []);
});

// ---------- history.mjs on fake documents ----------
test("applyWithHistory keeps the old image, undo brings it back", async () => {
  const a = mkDoc("Actor.h1", { name: "Hero", img: "old.webp", prototypeToken: { texture: { src: "tok.webp" } } });
  const applied = await H.applyTargets(resolveTargets("both", { uuid: a.uuid, documentName: "Actor" }), "new.webp", { source: "fast" });
  assert.equal(a._source.img, "new.webp");
  assert.equal(a._source.prototypeToken.texture.src, "new.webp");
  assert.deepEqual(H.historyOf(a, "portrait").map((e) => e.path), ["old.webp"]);
  assert.deepEqual(H.historyOf(a, "token").map((e) => e.path), ["tok.webp"]);
  assert.ok(H.hasHistory(a));
  const r = await H.undoApplied(applied);
  assert.deepEqual(r, { restored: 2, changed: 0, missing: 0 });
  assert.equal(a._source.img, "old.webp");
  assert.equal(a._source.prototypeToken.texture.src, "tok.webp");
  assert.deepEqual(H.historyOf(a, "portrait").map((e) => e.path), ["new.webp"], "the undone image stays restorable");
});

test("undo does nothing when the GM changed the image meanwhile", async () => {
  const a = mkDoc("Actor.h2", { name: "Hero", img: "old.webp" });
  const applied = await H.applyTargets([{ uuid: a.uuid, field: "img", slot: "portrait" }], "new.webp");
  await a.update({ img: "gm.webp" });
  const r = await H.undoApplied(applied);
  assert.deepEqual(r, { restored: 0, changed: 1, missing: 0 });
  assert.equal(a._source.img, "gm.webp");
});

test("five applies keep five versions; Historia restores any of them", async () => {
  const a = mkDoc("Actor.h3", { name: "Hero", img: "v0.webp" });
  for (let i = 1; i <= 7; i++) await H.applyWithHistory({ uuid: a.uuid, field: "img", slot: "portrait" }, `v${i}.webp`);
  assert.deepEqual(H.historyOf(a, "portrait").map((e) => e.path), ["v6.webp", "v5.webp", "v4.webp", "v3.webp", "v2.webp"]);
  await H.restoreVersion({ uuid: a.uuid, field: "img", slot: "portrait" }, 3);
  assert.equal(a._source.img, "v3.webp");
  assert.deepEqual(H.historyOf(a, "portrait").map((e) => e.path), ["v7.webp", "v6.webp", "v5.webp", "v4.webp", "v2.webp"]);
});

test("re-applying the same image writes no history entry", async () => {
  const a = mkDoc("Actor.h4", { name: "Hero", img: "same.webp" });
  await H.applyWithHistory({ uuid: a.uuid, field: "img", slot: "portrait" }, "same.webp");
  assert.deepEqual(H.historyOf(a, "portrait"), []);
});

test("placed token texture has its own field; snapshot stores what each target shows now", async () => {
  mkDoc("Actor.h5", { name: "Gorilla", img: "p.webp", prototypeToken: { texture: { src: "proto.webp" } } });
  mkDoc("Scene.s.Token.t5", { name: "Gorilla", texture: { src: "placed.webp" } });
  const snap = await H.snapshotTargets(resolveTargets("token", { uuid: "Actor.h5", documentName: "Actor", tokenUuid: "Scene.s.Token.t5" }));
  assert.deepEqual(snap.map((t) => t.expect), ["proto.webp", "placed.webp"]);
  const [main, ...also] = snap;
  assert.deepEqual(H.itemTargets({ ...main, also }).map((t) => t.field), [FIELD.token, "texture.src"]);
  assert.deepEqual(H.itemTargets({ uuid: "Actor.x", field: "img" }), [{ slot: "portrait", field: "img", uuid: "Actor.x" }], "old records: portrait");
});

// ---------- batch auto-apply (owner decision A) ----------
const PNG = new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3])], { type: "image/png" });

test("1-version batch: applies when unchanged, old image to history with the batch id, undo from the digest", async () => {
  const a = mkDoc("Actor.b1", { name: "Miny", img: "before.webp" });
  const item = { id: "i1", target: { uuid: a.uuid, field: "img", slot: "portrait", expect: "before.webp" }, meta: { name: "Miny", system: "invincible", docType: "Actor-npc" } };
  const rec = { id: "B1", items: [item] };
  const r = await applyBatchItem(item, PNG, rec);
  assert.ok(r.ok && !r.candidate);
  assert.equal(a._source.img, r.path);
  assert.deepEqual(H.historyOf(a, "portrait").map((e) => [e.path, e.ref, e.source]), [["before.webp", "B1", "batch"]]);
  const done = { ...rec, status: "done" };
  assert.ok(H.canUndoBatch(done));
  const u = await H.undoBatch(done);
  assert.equal(u.restored, 1);
  assert.equal(a._source.img, "before.webp");
  assert.ok(!H.canUndoBatch(done), "undone: no second undo");
});

test("bugfix H-17: a version picked from a partia can be undone from Pracownia (same ref as the pick applied)", async () => {
  const a = mkDoc("Actor.b17", { name: "Wybór", img: "old.webp" });
  const item = { id: "i1", target: { uuid: a.uuid, field: "img", slot: "portrait" }, meta: { name: "Wybór" } };
  const rec = { id: "B17", pick: true, status: "done", items: [item] };
  await H.applyTargets(H.itemTargets(item.target), "picked.webp", { source: "pick", ref: rec.id });
  assert.equal(a._source.img, "picked.webp");
  assert.ok(H.canUndoBatch(rec), "Cofnij offered for the picked version");
  assert.ok(!H.canUndoBatch({ ...rec, status: "awaiting-pick" }), "nothing to undo before the pick");
  assert.equal((await H.undoBatch(rec, { report: false })).restored, 1);
  assert.equal(a._source.img, "old.webp");
});

test("1-version batch: image changed since submission -> NOT applied, parked for a pick with the reason", async () => {
  const a = mkDoc("Actor.b2", { name: "Miny", img: "gm-new.webp" });
  const item = { id: "i2", target: { uuid: a.uuid, field: "img", slot: "portrait", expect: "before.webp" }, meta: { name: "Miny" } };
  const rec = { id: "B2", items: [item] };
  const r = await applyBatchItem(item, PNG, rec);
  assert.ok(r.ok && r.candidate && r.parked);
  assert.ok(r.path.startsWith("ai-image-gen/_candidates/B2/"), r.path);
  assert.equal(a._source.img, "gm-new.webp", "the GM's change is untouched");
  assert.deepEqual(H.historyOf(a, "portrait"), []);
  const patch = finishPatch(rec, { applied: 1, failed: [], cost: 0.02, candidates: [{ id: "i2", path: r.path, cost: 0.02, parked: true }] });
  assert.equal(patch.status, "awaiting-pick");
  assert.equal(patch.parked, "changed");
});

test("old records (no snapshot) and multi-version records behave as before", async () => {
  const a = mkDoc("Actor.b3", { name: "Old", img: "x.webp" });
  const old = { id: "i3", target: { uuid: a.uuid, field: "img" }, meta: { name: "Old" } };
  const r = await applyBatchItem(old, PNG, { id: "B3", items: [old] });
  assert.ok(r.ok && !r.candidate);
  assert.equal(a._source.img, r.path);
  const pick = finishPatch({ id: "B4", pick: true }, { applied: 0, failed: [], cost: 0, candidates: [{ id: "x", path: "p" }] });
  assert.equal(pick.status, "awaiting-pick");
  assert.equal(pick.parked, undefined);
  assert.equal(finishPatch({ id: "B5" }, { applied: 1, failed: [], cost: 0, candidates: [] }).status, "done");
});

test("token target batch: prototype + placed token applied, each with history", async () => {
  mkDoc("Actor.b6", { name: "T", img: "p.webp", prototypeToken: { texture: { src: "proto.webp" } } });
  mkDoc("Scene.s.Token.b6", { name: "T", texture: { src: "placed.webp" } });
  const [main, ...also] = await H.snapshotTargets(resolveTargets("token", { uuid: "Actor.b6", documentName: "Actor", tokenUuid: "Scene.s.Token.b6" }));
  const item = { id: "i6", target: { ...main, also }, meta: { name: "T token" } };
  const r = await applyBatchItem(item, PNG, { id: "B6", items: [item] });
  assert.ok(r.ok && !r.candidate);
  assert.equal(docs.get("Actor.b6")._source.prototypeToken.texture.src, r.path);
  assert.equal(docs.get("Actor.b6")._source.img, "p.webp", "the portrait is not touched");
  assert.equal(docs.get("Scene.s.Token.b6")._source.texture.src, r.path);
  assert.deepEqual(H.historyOf(docs.get("Scene.s.Token.b6"), "token").map((e) => e.path), ["placed.webp"]);
});

test("external (module) items never touch history or the clobber check", async () => {
  const item = { id: "e1", target: {}, meta: { apply: "nobody.handler", saveTo: { dir: "x", name: "y" } } };
  const r = await applyBatchItem(item, PNG, { id: "B7", items: [item] });
  assert.equal(r.ok, false, "no handler registered: kept for retry as before");
  assert.match(r.error, /No handler/);
});

test("bugfix H-01: a retry goes back to the failed run's slot and placed token", () => {
  const base = { uuid: "Actor.a", documentName: "Actor" };
  // batch items know their targets
  const tok = resolveTargets("token", { ...base, tokenUuid: "Scene.s.Token.t" });
  assert.deepEqual(retryTarget({ item: { target: { ...tok[0], also: tok.slice(1) } } }), { target: "token", tokenUuid: "Scene.s.Token.t" });
  const both = resolveTargets("both", base);
  assert.deepEqual(retryTarget({ item: { target: { ...both[0], also: both.slice(1) } } }), { target: "both", tokenUuid: "" });
  assert.equal(retryTarget({ item: { target: resolveTargets("portrait", base)[0] } }).target, "portrait");
  // Teraz: the log entry's slot; an older entry only has the token sub-type key
  assert.deepEqual(retryTarget({ target: "token", tokenUuid: "Scene.s.Token.t" }), { target: "token", tokenUuid: "Scene.s.Token.t" });
  assert.deepEqual(retryTarget({ typeKey: "sys.Actor.npc.token" }), { target: "token", tokenUuid: "" });
  assert.deepEqual(retryTarget({ typeKey: "sys.Actor.npc" }), { target: null, tokenUuid: "" });
  assert.deepEqual(targetOfList(resolveTargets("token", { ...base, tokenUuid: "T" })), { target: "token", tokenUuid: "T" });
  assert.deepEqual(targetOfList([]), { target: "", tokenUuid: "" });
});

test("bugfix H-04: a picked partia version is copied out of the candidates folder; used candidates are found", async () => {
  const cand = `${candidateDir("B9")}/npc-hero-abc123def.webp`;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => ({ ok: url === `/${cand}`, status: 200, blob: async () => new Blob([new Uint8Array([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80])], { type: "image/webp" }) });
  try {
    const path = await keepPicked(cand, { system: "invincible", docType: "Actor", name: "Hero" });
    assert.ok(!inFolder(path, candidateDir("B9")), "the used file is not in the candidates folder");
    assert.match(path, /^ai-image-gen\/invincible\/actor\/hero-/i);
    globalThis.fetch = async () => ({ ok: false, status: 404 });
    await assert.rejects(() => keepPicked(cand, {}), /404/);
  } finally { globalThis.fetch = realFetch; }
  assert.ok(inFolder("/ai-image-gen/_candidates/B9/x.webp?v=1", "ai-image-gen/_candidates/B9"));
  assert.ok(!inFolder("ai-image-gen/_candidates/B99/x.webp", "ai-image-gen/_candidates/B9"));
  assert.ok(!inFolder("", "ai-image-gen/_candidates/B9"));
  // an actor that still shows a candidate file (picked before the fix) is named, so the folder is not deleted
  game.actors = [{ name: "Old pick", _source: { img: `${candidateDir("B9")}/a.webp`, prototypeToken: { texture: { src: "x.webp" } } } }, { name: "Clean", _source: { img: "y.webp" } }];
  game.items = []; game.scenes = [];
  assert.deepEqual(H.candidateUsers(candidateDir("B9")), ["Old pick"]);
  assert.deepEqual(H.candidateUsers(candidateDir("B10")), []);
  delete game.actors; delete game.items; delete game.scenes;
});

for (const [name, fn] of tests) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
}
console.log(`${passed} passed`);
