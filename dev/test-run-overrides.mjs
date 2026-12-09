// 2026-12-09, a real run of 6 vehicle tokens (Nano Banana 3, transparent): every token got an NPC portrait frame, a
// "head and shoulders" prompt, and the batch API / document batch dropped the run's own choices. Here: the actor kind
// (actor-kind.mjs), the derived token hint per type + the saved-template migration, the run's output settings recorded at
// submit and used at arrival (optimize.mjs outputOptsFor, batch/apply.mjs), api.submitImageBatch passing `transparent` /
// `output` through, prepareBatch recording the run's output and frame choice, the per-run / per-type frame switches wired.
// (The frame apply itself: dev/test-token-frame.mjs; the call-log refresh: dev/test-call-log-refresh.mjs.)
// Fake Foundry, stubbed fetch: NO network, NO real key, NO paid call. Run from the module folder: node dev/test-run-overrides.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// ---------- fake browser + Foundry ----------
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 1, 2, 3, 4]);
const ls = new Map();
globalThis.location = { origin: "http://fake.test" };
globalThis.localStorage = { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k), clear: () => ls.clear() };
globalThis.createImageBitmap = async () => ({ width: 1024, height: 1024, close() {} });
const store = new Map();
globalThis.ui = { notifications: { error() {}, warn() {}, info() {}, notify: () => ({}) } };
globalThis.Hooks = { callAll() {}, call() { return true; }, on() {}, once() {}, off() {} };
let rid = 0;
class DataField { constructor(o = {}) { Object.assign(this, o); } }
const disk = new Map();
const FP = {
  async createDirectory() { throw new Error("EEXIST: already exists"); },
  async browse(_s, dir) { return { files: [...disk.keys()].filter((p) => p.slice(0, p.lastIndexOf("/")) === dir), dirs: [] }; },
  async upload(_s, dir, file) { const path = `${dir}/${file.name}`; disk.set(path, file); return { path, status: "success" }; }
};
globalThis.foundry = {
  data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField } },
  utils: { randomID: () => `rid${++rid}`, getRoute: (p) => `/${p}`, escapeHTML: (s) => String(s), deepClone: (v) => structuredClone(v) },
  applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (B) => class extends B {}, DialogV2: class {} }, apps: { FilePicker: { implementation: FP } }, instances: new Map() }
};
const modules = new Map();
globalThis.game = {
  user: { id: "gm1", name: "GM", isGM: true, can: () => true, flags: {} },
  world: { id: "w" },
  i18n: { lang: "en", has: () => false, format: (k) => k, localize: (k) => k },
  modules,
  system: { id: "invincible" },
  get users() { return [this.user]; },
  settings: {
    get: (ns, key) => (store.has(`${ns}.${key}`) ? structuredClone(store.get(`${ns}.${key}`)) : key === "optimizeImages" ? false : undefined),
    set: async (ns, key, v) => { store.set(`${ns}.${key}`, structuredClone(v)); return v; }
  }
};
const sent = { openai: [] };
globalThis.fetch = async (url, init = {}) => {
  const u = String(url), method = (init.method ?? "GET").toUpperCase();
  if (u.endsWith("api.openai.com/v1/files") && method === "POST") {
    if (init.body.get("purpose") === "batch") sent.openai.push((await init.body.get("file").text()).trim().split("\n").map((l) => JSON.parse(l)));
    return new Response(JSON.stringify({ id: `file-${++rid}` }));
  }
  if (u.endsWith("/v1/batches") && method === "POST") return new Response(JSON.stringify({ id: `batch_${++rid}` }));
  if (u.startsWith("/")) { const b = disk.get(decodeURIComponent(u.slice(1)).split("?")[0]); return b ? new Response(b) : new Response("[]", { status: 404 }); }
  return new Response("{}", { status: 404 });
};

const { MODULE_ID } = await import("../scripts/constants.mjs");
const K = await import("../scripts/actor-kind.mjs");
const HC = await import("../scripts/history-core.mjs");
const O = await import("../scripts/optimize.mjs");
const T = await import("../scripts/image-types.mjs");
const api = await import("../scripts/api.mjs");
const Ext = await import("../scripts/batch/external.mjs");
const R = await import("../scripts/batch/record.mjs");
const A = await import("../scripts/batch/apply.mjs");
const GF = await import("../scripts/generate-flow.mjs");
const CS = await import("../scripts/config-store.mjs");
const { migrateTokenHints } = await import("../scripts/migrate.mjs");
const { OPS } = await import("../scripts/sync/world-store.mjs");
R.tuning.verifyMs = 0;
store.set(`${MODULE_ID}.apiKey.openai`, "sk-test-not-real");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

// ---------- 1 + 3: the actor kind ----------
await test("actor kind: Invincible's types (superhero / npc / minions = character; vehicle / challenge = object), other systems, unknown", () => {
  for (const t of ["superhero", "npc", "minions"]) assert.equal(K.actorKindOf(`invincible.Actor.${t}`), "character", t);
  for (const t of ["vehicle", "challenge"]) assert.equal(K.actorKindOf(`invincible.Actor.${t}.token`), "object", t);
  assert.equal(K.actorKindOf("dnd5e.Actor.character"), "character");
  assert.equal(K.actorKindOf("pf2e.Actor.hazard"), "object");
  assert.equal(K.actorKindOf("somesystem.Actor.gizmo"), "other");
  assert.equal(K.actorKindOf("invincible.Item.gear"), "other", "not an actor key");
  assert.equal(K.actorTypeOf("invincible.Actor.vehicle.token"), "vehicle");
  assert.equal(K.actorTypeOf("vehicle"), "vehicle");
  assert.equal(K.frameDefaultFor("invincible.Actor.npc"), true);
  assert.equal(K.frameDefaultFor("invincible.Actor.vehicle"), false);
  assert.equal(K.frameDefaultFor("somesystem.Actor.gizmo"), false);
  // the system's own list: every Invincible actor type is classified on purpose (none falls to "other")
  const sys = JSON.parse(readFileSync(new URL("../../../systems/invincible/system.json", import.meta.url), "utf8"));
  for (const t of Object.keys(sys.documentTypes.Actor)) assert.notEqual(K.actorKindOf(t), "other", `invincible ${t}`);
});

await test("derived token hint per type: characters head-and-shoulders (unchanged), vehicles / challenges the whole subject from above, unknown the whole subject", () => {
  const cfg = { promptTemplate: "Comic art of {description}", outMaxEdge: 1024 };
  const hero = HC.deriveTokenConfig(cfg, "invincible.Actor.superhero.token");
  assert.ok(hero.promptTemplate.endsWith(HC.TOKEN_PROMPT_HINT));
  assert.match(hero.promptTemplate, /head and shoulders/);
  const car = HC.deriveTokenConfig(cfg, "invincible.Actor.vehicle.token");
  assert.doesNotMatch(car.promptTemplate, /head and shoulders/);
  assert.match(car.promptTemplate, /whole subject in full, seen from above, centred/);
  assert.match(HC.deriveTokenConfig(cfg, "invincible.Actor.challenge.token").promptTemplate, /seen from above/);
  const odd = HC.deriveTokenConfig(cfg, "somesystem.Actor.gizmo.token");
  assert.match(odd.promptTemplate, /whole subject in full, centred/);
  assert.doesNotMatch(odd.promptTemplate, /from above|head and shoulders/);
  assert.equal(HC.deriveTokenConfig(car, "invincible.Actor.vehicle.token").promptTemplate, car.promptTemplate, "one hint only");
  assert.equal(HC.deriveTokenConfig(cfg).promptTemplate, hero.promptTemplate, "no key: the character hint, as before");
  // getConfig derives with the token key (config-store passes it)
  assert.match(src("scripts/config-store.mjs"), /deriveTokenConfig\(getConfig\(portraitKeyOf\(key\)\), key\)/);
  assert.match(CS.getConfig("invincible.Actor.vehicle.token").promptTemplate, /seen from above/);
  assert.match(CS.getConfig("invincible.Actor.npc.token").promptTemplate, /head and shoulders/);
});

await test("migration: a saved token template with the OLD hint word for word gets its type's hint; own words and characters stay", async () => {
  const old = K.LEGACY_TOKEN_PROMPT_HINT;
  assert.equal(K.migratedTokenTemplate(`Ink art of {description} ${old}`, "invincible.Actor.vehicle.token"), `Ink art of {description} ${K.TOKEN_PROMPT_HINTS.object}`);
  assert.equal(K.migratedTokenTemplate(`x ${old}`, "invincible.Actor.npc.token"), null, "a character keeps head and shoulders");
  assert.equal(K.migratedTokenTemplate("x Framed as a map token: head and shoulders.", "invincible.Actor.vehicle.token"), null, "an edited hint is the GM's own");
  const saved = {
    "invincible|Actor|vehicle|token": { provider: "openai", model: "gpt-image-2.5-sunburst", promptTemplate: `{description} ${old}` },
    "invincible|Actor|challenge|token": { provider: "openai", model: "gpt-image-2.5-sunburst", promptTemplate: "my own words {description}" },
    "invincible|Actor|npc|token": { provider: "openai", model: "gpt-image-2.5-sunburst", promptTemplate: `{description} ${old}` },
    "invincible|Actor|vehicle": { provider: "openai", model: "gpt-image-2.5-sunburst", promptTemplate: `{description} ${old}` }
  };
  store.set(`${MODULE_ID}.imageTypes`, structuredClone(saved));
  const changed = await migrateTokenHints(CS.patchSavedConfig);
  assert.deepEqual(changed, ["invincible.Actor.vehicle.token"]);
  const now = store.get(`${MODULE_ID}.imageTypes`);
  assert.equal(now["invincible|Actor|vehicle|token"].promptTemplate, `{description} ${K.TOKEN_PROMPT_HINTS.object}`);
  assert.equal(now["invincible|Actor|challenge|token"].promptTemplate, "my own words {description}");
  assert.equal(now["invincible|Actor|npc|token"].promptTemplate, `{description} ${old}`);
  assert.equal(now["invincible|Actor|vehicle"].promptTemplate, `{description} ${old}`, "a portrait type is not a token template");
  assert.deepEqual(await migrateTokenHints(CS.patchSavedConfig), [], "idempotent");
  store.delete(`${MODULE_ID}.imageTypes`);
  assert.match(src("scripts/module.mjs"), /migrateTokenHints\(configStore\.patchSavedConfig\)/, "run at ready (GM)");
});

// ---------- 4: output settings recorded at submit ----------
await test("output recorded at submit wins at arrival (format, size, quality, alpha); older items: the type's now", () => {
  const typeNow = { outMaxEdge: 2048, outFormat: "jpeg", outQuality: 0.7, outQualityAuto: false };
  const run = O.recordedOutput({ outMaxEdge: 1024, outFormat: "webp", outQuality: 0.95, outQualityAuto: false, transparent: true });
  assert.deepEqual(run, { maxEdge: 1024, quality: 0.95, qualityAuto: false, format: "webp", alpha: true });
  const cfgOf = () => typeNow;
  const got = O.outputOptsFor({ typeKey: "k", output: run }, cfgOf);
  assert.deepEqual(got, { ...run, kind: "result" });
  const legacy = O.outputOptsFor({ typeKey: "k" }, cfgOf);
  assert.equal(legacy.format, "jpeg"); assert.equal(legacy.maxEdge, 2048);
  assert.equal(O.outputOptsFor({ typeKey: "k", transparent: true }, cfgOf).alpha, true, "the run's alpha (meta.transparent) also for old items");
  const junk = O.outputOptsFor({ output: { maxEdge: -1, quality: "x", format: "exe", alpha: 1 } }, cfgOf);
  assert.ok(O.FORMATS.includes(junk.format) && junk.maxEdge >= 0 && junk.quality > 0 && junk.alpha === true, "a world record is never trusted as is");
  // the document batch and the Fast save both read it; nothing reads the type's output at arrival any more
  assert.match(src("scripts/batch/apply.mjs"), /const optimize = outputOptsFor\(item\.meta, getConfig\);/);
  assert.match(src("scripts/generate-flow.mjs"), /outputOptsFor\(meta, getConfig\)/);
  assert.match(src("scripts/pick-app.mjs"), /this\.outOpts \?\? outputOptsFor\(this\.meta, getConfig\)/);
  for (const f of ["scripts/batch/apply.mjs", "scripts/generate-flow.mjs", "scripts/pick-app.mjs"]) assert.doesNotMatch(src(f), /outputOptsFromConfig\(/, f);
});

await test("prepareBatch (a vehicle token, transparent, frame off): items record the run's output, alpha and frame choice", async () => {
  const actor = { documentName: "Actor", type: "vehicle", uuid: "Actor.v1", name: "Tank", img: "a.webp", prototypeToken: { texture: { src: "t.webp" } }, _source: { img: "a.webp", prototypeToken: { texture: { src: "t.webp" } } } };
  globalThis.fromUuid = async (u) => (u === actor.uuid ? actor : null);
  const key = "invincible.Actor.vehicle.token";
  const overrides = { provider: "openai", model: "gpt-image-2.5-sunburst", transparent: true, tokenFrame: false };
  const b = await GF.prepareBatch(actor, "a battle tank", { count: 1, overrides, typeKey: key, targets: HC.resolveTargets("token", { uuid: actor.uuid, documentName: "Actor" }) });
  const it = b.items[0];
  assert.equal(it.transparent, true);
  assert.equal(it.meta.transparent, true);
  assert.equal(it.meta.tokenFrame, false);
  assert.equal(it.meta.output.alpha, true);
  assert.equal(it.meta.output.maxEdge, CS.getConfig(key).outMaxEdge, "the token's file limit at sending");
  assert.notEqual(it.meta.output.format, "jpeg");
  assert.match(it.prompt, /seen from above/, "the vehicle hint, not head and shoulders");
  const b2 = await GF.prepareBatch(actor, "a battle tank", { count: 1, overrides: { provider: "openai", model: "gpt-image-2.5-sunburst" }, typeKey: key, targets: [] });
  assert.equal(b2.items[0].meta.tokenFrame, undefined, "no choice = the type's at apply");
});

// ---------- 2: api.submitImageBatch passes the per-run overrides generateImage takes ----------
const TYPE = "test-mod.thing";
T.registerImageType({ key: TYPE, label: "Thing", group: "Test", owner: "test-mod", defaults: { provider: "openai", model: "gpt-image-2.5-sunburst", promptTemplate: "{description}", width: 1024, height: 1024 } });
Ext.registerBatchApply("test-mod.apply", async () => {});

await test("submitImageBatch: `transparent` reaches the request and the record (all items; an item's own wins); `output` is recorded", async () => {
  const before = sent.openai.length;
  const rec = await api.submitImageBatch({
    typeKey: TYPE, apply: "test-mod.apply", transparent: true, output: { format: "webp", maxEdge: 512, quality: 0.9 },
    items: [{ id: "a", description: "a car" }, { id: "b", description: "a bus", transparent: false, output: { passthrough: true } }]
  });
  const lines = sent.openai[before];
  assert.equal(lines.length, 2);
  assert.equal(lines[0].body.background, "transparent", "the call's transparent reaches the provider");
  assert.notEqual(lines[1].body.background, "transparent", "the item's own transparent: false wins");
  const r = R.getBatch(rec.id);
  assert.equal(r.items[0].meta.transparent, true, "the record knows the run was transparent (alpha kept at arrival)");
  assert.deepEqual({ ...r.items[0].meta.output }, { ...O.recordedOutput({ ...CS.getConfig(TYPE), transparent: true }), format: "webp", maxEdge: 512, quality: 0.9 });
  assert.equal(r.items[1].meta.output, undefined, "passthrough: nothing to re-encode with");
  assert.equal(r.items[1].meta.transparent, undefined);
  // saving at arrival: a recorded output re-encodes with it; none / passthrough = the provider's bytes as before
  assert.deepEqual(Object.keys(A.externalSaveHow(r.items[0].meta)), ["optimize"]);
  assert.equal(A.externalSaveHow(r.items[0].meta).optimize.maxEdge, 512);
  assert.deepEqual(A.externalSaveHow(r.items[1].meta), { passthrough: true });
  assert.deepEqual(A.externalSaveHow({ output: { passthrough: true, maxEdge: 9 } }), { passthrough: true });
  assert.deepEqual(A.externalSaveHow({}), { passthrough: true });
  // the rest generateImage takes per call is taken by the batch too
  const sig = /export async function submitImageBatch[\s\S]*?const \{([^}]*)\} = o;/.exec(src("scripts/api.mjs"))[1];
  for (const k of ["provider", "model", "quality", "imageSize", "thinkingLevel", "promptTemplate", "transparent", "output", "pick"]) assert.ok(sig.includes(k), k);
});

await test("submitImageBatch without the new options: as before (no transparent, provider bytes untouched)", async () => {
  const before = sent.openai.length;
  const rec = await api.submitImageBatch({ typeKey: TYPE, apply: "test-mod.apply", items: [{ id: "c", description: "a boat" }] });
  assert.notEqual(sent.openai[before][0].body.background, "transparent");
  const it = R.getBatch(rec.id).items[0];
  assert.equal(it.meta.transparent, undefined);
  assert.equal(it.meta.output, undefined);
  assert.deepEqual(A.externalSaveHow(it.meta), { passthrough: true });
  const flagsOnly = await api.submitImageBatch({ typeKey: TYPE, apply: "test-mod.apply", output: { raw: true }, items: [{ id: "d", description: "a kite" }] });
  assert.equal(R.getBatch(flagsOnly.id).items[0].meta.output, undefined, "an output with no re-encode field changes nothing");
});

// ---------- 1: the switches are wired ----------
await test("frame switches: per run in the generate window (token targets, Tokenizer usable), per type in the token type's settings; EN + PL", () => {
  const dlg = src("scripts/generate-dialog.mjs");
  assert.match(dlg, /this\.tokenFrame = typeFrameOn\(key\);/, "starts from the type's choice");
  assert.match(dlg, /if \(this\.#frameable\(\)\) ov\.tokenFrame = !!this\.tokenFrame;/, "travels with the run's overrides");
  assert.match(dlg, /this\.target !== "portrait" && canFrame\(\)/);
  assert.match(src("templates/generate.hbs"), /name="tokenFrame"/);
  assert.match(src("scripts/generate-flow.mjs"), /typeof cfg\.tokenFrame === "boolean" \? \{ tokenFrame: cfg\.tokenFrame \}/, "recorded in the run's meta");
  assert.match(src("scripts/generate-flow.mjs"), /applyTargets\(targets \?\? defaultTargets\(document\), path, \{ source, \.\.\.frameOf\(meta\) \}\)/);
  assert.match(src("scripts/batch/apply.mjs"), /\.\.\.frameOf\(item\.meta\)/, "a batch applies with the choice recorded at submit");
  assert.match(src("scripts/pick-app.mjs"), /ref: this\.batchId, \.\.\.frameOf\(this\.meta\)/);
  const cfgApp = src("scripts/config-app.mjs");
  assert.match(cfgApp, /await setTypeFrame\(this\.selectedKey, frame\)/);
  assert.match(src("templates/config.hbs"), /name="tokenFrame"/);
  for (const l of ["en", "pl"]) {
    const j = JSON.parse(src(`lang/${l}.json`));
    for (const k of ["AIIMG.Gen.TokenFrame", "AIIMG.Gen.TokenFrameHint", "AIIMG.Config.TokenFrame", "AIIMG.Config.TokenFrameHint", "AIIMG.Config.TokenFrameOff"]) assert.ok(j[k]?.length > 5, `${l} ${k}`);
  }
  // the world-store op of the per-type choice: set / back to default / no-op
  const set = OPS.tokenFrameTypes.set;
  const v1 = set({}, { k: "a|Actor|b", value: true });
  assert.deepEqual(v1, { "a|Actor|b": true });
  assert.equal(set(v1, { k: "a|Actor|b", value: true }), v1, "same value: nothing written");
  assert.deepEqual(set(v1, { k: "a|Actor|b", value: null }), {});
  const none = {};
  assert.equal(set(none, { k: "x", value: null }), none);
});

console.log(`${passed} run-override tests passed`);
