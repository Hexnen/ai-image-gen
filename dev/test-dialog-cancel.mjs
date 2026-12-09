// 2026-12-09 live UI check: Foundry's DialogV2 answers a pressed button with its callback's value OR, when that is null /
// undefined, with the button's `action` (dialog.mjs _onSubmit: `callback() ?? button.action`). A Cancel whose callback returned
// null therefore answered "cancel" (truthy) and the depth run window ran the depth anyway. Pins: the shared reader
// (ui-kit/util.mjs dialogObject), the art styles window driven through a fake DialogV2 with that very fallback (Cancel / X never
// save), and a scan of every script: no DialogV2 button callback that returns null / undefined, and the windows whose "go"
// button returns an object read their answer through dialogObject. (The depth run and paint windows are driven in
// test-scene-gen.mjs and test-sketch-batch.mjs.) No Foundry, no network, no paid call. Run: node dev/test-dialog-cancel.mjs
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

class Field { constructor(o) { this.o = o; } }
let saved = null, sets = 0;
/** DialogV2 as Foundry answers: the pressed button's callback value ?? its action; the X (dismissed, rejectClose false) = null. */
const answer = async (buttons, press, form) => {
  if (press === "x") return null;
  const b = buttons.find((x) => x.action === press);
  assert.ok(b, `a "${press}" button`);
  return (await b.callback?.({}, { form }, null)) ?? b.action;
};
let press = "cancel";
const fakeForm = { querySelectorAll: () => [], elements: {} };
globalThis.foundry = {
  data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {},
  applications: { api: { DialogV2: { wait: async ({ buttons }) => answer(buttons, press, fakeForm) } } }
};
globalThis.game = {
  user: { isGM: true },
  settings: { get: () => saved ?? {}, set: async (m, k, v) => { sets++; saved = v; return v; } },
  i18n: { has: () => false, localize: (k) => k, format: (k) => k }
};
globalThis.ui = { notifications: { warn() {}, info() {}, error() {} } };

const { dialogObject } = await import("../scripts/ui-kit/util.mjs");
const { openStyleEditor } = await import("../scripts/sketch/sketch-styles-app.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

await test("dialogObject: a button's object passes; Cancel's fallback action, the X (null), false and other strings do not", async () => {
  const buttons = [{ action: "run", callback: () => ({ engine: "browser" }) }, { action: "cancel", callback: () => null }, { action: "close" }];
  assert.deepEqual(dialogObject(await answer(buttons, "run")), { engine: "browser" });
  assert.equal(await answer(buttons, "cancel"), "cancel", "the fallback itself: Foundry answers the action string");
  assert.equal(dialogObject(await answer(buttons, "cancel")), null);
  assert.equal(dialogObject(await answer(buttons, "close")), null);
  assert.equal(dialogObject(await answer(buttons, "x")), null);
  for (const v of [undefined, null, false, true, 0, "", "ok", "cancel"]) assert.equal(dialogObject(v), null, String(v));
  const arr = [];
  assert.equal(dialogObject(arr), arr);
});

await test("art styles window: Cancel and X save nothing (the string \"cancel\" was saved as the styles before); Save saves", async () => {
  for (const p of ["cancel", "x"]) {
    press = p;
    assert.equal(await openStyleEditor(), false, p);
    assert.equal(sets, 0, `${p}: no settings write`);
  }
  press = "save";
  assert.equal(await openStyleEditor(), true);
  assert.equal(sets, 1);
  assert.equal(typeof saved, "object");
});

// ---------- the whole module ----------
const mod = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const files = [];
(function walk(d) {
  for (const n of readdirSync(d)) {
    const p = path.join(d, n);
    if (statSync(p).isDirectory()) walk(p);
    else if (n.endsWith(".mjs") || n.endsWith(".js")) files.push(p);
  }
})(path.join(mod, "scripts"));

await test("scan: no DialogV2 button callback in scripts/ returns null / undefined / nothing (DialogV2 would answer the action)", () => {
  const bad = [];
  const re = /callback:\s*\(\s*[^)]*\)\s*=>\s*(null|undefined|void\b[^,}]*|\{\s*\})\s*[,}]/g;
  for (const f of files) {
    const s = readFileSync(f, "utf8");
    for (const m of s.matchAll(re)) bad.push(`${path.relative(mod, f)}: ${m[0]}`);
  }
  assert.deepEqual(bad, []);
});

await test("scan: the windows whose go button returns an object read their answer through dialogObject", () => {
  const read = (p) => readFileSync(path.join(mod, p), "utf8");
  assert.match(read("scripts/scene/scene-depth-run.mjs"), /const picked = dialogObject\(await DialogV2\.wait\(\{/);
  assert.match(read("scripts/sketch/sketch-app.mjs"), /if \(!dialogObject\(choice\)\) return null;/);
  assert.match(read("scripts/sketch/sketch-styles-app.mjs"), /if \(!dialogObject\(result\)\) return false;/);
  // every other DialogV2.wait / prompt site compares the answer to action strings, true, or reads fields of an object that a
  // plain action string does not have; a new site with object answers must use dialogObject too
  const sites = [];
  for (const f of files) {
    const s = readFileSync(f, "utf8");
    if (/DialogV2\.(wait|prompt)\(/.test(s) && /callback:\s*\([^)]*\)\s*=>\s*\(\{|return \{ ?name|return readStyleForm/.test(s)) sites.push(path.relative(mod, f).split(path.sep).join("/"));
  }
  const known = ["scripts/config-copy.mjs", "scripts/scene/scene-depth-run.mjs", "scripts/scene/scene-drop.mjs", "scripts/scene/scene-gen.mjs", "scripts/sketch/sketch-app.mjs", "scripts/sketch/sketch-styles-app.mjs"];
  assert.deepEqual(sites.filter((s) => !known.includes(s)), [], "a new window with object answers: check its Cancel and add it here");
});

console.log(`test-dialog-cancel: ${passed} passed`);
