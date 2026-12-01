// node dev/test-render-race.mjs: D200, a window whose async work (UpscaleApp's prepare) finishes while its FIRST render is
// still building must show the result. Before D200 every window re-rendered with `if (this.rendered) this.render()`, but
// `rendered` is false while any render builds (the first one loads its template after _prepareContext read the old
// state), so the result was dropped and the Upscale window stayed on "Reading the image…" until something else rendered.
//
// The fake ApplicationV2 below copies Foundry v14's render life-cycle (client/applications/api/application.mjs #render):
// one semaphore for render/close, `isFirstRender && !force` = no-op, _prepareContext awaited BEFORE the state becomes
// RENDERING, the template awaited while RENDERING, RENDERED only after the HTML is in. The real UpscaleApp is loaded on
// top of it; only scripts/upscale/upscale-flow.mjs's image work is stubbed (dev/fixtures/render-race/).
import assert from "node:assert/strict";
import { register } from "node:module";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const mod = path.resolve(here, "..");
const stubUrl = pathToFileURL(path.join(here, "fixtures/render-race/upscale-flow-stub.mjs")).href;

// redirect UpscaleApp's import of the flow to the stub (the stub itself imports the real one with "?real")
register(`data:text/javascript,${encodeURIComponent(`
  export async function resolve(spec, ctx, next) {
    const r = await next(spec, ctx);
    if (r.url.endsWith("/scripts/upscale/upscale-flow.mjs") && !String(ctx.parentURL).includes("render-race")) return { ...r, url: ${JSON.stringify(stubUrl)} };
    return r;
  }`)}`);

let pass = 0, fail = 0;
const t = async (name, fn) => {
  try { await fn(); pass++; console.log("ok", name); }
  catch (e) { fail++; gate.open = null; console.log("FAIL", name, "\n    ", String(e?.message ?? e).split("\n")[0]); }
};
const tick = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

// ---------- the Foundry v14 render life-cycle, faithfully ----------
const STATES = Object.freeze({ ERROR: -3, CLOSING: -2, CLOSED: -1, NONE: 0, RENDERING: 1, RENDERED: 2 });
const instances = new Map();
class Semaphore {
  #chain = Promise.resolve();
  add(fn, ...args) { const p = this.#chain.then(() => fn(...args)); this.#chain = p.catch(() => {}); return p; }
}
const gate = { open: null };   // while set, _renderHTML waits on it (the template load of a first render)
class FakeApplicationV2 {
  static RENDER_STATES = STATES;
  static DEFAULT_OPTIONS = {};
  #state = STATES.NONE;
  #semaphore = new Semaphore();
  constructor(options = {}) { this.options = options; this.id = options.id ?? "app"; this.contexts = []; this.element = null; }
  get rendered() { return this.#state === STATES.RENDERED; }
  get state() { return this.#state; }
  render(options = {}) { if (typeof options === "boolean") options = { force: options }; return this.#semaphore.add(this.#render.bind(this), options); }
  async #render(options) {
    options.isFirstRender = this.#state <= STATES.NONE;
    if (options.isFirstRender && !options.force) return this;
    const context = await this._prepareContext(options);
    this.#state = STATES.RENDERING;
    if (options.isFirstRender) this.element = { addEventListener() {}, querySelector() { return null; } };
    await this._renderHTML(context, options);
    this.contexts.push(context);
    if (options.isFirstRender) instances.set(this.id, this);
    this.#state = STATES.RENDERED;
    if (options.isFirstRender) await this._onFirstRender?.(context, options);
    await this._onRender?.(context, options);
    return this;
  }
  async _renderHTML() { if (gate.open) await gate.open; }
  close() { return this.#semaphore.add(async () => { if (this.#state <= STATES.NONE) { this.#state = STATES.CLOSED; return this; } this.#state = STATES.CLOSING; await this._onClose?.({}); instances.delete(this.id); this.#state = STATES.CLOSED; return this; }); }
}

// ---------- globals the module needs in node ----------
const F = new Proxy(function () {}, { get: (_, k) => (k === "prototype" ? {} : F), construct: () => ({}), apply: () => F });
globalThis.foundry = {
  applications: { api: { ApplicationV2: FakeApplicationV2, HandlebarsApplicationMixin: (c) => c, DialogV2: {} }, instances },
  data: { fields: F }, abstract: { DataModel: class {} },
  utils: { hasProperty: () => false, getProperty: () => "", getRoute: (p) => p, debounce: (fn) => fn, escapeHTML: (s) => s }
};
globalThis.game = { user: { isGM: true }, i18n: { lang: "en", localize: (k) => k, format: (k) => k, has: () => false }, settings: { get: () => undefined }, modules: new Map() };
globalThis.Hooks = { on: () => 1, off: () => {}, once: () => 1, callAll: () => {} };
globalThis.CONFIG = {};
globalThis.ui = { notifications: { warn() {}, info() {} } };

const { rerender } = await import("../scripts/ui-kit/util.mjs");   // undefined before D200: that check fails alone
const { UpscaleApp } = await import("../scripts/upscale/upscale-app.mjs");
const ctl = globalThis.__renderRace;

const fakePrep = () => ({
  src: "a.webp", current: "a.webp", srcW: 512, srcH: 512, alpha: false, cfg: { provider: "openai" }, opts: undefined, state: null, resumable: false,
  plan: { ok: true, out: { width: 1024, height: 1024, scale: 2, gain: 2, capped: false }, tiles: [{}], cols: [0], rows: [0], T: 512, O: 0, R: 1024, passes: 1 }
});
const target = (n) => ({ doc: { uuid: `Actor.r${n}`, documentName: "Actor", getFlag: () => null }, field: "img", typeKey: "pc", kind: "image", flag: "upscale", name: "Hero" });

// ---------- the bug: prepare done while the first render builds ----------
await t("UpscaleApp: prepare finishing during the first render is shown (not stuck on 'Reading the image')", async () => {
  let release; gate.open = new Promise((r) => { release = r; });
  const w = new UpscaleApp({ target: target(1), id: "up-1" });
  w.render({ force: true });
  await tick();                       // the first render read its context (preparing) and waits on its template
  assert.equal(w.state, STATES.RENDERING);
  ctl.resolvePrepare(fakePrep());     // the image is read: fast prepare, before the first render is in
  await tick();
  release(); gate.open = null;
  await tick();
  assert.equal(w.contexts[0].preparing, true, "the first render showed the spinner");
  assert.equal(w.contexts.at(-1).preparing, false, "the window still says 'Reading the image…' after prepare finished");
  assert.ok(w.contexts.at(-1).facts, "plan facts are shown");
  await w.close();
});

await t("UpscaleApp: a prepare error during the first render is shown too", async () => {
  let release; gate.open = new Promise((r) => { release = r; });
  const w = new UpscaleApp({ target: target(2), id: "up-2" });
  w.render({ force: true });
  await tick();
  ctl.rejectPrepare(new Error("no image"));
  await tick();
  release(); gate.open = null;
  await tick();
  assert.equal(w.contexts.at(-1).preparing, false);
  assert.match(w.contexts.at(-1).error, /no image/);
  await w.close();
});

await t("UpscaleApp: prepare finishing after the first render still updates (unchanged path)", async () => {
  const w = new UpscaleApp({ target: target(3), id: "up-3" });
  await w.render({ force: true });
  assert.equal(w.contexts.at(-1).preparing, true);
  ctl.resolvePrepare(fakePrep());
  await tick();
  assert.equal(w.contexts.at(-1).preparing, false);
  await w.close();
});

await t("UpscaleApp: prepare finishing after close does not reopen the window", async () => {
  const w = new UpscaleApp({ target: target(4), id: "up-4" });
  await w.render({ force: true });
  const n = w.contexts.length;
  await w.close();
  ctl.resolvePrepare(fakePrep());
  await tick();
  assert.equal(w.state, STATES.CLOSED);
  assert.equal(w.contexts.length, n);
});

// ---------- the shared helper ----------
await t("rerender: queues behind a render in flight, no-op for never-opened / closed windows", async () => {
  class A extends FakeApplicationV2 { v = 0; async _prepareContext() { return { v: this.v }; } }
  const never = new A({ id: "n" });
  await rerender(never);
  assert.equal(never.state, STATES.NONE); assert.equal(never.contexts.length, 0);

  let release; gate.open = new Promise((r) => { release = r; });
  const a = new A({ id: "a" });
  a.render({ force: true });
  await tick();
  a.v = 1; rerender(a);                 // the result lands while the first render builds
  release(); gate.open = null;
  await tick();
  assert.deepEqual(a.contexts.map((c) => c.v), [0, 1]);

  await a.close();
  a.v = 2; await rerender(a);
  assert.equal(a.state, STATES.CLOSED); assert.equal(a.contexts.length, 2);
  assert.equal(rerender(null), undefined);
});

// ---------- the same pattern elsewhere ----------
await t("no window re-renders after async work behind a `rendered` guard (D200)", () => {
  const bad = [];
  const walk = (dir) => {
    for (const f of readdirSync(dir)) {
      const p = path.join(dir, f);
      if (statSync(p).isDirectory()) { if (f !== "shared") walk(p); continue; }   // scripts/shared/*: synced copies, see D200 note
      if (!f.endsWith(".mjs")) continue;
      readFileSync(p, "utf8").split(/\r?\n/).forEach((line, i) => {
        if (/\.rendered\b[^;]*\)\s*(?:await\s+)?(?:this|app)\.render\(\s*\)|\.rendered\s*\?\s*this\.render\(\)/.test(line)) bad.push(`${path.relative(mod, p)}:${i + 1}`);
      });
    }
  };
  walk(path.join(mod, "scripts"));
  assert.deepEqual(bad, [], "use rerender(app) from ui-kit/util.mjs");
});

console.log(`${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
