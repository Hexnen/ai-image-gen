// 2026-12-14 (owner): a depth map is "outdated" when its picture's FILE was written after the map's file, the portrait's
// and the token's by one rule, on the board cell and in the character's tree. The real columns (aigen-columns.mjs) over
// the real depth index (its lookup gives no time of its own), with stubbed file times (HEAD Last-Modified). Node, no
// Foundry. Run from the module folder: node dev/test-depth-outdated.mjs
import assert from "node:assert/strict";
import fs from "node:fs";

class Field { constructor(o) { this.o = o; } }
const TYPE = "invincible.Actor.superhero";
const PORTRAIT = "worlds/x/kid.webp", TOKEN = "worlds/x/kid token.webp", UNFRAMED = "worlds/x/kid-bare.webp", FRAMED = "worlds/x/kid-framed.webp";
const mapOf = (p) => `${p.replace(/\.webp$/, "")}_depth.png`;
const index = { v: 1, list: [PORTRAIT, TOKEN, UNFRAMED].map((k) => ({ k, d: mapOf(k), f: "png16", m: null, s: 0, t: 1, r: 1 })) };
let times = {};   // decoded Data path -> ms
const heads = [];
globalThis.fetch = async (url, init) => {
  assert.equal(init?.method, "HEAD");
  const path = decodeURIComponent(String(url).replace("/route/", ""));
  heads.push(path);
  return { ok: path in times, headers: new Headers(path in times ? { "last-modified": new Date(times[path]).toUTCString() } : {}) };
};
globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.foundry = {
  data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field, ArrayField: Field, SchemaField: Field } },
  utils: { getRoute: (p) => `/route/${p}`, randomID: () => "id", debounce: (f) => f, deepClone: (x) => structuredClone(x), mergeObject: (a, b) => ({ ...a, ...b }), escapeHTML: (s) => s },
  applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (B) => B, DialogV2: {} }, instances: new Map(), apps: { FilePicker: { implementation: { browse: async () => ({ files: [] }) } } } }
};
const settings = { depthIndex: index, imageTypes: { [TYPE.replaceAll(".", "|")]: { depth: { enabled: true } } } };
const types = { [TYPE]: { depth: { enabled: true } } };
globalThis.game = {
  settings: { get: (m, k) => (k === "imageTypes" ? types : settings[k]), set: async () => {}, register() {} },
  user: { isGM: true, id: "gm", can: () => true }, users: [], system: { id: "invincible" }, i18n: { lang: "en", has: () => false, localize: (k) => k, format: (k) => k },
  modules: new Map(), actors: new Map(), folders: [], scenes: []
};
globalThis.ui = { notifications: { info() {}, warn() {}, error() {} } };
globalThis.Hooks = { on() {}, once() {}, off() {}, callAll() {} };
globalThis.window = { addEventListener() {} };

const { createRegistry, cellStatus } = await import("../scripts/readiness/registry.mjs");
const { registerAigenColumns, fileTime } = await import("../scripts/readiness/aigen-columns.mjs");
const { actorTree } = await import("../scripts/readiness/tree-nodes.mjs");
const { FRAME_FLAG, makeFrameFlag } = await import("../scripts/parallax/token-frame-core.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const registry = createRegistry();
registerAigenColumns(registry);
const columns = [registry.get("depth"), registry.get("parallax")];
const actorWith = (token) => ({
  uuid: "Actor.kid", name: "Kid", type: "superhero", documentName: "Actor", img: PORTRAIT, prototypeToken: token, flags: {}, getFlag: () => undefined
});
const plain = () => actorWith({ texture: { src: TOKEN }, flags: {} });
const framed = () => actorWith({
  texture: { src: FRAMED },
  flags: { "moinens-ai-gen": { [FRAME_FLAG]: makeFrameFlag({ src: FRAMED, image: UNFRAMED, map: { ax: 1, bx: 0, ay: 1, by: 0 } }) } }
});
const OLD = Date.parse("2026-01-01T10:00:00Z"), MID = OLD + 60_000, NEW = MID + 60_000;
const allAt = (t) => Object.fromEntries([PORTRAIT, TOKEN, UNFRAMED, FRAMED].flatMap((p) => [[p, t], [mapOf(p), MID]]));

/** The board cell's statuses, checked against the tree's nodes built from the same registry. */
async function states(actor) {
  const statuses = new Map();
  for (const c of columns) statuses.set(c.key, await cellStatus(c, actor, { recipe: null }));
  const nodes = await actorTree(actor, { row: { recipe: null }, columns, statuses, priced: false });
  for (const c of columns) {
    const n = nodes.find((x) => x.key === c.key), s = statuses.get(c.key);
    assert.deepEqual([n.state, n.title, n.gap], [s.state, s.title, ["missing", "stale", "error"].includes(s.state)], `tree = table for ${c.key}`);
  }
  return Object.fromEntries([...statuses].map(([k, s]) => [k, s]));
}

await test("maps newer than their pictures: both ready", async () => {
  times = allAt(OLD);
  for (const a of [plain(), framed()]) {
    const s = await states(a);
    assert.deepEqual([s.depth.state, s.parallax.state], ["ready", "ready"]);
  }
});

await test("the token file rewritten after its map: token depth outdated, portrait depth untouched", async () => {
  times = { ...allAt(OLD), [TOKEN]: NEW };
  const s = await states(plain());
  assert.deepEqual([s.depth.state, s.parallax.state, s.parallax.title], ["ready", "stale", "AIIMG.Ready.Tip.parallaxOld"]);
});

await test("the portrait file rewritten after its map: portrait depth outdated by the same rule", async () => {
  times = { ...allAt(OLD), [PORTRAIT]: NEW };
  const s = await states(plain());
  assert.deepEqual([s.depth.state, s.depth.title, s.parallax.state], ["stale", "AIIMG.Ready.Tip.depthOld", "ready"]);
});

await test("a framed token's map belongs to the unframed picture: its rewrite counts, the framed file's does not", async () => {
  times = { ...allAt(OLD), [FRAMED]: NEW };
  heads.length = 0;
  assert.equal((await states(framed())).parallax.state, "ready");
  assert.ok(heads.includes(UNFRAMED) && !heads.includes(FRAMED), "only the unframed picture's time is read");
  times = { ...allAt(OLD), [UNFRAMED]: NEW };
  assert.equal((await states(framed())).parallax.state, "stale");
});

await test("an unknown file time never makes a map outdated; URLs are not asked", async () => {
  times = { [TOKEN]: NEW, [PORTRAIT]: NEW };   // the maps' times are unknown
  const s = await states(plain());
  assert.deepEqual([s.depth.state, s.parallax.state], ["ready", "ready"]);
  heads.length = 0;
  assert.equal(await fileTime("https://example.test/a.webp"), 0);
  assert.equal(await fileTime(""), 0);
  assert.equal(heads.length, 0);
});

await test("the two columns are named apart in both languages", () => {
  for (const [lang, a, b] of [["pl", "Głębia portretu", "Głębia żetonu"], ["en", "Portrait depth", "Token depth"]]) {
    const j = JSON.parse(fs.readFileSync(new URL(`../lang/${lang}.json`, import.meta.url), "utf8"));
    assert.equal(j["AIIMG.Ready.Col.depth"], a);
    assert.equal(j["AIIMG.Ready.Col.parallax"], b);
    assert.ok(j["AIIMG.Ready.Tip.parallaxOld"]);
  }
});

console.log(`${passed} depth-outdated tests passed`);
