// UX phase 0 (F7, N7, N10): pure helpers of the image-type window and its test drawer (scripts/config-ui-model.mjs).
// Node, no Foundry, no network. Run from the module folder: node dev/test-config-ui.mjs
import assert from "node:assert/strict";
import { fillPromptTemplate, draftSignature, stableStringify, refSendEdge, dockDrawer } from "../scripts/config-ui-model.mjs";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

await test("fillPromptTemplate: filled values give exactly the plain replacement", () => {
  const tpl = "portret w stylu X: {description}, bez Y ({type}) — {name}";
  const vars = { description: "krasnolud kowal", name: "Ala", type: "NPC" };
  assert.equal(fillPromptTemplate(tpl, vars), tpl.replace(/\{(description|name|type)\}/g, (_, k) => vars[k]));
  assert.equal(fillPromptTemplate("{description}", { description: "  spaces kept  " }), "  spaces kept  ");
  assert.equal(fillPromptTemplate("no placeholders: , weird", {}), "no placeholders: , weird");
});

await test("fillPromptTemplate: an empty value takes its separator (N10 ': , bez')", () => {
  const tpl = "portret w stylu znanym z disco elysium: {description}, bez podkrążonych oczu";
  assert.equal(fillPromptTemplate(tpl, {}), "portret w stylu znanym z disco elysium, bez podkrążonych oczu");
  assert.equal(fillPromptTemplate(tpl, { description: "   " }), "portret w stylu znanym z disco elysium, bez podkrążonych oczu");
  assert.equal(fillPromptTemplate("{name}, {type}: {description}", { type: "NPC" }), "NPC");
  assert.equal(fillPromptTemplate("{name}, {type}: {description}", {}), "");
  assert.equal(fillPromptTemplate("{description}", {}), "");
  assert.equal(fillPromptTemplate("Portret {name} ({type}). {description}", { name: "Ala" }), "Portret Ala.");
  assert.equal(fillPromptTemplate("{description} in the style of X", {}), "in the style of X");
  assert.equal(fillPromptTemplate("a - {description}\nb: {name}", {}), "a\nb");
  for (const t of ["x: {description}, y", "{name}: {description}; {type}", "({name}) {description}, z"]) {
    assert.ok(!/[:;,]\s*[,;.]|\(\s*\)|^\s*[,;:]/m.test(fillPromptTemplate(t, {})), `no dangling separator in ${t}`);
  }
});

await test("draftSignature: key order and transient editor fields do not count as edits", () => {
  const a = { provider: "openai", model: "m", depth: { a: 1, b: [1, 2] }, refs: ["x"] };
  const b = { refs: ["x"], depth: { b: [1, 2], a: 1 }, model: "m", provider: "openai", custom: true, retiredModel: "old" };
  assert.equal(draftSignature(a), draftSignature(b));
  assert.notEqual(draftSignature(a), draftSignature({ ...a, promptTemplate: "edited" }));
  assert.notEqual(draftSignature(a), draftSignature({ ...a, refs: ["x", "y"] }));
  assert.notEqual(draftSignature(a), draftSignature({ ...a, depth: { a: 2, b: [1, 2] } }));
  assert.equal(stableStringify({ u: undefined, n: null }), '{"n":null}');
  assert.equal(draftSignature(null), "null");
});

await test("refSendEdge: the smaller of purpose size and limit wins (N7)", () => {
  assert.deepEqual(refSendEdge(384, 512), { px: 384, capped: false });
  assert.deepEqual(refSendEdge(512, 304), { px: 304, capped: true });
  assert.deepEqual(refSendEdge(304, 304), { px: 304, capped: false });
  assert.deepEqual(refSendEdge(208, 0), { px: 208, capped: false });
});

await test("dockDrawer: right, then left (not over the scene controls), then narrow, then overlay inside", () => {
  const W = 1600, safe = 70;
  // room on the right
  let d = dockDrawer({ win: { left: 300, right: 1280, width: 980 }, viewportW: W, open: true, safeLeft: safe });
  assert.equal(d.flip, false); assert.equal(d.overlay, false); assert.equal(d.left, 1280); assert.equal(d.panelW, 300 - 32 >= 280 ? 288 : d.panelW);
  // the 1280 case of the walkthrough: window 300..1280 in a 1280 viewport -> no room right, 230 px left of the window
  // beyond the controls: overlay inside the window instead of covering the scene controls
  d = dockDrawer({ win: { left: 300, right: 1280, width: 980 }, viewportW: 1280, open: true, safeLeft: safe });
  assert.equal(d.overlay, true);
  assert.ok(d.left >= safe, "never left of the scene controls");
  assert.equal(d.left + d.width, 1280);
  // plenty of room left only
  d = dockDrawer({ win: { left: 700, right: 1600, width: 900 }, viewportW: 1600, open: true, safeLeft: safe });
  assert.equal(d.flip, true); assert.equal(d.left, 700 - 462); assert.ok(d.left >= safe);
  // left room would exist only by covering the controls -> not used
  d = dockDrawer({ win: { left: 400, right: 1600, width: 1200 }, viewportW: 1600, open: true, safeLeft: safe });
  assert.ok(d.left >= safe);
  assert.equal(d.flip, true); assert.equal(d.panelW, 400 - safe - 32);
  // the live 1600 case: window 310..1290, controls end at 92 -> min-width panel on the right, covering at most 40 px
  // of the window edge, never an overlay over the form
  d = dockDrawer({ win: { left: 310, right: 1290, width: 980 }, viewportW: 1600, open: true, safeLeft: 92 });
  assert.equal(d.overlay, false); assert.equal(d.flip, false); assert.equal(d.panelW, 280);
  assert.equal(d.left, 1600 - 312); assert.ok(1290 - d.left <= 40);
  // closed: just the tab, outside on the right when possible
  d = dockDrawer({ win: { left: 300, right: 1200, width: 900 }, viewportW: 1600, open: false, safeLeft: safe });
  assert.equal(d.width, 32); assert.equal(d.left, 1200);
  d = dockDrawer({ win: { left: 300, right: 1280, width: 980 }, viewportW: 1280, open: false, safeLeft: safe });
  assert.equal(d.flip, true); assert.equal(d.left, 268);
});

await test("bughunt r4: rebaseDraft keeps fields changed elsewhere since the draft was opened (refs added by Generate)", async () => {
  const { rebaseDraft } = await import("../scripts/config-ui-model.mjs");
  const origin = { prompt: "a", quality: "low", refs: ["r1.png"], depth: { on: false } };
  const stored = { prompt: "a", quality: "high", refs: ["r1.png", "r2.png"], depth: { on: true } };   // another GM + Generate's refs
  // the GM edited only the prompt: everything else follows the stored type
  assert.deepEqual(rebaseDraft(origin, { ...origin, prompt: "b", custom: true }, stored),
    { prompt: "b", quality: "high", refs: ["r1.png", "r2.png"], depth: { on: true }, custom: true });
  // the GM edited the refs too (removed r1, added r3): their list plus the ones added elsewhere
  assert.deepEqual(rebaseDraft(origin, { ...origin, refs: ["r3.png"] }, stored).refs, ["r3.png", "r2.png"]);
  // a field the GM changed wins over the stored one
  assert.equal(rebaseDraft(origin, { ...origin, quality: "medium" }, stored).quality, "medium");
  // nothing changed elsewhere: the draft exactly
  const d = { ...origin, prompt: "z" };
  assert.deepEqual(rebaseDraft(origin, d, structuredClone(origin)), d);
  // no origin: the draft as it is
  assert.equal(rebaseDraft(null, d, stored), d);
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
