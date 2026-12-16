// A scene's splash pictures: the pure rules (scripts/splash/splash-core.mjs) and the wiring (entry, tile, lang keys).
// Run from the module folder: node dev/test-splash.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import * as S from "../scripts/splash/splash-core.mjs";
import { tileState } from "../scripts/scene/scene-tile-core.mjs";
import { hubGroupOf } from "../scripts/hub-model.mjs";
import { MODULE_ID } from "../scripts/constants.mjs";
import { MAP_REFERENCE_SENTENCE } from "../scripts/scene/scene-gen-plan.mjs";

let passed = 0;
const test = (name, fn) => {
  try { fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const scene = (splash, other = {}) => ({ name: "Bunker", flags: { ...(splash ? { [MODULE_ID]: { splash } } : {}), ...other } });
const item = (id, more = {}) => ({ id, path: `w/${id}.webp`, sketch: `w/${id}-sketch.webp`, style: "comic", created: 1, ...more });

test("styles: several, unique, a default that is one of them; the setting's choices are lang keys", () => {
  assert.ok(S.SPLASH_STYLES.length >= 4);
  assert.equal(new Set(S.SPLASH_STYLES.map((s) => s.id)).size, S.SPLASH_STYLES.length);
  assert.ok(S.splashStyle(S.SPLASH_STYLE_DEFAULT));
  assert.equal(S.splashStyle("nope"), null);
  assert.equal(S.styleChoices().noir, "AIIMG.Splash.Style.noir");
});

test("description: the GM's words or the scene's name, then the style; the map sentence only with a reference", () => {
  assert.equal(S.splashDescription("  A flooded   bunker. ", "", "X"), "A flooded bunker");
  assert.match(S.splashDescription("", "noir", "Bunker"), /^the place called "Bunker"\. Art style: a noir comic panel/);
  assert.equal(S.splashTemplate(S.SPLASH_PROMPT, false), null);
  assert.ok(S.splashTemplate(S.SPLASH_PROMPT, true).endsWith(MAP_REFERENCE_SENTENCE));
  assert.ok(S.SPLASH_PROMPT.includes("{description}"));
});

test("record: the first picture plays, later ones wait; a picture is added once", () => {
  const a = S.withSplash(S.splashRecord(scene()), item("a"));
  assert.equal(a.current, "a");
  const b = S.withSplash(a, item("b"));
  assert.deepEqual([b.items.length, b.current], [2, "a"]);
  assert.equal(S.withSplash(b, item("b")), null);
  assert.equal(S.withSplash(b, item("c", { path: "w/a.webp" })), null);
});

test("record: a click chooses, a click on the chosen one turns it off and a new picture leaves it off", () => {
  let r = S.withSplash(S.withSplash(S.splashRecord(scene()), item("a")), item("b"));
  r = S.toggledSplash(r, "b");
  assert.equal(S.currentSplash(r).id, "b");
  r = S.toggledSplash(r, "b");
  assert.equal(S.currentSplash(r), null);
  r = S.withSplash(r, item("c"));
  assert.equal(r.current, "");
});

test("record: removing the chosen one picks no other; removing another keeps the choice", () => {
  const r = { items: [item("a"), item("b")], current: "a" };
  assert.deepEqual(S.withoutSplash(r, "a"), { items: [item("b")], current: "" });
  assert.equal(S.withoutSplash(r, "b").current, "a");
});

test("own reveal settings: the picture's replace the default; without a sketch the pencil pass stays off", () => {
  const config = { effectId: "watercolor", intro: { enabled: true, seconds: 6, colorAt: 80 } };
  const rec = { items: [{ id: "a", path: "a.webp", sketch: "a-s.webp" }, { id: "b", path: "b.webp", sketch: "" }], current: "a" };
  const scene = (r) => ({ name: "S", flags: { [MODULE_ID]: { splash: r } } });
  const next = S.withSplashConfig(rec, "a", config);
  assert.equal(next.current, "a");
  assert.deepEqual(S.entryReveal(scene(next)).config, config);
  assert.equal(next.items[1].config, undefined);
  assert.equal(S.entryReveal(scene(rec)).config, S.SPLASH_REVEAL);
  assert.equal(S.entryReveal(scene({ ...S.withSplashConfig(rec, "b", config), current: "b" })).config.intro.enabled, false);
  assert.equal(S.withSplashConfig(rec, "gone", config), null);
});

test("on entry: the chosen picture as an 'activate' transition; nothing chosen = nothing", () => {
  assert.equal(S.entryReveal(scene()), null);
  assert.equal(S.entryReveal(scene({ items: [item("a")], current: "" })), null);
  const r = S.entryReveal(scene({ items: [item("a")], current: "a" }));
  assert.deepEqual([r.paintedUrl, r.sketchUrl, r.trigger, r.config.intro.enabled], ["w/a.webp", "w/a-sketch.webp", "activate", true]);
  const blank = S.entryReveal(scene({ items: [item("a", { sketch: "" })], current: "a" }));
  assert.deepEqual([blank.sketchUrl, blank.config.intro.enabled], [S.BLANK_SKETCH, false]);
});

test("entry state: no module / old module / the scene's own reveal / ok", () => {
  const mod = { active: true, api: { sceneHook: "h" } };
  assert.equal(S.entryState(scene(), undefined), "no-module");
  assert.equal(S.entryState(scene(), { active: false }), "no-module");
  assert.equal(S.entryState(scene(), { active: true, api: {} }), "old");
  assert.equal(S.entryState(scene(null, { "sketch-reveal": { enabled: true } }), mod), "own");
  assert.equal(S.entryState(scene(null, { "sketch-reveal": { enabled: false, presetId: "x" } }), mod), "ok");
});

test("pencil sketch: flat areas are white, an edge leaves a dark line, the input is not changed", () => {
  const w = 40, h = 10, px = new Uint8ClampedArray(4 * w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) px.set([x < 20 ? 40 : 200, x < 20 ? 40 : 200, x < 20 ? 40 : 200, 0], 4 * (y * w + x));
  const before = px.slice();
  const out = S.pencilSketch(px, w, h);
  const at = (x) => out[4 * (5 * w + x)];
  assert.equal(at(2), 255);
  assert.equal(at(37), 255);
  assert.ok(at(19) < 128, `edge ${at(19)}`);
  assert.equal(out[3], 255);
  assert.deepEqual(px, before);
});

test("the tile counts the pictures; the default style has its own hub group", () => {
  assert.equal(tileState(scene({ items: [item("a"), item("b")] })).splashes, 2);
  assert.equal(hubGroupOf(S.SPLASH_STYLE_SETTING), "splash");
});

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
test("wiring: the hook on every client, the jobs for the GM, the button before the cog, nothing written to Sketch Reveal", () => {
  const main = read("scripts/module.mjs");
  assert.match(main, /registerSplashEntry\(\);/);
  assert.match(main, /registerSplashJobs\(\);/);
  const tile = read("scripts/scene/scene-tile.mjs");
  assert.ok(tile.indexOf("SPLASH, state)") < tile.indexOf('control("config"'));
  const src = read("scripts/splash/splash.mjs");
  assert.match(src, /Hooks\.on\("sketchReveal\.resolveScene"/);
  assert.doesNotMatch(src, /flags\.sketch-reveal/);
  assert.match(src, /resume: \{ apply: SPLASH_APPLY_ID/);
});
test("lang: every Splash key in EN and PL", () => {
  const keys = new Set(S.SPLASH_STYLES.map((s) => S.styleNameKey(s.id)));
  for (const f of ["scripts/splash/splash.mjs", "scripts/scene/scene-tile.mjs", "scripts/settings.mjs"]) {
    for (const m of read(f).matchAll(/"(AIIMG\.(?:Splash|Settings\.SplashStyle)\.[\w.]+)"/g)) keys.add(m[1]);
  }
  for (const s of ["no-module", "old", "own"]) keys.add(`AIIMG.Splash.Entry.${s}`);
  keys.add("AIIMG.Hub.Group.splash");
  for (const lang of ["en", "pl"]) {
    const d = JSON.parse(read(`lang/${lang}.json`));
    for (const k of keys) assert.ok(d[k], `${lang}: ${k}`);
  }
});

// api.splash: the window's own run without the picker (Foundry globals faked; the provider is a hook: nothing is sent)
const notes = [], written = [], asked = [], sent = [];
globalThis.ui = { notifications: { info: (m) => notes.push(m), warn: (m) => notes.push(m), error: (m) => notes.push(m) } };
globalThis.foundry = { utils: { randomID: () => "job1", escapeHTML: (s) => String(s) }, data: { fields: new Proxy({}, { get: () => class {} }) } };
globalThis.game = {
  user: { isGM: true }, i18n: { localize: (k) => k, format: (k) => k },
  settings: { get: (mod, k) => (k === S.SPLASH_STYLE_SETTING ? "painted" : {}), settings: new Map() },
  modules: { get: () => ({ api: { estimateGeneration: (a) => { asked.push(a); return { hasKey: true, canBatch: true, perImage: 0.06 }; } } }) }
};
const { splashApi, splashTestHooks } = await import("../scripts/splash/splash.mjs");
const live = { uuid: "Scene.x", name: "Bunker", flags: { [MODULE_ID]: { sceneDescription: "Wet concrete" } },
  levels: { contents: [] }, initialLevel: { id: "l", background: { src: "w/map.webp" }, flags: {} },
  async update(ch) { written.push(ch); this.flags[MODULE_ID].splash = ch[`flags.${MODULE_ID}.splash`]; } };
splashTestHooks.sketch = async () => "w/sketch.webp";

const nano = { style: "noir", provider: "gemini", model: "gemini-nano-banana-3", thinkingLevel: "medium", tier: "2K", shape: "16:9" };
splashTestHooks.generate = async (o) => { sent.push(o); return { path: "w/new.webp", settle: async () => sent.push("settled") }; };
const ok = await splashApi.generate(live, nano);
test("api.splash: the window's run, no picker: model, size, thinking, map, saved to the scene's list", () => {
  assert.equal(ok.error, null);
  assert.deepEqual([ok.item.path, ok.item.sketch, ok.item.style], ["w/new.webp", "w/sketch.webp", "noir"]);
  const o = sent[0];
  assert.deepEqual([o.pick, o.count, o.provider, o.model, o.thinkingLevel, o.imageSize], [false, 1, "gemini", "gemini-nano-banana-3", "medium", "2K"]);
  assert.ok(Math.abs(o.aspectRatio - 16 / 9) < 1e-9);
  assert.deepEqual(o.refs, ["w/map.webp"]);
  assert.match(o.description, /^Wet concrete\. Art style: a noir/);
  assert.ok(o.promptTemplate === undefined || o.promptTemplate.endsWith(MAP_REFERENCE_SENTENCE));
  assert.equal(o.resume.payload.sceneUuid, "Scene.x");
  assert.equal(sent[1], "settled");
  assert.equal(written.length, 1);
  assert.deepEqual([asked.at(-1).imageSize, asked.at(-1).refsCount], ["2K", 1]);
});
splashTestHooks.generate = async () => { throw new Error("provider down"); };
const bad = await splashApi.generate(live, nano);
test("api.splash: a failed run answers with the reason and writes nothing", () => {
  assert.equal(bad.item, null);
  assert.equal(bad.error.message, "provider down");
  assert.equal(written.length, 1);
});

splashTestHooks.submit = async (o) => { sent.push(o); return { id: "b1" }; };
const batched = await splashApi.generate(live, { ...nano, run: "batch" });
test("api.splash: Batch goes through the window's batch path with the same choices; nothing is written yet", () => {
  assert.deepEqual([batched.error, batched.item.id], [null, "b1"]);
  const o = sent.at(-1), it = o.items[0];
  assert.deepEqual([o.apply, o.model, o.thinkingLevel, o.imageSize], [`${MODULE_ID}.splash`, "gemini-nano-banana-3", "medium", "2K"]);
  assert.deepEqual([it.refs, it.payload.sceneUuid, it.payload.styleId], [["w/map.webp"], "Scene.x", "noir"]);
  assert.equal(asked.at(-1).mode, "batch");
  assert.equal(written.length, 1);
});
{
  const rec = (id, status, job, more = {}) => ({ id, status, createdAt: 1, items: [{ id: `${job}-0`, meta: { apply: `${MODULE_ID}.splash`, payload: { jobId: job, sceneUuid: "Scene.x", styleId: "noir" } } }], ...more });
  const slots = [rec("a", "pending", "j-wait"), rec("b", "done", "j-done"), rec("c", "pending", live.flags[MODULE_ID].splash.items[0].id)];
  const get = game.settings.get;
  game.settings.get = (mod, k) => (/^batch\.\d+$/.test(k) ? slots[Number(k.split(".")[1])] ?? {} : get(mod, k));
  const waiting = splashApi.pending(live);
  game.settings.get = get;
  test("api.splash: pending lists a scene's batches still out, not finished or already listed ones", () => {
    assert.deepEqual(waiting.map((p) => [p.batch, p.job, p.style, p.status]), [["a", "j-wait", "noir", "waiting"]]);
  });
}

console.log(`${passed} passed`);
