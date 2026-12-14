// 2026-12-08 (owner: "nie mamy też rozróżnienia na top down i theater of the mind. powinno zmieniać prompty"): the scene
// mode (scripts/scene/scene-mode.mjs) and everything it changes: the generated scene's data (grid, flag), the image type
// (generation / upscale prompts, depth settings), depth floor levelling, the AI Tile prompt. No Foundry, no network.
// Run from the module folder: node dev/test-scene-mode.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// minimal Foundry stubs (settings.mjs reads foundry.data.fields at import time)
class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: { NumberField: Field, StringField: Field, ObjectField: Field, BooleanField: Field } }, utils: {} };
globalThis.game = { settings: { get: () => undefined }, user: { isGM: true } };

const M = await import("../scripts/scene/scene-mode.mjs");
const U = await import("../scripts/upscale/upscale-core.mjs");
const G = await import("../scripts/scene/scene-gen-plan.mjs");
const T = await import("../scripts/tile/tile-core.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};
const src = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");
const flagged = (mode) => ({ documentName: "Scene", flags: { "moinens-ai-gen": { sceneMode: mode } } });

await test("mode: read from the flag (data or getFlag), unknown / missing = map; one type per mode", () => {
  assert.deepEqual([...M.SCENE_MODES], ["map", "totm"]);
  assert.equal(M.sceneModeOf(null), "map");
  assert.equal(M.sceneModeOf({ flags: {} }), "map", "a scene made before the mode existed is a map");
  assert.equal(M.sceneModeOf(flagged("totm")), "totm");
  assert.equal(M.sceneModeOf(flagged("nonsense")), "map");
  assert.equal(M.sceneModeOf({ getFlag: (m, k) => (m === "moinens-ai-gen" && k === "sceneMode" ? "totm" : undefined) }), "totm");
  assert.equal(M.sceneTypeKey("map"), U.UPSCALE_TYPE_KEY);
  assert.equal(M.sceneTypeKey("totm"), U.TOTM_TYPE_KEY);
  assert.equal(M.sceneTypeKey(flagged("totm")), U.TOTM_TYPE_KEY);
  assert.equal(M.sceneTypeKey(null), U.UPSCALE_TYPE_KEY);
  assert.equal(M.sceneTypeKey({ type: "click" }), U.UPSCALE_TYPE_KEY, "an event passed by a click handler = the map type");
  assert.notEqual(U.TOTM_TYPE_KEY, U.UPSCALE_TYPE_KEY);
  assert.match(U.TOTM_TYPE_KEY, /^moinens-ai-gen\.[A-Za-z0-9_-]+$/, "a valid registered-type key");
  assert.deepEqual(M.sceneModeFlags("totm"), { "moinens-ai-gen": { sceneMode: "totm" } });
});

await test("generation prompts: map = top-down battle map; theatre of the mind = eye-level, not a map; both have {description}", () => {
  assert.match(U.MAP_GENERATE_PROMPT, /top-down battle map/);
  assert.ok(U.SCENE_GENERATE_PROMPT.includes("{description}"));
  assert.match(U.SCENE_GENERATE_PROMPT, /eye-level/);
  assert.match(U.SCENE_GENERATE_PROMPT, /not a map/);
  assert.ok(!/top-down|from above|orthographic|battle map/i.test(U.SCENE_GENERATE_PROMPT), U.SCENE_GENERATE_PROMPT);
  assert.ok(/^[\x20-\x7e]+$/.test(U.SCENE_GENERATE_PROMPT), "plain ASCII English, like the other templates");
});

await test("upscale prompts: the map's says top-down map, the scene's says eye-level illustration; the rest is the same text", () => {
  assert.match(U.MAP_UPSCALE_PROMPT, /top-down battle map/);
  assert.match(U.SCENE_UPSCALE_PROMPT, /eye-level illustration of a scene/);
  assert.ok(!/top-down|map/i.test(U.SCENE_UPSCALE_PROMPT), U.SCENE_UPSCALE_PROMPT);
  assert.notEqual(U.SCENE_UPSCALE_PROMPT, U.DEFAULT_UPSCALE_PROMPT, "the replace found its words");
  const tail = (p) => p.slice(p.indexOf("it was enlarged"));
  assert.equal(tail(U.SCENE_UPSCALE_PROMPT), tail(U.MAP_UPSCALE_PROMPT));
});

await test("the two types are registered with their own prompts and the same other defaults (module.mjs)", () => {
  const s = src("scripts/module.mjs");
  assert.match(s, /key: UPSCALE_TYPE_KEY,[^\n]*\n\s*defaults: sceneDefaults\(MAP_GENERATE_PROMPT, MAP_UPSCALE_PROMPT\)/);
  assert.match(s, /key: TOTM_TYPE_KEY,[^\n]*\n\s*defaults: sceneDefaults\(SCENE_GENERATE_PROMPT, SCENE_UPSCALE_PROMPT\)/);
});

await test("generated scene: a map gets a square grid of `squares` across; theatre of the mind is gridless; both record the mode", () => {
  const map = G.sceneData({ name: "A", src: "x.webp", w: 2400, h: 2400, squares: 24 });
  assert.deepEqual(map.grid, { size: 100 });
  assert.deepEqual(map.flags, { "moinens-ai-gen": { sceneMode: "map", sketchView: { mode: "flat", strength: 0.1, cx: 0.5, cy: 0.5 } } }, "a map records its view (flat when none: 2026-12-09)");
  const totm = G.sceneData({ name: "B", src: "y.webp", w: 3072, h: 2048, squares: 24, mode: "totm" });
  assert.deepEqual(totm.grid, { type: 0 }, "CONST.GRID_TYPES.GRIDLESS");
  assert.deepEqual(totm.flags, { "moinens-ai-gen": { sceneMode: "totm" } });
  assert.deepEqual(totm.levels, [{ name: "B", background: { src: "y.webp" } }]);
  assert.equal(totm.width, 3072);
  assert.equal(G.sceneData({ name: "C", src: "z", w: 100, h: 100, squares: 6, mode: "bad" }).flags["moinens-ai-gen"].sceneMode, "map");
  assert.deepEqual({ ...G.MODE_SHAPE }, { map: "1:1", totm: "3:2" }, "2026-12-09: shapes are the model's aspects");
  assert.ok(Object.values(G.MODE_SHAPE).every((k) => Object.values(G.SCENE_SHAPES).includes(k)));
});

await test("scene generation uses the mode's type for price, key, settings and the call (scene-gen.mjs)", () => {
  const s = src("scripts/scene/scene-gen.mjs");
  assert.ok(!/import[^\n]*UPSCALE_TYPE_KEY|typeKey: UPSCALE_TYPE_KEY/.test(s), "no fixed map type left");
  // (2026-12-09: the type is picked once, in estimateScene, and the run uses the estimate's typeKey; dev/test-scene-gen.mjs drives it)
  assert.match(s, /const mode = normalizeSceneMode\(o\.mode\);\s*const typeKey = sceneTypeKey\(mode\);/);
  assert.match(s, /typeKey: e\.typeKey, description, name: a\.name/);
  assert.match(s, /sceneData\(\{ name, src, w, h, squares, mode, style, view: paintView, description \}\)/);
});

await test("depth: the floor is levelled only on a map; the scene's type gives the settings; the hook says the mode (scene-map.mjs)", () => {
  assert.equal(M.levelsFloor("map"), true);
  assert.equal(M.levelsFloor("totm"), false);
  assert.equal(M.levelsFloor(undefined), true);
  const s = src("scripts/scene/scene-map.mjs");
  assert.match(s, /typeKey: sceneTypeKey\(mode\)[^\n]*level: levelsFloor\(mode\)/);
  assert.match(s, /depthOnFor\(getConfig\(sceneTypeKey\(scene, map\.levelId\)\)\)/);
  assert.match(s, /Hooks\.callAll\(SCENE_DEPTH_HOOK, \{[^}]*why, mode \}\)/);
  assert.ok(!s.includes("UPSCALE_TYPE_KEY,"), "no fixed map type in the depth run");
});

await test("upscale: a scene's target type follows its mode (upscale-flow targetFor, upscale-entry upscaleTypeKey)", async () => {
  const E = await import("../scripts/upscale/upscale-entry.mjs");
  assert.equal(E.upscaleTypeKey(flagged("totm")), U.TOTM_TYPE_KEY);
  assert.equal(E.upscaleTypeKey({ documentName: "Scene", flags: {} }), U.UPSCALE_TYPE_KEY);
  assert.match(src("scripts/upscale/upscale-flow.mjs"), /typeKey: sceneTypeKey\(doc, level\?\.id\), kind: "scene"/);
});

await test("AI Tile: the map prompt is word for word the previous default; theatre of the mind has no battle map and no grid scale", () => {
  const vars = { description: "a wooden door in the wall", grid: 141.7, distance: 5, units: "ft", guide: T.GUIDE_PROMPT };
  const prev = T.LEGACY_TILE_PROMPTS[3];
  assert.ok(prev.includes("{guide}") && prev.startsWith("This is a top-down battle map."), "the 2026-11-27 default is a legacy template now");
  assert.equal(T.renderTilePrompt(T.DEFAULT_TILE_PROMPT, vars), T.renderTilePrompt(prev, vars), "map: unchanged");
  assert.equal(T.renderTilePrompt(T.DEFAULT_TILE_PROMPT, { ...vars, mode: "map" }), T.renderTilePrompt(prev, vars));
  assert.equal(T.renderTilePrompt(T.DEFAULT_TILE_PROMPT, { ...vars, guide: "" }), T.renderTilePrompt(T.LEGACY_TILE_PROMPTS[2], { ...vars, guide: "" }));
  const p = T.renderTilePrompt(T.DEFAULT_TILE_PROMPT, { ...vars, mode: "totm" });
  assert.match(p, /^This is an eye-level illustration of a scene, drawn in perspective \(not a map\)\./);
  assert.ok(!/battle map|grid square|142 px|5 ft/.test(p), p);
  assert.match(p, /Keep the same camera, zoom and scale, lighting and art style\./);
  assert.ok(p.includes(T.GUIDE_PROMPT));
  assert.ok(!p.includes("{") && !/\s{2}/.test(p) && !/\(\s*\)/.test(p), p);
  // the sketch sentence fits both: no "map" in it
  assert.ok(!/map/i.test(T.GUIDE_PROMPT), T.GUIDE_PROMPT);
  // a saved template equal to the previous default moves to the new one; the GM's own stays and may use {view} / {scale}
  assert.equal(T.tilePromptTemplate(prev), T.DEFAULT_TILE_PROMPT);
  assert.equal(T.renderTilePrompt("Edit {view}: {description} ({scale})", { description: "x", grid: 50, distance: 5, units: "ft", mode: "totm" }), `Edit ${T.TILE_VIEWS.totm}: x`);
  assert.equal(T.renderTilePrompt("Edit {view}: {description} ({scale})", { description: "x", grid: 50, distance: 5, units: "ft" }), "Edit a top-down battle map: x (one grid square is about 50 px, which is 5 ft)");
  assert.match(src("scripts/tile/tile-flow.mjs"), /mode: sceneModeOf\(scene, job\.levelId\)/);
});

await test("lang: every new key in English and Polish; the settings / depth hints name the type", () => {
  const en = JSON.parse(src("lang/en.json")), pl = JSON.parse(src("lang/pl.json"));
  const keys = ["AIIMG.Upscale.TypeLabelTotm", "AIIMG.SceneMap.GenMode", "AIIMG.SceneMap.Mode.map", "AIIMG.SceneMap.Mode.totm",
    "AIIMG.SceneMap.ModeHint.map", "AIIMG.SceneMap.ModeHint.totm", "AIIMG.SceneMap.ModeHintScene", "AIIMG.SceneMap.GenNameDefaultTotm"];
  for (const k of keys) { assert.ok(en[k], `en ${k}`); assert.ok(pl[k], `pl ${k}`); }
  for (const k of ["AIIMG.SceneMap.Settings", "AIIMG.SceneMap.DepthHint"]) { assert.ok(en[k].includes("{type}"), k); assert.ok(pl[k].includes("{type}"), k); }
  assert.equal(pl["AIIMG.SceneMap.Mode.totm"], "Teatr umysłu");
});

console.log(`test-scene-mode: ${passed} passed`);
