// 2026-12-14 (owner): a scene's theatre pictures, the Foundry side (data rules: theatre-core.mjs; the list: scene-tile.mjs).
// Every client:
//  - players get only the picture on show, or only the map levels (Scene#_getAvailableLevels: without it a player with token
//    vision could not open a level where he owns no token; it covers a reload and a late join too) and follow `show`;
//  - a scene opens on the picture on show (Scene#view, activation);
//  - on a theatre level: no token vision and no fog (tokenVision is scene-wide), darkness 0 in white daylight, no grid, the
//    camera on the whole picture (core keeps x / y / zoom across levels: the map's view is put back afterwards);
//  - a placeable made without levels goes to the map levels, not to the picture.
// GM: adding a picture, showing one, joining another scene's picture ("Dołącz jako teatr do sceny…").
import { MODULE_ID } from "../constants.mjs";
import { SHOW_FLAG, isTheatreLevel, theatreLevelsOf, mapLevelOf, shownLevelOf } from "./scene-mode.mjs";
import * as T from "./theatre-core.mjs";
import { esc, fmtSafe as F, loc as L } from "../ui-kit/util.mjs";

const onTheatre = () => isTheatreLevel(globalThis.canvas?.level);
const shows = (change) => foundry.utils.hasProperty(change, `flags.${MODULE_ID}.${SHOW_FLAG}`);

/**
 * Give a document its own `levels` array before one is written into it: v14 hands the schema's one default array to every
 * document made without levels and writes changes in place, so the levels of one new wall became the default of all the next
 * ones (seen live 2026-12-14: walls made on the map landed on the picture).
 */
const ownLevels = (doc) => { if (doc?._source && Array.isArray(doc._source.levels)) doc._source.levels = [...doc._source.levels]; };

/* ---------- GM: the pictures ---------- */

/** The id of what the table should see when the GM goes to picture `levelId` ("" = the map). */
const targetLevel = (scene, levelId) => levelId || mapLevelOf(scene)?.id || "";

/**
 * Add `src` to the scene as a theatre picture. Placeables that meant "every level" are given the map levels first.
 * @returns {Promise<Level>} the new level (or the one `job` made before)
 */
export async function addTheatrePicture(scene, { src, name = "", job = "" } = {}) {
  if (!game.user?.isGM || !scene || !src) return null;
  const made = T.levelOfJob(scene, job);
  if (made) return made;
  for (const { documentName, updates } of T.scopeUpdates(scene)) {
    for (const u of updates) ownLevels(scene[T.SCOPED[documentName]].get(u._id));
    await scene.updateEmbeddedDocuments(documentName, updates);
  }
  const [level] = await scene.createEmbeddedDocuments("Level", [T.theatreLevelData(scene, { src, name, job })]);
  return level ?? null;
}

/** A picture's depth after it was added (by the theatre type's settings; never a download), in the background. */
export function pictureDepth(scene, level) {
  import("./scene-map.mjs").then((m) => m.ensureMapDepth({ scene, levelId: level.id })).catch((e) => console.warn(`${MODULE_ID} | theatre depth`, e));
}

/** "+ Z pliku": pick a picture and add it (not shown until the GM clicks it). */
export function addFromFile(scene) {
  const Picker = foundry.applications.apps.FilePicker.implementation;
  return new Picker({
    type: "image",
    callback: async (path) => {
      try {
        const file = decodeURIComponent(String(path).split(/[?#]/)[0].split("/").pop() ?? "").replace(/\.[^.]+$/, "");
        const level = await addTheatrePicture(scene, { src: path, name: file });
        if (level) pictureDepth(scene, level);
      } catch (e) {
        console.error(`${MODULE_ID} | theatre picture`, e);
        ui.notifications.error(F("AIIMG.Theatre.Failed", { error: esc(e?.message ?? e) }));
      }
    }
  }).render(true);
}

/**
 * The table sees theatre picture `levelId` ("" = the map) from now on, and the GM views it. `entry` = a variant of that
 * picture to make its picture first ("base" = the original).
 */
export async function showPicture(scene, levelId = "", { entry = "" } = {}) {
  if (!game.user?.isGM || !scene) return;
  if (levelId && !isTheatreLevel(scene.levels.get(levelId))) return;
  if (entry) await (await import("../variant/variant-flow.mjs")).switchVariant(scene, { levelId, id: entry });
  if ((scene.flags?.[MODULE_ID]?.[SHOW_FLAG] ?? "") !== levelId) await scene.update({ [`flags.${MODULE_ID}.${SHOW_FLAG}`]: levelId });
  const level = targetLevel(scene, levelId);
  // a new variant redraws the board it is on: wait it out (core refuses to switch while it loads), and switch only if needed
  for (let i = 0; canvas.loading && i < 100; i++) await new Promise((r) => setTimeout(r, 100));
  if (level && !(canvas.scene === scene && canvas.level?.id === level)) await scene.view({ level });
}

/** Activate a scene on what is on show (core's own "Activate" goes through preUpdateScene below). */
export function activateScene(scene) {
  const shown = shownLevelOf(scene);
  const level = shown?.id ?? (theatreLevelsOf(scene).length ? mapLevelOf(scene)?.id : "");
  return scene.activate(level ? { viewOptions: { level } } : {});
}

/** Copy `source`'s picture(s), with their variants and records, into `target` as theatre pictures. The source stays. */
export async function joinAsTheatre(source, target) {
  if (!game.user?.isGM || !source || !target || source === target) return [];
  const pairs = [];
  for (const from of T.mergeSources(source)) {
    const level = await addTheatrePicture(target, { src: from.background.src, name: from === mapLevelOf(source, null) ? source.name : from.name });
    if (level) pairs.push({ from: from.id, to: level.id });
  }
  const update = T.mergeFlags(source, target, pairs);
  if (Object.keys(update).length) await target.update(update);
  return pairs;
}

/** A still picture on the scene's map level (what the list and the join can take). */
export const hasPicture = (scene) => {
  const p = mapLevelOf(scene)?.background?.src ?? "";
  return !!p && !/\.(webm|mp4|m4v|ogv|ogg|mov|svg)(\?|$)/i.test(p);
};

/** "Dołącz jako teatr do sceny…": ask for the scene, then join. */
export async function askJoin(source) {
  const list = game.scenes.contents.filter((s) => s !== source && hasPicture(s)).sort((a, b) => a.name.localeCompare(b.name, game.i18n.lang));
  if (!list.length) return ui.notifications.warn(L("AIIMG.Theatre.JoinNone"));
  const { DialogV2 } = foundry.applications.api;
  const id = await DialogV2.prompt({
    window: { title: F("AIIMG.Theatre.JoinTitle", { name: source.name }), icon: "fa-solid fa-masks-theater" }, position: { width: 440 }, rejectClose: false,
    content: `<p class="hint">${esc(L("AIIMG.Theatre.JoinHint"))}</p><div class="form-group"><label>${esc(L("AIIMG.SceneMap.PickScene"))}</label><div class="form-fields"><select name="scene">${list.map((s) => `<option value="${s.id}">${esc(s.name)}</option>`).join("")}</select></div></div>`,
    ok: { label: L("AIIMG.Theatre.JoinRun"), icon: "fa-solid fa-masks-theater", callback: (ev, b) => b.form.elements.scene.value }
  }).catch(() => null);
  const target = id ? game.scenes.get(id) : null;
  if (!target) return null;
  try {
    const pairs = await joinAsTheatre(source, target);
    ui.notifications.info(F("AIIMG.Theatre.Joined", { name: esc(source.name), target: esc(target.name), n: pairs.length }));
    return pairs;
  } catch (e) {
    console.error(`${MODULE_ID} | theatre join`, e);
    ui.notifications.error(F("AIIMG.Theatre.Failed", { error: esc(e?.message ?? e) }));
    return null;
  }
}

function contextEntry(app, entries) {
  const sceneOf = (li) => game.scenes.get(li.closest("[data-entry-id]")?.dataset.entryId);
  entries.push({
    label: L("AIIMG.Theatre.Join"),
    icon: "fa-solid fa-masks-theater",
    visible: (li) => !!game.user?.isGM && !!sceneOf(li) && hasPicture(sceneOf(li)),
    onClick: (event, li) => { const s = sceneOf(li); if (s) askJoin(s); }
  });
}

/* ---------- every client: the levels, the view ---------- */

let playerSeq = 0;
/** A player on this scene goes where `show` points now (waits while the canvas loads). */
function follow(scene, seq = ++playerSeq) {
  if (seq !== playerSeq || canvas.scene !== scene) return;
  if (canvas.loading) return void setTimeout(() => follow(scene, seq), 200);
  scene._availableLevels = null;   // core's cache of the levels with the player's tokens
  const available = [...scene.availableLevels];
  let level = shownLevelOf(scene) ?? mapLevelOf(scene, null);
  if (available.length && !available.includes(level)) level = available[0];
  if (level && canvas.level?.id !== level.id) scene.view({ level: level.id });
}

/** A getter of a class (or of its ancestors) that answers false on a theatre level. */
function offOnTheatre(cls, name) {
  let proto = cls?.prototype, desc = null;
  while (proto && !(desc = Object.getOwnPropertyDescriptor(proto, name))) proto = Object.getPrototypeOf(proto);
  if (!desc?.get) return console.warn(`${MODULE_ID} | theatre: no ${name} getter to change`);
  Object.defineProperty(cls.prototype, name, { configurable: true, get() { return onTheatre() ? false : desc.get.call(this); } });
}

/** Wrap a method of the Scene class: through libWrapper when it is there (no conflict with another module's wrapper). */
function wrapScene(name, fn) {
  const proto = CONFIG.Scene.documentClass.prototype;
  if (globalThis.libWrapper) {
    return void globalThis.libWrapper.register(MODULE_ID, `CONFIG.Scene.documentClass.prototype.${name}`, function (wrapped, ...args) { return fn.call(this, wrapped.bind(this), ...args); }, "WRAPPER");
  }
  const base = proto[name];
  proto[name] = function (...args) { return fn.call(this, base.bind(this), ...args); };
}

function wrapCore() {
  wrapScene("_getAvailableLevels", function (base, options) {
    const levels = base(options);
    return game.user.isGM ? levels : T.playerLevels(levels, this);
  });
  wrapScene("view", function (base, options = {}) {
    if (options.level === undefined && globalThis.canvas?.scene !== this) {
      const level = T.viewLevelFor(this, { gm: game.user.isGM, lastViewed: this._viewPosition?.level });
      if (level) options = { ...options, level };
    }
    return base(options);
  });
  offOnTheatre(CONFIG.Canvas.groups.visibility.groupClass, "tokenVision");
  offOnTheatre(CONFIG.Canvas.fogManager, "tokenVision");
}

/* ---------- every client: the canvas on a theatre level ---------- */

const darkened = new Set();    // scene ids whose prepared darkness this page set to 0 (core writes it back to the document)
const mapCamera = new Map();   // scene id -> the map's camera while a theatre picture is on the board
const fitted = new Set();      // scene ids whose camera is the picture's now

/** White daylight and no darkness on a picture; the scene's own darkness again on its map. */
function environment(config) {
  const scene = canvas.scene;
  if (onTheatre()) {
    darkened.add(scene.id);
    config.environment = { ...config.environment, darknessLevel: 0 };
    config.daylightColor = 0xFFFFFF;
  } else if (darkened.delete(scene.id)) {
    config.environment = { darknessLevel: scene._source.environment.darknessLevel, ...config.environment };
  }
}

/** Put the camera on the whole picture, in the part of the window the sidebar leaves free. */
function fitPicture() {
  const bg = canvas.primary.background;
  const w = bg?.texture?.width, h = bg?.texture?.height;
  if (!w || !h) return;
  const r = canvas.dimensions.sceneRect;
  const k = Math.min(r.width / w, r.height / h);   // textures.fit "contain"
  const side = ui.sidebar?.element?.getBoundingClientRect?.().width ?? 0;
  const scale = Math.min((window.innerWidth - side) / (w * k), window.innerHeight / (h * k));
  canvas.pan({ x: r.x + r.width / 2 + side / (2 * scale), y: r.y + r.height / 2, scale });
}

/** A player's "you have no token with vision" warning reads the scene's own field: off while a picture is drawn. */
const visionField = (on) => {
  const scene = canvas.scene;
  if (!scene || game.user.isGM) return;
  scene.tokenVision = on ? scene._source.tokenVision : false;
  scene._availableLevels = null;
};

function canvasInit() { if (onTheatre()) visionField(false); }

function canvasReady() {
  const id = canvas.scene?.id;
  if (!id) return;
  visionField(true);
  if (onTheatre()) {
    if (!fitted.has(id)) {
      const p = canvas.stage.pivot;
      mapCamera.set(id, { x: p.x, y: p.y, scale: canvas.stage.scale.x });
      fitted.add(id);
    }
    if (canvas.interface.grid?.mesh) canvas.interface.grid.mesh.visible = false;
    fitPicture();
  } else if (fitted.delete(id)) {
    canvas.pan(mapCamera.get(id));
  }
}

let registered = false;
/** init (every client): the hooks; core's methods are changed at setup, when the classes are final. */
export function registerTheatre() {
  if (registered) return;
  registered = true;
  Hooks.once("setup", wrapCore);
  Hooks.on("configureCanvasEnvironment", environment);
  Hooks.on("canvasInit", canvasInit);
  Hooks.on("canvasReady", canvasReady);
  Hooks.on("canvasTearDown", () => visionField(true));
  Hooks.on("updateScene", (scene, change) => { if (!game.user.isGM && shows(change)) follow(scene); });
  // the GM's page opens on the picture on show after a reload too
  Hooks.once("ready", () => {
    const open = () => {
      const scene = canvas.scene, shown = scene ? shownLevelOf(scene) : null;
      if (game.user.isGM && shown && canvas.level !== shown) scene.view({ level: shown.id });
    };
    if (globalThis.canvas?.ready) open(); else Hooks.once("canvasReady", () => setTimeout(open, 0));
  });
  // "Activate" from core's own menus: everyone lands on the picture on show
  Hooks.on("preUpdateScene", (scene, change, options) => {
    const shown = change.active === true ? shownLevelOf(scene) : null;
    if (shown && !options.viewOptions?.level) options.viewOptions = { ...options.viewOptions, level: shown.id };
  });
  Hooks.on("deleteLevel", (level, options, userId) => {
    const scene = level.parent;
    if (userId === game.user.id && scene?.flags?.[MODULE_ID]?.[SHOW_FLAG] === level.id) scene.update({ [`flags.${MODULE_ID}.${SHOW_FLAG}`]: "" });
  });
  for (const name of Object.keys(T.SCOPED)) {
    Hooks.on(`preCreate${name}`, (doc) => {
      const scene = doc.parent;
      if (!scene || doc.levels?.size) return;
      const levels = T.levelsForNew(scene, canvas.scene === scene ? canvas.level : null);
      if (levels.length) { ownLevels(doc); doc.updateSource({ levels }); }
    });
  }
  Hooks.on("getSceneContextOptions", contextEntry);
}
