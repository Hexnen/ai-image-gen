// node dev/test-portrait-menu.mjs — the pure parts of the portrait menu (scripts/portrait-menu-core.mjs) + source checks.
import assert from "node:assert/strict";
import fs from "node:fs";
import { menuEntries, layoutOffset, menuPosition, stepIndex, BUILTIN } from "../scripts/portrait-menu-core.mjs";

let failed = 0, passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); } catch (e) { failed++; console.log(`FAIL ${name}\n${e.stack ?? e}`); }
}
const src = (f) => fs.readFileSync(new URL(`../${f}`, import.meta.url), "utf8");
const ids = (l) => l.map((e) => e.id);

await test("menuEntries: everything on, in order", () => {
  assert.deepEqual(ids(menuEntries({ isGM: true, canGenerate: true, upscale: true, realImage: true, isActor: true, hasDepthMap: true, hasHistory: true })), ["generate", "upscale", "depth", "parallax", "history"]);
});
await test("menuEntries: players get nothing (all GM only)", () => {
  assert.deepEqual(menuEntries({ isGM: false, canGenerate: false, upscale: true, realImage: true, isActor: true, hasDepthMap: true, hasHistory: true }), []);
});
await test("menuEntries: depth = actor (old header entry) or type depth on (old button); never without a real image", () => {
  assert.deepEqual(ids(menuEntries({ isGM: true, realImage: true, isActor: true })), ["depth"]);
  assert.deepEqual(ids(menuEntries({ isGM: true, realImage: true, isActor: false, depthOn: false })), []);
  assert.deepEqual(ids(menuEntries({ isGM: true, realImage: true, isActor: false, depthOn: true })), ["depth"]);
  assert.deepEqual(ids(menuEntries({ isGM: true, realImage: false, isActor: true, depthOn: true })), []);
});
await test("menuEntries: parallax only when the lookup said yes (undefined = not known = hidden)", () => {
  assert.deepEqual(ids(menuEntries({ isGM: true, hasDepthMap: undefined })), []);
  assert.deepEqual(ids(menuEntries({ isGM: true, hasDepthMap: false })), []);
  assert.deepEqual(ids(menuEntries({ isGM: true, hasDepthMap: true })), ["parallax"]);
});
await test("menuEntries: generate follows canGenerate alone (locked compendium: depth still offered)", () => {
  assert.deepEqual(ids(menuEntries({ isGM: true, canGenerate: false, realImage: true, isActor: true })), ["depth"]);
});
await test("menuEntries: registered extras slot in by order, no duplicate ids", () => {
  const l = menuEntries({ isGM: true, canGenerate: true, hasHistory: true, extra: [{ id: "x", order: 45, label: "X" }, { id: "generate", order: 1 }, { id: "y" }] });
  assert.deepEqual(ids(l), ["generate", "x", "history", "y"]);
});
await test("BUILTIN labels exist in en and pl", () => {
  for (const lang of ["en", "pl"]) {
    const j = JSON.parse(src(`lang/${lang}.json`));
    for (const e of BUILTIN) assert.ok(j[e.label], `${lang}: ${e.label}`);
    assert.ok(j["AIIMG.PortraitMenu.Button"], `${lang}: button`);
  }
});

// fake layout boxes: offsetLeft/Top are layout pixels (transforms do not change them)
const box = (o) => ({ offsetLeft: 0, offsetTop: 0, clientLeft: 0, clientTop: 0, scrollLeft: 0, scrollTop: 0, offsetParent: null, ...o });
await test("layoutOffset: one step (sibling of the button)", () => {
  const op = box({});
  assert.deepEqual(layoutOffset(box({ offsetLeft: 12, offsetTop: 30, offsetParent: op }), op), { x: 12, y: 30 });
});
await test("layoutOffset: nested positioned parents add borders, subtract their scroll; op's own scroll is not subtracted", () => {
  const op = box({ scrollTop: 500 });
  const mid = box({ offsetLeft: 10, offsetTop: 20, clientLeft: 2, clientTop: 3, scrollTop: 40, offsetParent: op });
  const el = box({ offsetLeft: 5, offsetTop: 100, offsetParent: mid });
  assert.deepEqual(layoutOffset(el, op), { x: 5 + 2 + 10, y: 100 + 3 - 40 + 20 });
});
await test("layoutOffset: op not on the chain -> null", () => {
  const other = box({});
  assert.equal(layoutOffset(box({ offsetParent: other }), box({})), null);
});
await test("menuPosition: under the icon, right edges aligned; flips up without room; clamps into the viewport", () => {
  const vp = { width: 1000, height: 800 };
  assert.deepEqual(menuPosition({ left: 500, top: 100, right: 526, bottom: 126 }, { width: 180, height: 150 }, vp), { left: 346, top: 130, up: false });
  assert.deepEqual(menuPosition({ left: 500, top: 700, right: 526, bottom: 726 }, { width: 180, height: 150 }, vp), { left: 346, top: 546, up: true });
  assert.equal(menuPosition({ left: 10, top: 100, right: 36, bottom: 126 }, { width: 180, height: 150 }, vp).left, 6);
});
await test("stepIndex: arrows wrap, Home/End, other keys -1", () => {
  assert.equal(stepIndex("ArrowDown", -1, 4), 0);
  assert.equal(stepIndex("ArrowDown", 3, 4), 0);
  assert.equal(stepIndex("ArrowUp", 0, 4), 3);
  assert.equal(stepIndex("Home", 2, 4), 0);
  assert.equal(stepIndex("End", 0, 4), 3);
  assert.equal(stepIndex("Enter", 0, 4), -1);
  assert.equal(stepIndex("ArrowDown", 0, 0), -1);
});
await test("source: the old separate entries are gone; the depth header control too", () => {
  const s = src("scripts/sheet-button.mjs");
  assert.ok(!/depthButtonFor|parallaxButtonFor|upscaleButtonFor|historyButton\(/.test(s));
  // B5 (2026-11-30, decision 17): the header menu carries the Generate entry only, never depth / parallax / history
  assert.ok(!/action: "aiimg(?!Generate")/.test(s), "no other header controls");
  assert.ok(!/getHeaderControlsApplicationV2|getActorSheetHeaderButtons/.test(src("scripts/parallax/portrait.mjs")));
  assert.match(s, /layoutOffset\(anchor, op\)/, "placement in layout pixels (the fly-in fix)");
  const css = src("styles/module.css");
  assert.match(css, /\.aiimg-btn\.aiimg-portrait-btn \{[^}]*transition: opacity/, "no left/top transition");
  assert.match(css, /@media \(hover: none\) \{ \.aiimg-btn\.aiimg-portrait-btn \{ opacity/, "touch: always shown");
});

console.log(`\n${passed} passed${failed ? `, ${failed} FAILED` : ""}`);
if (failed) process.exit(1);
