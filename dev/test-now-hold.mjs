// Paid "Now" pictures are on disk before any window waits for a choice (batch/now-hold.mjs). The bug: a paid picture lived
// only in the page's memory until "Use" (a reload lost a scene map), and api.generateImage called a function it never
// imported right after the paid call. Here api.generateImage runs END TO END (pick and not), the real pick window is
// driven through its actions, and a reload is a record whose page is gone. Fake Foundry, stubbed provider: NO network,
// NO real key, NO paid call.
// Run from the module folder: node dev/test-now-hold.mjs
import assert from "node:assert/strict";

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, ...Array(5000).fill(7)]);
const B64 = Buffer.from(PNG).toString("base64");
const ls = new Map();
globalThis.location = { origin: "http://fake.test" };
globalThis.localStorage = { getItem: (k) => (ls.has(k) ? ls.get(k) : null), setItem: (k, v) => ls.set(k, String(v)), removeItem: (k) => ls.delete(k) };
const ctx2d = () => new Proxy({}, { get: (t, k) => (k in t ? t[k] : k === "measureText" ? () => ({ width: 8 }) : () => undefined), set: (t, k, v) => { t[k] = v; return true; } });
globalThis.OffscreenCanvas = class { constructor(w, h) { this.width = w; this.height = h; } getContext() { return ctx2d(); } async convertToBlob() { return new Blob([PNG.slice(0, 20)], { type: "image/png" }); } };
globalThis.createImageBitmap = async () => ({ width: 4096, height: 4096, close() {} });

const store = new Map();
const notes = [];
globalThis.ui = { notifications: { error: (m) => notes.push(["error", String(m)]), warn: (m) => notes.push(["warn", String(m)]), info: (m) => notes.push(["info", String(m)]), notify: () => ({}) } };
globalThis.Hooks = { callAll() {}, call() { return true; }, on() { return 1; }, once() {}, off() {} };
class DataField { constructor(o = {}) { Object.assign(this, o); } }
const disk = new Map();
let failUploads = 0;
const FP = {
  async createDirectory() { throw new Error("EEXIST: already exists"); },
  async browse(_s, dir) { return { files: [...disk.keys()].filter((p) => p.slice(0, p.lastIndexOf("/")) === dir), dirs: [] }; },
  async upload(_s, dir, file) {
    if (failUploads > 0) { failUploads--; throw new Error("disk full"); }
    const path = `${dir}/${file.name}`; disk.set(path, file); return { path, status: "success" };
  }
};
let rid = 0;
let closeChoice = "cancel";
class App {
  static RENDER_STATES = { RENDERING: 1 };
  constructor(options = {}) { this.options = options; this.state = 0; }
  get element() { return null; }
  get position() { return {}; }
  async render() { return this; }
  async close() { this._onClose?.({}); return this; }
  _onClose() {}
}
globalThis.foundry = {
  data: { fields: { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField } },
  utils: {
    randomID: () => `rid${++rid}`, getRoute: (p) => `/${p}`, escapeHTML: (s) => String(s), deepClone: (v) => structuredClone(v),
    getProperty: (o, p) => p.split(".").reduce((a, k) => a?.[k], o), mergeObject: (a, b) => Object.assign(a, b)
  },
  applications: {
    api: { ApplicationV2: App, HandlebarsApplicationMixin: (B) => class extends B {}, DialogV2: class { static async wait() { return closeChoice; } static async confirm() { return true; } } },
    apps: { FilePicker: { implementation: FP } },
    instances: new Map()
  }
};
const modules = new Map();
globalThis.game = {
  user: { id: "gm1", name: "GM", isGM: true, can: () => true, flags: {}, async update() { return this; } },
  world: { id: "w" }, system: { id: "test" }, modules,
  i18n: { lang: "en", has: () => false, format: (k, d) => `${k} ${JSON.stringify(d ?? {})}`, localize: (k) => k },
  get users() { return [this.user]; },
  settings: {
    get: (ns, key) => (store.has(`${ns}.${key}`) ? structuredClone(store.get(`${ns}.${key}`)) : key === "optimizeImages" ? false : undefined),
    set: async (ns, key, v) => { store.set(`${ns}.${key}`, structuredClone(v)); return v; }
  }
};
let paid = 0;
globalThis.fetch = async (url, init = {}) => {
  const u = String(url).replace("http://fake.test", "");
  if (u.startsWith("/")) { const b = disk.get(decodeURIComponent(u.slice(1)).split("?")[0]); return b ? new Response(b) : new Response("", { status: 404 }); }
  if (u.includes("api.openai.com/v1/images/")) { paid++; const n = typeof init.body === "string" ? JSON.parse(init.body).n ?? 1 : 1; return new Response(JSON.stringify({ data: Array.from({ length: n }, () => ({ b64_json: B64 })), usage: { input_tokens: 10, output_tokens: 100 } })); }
  return new Response("[]", { status: 404 });
};

const { MODULE_ID, SCENE_GEN_APPLY_ID } = await import("../scripts/constants.mjs");
const T = await import("../scripts/image-types.mjs");
const U = await import("../scripts/upscale/upscale-core.mjs");
const api = await import("../scripts/api.mjs");
const G = await import("../scripts/scene/scene-gen.mjs");
const R = await import("../scripts/batch/record.mjs");
const O = await import("../scripts/batch/outcome.mjs");
const J = await import("../scripts/workshop/jobs-model.mjs");
const { registerSceneGen } = await import("../scripts/scene/scene-gen-entry.mjs");
const { PickApp, openPickForBatch } = await import("../scripts/pick-app.mjs");
R.tuning.verifyMs = 0;
for (const key of [U.UPSCALE_TYPE_KEY, U.TOTM_TYPE_KEY]) T.registerImageType({ key, label: "Scene map", group: "Scenes", owner: MODULE_ID,
  defaults: { provider: "openai", model: "gpt-image-2", promptTemplate: "{description}", width: 1024, height: 1024, quality: "low" } });
modules.set(MODULE_ID, { id: MODULE_ID, active: true, api: { ...api } });
store.set(`${MODULE_ID}.apiKey.openai`, "sk-test-not-real");
const scenes = [];
game.scenes = { find: (fn) => scenes.find(fn), get: (id) => scenes.find((s) => s.id === id) ?? null };
globalThis.getDocumentClass = () => ({ create: async (data) => {
  const s = { ...structuredClone(data), id: `sc${++rid}`, async view() {}, async createThumbnail() { return {}; }, async update() { return this; } };
  scenes.push(s); return s;
} });
G.sceneGenTestHooks.size = async () => ({ w: 4096, h: 4096 });
registerSceneGen();

const TYPE = U.UPSCALE_TYPE_KEY;
const tick = () => new Promise((r) => setTimeout(r, 25));
const reset = () => { store.forEach((_, k) => { if (k.startsWith(`${MODULE_ID}.batch`)) store.delete(k); }); disk.clear(); notes.length = 0; scenes.length = 0; store.set(`${MODULE_ID}.keepRawFiles`, false); };
const held = () => [...disk.keys()].filter((p) => p.includes("/_candidates/"));
const full = (p) => disk.get(p)?.size === PNG.length;
// the pick window a flow opens (the real one): its "Use" action, as a click on the only version
const openApp = PickApp.open;
let windows = [];
PickApp.open = function (args) { const app = openApp.call(this, args); windows.push(app); return app; };
const use = (app) => PickApp.DEFAULT_OPTIONS.actions.use.call(app, {}, { dataset: { uid: app.cands[0].uid } });
const lastWindow = async () => { for (let i = 0; i < 100 && !windows.length; i++) await tick(); return windows.at(-1); };
/** The page that made the pictures is gone. */
const reload = () => { for (const rec of R.listBatches()) if (rec.heldBy) store.forEach((v, k) => { if (v?.id === rec.id) store.set(k, { ...v, heldBy: { user: "gm1", page: "the-old-page" } }); }); };

let passed = 0;
const test = async (name, fn) => {
  reset(); windows = [];
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

await test("generateImage without a pick, end to end: saved (no saveTo: the type's folder), no entry left, temporary copy emptied", async () => {
  const res = await api.generateImage({ typeKey: TYPE, description: "a bunker", name: "Bunker" });
  assert.ok(res.path && full(res.path), "the result file");
  assert.equal(R.listBatches().length, 0);
  assert.equal(held().length, 1);
  assert.ok(!full(held()[0]), "the temporary file is a tombstone (keep raw files off)");
});

await test("generateImage with a pick: on disk before the choice, not listed while its window lives; Use ends it", async () => {
  const done = api.generateImage({ typeKey: TYPE, description: "a bunker", name: "Bunker", pick: true });
  const app = await lastWindow();
  await tick();
  assert.equal(held().length, 1);
  assert.ok(full(held()[0]), "the provider's picture is on disk before any choice");
  const [rec] = R.listBatches();
  assert.equal(rec.status, "awaiting-pick");
  assert.equal(rec.nowHold, true);
  assert.equal(O.outcomeOf(rec).state, null, "not in 'Do wyboru' while the window is open");
  assert.ok(!JSON.stringify(rec).includes("a bunker"), "the GM's words stay out of the world setting");
  await use(app);
  const res = await done;
  assert.ok(full(res.path));
  assert.equal(R.listBatches().length, 0);
  assert.ok(!full(held()[0]));
});

await test("with 'Keep the raw model file' on, the temporary file stays", async () => {
  store.set(`${MODULE_ID}.keepRawFiles`, true);
  await api.generateImage({ typeKey: TYPE, description: "x", name: "Bunker" });
  assert.equal(R.listBatches().length, 0);
  assert.ok(full(held()[0]));
});

await test("scene generation, normal path: the scene is created and nothing waits", async () => {
  const done = G.runSceneGen({ mode: "map", name: "Bunker", description: "a bunker", shape: "square", squares: 24, run: "fast" });
  const app = await lastWindow();
  await tick();
  assert.equal(R.listBatches().length, 1);
  await use(app);
  const scene = await done;
  assert.ok(scene?.id);
  assert.equal(scenes.length, 1);
  assert.equal(R.listBatches().length, 0);
});

await test("scene generation, then a reload: the picture waits in 'Do wyboru' and accepting it creates the scene", async () => {
  void G.runSceneGen({ mode: "map", name: "Bunker", description: "a bunker", shape: "square", squares: 24, run: "fast" });
  await lastWindow();
  await tick();
  assert.equal(scenes.length, 0);
  reload();
  const [rec] = R.listBatches();
  assert.equal(O.outcomeOf(rec).state, "pick");
  assert.equal(rec.items[0].meta.apply, SCENE_GEN_APPLY_ID);
  windows = [];
  await openPickForBatch(rec.id);
  await use(await lastWindow());
  await tick();
  assert.equal(scenes.length, 1, "the scene exists");
  assert.equal(scenes[0].name, "Bunker");
  assert.equal(R.listBatches().length, 0);
});

await test("a window closed without a decision keeps the entry; 'Keep choosing' changes nothing; Discard ends it", async () => {
  const done = api.generateImage({ typeKey: TYPE, description: "x", name: "Bunker", pick: true });
  const app = await lastWindow();
  await tick();
  closeChoice = "cancel";
  await app.close();
  assert.equal(R.listBatches().length, 1);
  closeChoice = "discard";
  await app.close();
  await assert.rejects(done);
  await tick();
  assert.equal(R.listBatches().length, 0);
  assert.ok(!full(held()[0]));
});

await test("a forced close (no question asked) lists the picture", async () => {
  api.generateImage({ typeKey: TYPE, description: "x", name: "Bunker", pick: true }).catch(() => {});
  const app = await lastWindow();
  await tick();
  await app.close({ force: true });
  await tick();
  const [rec] = R.listBatches();
  assert.equal(rec.heldBy, undefined);
  assert.equal(O.outcomeOf(rec).state, "pick");
  assert.ok(full(rec.candidates[0].path));
});

await test("a failed disk write warns, and the picture is still there to use", async () => {
  failUploads = 1;
  const done = api.generateImage({ typeKey: TYPE, description: "x", name: "Bunker", pick: true });
  const app = await lastWindow();
  await tick();
  assert.ok(notes.some(([k, m]) => k === "warn" && m.includes("AIIMG.Hold.SaveFailed")));
  assert.equal(app.cands.length, 1);
  await use(app);
  assert.ok(full((await done).path));
  assert.equal(R.listBatches().length, 0);
});

await test("a caller with `resume` settles after its own step; release() leaves the picture listed", async () => {
  const res = await api.generateImage({ typeKey: TYPE, description: "x", name: "Bunker", resume: {} });
  await tick();
  assert.equal(R.listBatches().length, 1);
  await res.release();
  assert.equal(O.outcomeOf(R.listBatches()[0]).state, "pick");
  await res.settle();
  assert.equal(R.listBatches().length, 0);
});

await test("an unknown caller's waiting picture is accepted 'by hand': copied out, the GM told where", async () => {
  const { registerNowPicks } = await import("../scripts/batch/now-entry.mjs");
  registerNowPicks();
  api.generateImage({ typeKey: TYPE, description: "x", name: "Bunker", pick: true }).catch(() => {});
  await lastWindow();
  await tick();
  reload();
  const [rec] = R.listBatches();
  windows = [];
  await openPickForBatch(rec.id);
  await use(await lastWindow());
  await tick();
  assert.equal(R.listBatches().length, 0);
  assert.ok([...disk.keys()].some((p) => !p.includes("/_candidates/") && full(p)));
  assert.ok(notes.some(([, m]) => m.includes("AIIMG.Hold.Saved")));
});

await test("a document's picture, then a reload: listed in Pracownia, accepting it sets the actor's image", async () => {
  const actor = { uuid: "Actor.a1", id: "a1", documentName: "Actor", type: "npc", name: "Bob", img: "old.png", flags: {}, isOwner: true,
    prototypeToken: { texture: { src: "old-token.png" }, flags: {} },
    canUserModify: () => true, testUserPermission: () => true,
    getFlag(ns, k) { return foundry.utils.getProperty(this.flags, `${ns}.${k}`); },
    async update(patch) { for (const [p, v] of Object.entries(patch)) { const parts = p.split("."); const last = parts.pop(); let cur = this; for (const k of parts) cur = cur[k] ??= {}; cur[last] = v; } return this; },
    async setFlag(ns, k, v) { (this.flags[ns] ??= {})[k] = v; return this; }
  };
  globalThis.fromUuid = async (u) => (u === actor.uuid ? actor : null);
  foundry.utils.fromUuidSync = (u) => (u === actor.uuid ? actor : null);
  const { generateCandidates } = await import("../scripts/generate-flow.mjs");
  const res = await generateCandidates(actor, "a hero", { count: 2, overrides: { provider: "openai", model: "gpt-image-2", promptTemplate: "{description}" } });
  await tick();
  assert.equal(res.candidates.length, 2);
  reload();
  const [rec] = R.listBatches();
  assert.equal(R.listBatches().length, 1, "one entry for the run's versions");
  const rows = J.batchRows(R.listBatches());
  assert.equal(rows.length, 1);
  assert.equal(rows[0].state, "pick");
  assert.equal(O.attentionList(R.listBatches(), {}).length, 1);
  await openPickForBatch(rec.id);
  await use(await lastWindow());
  await tick();
  assert.notEqual(actor.img, "old.png");
  assert.ok(!actor.img.includes("/_candidates/") && full(actor.img), actor.img);
  assert.equal(R.listBatches().length, 0);
  assert.ok(held().every((p) => !full(p)), "both temporary files emptied");
});

assert.ok(paid > 0);
console.log(`\n${passed} passed${process.exitCode ? ", FAILURES" : ""}`);
process.exit(process.exitCode ?? 0);
