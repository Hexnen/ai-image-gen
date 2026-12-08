// "Map from sketch" art styles (2026-12-08, owner: "przygotuj style graficzne do wyboru w module na start trzy"): the three
// built-ins, the selection (scene flag, the last painting's record), the persistence (paint window, paintFromSketch, sketch
// state), the prompt assembly (style first, every layout rule intact, wall words after it, no style = the prompt as before)
// and the GM's own texts / styles (world setting). No Foundry, no network, no paid calls. Run: node dev/test-sketch-styles.mjs
import assert from "node:assert/strict";
import fs from "node:fs";

class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {} };
let SAVED = {};
globalThis.game = { settings: { get: (m, k) => (k === "sketchStyles" ? SAVED : undefined) }, user: { isGM: true }, i18n: { has: () => false, localize: (k) => k, format: (k) => k } };

const S = await import("../scripts/sketch/sketch-styles.mjs");
const SA = await import("../scripts/sketch/sketch-styles-app.mjs");
const Fl = await import("../scripts/sketch/sketch-flow.mjs");
const Ly = await import("../scripts/sketch/sketch-layout.mjs");
const Rn = await import("../scripts/sketch/sketch-render.mjs");
const { fillPromptTemplate } = await import("../scripts/config-ui-model.mjs");
const { fakeScene } = await import("./fixtures/fake-scene.mjs");
const MOD = "moinens-ai-gen";

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const src = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/** A farmstead 24 x 16: a palisade yard (named run), a cottage with a door and a window, a well, a cart, a hearth light. */
function farm(flags = {}) {
  const { scene } = fakeScene({ w: 24, h: 16 });
  const P = (x, y) => [100 + x * 100, 100 + y * 100];
  let n = 0;
  const W = (a, b, kind = "wall", label) => ({ _id: `w${n++}`, ...Ly.wallData({ a: P(...a), b: P(...b), kind, label }) });
  const D = (o) => ({ _id: `d${n++}`, ...Ly.placeholderData({ ...o, x: P(o.x, o.y)[0], y: P(o.x, o.y)[1], w: o.w * 100, h: o.h * 100 }) });
  scene.walls.push(
    W([1, 1], [23, 1], "wall", "palisade"), W([23, 1], [23, 15], "wall", "palisade"), W([23, 15], [13, 15], "wall", "palisade"), W([13, 15], [11, 15], "gate", "palisade"), W([11, 15], [1, 15], "wall", "palisade"), W([1, 15], [1, 1], "wall", "palisade"),
    W([3, 3], [11, 3]), W([11, 3], [11, 9]), W([11, 9], [8, 9]), W([8, 9], [7, 9], "door"), W([7, 9], [3, 9]), W([3, 9], [3, 3]), W([5, 3], [6, 3], "window")
  );
  scene.drawings.push(D({ label: "well", shape: "ellipse", x: 16, y: 6, w: 2, h: 2 }), D({ label: "hay cart", x: 15, y: 11, w: 3, h: 2 }), D({ label: "table", x: 6, y: 5, w: 2, h: 1 }));
  scene.lights.push({ _id: "l1", x: P(4, 4)[0], y: P(4, 4)[1], config: { bright: 100, dim: 200 } });
  scene.flags = { [MOD]: flags };
  return scene;
}
const GM_WORDS = "A farmstead at the edge of a pine forest, late autumn";
const promptOf = (layout, style) => fillPromptTemplate(Rn.SKETCH_PROMPT, { description: Fl.paintDescription(layout, GM_WORDS, style), name: "Farm (sketch)" });
const BODY = Rn.SKETCH_PROMPT.slice(0, Rn.SKETCH_PROMPT.indexOf("{description}"));

// ---------- the three built-ins ----------

await test("three built-in styles, named in both languages (one word each), texts about the look only", () => {
  assert.deepEqual(S.BUILTIN_STYLES.map((s) => s.id), ["painted", "ink", "comic"]);
  const en = JSON.parse(src("lang/en.json")), pl = JSON.parse(src("lang/pl.json"));
  const names = { painted: ["Painted", "Malowany"], ink: ["Ink", "Tusz"], comic: ["Comic", "Komiks"] };
  for (const s of S.BUILTIN_STYLES) {
    assert.equal(en[s.nameKey], names[s.id][0]); assert.equal(pl[s.nameKey], names[s.id][1]);
    assert.equal(s.name, en[s.nameKey], "the English fallback is the English name");
    assert.ok(s.text.length > 200 && s.text.length <= S.TEXT_MAX, s.id);
    // never the layout or the view, never a material default (the place and the plan's words decide those)
    assert.doesNotMatch(s.text, /\b(isometric|perspective|three-quarter|side view|angle|rotate|zoom|crop|layout|door|window|gate|open)\b/i, s.id);
    assert.doesNotMatch(s.text, /\b(stone|timber|wood(en)?|brick|plaster|metal|steel|concrete|grass|cobble|marble|plank)/i, s.id);
    // none of SKETCH_PROMPT's interpretation rules repeated
    assert.doesNotMatch(s.text, /legend|schematic|grid|yellow dot|band/i, s.id);
  }
  for (const k of ["AIIMG.Sketch.Style", "AIIMG.Sketch.StyleNone", "AIIMG.Sketch.StyleHint", "AIIMG.Sketch.StylesEdit", "AIIMG.Sketch.StylesTitle", "AIIMG.Sketch.StylesIntro",
    "AIIMG.Sketch.StylesEdited", "AIIMG.Sketch.StylesOwn", "AIIMG.Sketch.StylesName", "AIIMG.Sketch.StylesReset", "AIIMG.Sketch.StylesRemove", "AIIMG.Sketch.StylesAdd", "AIIMG.Sketch.StylesSave", "AIIMG.Sketch.StylesFull"]) {
    assert.ok(en[k], `en ${k}`); assert.ok(pl[k], `pl ${k}`);
  }
  assert.equal(pl["AIIMG.Sketch.StyleNone"], "Realistyczny (domyślny)");
});

// ---------- selection ----------

await test("selection: the list (built-ins, then own), an id resolves, '' / unknown = none", () => {
  const saved = { own: [{ id: "own-abc", name: "Blueprint", text: "White lines on deep blue." }] };
  const list = S.styleList(saved, (k, f) => `${f}!`);
  assert.deepEqual(list.map((s) => s.id), ["painted", "ink", "comic", "own-abc"]);
  assert.equal(list[0].name, "Painted!", "built-ins named through the localizer");
  assert.equal(S.resolveStyle("ink", saved).text, S.BUILTIN_STYLES[1].text);
  assert.equal(S.resolveStyle("own-abc", saved).name, "Blueprint");
  assert.equal(S.resolveStyle("", saved), null);
  assert.equal(S.resolveStyle("nope", saved), null);
});

await test("selection: the scene's style = its flag, else its last painting's, else none; an explicit '' (none) wins over the record", () => {
  assert.equal(S.sceneStyleId(farm()), "");
  assert.equal(S.sceneStyleId(farm({ [S.STYLE_FLAG]: "comic" })), "comic");
  assert.equal(S.sceneStyleId(farm({ sketch: { style: { id: "ink", name: "Ink", text: "x" } } })), "ink");
  assert.equal(S.sceneStyleId(farm({ [S.STYLE_FLAG]: "", sketch: { style: { id: "ink" } } })), "");
  assert.equal(S.sceneStyleId(null), "");
});

await test("selection: the paint window's options: none first, selected; a deleted own style its last painting used is offered", () => {
  const list = S.styleList({});
  const none = SA.styleOptionsHtml(list, null, "Realistic (default)");
  assert.match(none, /^<option value="" selected>Realistic \(default\)<\/option><option value="painted">Painted<\/option><option value="ink">Ink<\/option><option value="comic">Comic<\/option>$/);
  assert.match(SA.styleOptionsHtml(list, list[2], "None"), /<option value="comic" selected>Comic</);
  const gone = S.pickStyle("own-old", {}, { id: "own-old", name: "Old <b>", text: "Sepia wash." });
  assert.equal(gone.recorded, true);
  const h = SA.styleOptionsHtml(list, gone, "None");
  assert.match(h, /<option value="own-old" selected>Old &lt;b&gt;<\/option>$/);
  assert.equal(S.pickStyle("own-old", {}, { id: "other", text: "x" }), null, "a record of another style is not used");
});

await test("selection through the flow: styleFor reads the world setting and the scene", () => {
  SAVED = { texts: { comic: "Flat colours, thick outlines." } };
  assert.equal(Fl.styleFor(farm({ [S.STYLE_FLAG]: "comic" })).text, "Flat colours, thick outlines.");
  assert.equal(Fl.styleFor(farm({ [S.STYLE_FLAG]: "painted" })).text, S.BUILTIN_STYLES[0].text);
  assert.equal(Fl.styleFor(farm()), null);
  assert.equal(Fl.styleFor(farm(), "ink").id, "ink", "a given id wins");
  SAVED = {};
});

// ---------- persistence ----------

await test("persistence: the paint window saves the style on the scene at once and sends it; the editor refreshes the list", () => {
  const app = src("scripts/sketch/sketch-app.mjs");
  assert.match(app, /<select name="style">\$\{styleOpts\(\)\}<\/select>/);
  assert.match(app, /f\.style\?\.addEventListener\("change"/);
  assert.match(app, /scene\.update\(\{ \[`flags\.\$\{MODULE_ID\}\.\$\{STYLE_FLAG\}`\]: f\.style\.value \}\)/);
  assert.match(app, /style: f\.style\?\.value \?\? sceneStyleId\(scene\)/);
  assert.match(app, /openStyleEditor\(\)/);
  assert.match(app, /f\.style\.innerHTML = styleOpts\(\)/);
  assert.match(app, /styleFor\(scene\), L\("AIIMG\.Sketch\.StyleNone"\)/);
});

await test("persistence: paintFromSketch saves a given style on the scene before painting, sends it, and records it in the sketch state", () => {
  const f = src("scripts/sketch/sketch-flow.mjs");
  const body = f.slice(f.indexOf("export async function paintFromSketch"), f.indexOf("export async function restoreSketch"));
  const iSave = body.indexOf("[`flags.${MODULE_ID}.${STYLE_FLAG}`]: o.style"), iDesc = body.indexOf("paintDescription(layout, o.description, style)"), iGen = body.indexOf("const res = await gen(");
  assert.ok(iSave > 0 && iDesc > iSave && iGen > iDesc, `${iSave} ${iDesc} ${iGen}`);
  assert.match(body, /const style = styleFor\(scene, typeof o\.style === "string" \? o\.style : sceneStyleId\(scene\)\)/);
  assert.match(body, /style: styleRecord\(style\)\n  \};/);
  assert.match(src("scripts/settings.mjs"), /game\.settings\.register\(MODULE_ID, STYLES_SETTING, \{\s*scope: "world", config: false/);
});

await test("persistence: the record keeps id, name and the text as sent (a repaint after an edit or a delete paints the same)", () => {
  const own = { id: "own-x1", name: "Blueprint", text: "  White   lines\non deep blue. " };
  const rec = S.styleRecord(own);
  assert.deepEqual(rec, { id: "own-x1", name: "Blueprint", text: "White lines on deep blue." });
  assert.equal(S.styleRecord(null), null);
  const again = S.pickStyle("own-x1", {}, rec);
  assert.equal(S.styleText(again), S.styleText(own));
});

// ---------- prompt assembly ----------

await test("prompt: no style = the description and the whole prompt exactly as before", () => {
  const L = Ly.readLayout(farm());
  const before = Rn.sketchDescription({ gm: GM_WORDS, labels: Ly.labelList(L), grid: L.grid, rooms: Ly.roomList(L), openings: Rn.openingsText(L), view: L.view, terrain: Rn.terrainText(L), walls: Rn.wallWordsText(L) });
  assert.equal(Fl.paintDescription(L, GM_WORDS), before);
  assert.equal(Fl.paintDescription(L, GM_WORDS, null), before);
  assert.equal(Fl.paintDescription(L, GM_WORDS, S.resolveStyle("", {})), before);
  assert.equal(promptOf(L, null), fillPromptTemplate(Rn.SKETCH_PROMPT, { description: before, name: "Farm (sketch)" }));
  assert.equal(S.withStyle("", null), "");
});

await test("prompt: each style sits after every layout rule (template body untouched) and before the place, wall words and openings", () => {
  for (const view of [{ mode: "flat" }, { mode: "perspective", strength: 0.5, cx: 0.5, cy: 0.5 }]) {
    const L = Ly.readLayout(farm({ [Ly.VIEW_FLAG]: view }));
    for (const s of S.styleList({})) {
      const p = promptOf(L, s);
      assert.ok(p.startsWith(BODY), `${s.id}: the template's rules come first, unchanged`);
      const iStyle = p.indexOf(S.STYLE_HEAD), iText = p.indexOf(s.text), iTail = p.indexOf(S.STYLE_TAIL);
      const iPlace = p.indexOf("The place: "), iWalls = p.indexOf("Walls named on the plan"), iOpen = p.indexOf("Exact openings");
      assert.ok(iStyle === BODY.length && iText > iStyle && iTail > iText, s.id);
      assert.ok(iPlace > iTail && iWalls > iPlace && iOpen > iWalls, `${s.id} ${view.mode}: ${iPlace} ${iWalls} ${iOpen}`);
      assert.match(p, /Walls named on the plan[^:]*: palisade \(a wall band, a gate\)\. Paint each named run as exactly that structure/);
      assert.equal(p.includes("VIEW: CENTRAL PERSPECTIVE"), view.mode === "perspective", `${s.id}: perspective note kept`);
      assert.equal(p.split(S.STYLE_HEAD).length, 2, "one style block");
    }
  }
});

await test("prompt: the fixed frame keeps the layout and lets the plan's words win over the style's look", () => {
  assert.match(S.STYLE_HEAD, /the look only/);
  assert.match(S.STYLE_HEAD, /replaces only the realistic look/);
  assert.match(S.STYLE_HEAD, /the plan stays binding: the layout, the view, the walls, doors, windows, lights and every other rule above stay exactly/);
  assert.match(S.STYLE_TAIL, /what it is made of still comes from the plan, its words, the named walls and the description of the place/);
  assert.equal(S.styleText({ text: "   " }), "", "an empty text adds nothing");
});

await test("prompt (fix 2026-12-09, alleys test: the Painted style furnished an empty apartment block, Comic added a low wall): the frame forbids the style any layout change, whatever the GM's text", () => {
  assert.match(S.STYLE_TAIL, /never changes the plan.s structure or its things: it adds no walls, partitions, doorways, ledges, fences, railings or other barriers the plan does not draw, removes nothing the plan draws and moves nothing/);
  const own = { id: "own-x", name: "Loose", text: "Feel free to add interiors and rooms wherever you like." };
  const t = S.styleText(own);
  assert.ok(t.startsWith(S.STYLE_HEAD) && t.endsWith(S.STYLE_TAIL), "a GM's text sits inside the frame, the binding words after it");
});

await test("styles (fix 2026-12-09, alleys test: Comic looked painted, Ink looked rendered): each look is named by its own marks", () => {
  const ink = S.BUILTIN_STYLES.find((s) => s.id === "ink").text, comic = S.BUILTIN_STYLES.find((s) => s.id === "comic").text;
  for (const w of [/hatching/, /cross-hatching/, /stippl/, /only with ink marks/, /flat, pale, transparent washes/, /not a painting or a render/, /no smooth gradients/]) assert.match(ink, w);
  for (const w of [/FLAT cel colour/, /one solid flat colour/, /no gradients/, /halftone dot screens/, /contour lines/, /not a painting or a render/, /no photographic or painterly texture/]) assert.match(comic, w);
});

await test("styles: a saved text equal to an EARLIER default is no edit (the better default reaches the world, as LEGACY_SKETCH_PROMPTS does)", () => {
  for (const [id, olds] of Object.entries(S.LEGACY_STYLE_TEXTS)) {
    assert.ok(olds.length && olds.every((t) => t !== S.BUILTIN_STYLES.find((b) => b.id === id).text), id);
    const saved = S.normalizeSaved({ texts: { [id]: `  ${olds[0]} ` } });
    assert.deepEqual(saved.texts, {}, id);
    assert.equal(S.resolveStyle(id, saved).text, S.BUILTIN_STYLES.find((b) => b.id === id).text, id);
  }
});

// ---------- the GM's own texts and styles ----------

await test("GM override: an edited built-in text is used, kept in the frame; a text equal to the default is not stored; Reset = default", () => {
  const mine = "Watercolour washes, loose pencil lines.";
  const saved = S.normalizeSaved({ texts: { ink: mine, painted: `  ${S.BUILTIN_STYLES[0].text}  `, bogus: "x", comic: "" } });
  assert.deepEqual(saved.texts, { ink: mine }, "default-equal, unknown and empty texts dropped (a better default reaches the world)");
  const ink = S.resolveStyle("ink", saved);
  assert.equal(ink.text, mine); assert.equal(ink.edited, true); assert.equal(ink.defaultText, S.BUILTIN_STYLES[1].text);
  assert.equal(S.styleText(ink), `${S.STYLE_HEAD} ${mine} ${S.STYLE_TAIL}`, "a GM's text cannot drop the frame");
  assert.equal(S.resolveStyle("painted", saved).edited, false);
  const L = Ly.readLayout(farm());
  assert.ok(promptOf(L, ink).includes(mine));
  assert.ok(promptOf(L, ink).startsWith(BODY));
});

await test("GM override: own styles (name + text) are added, cleaned, capped and resolvable; the editor's form reads back", () => {
  const raw = { own: [
    { id: "own-a1", name: " Blueprint ", text: "White lines on blue." }, { id: "own-a1", name: "dup", text: "dup" },
    { id: "bad id", name: "x", text: "x" }, { id: "own-b2", name: "", text: "no name" }, { id: "own-c3", name: "x".repeat(99), text: "y".repeat(5000) }
  ] };
  const s = S.normalizeSaved(raw);
  assert.deepEqual(s.own.map((o) => o.id), ["own-a1", "own-c3"]);
  assert.equal(s.own[0].name, "Blueprint");
  assert.equal(s.own[1].name.length, S.NAME_MAX); assert.equal(s.own[1].text.length, S.TEXT_MAX);
  const many = S.normalizeSaved({ own: Array.from({ length: 20 }, (_, i) => ({ id: `own-n${i}`, name: `n${i}`, text: "t" })) });
  assert.equal(many.own.length, S.OWN_MAX);
  const id = S.newOwnId(s);
  assert.match(id, /^own-[a-z0-9]+$/); assert.ok(!s.own.some((o) => o.id === id));
  const form = { "text.painted": "Mine.", "text.ink": S.BUILTIN_STYLES[1].text, "text.comic": S.BUILTIN_STYLES[2].text, "name.own-a1": "Blueprint", "text.own-a1": "White lines." };
  const back = SA.readStyleForm([{ id: "painted", builtin: true }, { id: "ink", builtin: true }, { id: "comic", builtin: true }, { id: "own-a1", builtin: false }], (n) => form[n] ?? "");
  assert.deepEqual(back, { texts: { painted: "Mine." }, own: [{ id: "own-a1", name: "Blueprint", text: "White lines." }] });
  const block = SA.styleBlock({ id: "own-a1", name: "Blue\"print", text: "<x>", builtin: false });
  assert.match(block, /name="name\.own-a1"[^>]*value="Blue&quot;print"/);
  assert.match(block, /<textarea name="text\.own-a1"[^>]*>&lt;x&gt;<\/textarea>/);
  assert.match(SA.styleBlock({ ...S.styleList({})[0] }), /data-aiimg-style-reset="painted"/);
});

console.log(`${passed} sketch style tests passed`);
