// Bughunt 8 w2 (BH8W2-AG1): a tile made for the map lands on the map, also when the GM looks at a theatre picture of that
// scene by the time it is pasted (batch result, Accept). Run: node dev/test-ai-tile-level.mjs
import assert from "node:assert/strict";

class Field { constructor(o) { this.o = o; } }
globalThis.foundry = { data: { fields: new Proxy({}, { get: () => Field }) }, utils: { getRoute: (p) => p, randomID: () => "id" },
  applications: { api: { ApplicationV2: class {}, HandlebarsApplicationMixin: (B) => class extends B {}, DialogV2: class {} }, apps: {} } };
globalThis.game = { settings: { get: () => undefined }, user: { isGM: true }, modules: new Map() };
globalThis.Hooks = { on() {}, once() {}, off() {}, callAll() {} };
globalThis.CONFIG = {};

const { createTile, geomFromMeta } = await import("../scripts/tile/tile-flow.mjs");
const { packGeometry } = await import("../scripts/tile/tile-core.mjs");

const level = (id, sort, theatre = false) => ({ id, sort, flags: theatre ? { "moinens-ai-gen": { sceneMode: "totm" } } : {} });
function sceneOf(...levels) {
  const map = new Map(levels.map((l) => [l.id, l]));
  map.sorted = levels;
  const made = [];
  return { id: "s", levels: map, tiles: Object.assign([], { contents: [] }), made,
    createEmbeddedDocuments: async (_n, data) => { made.push(...data); return data; } };
}
const rect = { x: 0, y: 0, width: 100, height: 100 };

let scene = sceneOf(level("map", 0), level("pic", 1, true));
await createTile(scene, rect, "a.webp", {}, "map");
assert.deepEqual(scene.made.at(-1).levels, ["map"], "made on the map");
await createTile(scene, rect, "a.webp", {}, "pic");
assert.deepEqual(scene.made.at(-1).levels, ["pic"], "made on the picture stays there");
await createTile(scene, rect, "a.webp", {});   // an older batch record names no level
assert.deepEqual(scene.made.at(-1).levels, ["map"], "unknown level: the map");

scene = sceneOf(level("a", 0), level("b", 1));
await createTile(scene, rect, "a.webp", {}, "b");
assert.equal(scene.made.at(-1).levels, undefined, "no theatre pictures: core's default as before");

// the level survives the batch record
const g = geomFromMeta(packGeometry({ sceneId: "s", bbox: rect, region: rect, ratio: 1, points: [{ x: 0, y: 0 }], feather: 0, levelId: "map" }));
assert.equal(g.levelId, "map");
console.log("ok   ai tile level");
