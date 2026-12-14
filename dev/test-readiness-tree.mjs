// One character's genealogy tree on the "Gotowość" board: the pure rules (scripts/readiness/tree-core.mjs) and the
// name search (rows.mjs). Node, no Foundry. Run from the module folder: node dev/test-readiness-tree.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildTree, parentOf, nextStep, actionable, gapSummary, sheetState, upscaleState, cutoutState, currentCutout, backgroundState, bustState, portraitFamily, extraOff,
  EXTRA_KEYS, exists
} from "../scripts/readiness/tree-core.mjs";
import { treeHTML, cellThumbsHTML } from "../scripts/readiness/tree-view.mjs";
import { starterRecipes, wants } from "../scripts/readiness/recipes.mjs";
import { matchesName, foldText } from "../scripts/readiness/rows.mjs";

globalThis.game = { i18n: { lang: "en", has: () => false, localize: (k) => k, format: (k) => k } };   // tree-view draws with the client's texts
let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

const DEPS = { portrait: [], token: ["portrait"], depth: ["portrait"], parallax: ["token"], anchor: ["portrait"], expressions: ["anchor"], strip: ["anchor"], pose: ["anchor"], eyes: [], intro: [] };
const full = (states = {}, extra = {}) => ["description", "sheet", "portrait", "token", "depth", "parallax", "upscale", "cutout", "background", "bust", "anchor", "expressions", "strip", "pose", "eyes", "intro"]
  .map((key) => ({ key, state: states[key] ?? "missing", ...(EXTRA_KEYS.includes(key) ? {} : { deps: DEPS[key] }), optional: ["sheet", "upscale"].includes(key), ...(extra[key] ?? {}) }));
const at = (nodes, k) => nodes.find((n) => n.key === k);

await test("genealogy: who hangs under whom (M8: what the generators really use)", () => {
  const t = buildTree(full());
  const parents = Object.fromEntries(t.map((n) => [n.key, n.parent]));
  assert.deepEqual(parents, {
    description: null, intro: null,   // the intro text is typed by hand: made from nothing
    portrait: "description", sheet: "portrait", upscale: "portrait", cutout: "portrait", depth: "portrait", token: "portrait", eyes: "portrait",
    anchor: "portrait",               // Talking Heads paints it from a whole picture, never from the bust cutout
    background: "cutout", bust: "cutout", parallax: "token", expressions: "anchor", strip: "anchor", pose: "anchor"
  });
  // a node's own `from` (what its run really uses) wins: a sheet of outside images only; a strip made from the portrait
  const own = buildTree(full({}, { sheet: { from: "" }, strip: { from: "portrait", deps: ["portrait"] } }));
  assert.equal(at(own, "sheet").parent, null);
  assert.equal(at(own, "strip").parent, "portrait");
  // every child follows its parent and is one level deeper (the markup nests by depth)
  t.forEach((n, i) => {
    if (!n.parent) return assert.equal(n.depth, 0);
    const p = t.findIndex((x) => x.key === n.parent);
    assert.ok(p < i, n.key); assert.equal(n.depth, t[p].depth + 1);
    assert.ok(t.slice(p + 1, i).every((x) => x.depth > t[p].depth), `${n.key} stays in its parent's branch`);
  });
});

await test("genealogy without Talking Heads: no bust, anchor columns gone, unknown columns under their dep or the portrait", () => {
  const keys = new Set(["description", "portrait", "token", "cutout"]);
  assert.equal(parentOf("anchor", { keys }), "portrait");
  assert.equal(parentOf("voice", { keys, deps: ["token"] }), "token");
  assert.equal(parentOf("voice", { keys, deps: [] }), "portrait");
  assert.equal(parentOf("background", { keys: new Set(["description", "portrait", "background"]) }), "portrait");
  const t = buildTree(full().filter((n) => !["bust", "anchor", "expressions", "strip", "pose", "eyes", "intro"].includes(n.key)));
  assert.ok(!at(t, "bust"));
  assert.equal(t.length, 9);
});

await test("a node unlocks when its parent exists (ready or stale), not while it is missing, running or failed", () => {
  for (const s of ["missing", "running", "error", "n-a"]) assert.ok(!exists(s));
  let t = buildTree(full());
  assert.deepEqual(at(t, "token").waits, ["portrait"]);
  assert.deepEqual(at(t, "expressions").waits, ["anchor"]);
  assert.deepEqual(at(t, "background").waits, ["cutout"]);
  assert.deepEqual(at(t, "portrait").waits, []);
  assert.deepEqual(at(t, "sheet").waits, []);
  t = buildTree(full({ portrait: "stale", cutout: "ready" }));
  assert.deepEqual(at(t, "token").waits, []);
  assert.deepEqual(at(t, "background").waits, []);
  assert.deepEqual(at(t, "parallax").waits, ["token"]);
  // the run's own deps win (a strip made from the portrait when the recipe has no anchor)
  assert.deepEqual(at(buildTree(full({ portrait: "ready" }, { strip: { deps: ["portrait"] } })), "strip").waits, []);
});

await test("next step walks the open gaps in pipeline order and goes round; locked, optional, planned, off and by-hand are left out", () => {
  const hand = { eyes: { manual: true }, intro: { manual: true } };
  let t = buildTree(full({}, hand));
  assert.equal(nextStep(t).key, "description");
  assert.deepEqual(actionable(t).map((n) => n.key), ["description", "portrait"]);
  t = buildTree(full({ description: "ready", portrait: "ready" }, { ...hand, depth: { off: true }, token: { planned: { state: "sent" } } }));
  assert.deepEqual(actionable(t).map((n) => n.key), ["cutout", "anchor"]);
  assert.equal(nextStep(t, "").key, "cutout");
  assert.equal(nextStep(t, "cutout").key, "anchor");
  assert.equal(nextStep(t, "anchor").key, "cutout");
  assert.equal(nextStep(t, "portrait").key, "cutout");   // the current one is done: the next after it
  const done = buildTree(full(Object.fromEntries(full().map((n) => [n.key, "ready"])), hand));
  assert.equal(nextStep(done), null);
  assert.deepEqual(gapSummary(done), { gaps: 0, byHand: 0, cost: 0 });
  assert.deepEqual(gapSummary(buildTree(full({}, { ...hand, portrait: { cost: 0.05 }, upscale: { cost: 1 }, token: { cost: 0.04 }, depth: { cost: 9, off: true } }))),
    { gaps: 11, byHand: 2, cost: 0.09 });
});

// M6 + M7: one rule for the tree's count, the table's "only with gaps" and its "other pictures" column
await test("a vehicle's recipe asks for no bust; a tree-only gap counts as a gap", () => {
  const thing = starterRecipes().find((r) => r.id === "thing"), hero = starterRecipes().find((r) => r.id === "hero");
  const off = (recipe, key, state = "missing") => extraOff(key, state, (c) => wants(recipe, c));
  assert.equal(off(thing, "bust"), true, "no anchor in the recipe: no bust");
  assert.equal(off(thing, "bust", "stale"), true);
  assert.equal(off(thing, "bust", "ready"), false, "one that is there shows as it is");
  assert.equal(off(thing, "cutout"), false);
  assert.equal(off(hero, "bust"), false);
  const nodes = (recipe) => buildTree(full({ description: "ready", portrait: "ready" }).filter((n) => ["description", "portrait", "cutout", "background", "bust"].includes(n.key))
    .map((n) => ({ ...n, off: off(recipe, n.key, n.state) })));
  assert.equal(gapSummary(nodes(thing)).gaps, 2);   // cutout + background
  assert.equal(gapSummary(nodes(hero)).gaps, 3);
});

await test("sheet and upscale: done only for the current portrait (its figure's original counts)", () => {
  assert.equal(sheetState({}).state, "missing");
  assert.equal(sheetState({ path: "a/sheet.webp" }).state, "ready");
  const figure = { original: "p/up.webp", cutout: "p/cut.webp" }, composite = { path: "p/comp.webp", history: [] };
  assert.deepEqual(portraitFamily({ img: "p/comp.webp", figure, composite }), ["p/comp.webp", "p/up.webp"]);
  assert.deepEqual(portraitFamily({ img: "p/new.webp", figure, composite }), ["p/new.webp"]);
  assert.equal(upscaleState({ enabled: true, img: "p/comp.webp", figure, composite, result: "p/up.webp" }).state, "ready");
  assert.equal(upscaleState({ enabled: true, img: "p/new.webp", figure, composite, result: "p/up.webp" }).state, "missing");
  assert.equal(upscaleState({ enabled: true, img: "p/up.webp", result: "p/up.webp?v=2" }).state, "ready");
  assert.equal(upscaleState({ enabled: false, img: "p/up.webp" }).state, "n-a");
});

await test("cutout, background: ready for this portrait, outdated for an earlier one, not used without a texture", () => {
  const figure = { original: "p/a.webp", cutout: "p/cut.webp" }, composite = { path: "p/comp.webp", history: [] };
  const cut = { src: "p/a.webp", path: "p/cut.webp" };
  assert.equal(cutoutState({ enabled: true, img: "p/a.webp", cutout: cut }).state, "ready");
  assert.equal(cutoutState({ enabled: true, img: "p/comp.webp", figure, composite, cutout: cut }).state, "ready");
  assert.equal(cutoutState({ enabled: true, img: "p/cut.webp", cutout: cut }).state, "ready");
  assert.equal(cutoutState({ enabled: true, img: "p/b.webp", figure, composite, cutout: cut }).state, "stale");
  assert.equal(cutoutState({ enabled: true, img: "p/b.webp" }).state, "missing");
  assert.equal(cutoutState({ enabled: false, img: "p/b.webp", cutout: cut }).state, "n-a");
  assert.equal(backgroundState({ texture: false, img: "p/comp.webp", figure, composite }).state, "ready");
  assert.equal(backgroundState({ texture: false, img: "p/a.webp" }).state, "n-a");
  assert.equal(backgroundState({ texture: true, img: "p/a.webp", figure }).state, "missing");
  assert.equal(backgroundState({ texture: true, img: "p/b.webp", figure, composite }).state, "stale");
});

// H3: a figure of an EARLIER portrait must never supply the cutout (saving a new cutout does not update the figure)
await test("the cutout offered and shown is the current portrait's, never a stale figure's", () => {
  const figure = { original: "p/a.webp", cutout: "p/a-cut.webp" }, cut = { path: "p/b-cut.webp", src: "p/b.webp" };
  assert.deepEqual(currentCutout({ img: "p/b.webp", figure, cutout: cut }), { path: "p/b-cut.webp", portrait: "p/b.webp" });
  assert.equal(cutoutState({ enabled: true, img: "p/b.webp", figure, cutout: cut }).state, "ready");
  assert.equal(currentCutout({ img: "p/c.webp", figure, cutout: cut }), null);
  assert.deepEqual(currentCutout({ img: "p/a.webp", figure, cutout: cut }), { path: "p/a-cut.webp", portrait: "p/a.webp" });
  // a newer cutout of the very same picture wins over the figure's
  assert.equal(currentCutout({ img: "p/a.webp", figure, cutout: { path: "p/a-cut2.webp", src: "p/a.webp" } }).path, "p/a-cut2.webp");
  assert.equal(currentCutout({ img: "p/b-cut.webp", cutout: cut }).portrait, "p/b.webp");
});

// M4: a click on Generate right after typing must not land on a disabled button
await test("Generate stays clickable when only the description is missing; locked and by-hand stay as they are", () => {
  const nodes = buildTree([
    { key: "description", label: "d", state: "missing", thumbs: [] },
    { key: "portrait", label: "p", column: true, state: "missing", deps: [], thumbs: [], spec: {}, needsDescription: true, price: { usd: 0.1 } },
    { key: "token", label: "t", column: true, state: "missing", deps: ["portrait"], thumbs: [], spec: {}, needsDescription: true, price: { usd: 0.1 } }
  ]);
  const html = treeHTML(nodes, { actorUuid: "Actor.x", description: "", sheetText: "", highlight: "", busy: false });
  const button = (key) => html.match(new RegExp(`<button[^>]*data-action="genNode" data-cell="Actor\\.x\\|${key}"[^>]*>`))[0];
  assert.ok(!button("portrait").includes("disabled"));
  assert.ok(button("token").includes("disabled"));
});

await test("bust: v1 and v2 art; outdated only when its base is an earlier portrait, never for a hand-picked picture", () => {
  const history = [{ path: "p/old.webp" }];
  assert.equal(bustState({ art: null, img: "p/a.webp" }).state, "missing");
  assert.equal(bustState({ art: { base: "p/a.webp" }, img: "p/a.webp" }).state, "missing");   // no bust picture yet
  assert.deepEqual(bustState({ art: { base: "p/a.webp", cutout: "p/cut.webp" }, img: "p/a.webp" }), { state: "ready", picture: "p/cut.webp" });
  assert.equal(bustState({ art: { base: "p/old.webp", cutout: "c" }, img: "p/a.webp", history }).state, "stale");
  assert.equal(bustState({ art: { base: "hand/picked.webp", cutout: "c" }, img: "p/a.webp", history }).state, "ready");
  const figure = { original: "p/old.webp", cutout: "p/cut.webp" }, composite = { path: "p/comp.webp", history: [] };
  assert.equal(bustState({ art: { base: "p/old.webp", cutout: "c" }, img: "p/comp.webp", figure, composite, history }).state, "ready");
  const v2 = { v: 2, sets: { base: { default: "neutral", items: { neutral: { img: "e/n.webp" } } } } };
  assert.deepEqual(bustState({ art: v2, img: "p/a.webp" }), { state: "ready", picture: "e/n.webp" });
  assert.equal(bustState({ art: { v: 2, sets: { base: { items: {} } } }, img: "p/a.webp" }).state, "missing");
});

await test("table cell pictures: the tree's thumbnail, escaped, out of the tab order, more than fit as +n", () => {
  assert.equal(cellThumbsHTML([], "p"), "");
  const one = cellThumbsHTML([{ path: 'a/"x.webp', label: "Eve <1>" }], "pic-1");
  assert.match(one, /data-action="viewImage" data-src="a\/&quot;x\.webp"/);
  assert.match(one, /tabindex="-1"/);
  assert.match(one, /data-focus="pic-1-0"/);
  assert.ok(!one.includes("is-many") && !one.includes("Eve <1>"));
  const n = (count) => cellThumbsHTML(Array.from({ length: count }, (_, i) => ({ path: `p/${i}.webp`, label: "x" })), "p");
  assert.equal((n(8).match(/<img /g) ?? []).length, 8);
  assert.ok(n(8).includes("is-many") && !n(8).includes("aiimg-tn-more"));
  assert.equal((n(11).match(/<img /g) ?? []).length, 7);
  assert.match(n(11), /aiimg-tn-more">\+4</);
});

await test("name search: case, accents and Polish ł, words in any order", () => {
  assert.equal(foldText("Łucja Żółć"), "lucja zolc");
  assert.ok(matchesName("Łucja Żółć", "luc zol"));
  assert.ok(matchesName("Atom Eve", "eve atom"));
  assert.ok(matchesName("Atom Eve", "  "));
  assert.ok(!matchesName("Atom Eve", "rex"));
});

await test("every tree text exists in en and pl", () => {
  const src = ["tree-view.mjs", "tree-nodes.mjs", "board-app.mjs", "index.mjs"].map((f) => readFileSync(new URL(`../scripts/readiness/${f}`, import.meta.url), "utf8")).join("\n");
  const keys = [...new Set(src.match(/AIIMG\.(Tree|Ready|PortraitMenu)\.[A-Za-z0-9_.-]*[A-Za-z0-9]/g))];
  for (const lang of ["en", "pl"]) {
    const j = JSON.parse(readFileSync(new URL(`../lang/${lang}.json`, import.meta.url), "utf8"));
    const have = (k) => j[k] !== undefined || j[`${k}.one`] !== undefined || Object.keys(j).some((x) => x.startsWith(`${k}.`));
    assert.deepEqual(keys.filter((k) => !have(k)), [], lang);
    for (const k of EXTRA_KEYS) assert.ok(j[`AIIMG.Tree.Node.${k}`], `${lang} node ${k}`);
    for (const k of ["sheet", "upscale", "cutout", "background"]) assert.ok(j[`AIIMG.Tree.Open.${k}`], `${lang} open ${k}`);
  }
});

console.log(`${passed} passed`);
