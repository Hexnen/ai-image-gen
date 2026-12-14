// The "Gotowość" board's paid paths and its window behaviour, with mocked providers (fake keys, no network): the board's
// portrait / token runs send the character sheet by the generate dialog's rule, one click question at a time, a cell
// taken while the GM read the confirm starts nothing, and a re-render keeps the caret.
// Run from the module folder: node dev/test-readiness-runs.mjs
import assert from "node:assert/strict";

class Field { constructor(o) { this.o = o; } }
const TYPE = "invincible.Actor.superhero";
const settings = { "apiKey.openai": "sk-test-0000", "apiKey.gemini": "g-test-0000", optimizeImages: false };
let types = {};
const stored = new Map();
let confirms = 0, answer = async () => false;
const notes = [];
globalThis.localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, String(v)), removeItem: (k) => stored.delete(k) };
globalThis.foundry = {
  data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field, ArrayField: Field, SchemaField: Field } },
  utils: { getRoute: (p) => `http://test.localhost/${p}`, randomID: () => Math.random().toString(36).slice(2, 12), debounce: (f) => f, deepClone: (x) => structuredClone(x), mergeObject: (a, b) => ({ ...a, ...b }), escapeHTML: (s) => s },
  applications: {
    api: {
      ApplicationV2: class { constructor() {} render() { return Promise.resolve(this); } },
      HandlebarsApplicationMixin: (B) => B,
      DialogV2: { confirm: async () => { confirms++; return answer(); }, wait: async () => null }
    },
    instances: new Map(),
    apps: { FilePicker: { implementation: { upload: async (s, dir, file) => ({ path: `${dir}/${file.name}` }), createDirectory: async () => {} } } }
  }
};
const actors = new Map();
globalThis.game = {
  settings: { get: (m, k) => (k === "imageTypes" ? types : settings[k]), set: async (m, k, v) => { if (k === "imageTypes") types = v; }, register() {} },
  user: { isGM: true, id: "gm", update: async () => {} }, users: [], system: { id: "invincible" }, i18n: { lang: "en", has: () => false, localize: (k) => k, format: (k) => k },
  actors: { get: (id) => actors.get(id) }, modules: new Map(), folders: [], scenes: []
};
globalThis.ui = { notifications: { info() {}, warn: (m) => notes.push(m), error: (m) => notes.push(m) } };
globalThis.Hooks = { on() {}, once() {}, off() {}, callAll() {} };
globalThis.fromUuid = async (uuid) => actors.get(String(uuid).split(".").pop()) ?? null;
globalThis.window = { innerWidth: 1400, innerHeight: 900, addEventListener() {} };
const noise = []; console.warn = (...a) => noise.push(a); console.error = (...a) => noise.push(a);
const fail = (...a) => process.stderr.write(a.map((x) => (x?.stack ?? String(x))).join(" ") + "\n");

const { createRegistry } = await import("../scripts/readiness/registry.mjs");
const { registerAigenColumns } = await import("../scripts/readiness/aigen-columns.mjs");
const { ReadinessApp } = await import("../scripts/readiness/board-app.mjs");
const { saveTypePrefs } = await import("../scripts/dialog-prefs.mjs");
const { configKeyFor } = await import("../scripts/history-core.mjs");
const { keepFocus } = await import("../scripts/ui-kit/util.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { fail(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const png = (mark) => new Blob([PNG, new Uint8Array([mark])], { type: "image/png" });
const B64 = Buffer.from(PNG).toString("base64");
const PORTRAIT = "worlds/x/kid.webp", SHEET = "ai-image-gen/_charref/sheet.webp";
const FILES = { [PORTRAIT]: 1, [SHEET]: 6 };
let sent = [];
globalThis.fetch = async (url, init) => {
  const u = String(url);
  for (const [p, m] of Object.entries(FILES)) if (u === `http://test.localhost/${p}`) return new Response(png(m), { status: 200 });
  if (u.startsWith("http://test.localhost/")) return new Response("nope", { status: 404 });
  sent.push({ url: u, init });
  return new Response(JSON.stringify({ data: [{ b64_json: B64 }] }), { status: 200, headers: { "content-type": "application/json" } });
};
/** The marker bytes of the images of one OpenAI request, in the order sent, and its prompt. */
async function requestOf(call) {
  const body = call.init.body;
  if (typeof body === "string") return { marks: [], prompt: JSON.parse(body).prompt };
  const marks = [];
  for (const [k, v] of body.entries()) if (k.startsWith("image")) { const a = new Uint8Array(await v.arrayBuffer()); marks.push(a[a.length - 1]); }
  return { marks, prompt: String(body.get("prompt")) };
}

function makeActor(id, flag = null) {
  const a = {
    id, uuid: `Actor.${id}`, documentName: "Actor", type: "superhero", name: "Kid", img: PORTRAIT, system: {},
    prototypeToken: { texture: { src: PORTRAIT } }, flags: flag ? { "moinens-ai-gen": { charRef: flag } } : {},
    getFlag: (m, k) => a.flags[m]?.[k], update: async () => {}, setFlag: async () => {}, constructor: { DEFAULT_ICON: "icons/svg/mystery-man.svg" }
  };
  actors.set(id, a);
  return a;
}

const registry = createRegistry();
registerAigenColumns(registry);
const column = (k) => registry.get(k);
const run = async (actor, key) => {
  const [spec] = column(key).plan(actor, null, { description: () => "a boy hero" });
  sent = [];
  await column(key).run([{ ...spec, id: "j1" }]);
  assert.equal(sent.length, 1, "one provider request");
  return { spec, ...(await requestOf(sent[0])) };
};
const withSheet = { path: SHEET, versions: [{ path: SHEET }] };

// H1: the tree says the sheet goes with the portrait, so the board's run must really send it
await test("board Generate on Portrait sends the character sheet, names it in the prompt and prices it", async () => {
  const bare = await run(makeActor("a1"), "portrait");
  assert.deepEqual(bare.marks, []);
  const r = await run(makeActor("a2", withSheet), "portrait");
  assert.deepEqual(r.marks, [6]);
  assert.match(r.prompt, /character reference sheet/);
  assert.ok(r.spec.est.cost > bare.spec.est.cost, "the sheet is in the price");
});

await test("board token run with a sheet: the portrait goes first as the subject (never called a style reference), then the sheet", async () => {
  const plain = await run(makeActor("a3"), "token");
  assert.deepEqual(plain.marks, [1]);
  const r = await run(makeActor("a4", withSheet), "token");
  assert.deepEqual(r.marks, [1, 6]);
  assert.match(r.prompt, /Image 1 is the subject/);
  assert.match(r.prompt, /Image 2 is a character reference sheet/);
  assert.doesNotMatch(r.prompt, /style reference only/);
});

await test("no sheet in the request when switched off for the type in Generate, or for the actor", async () => {
  saveTypePrefs(configKeyFor(TYPE, "portrait"), { sheetRef: false });
  assert.deepEqual((await run(makeActor("a5", withSheet), "portrait")).marks, []);
  saveTypePrefs(configKeyFor(TYPE, "portrait"), { sheetRef: true });
  assert.deepEqual((await run(makeActor("a6", { ...withSheet, use: false }), "portrait")).marks, []);
});

// H2: the board's own window, one fake column (free, so no limit dialog)
function board(actor, state = () => "missing") {
  const col = { key: "portrait", module: "moinens-ai-gen", status: async () => ({ state: state() }), open() {},
    plan: async () => [{ column: "portrait", actorUuid: actor.uuid, actorName: actor.name, count: 1, mode: "fast", tier: "type", deps: [], label: "one", est: { cost: 0, low: 0, n: 1 }, params: {} }] };
  game.modules.set("moinens-ai-gen", { api: { readiness: { list: () => [col] } } });
  const app = new ReadinessApp();
  app.focusUuid = actor.uuid;
  app.focusRow = { actorUuid: actor.uuid, actorId: actor.id, name: actor.name, recipe: null };
  app.statuses.set(actor.uuid, new Map([["portrait", { state: "missing" }]]));
  const click = () => ReadinessApp.DEFAULT_OPTIONS.actions.genNode.call(app, {}, { dataset: { cell: `${actor.uuid}|portrait` } });
  return { app, click };
}
const plans = () => [...stored.values()].filter((v) => v.includes('"jobs"')).length;

await test("two clicks on a node's Generate ask once", async () => {
  const { click } = board(makeActor("b1"));
  confirms = 0;
  answer = () => new Promise((res) => setTimeout(() => res(false), 30));
  await Promise.all([click(), click()]);
  assert.equal(confirms, 1);
  await click();
  assert.equal(confirms, 2, "a later click asks again");
});

await test("a cell made while the GM read the confirm starts no plan", async () => {
  let state = "missing";
  const { app, click } = board(makeActor("b2"), () => state);
  notes.length = 0;
  answer = async () => { state = "ready"; return true; };
  await click();
  assert.equal(plans(), 0);
  assert.equal(app.busy, false);
  assert.equal(notes.length, 1);
});

// M5: a re-render (also for an unrelated change) keeps the caret
await test("keepFocus: the same field is focused again with its caret and scroll", () => {
  const field = (start, end) => ({ dataset: { focus: "desc-Actor.x" }, selectionStart: start, selectionEnd: end, selectionDirection: "none", scrollTop: 7, focused: false,
    focus() { this.focused = true; }, setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; } });
  const old = field(4, 9), fresh = field(0, 0);
  fresh.scrollTop = 0;
  let now = old;
  const content = { ownerDocument: { activeElement: old }, contains: (x) => x === now, querySelectorAll: () => [now] };
  const restore = keepFocus(content);
  now = fresh;
  restore();
  assert.deepEqual([fresh.focused, fresh.selectionStart, fresh.selectionEnd, fresh.scrollTop], [true, 4, 9, 7]);
});

console.log(`${passed} passed`);
process.exit(process.exitCode ?? 0);
