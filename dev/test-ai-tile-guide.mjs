// 2026-11-27 AI Tile: blue sketch guide + "cut to the red frame" (scripts/tile/tile-core.mjs pure parts) and the guide
// prompt reaching every provider unchanged (mocked fetch, fake keys, no network).
// Run from the module folder: node dev/test-ai-tile-guide.mjs
import assert from "node:assert/strict";
import {
  normalizeStrokes, strokeTouchesRect, strokesIn, guideUsed, translateStrokes, strokesToImage, tileRectFor, renderTilePrompt,
  tilePromptTemplate, isLegacyTilePrompt, LEGACY_TILE_PROMPTS, DEFAULT_TILE_PROMPT, GUIDE_PROMPT, GUIDE_COLOR, GUIDE_BRUSHES,
  GUIDE_MIN_IMAGE_PX, GUIDE_MAX_STROKES, GUIDE_MAX_POINTS, normalizeTileOptions
} from "../scripts/tile/tile-core.mjs";

// minimal Foundry stubs: settings.mjs (imported by the providers) reads foundry.data.fields at import time
class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {} };
globalThis.game = { settings: { get: () => undefined }, user: { isGM: true } };

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const RECT = { x: 1000, y: 2000, width: 400, height: 300 };   // the selection (red frame), scene px

await test("normalizeStrokes: numbers only, w > 0, rounded to 0.1 px, {x,y} or [x,y] points, empty strokes dropped, capped", () => {
  const out = normalizeStrokes([
    { w: 10, pts: [[1000.04, 2000.06], { x: 1100, y: "2100" }, [NaN, 1], ["a", 2]] },
    { w: 0, pts: [[1, 1]] },
    { w: -3, pts: [[1, 1]] },
    { w: 5, pts: [] },
    { w: "x", pts: [[1, 1]] },
    null, "junk",
    { w: 1e9, pts: [[0, 0]] }
  ]);
  assert.deepEqual(out, [{ w: 10, pts: [[1000, 2000.1], [1100, 2100]] }, { w: 4096, pts: [[0, 0]] }]);
  assert.deepEqual(normalizeStrokes(undefined), []);
  assert.deepEqual(normalizeStrokes({}), []);
  const many = normalizeStrokes(Array.from({ length: GUIDE_MAX_STROKES + 50 }, () => ({ w: 2, pts: [[0, 0]] })));
  assert.equal(many.length, GUIDE_MAX_STROKES);
  const long = normalizeStrokes([{ w: 2, pts: Array.from({ length: GUIDE_MAX_POINTS + 10 }, (_, i) => [i, 0]) }]);
  assert.equal(long[0].pts.length, GUIDE_MAX_POINTS);
});

await test("strokeTouchesRect: a point inside, a line crossing with no point inside, the line width at the edge, far strokes", () => {
  assert.equal(strokeTouchesRect({ w: 4, pts: [[1200, 2150]] }, RECT), true, "dot inside");
  assert.equal(strokeTouchesRect({ w: 4, pts: [[900, 2150], [1500, 2150]] }, RECT), true, "crosses, both ends outside");
  assert.equal(strokeTouchesRect({ w: 4, pts: [[900, 1900], [1500, 2400]] }, RECT), true, "diagonal through");
  assert.equal(strokeTouchesRect({ w: 4, pts: [[900, 1900], [950, 1950]] }, RECT), false, "outside");
  assert.equal(strokeTouchesRect({ w: 4, pts: [[900, 1900], [1500, 1900]] }, RECT), false, "passes above");
  assert.equal(strokeTouchesRect({ w: 30, pts: [[990, 2100]] }, RECT), true, "thick dot reaches over the edge");
  assert.equal(strokeTouchesRect({ w: 10, pts: [[990, 2100]] }, RECT), false, "thin dot 10 px away does not");
  assert.equal(strokeTouchesRect({ w: 4, pts: [] }, RECT), false);
});

await test("strokesIn / guideUsed: only strokes in the rectangle count; the toggle off sends nothing", () => {
  const inside = { w: 6, pts: [[1100, 2100], [1200, 2200]] }, outside = { w: 6, pts: [[0, 0], [50, 50]] };
  assert.deepEqual(strokesIn([inside, outside], RECT), [inside]);
  assert.equal(guideUsed({ guide: true }, [inside, outside], RECT), true);
  assert.equal(guideUsed({}, [inside], RECT), true, "on unless switched off");
  assert.equal(guideUsed({ guide: false }, [inside], RECT), false, "toggle off");
  assert.equal(guideUsed({ guide: true }, [outside], RECT), false, "nothing in the rectangle");
  assert.equal(guideUsed({ guide: true }, [], RECT), false);
  assert.equal(guideUsed(normalizeTileOptions({ guide: "false" }), [inside], RECT), false, "saved as text");
});

await test("translateStrokes moves the sketch with the rectangle (width kept, rounded)", () => {
  const s = [{ w: 7.5, pts: [[1, 2], [3.33, 4.44]] }];
  assert.deepEqual(translateStrokes(s, 10, -5), [{ w: 7.5, pts: [[11, -3], [13.3, -0.6]] }]);
  assert.deepEqual(s[0].pts[0], [1, 2], "input not changed");
  assert.deepEqual(translateStrokes(undefined, 1, 1), []);
});

await test("strokesToImage: scene px -> sent picture px (region -> image), width scaled, never thinner than the minimum", () => {
  const region = { x: 600, y: 1700, width: 1200, height: 900 };   // sent area (2x context around RECT), scene px
  const [a, b] = strokesToImage([{ w: 10, pts: [[1000, 2000], [1400, 2300]] }, { w: 1, pts: [[600, 1700]] }], region, 600, 450);
  assert.deepEqual(a.pts, [[200, 150], [400, 300]], "selection corners land at 1/3 and 2/3 of the picture");
  assert.equal(a.w, 5, "half scale -> half width");
  assert.deepEqual(b.pts, [[0, 0]]);
  assert.equal(b.w, GUIDE_MIN_IMAGE_PX, "a thin stroke stays visible after shrinking");
});

await test("tileRectFor: crop -> exactly the selection; no crop -> W9 rectangle only when the model changed things outside", () => {
  const exp = { expanded: true, rect: { x: 900, y: 1900, width: 700, height: 500 } };
  assert.deepEqual(tileRectFor({ tileRect: RECT, expansion: exp, crop: true }), RECT);
  assert.deepEqual(tileRectFor({ tileRect: RECT, expansion: exp, crop: false }), exp.rect);
  assert.deepEqual(tileRectFor({ tileRect: RECT, expansion: { expanded: false, rect: RECT }, crop: false }), RECT);
  assert.deepEqual(tileRectFor({ tileRect: RECT, expansion: null, crop: false }), RECT, "analysis failed -> selection");
  assert.equal(normalizeTileOptions({}).crop, true, "cut to the red frame is the default");
});

await test("guide prompt: English sentence right after the description in the default template, absent without a sketch", () => {
  const vars = { description: "a wooden door in the wall", grid: 50, distance: 5, units: "ft" };
  const on = renderTilePrompt(DEFAULT_TILE_PROMPT, { ...vars, guide: GUIDE_PROMPT });
  const off = renderTilePrompt(DEFAULT_TILE_PROMPT, { ...vars, guide: "" });
  assert.ok(on.includes(`Edit ONLY the area inside the red rectangle: a wooden door in the wall. ${GUIDE_PROMPT} The red rectangle is a hard border`), on);
  assert.ok(!/blue/i.test(off), "no sketch -> no word about blue lines");
  assert.ok(!off.includes("{guide}") && !on.includes("{guide}"));
  assert.ok(!/\s{2,}/.test(on) && !/\s{2,}/.test(off), "no double spaces where the field was");
  assert.equal(off, renderTilePrompt(LEGACY_TILE_PROMPTS[2], vars), "without a sketch the prompt is the W9 one word for word");
  // the sentence itself: English, says what the blue lines are, that they guide together with the description, and must go
  assert.ok(/^[\x20-\x7e]+$/.test(GUIDE_PROMPT), "plain ASCII English");
  assert.match(GUIDE_PROMPT, /blue/);
  assert.match(GUIDE_PROMPT, /guide/);
  assert.match(GUIDE_PROMPT, /together with the description/);
  assert.match(GUIDE_PROMPT, /do not leave any blue/);
  assert.equal(GUIDE_COLOR, "#0000ff", "pure blue, as the sentence says");
  assert.ok(Object.values(GUIDE_BRUSHES).every((v) => v > 0));
});

await test("guide prompt with the GM's own template: {guide} placed where written, appended when the template has no field", () => {
  const own = "Paint {description} here.";
  assert.equal(renderTilePrompt(own, { description: "a door", guide: GUIDE_PROMPT }), `Paint a door here. ${GUIDE_PROMPT}`);
  assert.equal(renderTilePrompt(own, { description: "a door", guide: "" }), "Paint a door here.");
  assert.equal(renderTilePrompt("{guide} Paint {description}.", { description: "a door", guide: GUIDE_PROMPT }), `${GUIDE_PROMPT} Paint a door.`);
});

await test("saved W9 default template migrates to the new default (with {guide}); own templates stay", () => {
  assert.ok(DEFAULT_TILE_PROMPT.includes("{guide}"));
  for (const t of LEGACY_TILE_PROMPTS) { assert.ok(isLegacyTilePrompt(t)); assert.equal(tilePromptTemplate(t), DEFAULT_TILE_PROMPT); }
  assert.equal(tilePromptTemplate(LEGACY_TILE_PROMPTS[2].replace(/ /g, "\r\n")), DEFAULT_TILE_PROMPT, "whitespace differences");
  assert.equal(tilePromptTemplate("My own {description}"), "My own {description}");
  assert.ok(!isLegacyTilePrompt(DEFAULT_TILE_PROMPT));
});

// ---------- every provider the tile feature supports gets the same text and the one picture ----------

const PNG = Uint8Array.from(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
const picture = new Blob([PNG], { type: "image/png" });
const B64 = Buffer.from(PNG).toString("base64");
function mockFetch(respond) {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return new Response(JSON.stringify(respond(String(url))), { status: 200, headers: { "content-type": "application/json" } });
  };
  return calls;
}
const prompt = renderTilePrompt(DEFAULT_TILE_PROMPT, { description: "a door", grid: 50, distance: 5, units: "ft", guide: GUIDE_PROMPT });

await test("OpenAI / Gemini / OpenRouter: the guide prompt is sent unchanged with the one picture (fake keys, mocked fetch)", async () => {
  const openai = await import("../scripts/providers/openai.mjs");
  const gemini = await import("../scripts/providers/gemini.mjs");
  const openrouter = await import("../scripts/providers/openrouter.mjs");
  let calls = mockFetch(() => ({ data: [{ b64_json: B64 }] }));
  await openai.generate({ apiKey: "sk-test-0000", model: "gpt-image-2.6-flare", prompt, refs: [picture], width: 1536, height: 1024, quality: "medium" });
  assert.equal(calls[0].init.body.get("prompt"), prompt);
  assert.equal(calls[0].init.body.getAll("image[]").length, 1);
  calls = mockFetch(() => ({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: B64 } }] } }] }));
  await gemini.generate({ apiKey: "g-test", model: "gemini-3.1-flash-image", prompt, refs: [picture], aspectRatio: "3:2", imageSize: "1K" });
  const gb = JSON.parse(calls[0].init.body).contents[0].parts;
  assert.equal(gb.length, 2);
  assert.equal(gb[1].text, prompt);
  calls = mockFetch(() => ({ data: [{ b64_json: B64 }], usage: { cost: 0.01 } }));
  await openrouter.generate({ apiKey: "or-test", model: "google/gemini-3.1-flash-image", prompt, refs: [picture], width: 1536, height: 1024 });
  const ob = JSON.parse(calls[0].init.body);
  assert.equal(ob.input_references.length, 1);
  assert.ok(JSON.stringify(ob).includes(JSON.stringify(prompt).slice(1, -1)), "prompt text in the OpenRouter body");
});

console.log(`\n${passed} passed${process.exitCode ? ", SOME FAILED" : ""}`);
