// 2026-12-09 picture dropped on the Scenes tab -> a new scene (scripts/scene/scene-drop.mjs). Fake Foundry, mocked upload /
// create / window: picture vs. non-picture drops (core keeps scenes, folders, actors, URLs), the folder a drop lands in, the OS
// file upload (folder, byte-for-byte lossy, PNG through the type's rules at full size), the grid math, GM only, skip setting,
// depth checkbox. NO network, NO paid call.
// Run from the module folder: node dev/test-scene-drop.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const notes = [];
globalThis.ui = { notifications: { info: (m) => notes.push(["info", m]), warn: (m) => notes.push(["warn", m]), error: (m) => notes.push(["error", m]) } };
globalThis.Hooks = { on() {}, once() {}, callAll() {}, call() { return true; } };
const settings = new Map();
globalThis.game = {
  user: { isGM: true },
  i18n: { has: () => false, localize: (k) => k, format: (k) => k },
  settings: { get: (ns, k) => settings.get(`${ns}.${k}`), register: (ns, k, o) => settings.set(`${ns}.${k}`, o.default) },
  scenes: new Map([["sc1", { id: "sc1", folder: { id: "fold2" } }], ["sc2", { id: "sc2", folder: null }]]),
  modules: new Map()
};
let canCreate = true;
globalThis.getDocumentClass = () => ({ canUserCreate: () => canCreate });

const D = await import("../scripts/scene/scene-drop.mjs");
const P = await import("../scripts/scene/scene-gen-plan.mjs");
const { MODULE_ID } = await import("../scripts/constants.mjs");

let passed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n`, e); process.exitCode = 1; }
};

/** A DataTransfer with `files` and a text/plain value. */
const dt = (files = [], text = "") => ({ files, getData: (t) => (t === "text/plain" ? text : "") });
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
const JPG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1]);
const file = (name, bytes, type) => new File([bytes], name, { type });

await test("picture vs. non-picture payloads (core keeps documents, folders, URLs, SVG, video)", () => {
  assert.equal(D.payloadImage({ type: "Tile", texture: { src: "maps/tavern.webp" }, fromFilePicker: true }), "maps/tavern.webp");
  assert.equal(D.payloadImage({ src: "ai-image-gen/x/a b.PNG?v=2" }), "ai-image-gen/x/a b.PNG?v=2");
  assert.equal(D.payloadImage({ path: "worlds/w/map.jpg" }), "worlds/w/map.jpg");
  assert.equal(D.payloadImage({ type: "Scene", uuid: "Scene.abc" }), "");
  assert.equal(D.payloadImage({ type: "Folder", uuid: "Folder.abc" }), "");
  assert.equal(D.payloadImage({ type: "Actor", uuid: "Actor.abc" }), "");
  assert.equal(D.payloadImage({ type: "Scene", uuid: "Compendium.x.y.Scene.z" }), "");
  assert.equal(D.payloadImage({ type: "Item", uuid: "Item.q", img: "icons/x.webp" }), "", "a document with an image is still a document");
  assert.equal(D.payloadImage({ type: "Tile", texture: { src: "https://evil.example/x.png" } }), "", "no remote URL");
  assert.equal(D.payloadImage({ src: "//cdn.example/x.png" }), "");
  assert.equal(D.payloadImage({ src: "data:image/png;base64,AAAA" }), "");
  assert.equal(D.payloadImage({ src: "icons/svg/mystery-man.svg" }), "", "SVG is an icon, not a map");
  assert.equal(D.payloadImage({ src: "maps/intro.webm" }), "", "video is not taken");
  assert.equal(D.payloadImage(null), "");
  // whole DataTransfers
  assert.equal(D.dropSources(dt([], JSON.stringify({ type: "Scene", uuid: "Scene.a" }))), null);
  assert.equal(D.dropSources(dt([], "plain text, not JSON")), null);
  assert.equal(D.dropSources(dt([file("notes.txt", new Uint8Array(4), "text/plain")])), null);
  assert.equal(D.dropSources(dt([file("logo.svg", new Uint8Array(4), "image/svg+xml")])), null);
  assert.deepEqual(D.dropSources(dt([], JSON.stringify({ type: "Tile", texture: { src: "a/b.png" } }))), { paths: ["a/b.png"] });
  const f = file("map.png", PNG, "image/png");
  assert.deepEqual(D.dropSources(dt([f, file("x.txt", new Uint8Array(2), "text/plain")])), { files: [f] });
  assert.equal(D.dropSources(dt([file("noType.webp", PNG, "")])).files.length, 1, "no MIME type: the extension decides");
});

await test("name and squares from the file name; grid math", () => {
  assert.equal(D.nameFromFile("C:/maps/old_tavern-night.webp"), "Old tavern night");
  assert.equal(D.nameFromFile("ai-image-gen/moinens-ai-gen/upscale/ruined-chapel-map-mbx1k2q3abc.webp"), "Ruined chapel map");
  assert.equal(D.nameFromFile("dungeon-entrance.png"), "Dungeon entrance", "a plain word is never cut as a suffix");
  assert.equal(D.nameFromFile("maps/Zamek%20%C5%9Bnie%C5%BCny.jpg"), "Zamek śnieżny");
  // live check 2026-12-09: a UUID-named picture lost its last group ("7bdeb7af 19aa 438b 9ada"); only the real save suffix is cut
  assert.equal(D.nameFromFile("worlds/w/7bdeb7af-19aa-438b-9ada-a112aed2221f.webp"), "7bdeb7af 19aa 438b 9ada a112aed2221f");
  assert.equal(D.nameFromFile("a/map-a112aed2221f.webp"), "Map a112aed2221f", "a hex group alone is no save time either");
  assert.equal(D.nameFromFile("a/castle-level2b.webp"), "Castle level2b", "a word with a digit is no save time");
  for (const rnd of ["", "7", "k2", "x9q"]) {
    const name = `cave-map-${Date.now().toString(36)}${rnd}`;
    assert.equal(D.stripSaveSuffix(name), "cave-map", `the module's own suffix (${rnd.length} random) is cut`);
  }
  // the real name builder (save-image.mjs saveImageBlobEx) and a 9-letter time (from 2059); past 2100 is no save time
  const saver = readFileSync(new URL("../scripts/save-image.mjs", import.meta.url), "utf8");
  assert.ok(saver.includes("`${slug(name)}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}."), "the save name format this reads");
  assert.equal(D.stripSaveSuffix(`tower-${Date.UTC(2070, 0, 1).toString(36)}ab1`), "tower");
  const late = `tower-${Date.UTC(2101, 0, 1).toString(36)}`;
  assert.equal(D.stripSaveSuffix(late), late);
  assert.equal(D.squaresFromName("tavern 30x20.png"), 30);
  assert.equal(D.squaresFromName("map_32×24_day.webp"), 32);
  assert.equal(D.squaresFromName("cave_4000x3000.png"), 0, "pixel sizes are no squares");
  assert.equal(D.squaresFromName("forest.png"), 0);
  assert.equal(D.defaultSquares(3000, "forest.png"), 30);
  assert.equal(D.defaultSquares(3000, "forest 22x15.png"), 22);
  assert.equal(D.defaultSquares(200, "tiny.png"), P.SQUARES_RANGE[0]);
  assert.equal(D.defaultSquares(20000, "huge.png"), P.SQUARES_RANGE[1]);
  assert.equal(D.pxPerSquare(3000, 30), 100);
  assert.equal(D.pxPerSquare(4096, 30), 137);
  assert.equal(D.pxPerSquare(4096, 30, "totm"), 0);
  const d = D.dropSceneData({ name: "Tavern", src: "a/t.png", w: 4096, h: 2048, squares: 30, folder: "fold1", from: "file" });
  assert.equal(d.grid.size, 137);
  assert.equal(d.width, 137 * 30);
  assert.equal(d.height, Math.round(2048 * d.width / 4096));
  assert.equal(d.folder, "fold1");
  assert.equal(d.levels[0].background.src, "a/t.png");
  assert.equal(d.flags[MODULE_ID].sceneMode, "map");
  assert.equal(d.flags[MODULE_ID][D.DROP_FLAG], "file");
  const t = D.dropSceneData({ name: "Hall", src: "a/h.png", w: 1920, h: 1080, squares: 30, mode: "totm" });
  assert.equal(t.grid.type, 0);
  assert.equal(t.width, 1920);
  assert.equal(t.folder, null);
  assert.equal(t.flags[MODULE_ID].sceneMode, "totm");
  assert.equal(t.padding, 0, "theatre of the mind: no padding, like a generated one (sceneData)");
  assert.ok(!("padding" in d), "a map: Foundry's default padding");
});

/** A fake list row: closest() walks a parent chain of {cls, dataset}. */
const row = (chain) => {
  const nodes = chain.map((n) => ({ ...n }));
  nodes.forEach((n, i) => {
    n.closest = (sel) => {
      for (let j = i; j < nodes.length; j++) {
        const c = nodes[j].cls;
        if (sel === ".directory-item" && c.includes("directory-item")) return nodes[j];
        if (sel === ".directory-item.folder" && c.includes("directory-item") && c.includes("folder")) return nodes[j];
        if (sel === ".directory-list" && c.includes("directory-list")) return nodes[j];
      }
      return null;
    };
  });
  return nodes[0];
};

await test("the folder a drop lands in", () => {
  const list = { cls: ["directory-list"], dataset: {} };
  assert.equal(D.dropFolderId(row([list])), null, "empty space = root");
  const folder = { cls: ["directory-item", "folder"], dataset: { folderId: "fold1", uuid: "Folder.fold1" } };
  assert.equal(D.dropFolderId(row([{ cls: ["folder-header"], dataset: {} }, folder, list])), "fold1", "on a folder header");
  assert.equal(D.dropFolderId(row([{ cls: ["directory-item", "entry"], dataset: { entryId: "sc1" } }, { cls: ["subdirectory"], dataset: {} }, folder, list])), "fold2",
    "on a scene: that scene's own folder");
  assert.equal(D.dropFolderId(row([{ cls: ["directory-item", "entry"], dataset: { entryId: "sc2" } }, list])), null);
});

await test("upload folder of an OS file = the scene type's own (generated scenes' folder)", () => {
  assert.equal(D.uploadDir("map"), "ai-image-gen/moinens-ai-gen/upscale");
  assert.equal(D.uploadDir("totm"), "ai-image-gen/moinens-ai-gen/scene-totm");
});

await test("the type folder formula has one copy (save-image.mjs typeDirFor): the drop, \"Generuj scenę\" and generateImage use it", async () => {
  const { typeDirFor } = await import("../scripts/save-image.mjs");
  const fs = await import("node:fs");
  assert.equal(typeDirFor("moinens-ai-gen.upscale", "moinens-ai-gen"), D.uploadDir("map"));
  assert.equal(typeDirFor("x.Some Type.v2", "Other Module"), "ai-image-gen/other-module/some-type-v2");
  for (const f of ["api.mjs", "scene/scene-gen.mjs", "scene/scene-drop.mjs"]) {
    const src = fs.readFileSync(new URL(`../scripts/${f}`, import.meta.url), "utf8");
    assert.ok(src.includes("typeDirFor(") && !src.includes('.split(".").slice(1).join("-"), "image")'), `${f}: no own copy of the formula`);
  }
});

// ---- the flow through the drop listener, with the seams mocked ----
const created = [], uploads = [], asked = [], depthRuns = [];
Object.assign(D.sceneDropDeps, {
  fileSize: async () => ({ w: 3000, h: 2000 }),
  pathSize: async () => ({ w: 2048, h: 2048 }),
  uploadFile: async (f, o) => { uploads.push([f.name, o]); return `${D.uploadDir(o.mode)}/${o.name}.webp`; },
  create: async (data) => { created.push(data); return { name: data.name, data }; },
  depth: async (s) => { depthRuns.push(s.name); },
  ask: async (info) => { asked.push(info); return { ...info, squares: 25, depth: true }; },
  skip: () => false
});
const flush = () => new Promise((r) => setTimeout(r, 20));
const dropEvent = (target, transfer) => {
  const ev = { target, dataTransfer: transfer, currentTarget: { querySelectorAll: () => [] }, prevented: 0, stopped: 0,
    preventDefault() { this.prevented++; }, stopPropagation() { this.stopped++; }, stopImmediatePropagation() {} };
  return ev;
};
const list = { cls: ["directory-list"], dataset: {} };
const folderRow = row([{ cls: ["folder-header"], dataset: {} }, { cls: ["directory-item", "folder"], dataset: { folderId: "fold1", uuid: "Folder.fold1" } }, list]);

await test("OS file on a folder: window, upload, scene in that folder, depth window", async () => {
  const ev = dropEvent(folderRow, dt([file("tavern 30x20.png", PNG, "image/png")]));
  assert.equal(D.onSceneDirectoryDrop(ev), true);
  assert.ok(ev.prevented && ev.stopped, "core's handler never sees it");
  await flush();
  assert.equal(asked.length, 1);
  assert.equal(asked[0].name, "Tavern 30x20");
  assert.equal(asked[0].squares, 30, "prefilled from the file name");
  assert.equal(uploads.length, 1);
  assert.equal(uploads[0][1].mode, "map");
  const s = created.at(-1);
  assert.equal(s.folder, "fold1");
  assert.equal(s.grid.size, 120, "3000 px / 25 squares (the window's answer)");
  assert.match(s.levels[0].background.src, /^ai-image-gen\/moinens-ai-gen\/upscale\//);
  assert.equal(s.flags[MODULE_ID][D.DROP_FLAG], "file");
  assert.deepEqual(depthRuns, ["Tavern 30x20"]);
});

await test("FilePicker drag on empty space: no upload, root, path kept", async () => {
  const n = created.length;
  const ev = dropEvent(row([list]), dt([], JSON.stringify({ type: "Tile", texture: { src: "maps/keep.webp" }, fromFilePicker: true, tileSize: 100 })));
  assert.equal(D.onSceneDirectoryDrop(ev), true);
  await flush();
  assert.equal(uploads.length, 1, "nothing uploaded");
  const s = created.at(-1);
  assert.equal(created.length, n + 1);
  assert.equal(s.levels[0].background.src, "maps/keep.webp");
  assert.equal(s.folder, null);
  assert.equal(s.flags[MODULE_ID][D.DROP_FLAG], "path");
});

await test("non-picture drops go to core untouched", async () => {
  const n = created.length;
  for (const t of [JSON.stringify({ type: "Scene", uuid: "Scene.sc1" }), JSON.stringify({ type: "Folder", uuid: "Folder.f" }), JSON.stringify({ type: "Actor", uuid: "Actor.a" }), "", "https://x/y.png"]) {
    const ev = dropEvent(row([list]), dt([], t));
    assert.equal(D.onSceneDirectoryDrop(ev), false, t);
    assert.equal(ev.prevented + ev.stopped, 0, t);
  }
  // a picture dropped OUTSIDE the list (header, footer): not ours either
  const outside = { closest: () => null };
  assert.equal(D.onSceneDirectoryDrop(dropEvent(outside, dt([file("a.png", PNG, "image/png")]))), false);
  await flush();
  assert.equal(created.length, n);
});

await test("GM only (and only a user who may create scenes)", async () => {
  const n = created.length;
  game.user = { isGM: false };
  assert.equal(D.onSceneDirectoryDrop(dropEvent(row([list]), dt([file("a.png", PNG, "image/png")]))), false);
  assert.equal(await D.sceneFromPicture({ path: "maps/a.png" }), null);
  game.user = { isGM: true };
  canCreate = false;
  assert.equal(D.onSceneDirectoryDrop(dropEvent(row([list]), dt([file("a.png", PNG, "image/png")]))), false);
  canCreate = true;
  await flush();
  assert.equal(created.length, n);
});

await test("window closed = nothing; skip setting = defaults, no window, no depth", async () => {
  const n = created.length, a = asked.length, u = uploads.length;
  D.sceneDropDeps.ask = async () => null;
  await D.scenesFromDrop({ files: [file("x.png", PNG, "image/png")] });
  assert.equal(created.length, n);
  assert.equal(uploads.length, u, "closed before the upload: nothing uploaded");
  D.sceneDropDeps.ask = async (i) => { asked.push(i); return i; };
  D.sceneDropDeps.skip = () => true;
  const d0 = depthRuns.length;
  const out = await D.scenesFromDrop({ paths: ["maps/forest.jpg"] }, { folder: "fold9" });
  assert.equal(asked.length, a, "no window");
  assert.equal(out.length, 1);
  const s = created.at(-1);
  assert.equal(s.grid.size, Math.round(2048 / 20), "2048 px -> 20 squares by default");
  assert.equal(s.name, "Forest");
  assert.equal(s.folder, "fold9");
  assert.equal(depthRuns.length, d0, "depth stays off by default");
  D.sceneDropDeps.skip = () => false;
});

await test("an error is told, never thrown; theatre of the mind is gridless", async () => {
  D.sceneDropDeps.fileSize = async () => { throw new Error("broken file"); };
  const e0 = notes.filter((x) => x[0] === "error").length;
  const out = await D.scenesFromDrop({ files: [file("bad.png", PNG, "image/png")] });
  assert.equal(out.length, 0);
  assert.equal(notes.filter((x) => x[0] === "error").length, e0 + 1);
  D.sceneDropDeps.ask = async (i) => ({ ...i, mode: "totm" });
  await D.scenesFromDrop({ paths: ["maps/hall.webp"] });
  const s = created.at(-1);
  assert.equal(s.grid.type, 0);
  assert.equal(s.width, 2048);
});

// ---- the real upload path (save-image + optimize) with a fake FilePicker ----
await test("OS file upload: lossy byte for byte; PNG through the type's rules at full size; non-image refused", async () => {
  const S = await import("../scripts/save-image.mjs");
  const disk = new Map();
  class DataField { constructor(o = {}) { Object.assign(this, o); } }
  const fields = { DataField, StringField: DataField, NumberField: DataField, BooleanField: DataField, ObjectField: DataField, SchemaField: DataField, ArrayField: DataField };
  globalThis.foundry = { data: { fields }, applications: { apps: { FilePicker: { implementation: {
    async createDirectory() { throw new Error("EEXIST"); },
    async browse() { return { files: [] }; },
    async upload(_s, dir, f, _b, opts) { const path = `${dir}/${f.name}`; disk.set(path, { f, opts }); return { path }; }
  } } } }, utils: {} };
  settings.set(`${MODULE_ID}.optimizeImages`, true);
  // the real uploadFile is the module's default seam; take it back from the import
  const real = (await import(`../scripts/scene/scene-drop.mjs?real=${Date.now()}`)).sceneDropDeps.uploadFile;
  const p1 = await real(file("Night Market.jpg", JPG, "image/jpeg"), { name: "Night Market", mode: "map" });
  assert.match(p1, /^ai-image-gen\/moinens-ai-gen\/upscale\/night-market-map-[a-z0-9]+\.jpg$/);
  assert.equal(disk.get(p1).opts.optimized, true, "byte for byte, marked so local-media-optimizer leaves it");
  assert.deepEqual(new Uint8Array(await disk.get(p1).f.arrayBuffer()), JPG);
  // optimize off: a PNG too goes byte for byte
  settings.set(`${MODULE_ID}.optimizeImages`, false);
  const p2 = await real(file("a.png", PNG, "image/png"), { name: "A", mode: "totm" });
  assert.match(p2, /^ai-image-gen\/moinens-ai-gen\/scene-totm\/a-map-[a-z0-9]+\.png$/);
  await assert.rejects(real(file("evil.png", new TextEncoder().encode("<svg></svg>"), "image/png"), { name: "E", mode: "map" }));
  // the PNG path: the type's options at full size (no canvas in node: the options are checked)
  const typeOpts = () => ({ maxEdge: 4096, quality: 0.85, qualityAuto: true, format: "webp", kind: "result" });
  assert.deepEqual(D.uploadOptions("image/png", true, typeOpts), { optimize: { ...typeOpts(), maxEdge: 0 } });
  assert.deepEqual(D.uploadOptions("image/png", false, typeOpts), { passthrough: true });
  for (const t of ["image/jpeg", "image/webp", "image/gif", "image/avif"]) assert.deepEqual(D.uploadOptions(t, true, typeOpts), { passthrough: true }, t);
  assert.ok(S.saveImageBlobEx);
});

console.log(`${passed} passed`);
