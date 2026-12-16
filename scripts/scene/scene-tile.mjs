// 2026-12-14 (owner: "w panelu map są kafelki map"): the map tiles of the Scenes sidebar tab (GM only: core renders that tab for
// GMs alone). A click on a tile VIEWS the scene (core's own click opened Scene Configuration: now the cog, top right);
// "Activate" top left (the scene for everyone, as the context menu's); "Splash" left of the cog opens the scene's splash
// pictures (splash/splash.mjs); "Variants" bottom left opens the scene's map variants
// inside the list, under its tile (all three lists: a grid of thumbnails, tile-list.mjs; a thumbnail under the pointer or the
// keyboard focus shows large beside the sidebar, readiness/hover-preview.mjs); "Teatr" bottom right opens the theatre pictures of the same scene and their variants. A
// click on a variant makes it the level's map (variant-flow switchVariant, what "Show" in the Variants window does); a click
// in "Teatr" shows that picture (or the map) to the table (theatre.mjs showPicture). Drag and drop, the context menu, folders and search stay core's: everything sits inside the
// entry's own <li>, so it hides, moves and sorts with it. Rules: scene-tile-core.mjs.
// Keyboard: in the game view Foundry's own keys take Tab, Space and Enter away from a focused element; data-keyboard-focus
// hands them back, only while a control is focused BY the keyboard (after a mouse click Space still pauses the game).
// ArrowDown in the tab's search box goes to the first tile, Tab walks the controls (in a list the arrows too), Escape closes the
// open variant group, then the list, then leaves.
import { MODULE_ID } from "../constants.mjs";
import { tileState, variantRows } from "./scene-tile-core.mjs";
import { pictureOf } from "./scene-buttons.mjs";
import { mapLevelOf } from "./scene-mode.mjs";
import { theatreRows } from "./theatre-core.mjs";
import { drawList } from "./tile-list.mjs";
import { createHoverPreview } from "../readiness/hover-preview.mjs";
import { showPicture, activateScene, addFromFile } from "./theatre.mjs";
import { splashRecord, entryState, styleNameKey, splashStyle } from "../splash/splash-core.mjs";
import { safeMessage } from "../redact.mjs";
import { esc, fmtSafe as F, loc as L } from "../ui-kit/util.mjs";

const TILE = "aiimg-scene-tile";
const open = new Map();   // scene id -> the id of its open list (one per tile; kept over the directory's re-renders)
let coreClick = null;     // core's click on an entry (Scene Configuration): the cog runs it
let refocus = null;       // {id, role}: the control a keyboard action was on, focused again after re-renders take it away
const expanded = new Set();   // "<scene id>:<level id>": the theatre pictures whose variants are open
const scrolls = new Map();    // "<scene id>:<list id>": how far a list is scrolled (kept over re-renders)
const previews = new Map();   // a Scenes directory's element -> the large preview of its thumbnails

/** Keep `role` of scene `id` focused over the re-renders the action causes; a press of the mouse or some seconds end it. */
function remember(id, role) {
  const mine = refocus = { id, role };
  const drop = () => { if (refocus === mine) refocus = null; };
  document.addEventListener("pointerdown", drop, { capture: true, once: true });
  setTimeout(drop, 8000);
}

/** Foundry's keybindings leave a keyboard-focused control alone (KeyboardManager#hasFocus reads data-keyboard-focus). */
function keyboardFocus(el) {
  el.addEventListener("focus", () => { el.dataset.keyboardFocus = String(el.matches(":focus-visible")); });
}

const directories = () => [ui.scenes, ui.scenes?.popout].map((a) => a?.element).filter(Boolean);
const tilesOf = (id = "") => directories().flatMap((el) => [...el.querySelectorAll(`li.entry[data-entry-id${id ? `="${id}"` : ""}]`)]);

const previewOf = (li) => [...previews].find(([root]) => root.contains(li))?.[1];

/** The large preview goes beside the sidebar (or its popout), level with the thumbnail. */
function besideSidebar(node) {
  const side = (node.closest(".sidebar-popout") ?? node.closest("#sidebar") ?? node.closest("li.entry")).getBoundingClientRect();
  const { top, bottom } = node.getBoundingClientRect();
  return { left: side.left, right: side.right, top, bottom };
}

/** Let go of the previews of directory elements that are gone (`closing` too). */
function dropPreviews(closing = null) {
  for (const [root, preview] of previews) if (root === closing || !root.isConnected) { preview.dispose(); previews.delete(root); }
}

/** One preview per directory element. */
function wirePreview(root) {
  dropPreviews();
  if (previews.has(root)) return;
  previews.set(root, createHoverPreview(root, { selector: ".aiimg-tile-thumb", around: besideSidebar, focus: true, max: 680,
    keyOf: (n) => `${n.closest("li.entry")?.dataset.entryId}:${n.dataset.aiimgTile}` }));
}

/** A tile control. */
function control(role, cls, html, label, onClick) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.dataset.aiimgTile = role;
  b.innerHTML = html;
  if (label) { b.setAttribute("aria-label", label); b.dataset.tooltip = esc(label); }
  b.draggable = false;
  keyboardFocus(b);
  b.addEventListener("click", async (ev) => {
    ev.preventDefault();
    ui.context?.close();
    const li = b.closest("li.entry");
    if (!ev.detail) remember(li?.dataset.entryId, role);   // detail 0 = pressed with the keyboard
    try { await onClick(ev, b, li); }
    catch (e) { console.error(`${MODULE_ID} | scene tile ${role}`, e); ui.notifications.error(safeMessage(e?.message ?? String(e))); }
  });
  return b;
}

const icon = (cls) => `<i class="${cls}" inert></i>`;

/** Add (or bring up to date) our controls on one entry. */
function decorate(li, app) {
  const scene = game.scenes.get(li.dataset.entryId);
  const name = li.querySelector(":scope > .entry-name");
  if (!scene || !name) return;
  if (!li.classList.contains(TILE)) {
    li.classList.add(TILE);
    name.tabIndex = 0;
    name.setAttribute("role", "button");
    name.setAttribute("aria-label", F("AIIMG.SceneTile.View", { name: scene.name }));
    keyboardFocus(name);
    name.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      ev.stopPropagation();
      remember(li.dataset.entryId, "view");
      if (!ev.repeat) name.click();
    });
    li.addEventListener("keydown", (ev) => {
      // a control focused by the mouse (a right click, then Escape for the menu) is Foundry's business
      if (ev.key !== "Escape" || ev.target.dataset.keyboardFocus !== "true") return;
      ev.preventDefault();
      ev.stopPropagation();
      const shown = open.get(scene.id);
      if (!shown) { refocus = null; return document.activeElement?.blur(); }
      setOpen(scene.id, "");
      li.querySelector(`[data-aiimg-tile="${shown}"]`)?.focus();
    });
  }
  const had = li.contains(document.activeElement) ? document.activeElement.dataset.aiimgTile : "";
  previewOf(li)?.rerendered(li);
  const old = li.querySelector(":scope > .aiimg-tile-list");
  const tall = old ? { source: old.dataset.source, height: old.offsetHeight } : null;
  li.querySelectorAll(":scope > [data-aiimg-tile]").forEach((n) => n.remove());

  const level = mapLevelOf(scene);
  const state = tileState(scene, { levelId: level?.id ?? "", picture: pictureOf(scene) });

  if (state.active) {
    const badge = document.createElement("span");
    badge.className = "aiimg-tile-btn aiimg-tile-activate aiimg-tile-active";
    badge.dataset.aiimgTile = "active";
    badge.innerHTML = `${icon("fa-solid fa-bullseye")}<span>${esc(L("AIIMG.SceneTile.Active"))}</span>`;
    li.append(badge);
  } else {
    li.append(control("activate", "aiimg-tile-btn aiimg-tile-activate", `<span>${esc(L("AIIMG.SceneTile.Activate"))}</span>`, "",
      () => activateScene(game.scenes.get(scene.id))));
  }

  addList(li, scene, level?.id ?? "", SPLASH, state);   // before the cog: it sits to its left
  li.append(control("config", "aiimg-tile-btn aiimg-tile-config", icon("fa-solid fa-gear"), F("AIIMG.SceneTile.Configure", { name: scene.name }),
    (ev, b) => coreClick.call(app, ev, b)));

  for (const source of LISTS) addList(li, scene, level?.id ?? "", source, state);
  // the list holds its height while it loads again (the sidebar does not jump)
  const box = li.querySelector(":scope > .aiimg-tile-list");
  if (box && tall?.source === box.dataset.source) box.style.minHeight = `${tall.height}px`;
  li.classList.toggle("aiimg-tile-open", !!li.querySelector(":scope > .aiimg-tile-list"));
  restoreFocus(li, had);
}

/** A source's corner button and, when it is the tile's open one, its list under the picture. */
function addList(li, scene, levelId, source, state) {
  const { shown, count } = source.state(state);
  if (!shown) { if (open.get(scene.id) === source.id) open.delete(scene.id); return; }
  const isOpen = open.get(scene.id) === source.id;
  const toggle = control(source.id, `aiimg-tile-btn aiimg-tile-toggle aiimg-tile-${source.id}-toggle`,
    `<span>${esc(L(source.label))}</span>${count ? `<b class="aiimg-tile-count">${count}</b>` : ""}${icon(`fa-solid fa-chevron-${isOpen ? "up" : "down"}`)}`, "",
    () => setOpen(scene.id, open.get(scene.id) === source.id ? "" : source.id));
  toggle.setAttribute("aria-expanded", String(isOpen));
  li.append(toggle);
  if (!isOpen) return;
  const box = document.createElement("div");
  box.className = "aiimg-tile-list";
  box.dataset.aiimgTile = "list";
  box.dataset.source = source.id;
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", F(source.title, { name: scene.name }));
  li.append(box);
  fillList(box, scene, levelId, source).catch((e) => console.error(`${MODULE_ID} | scene tile ${source.id}`, e));
}

/**
 * Focus the control of the same role again (the one focused before, or the one that was just used). What is not listed any
 * more hands it on: a variant (the original, now the picture itself) to its picture.
 */
function restoreFocus(li, had = "") {
  const mine = refocus?.id === li.dataset.entryId ? refocus.role : "";
  const lost = !document.activeElement || document.activeElement === document.body;
  const role = had || (lost ? mine : "");
  if (!role) return;
  const find = (r) => li.querySelector(`[data-aiimg-tile="${r}"]`);
  const loading = li.querySelector(":scope > .aiimg-tile-list")?.childElementCount === 0;
  const el = role === "view" ? li.querySelector(":scope > .entry-name")
    : find(role) ?? (role === "activate" ? li.querySelector(":scope > .entry-name") : !loading && role.includes(":") ? find(role.split(":")[0]) : null);
  if (!el) return;   // none: a thumbnail of a list not filled yet (fillList tries again)
  const focus = () => el.focus({ preventScroll: true });   // a focus the re-render only puts back shows no preview
  const preview = previewOf(li);
  if (preview) preview.quiet(focus); else focus();
}

/** Load a source's list ({none, items, adds}: tile-list.mjs drawList) and draw it. */
async function fillList(box, scene, levelId, source) {
  const list = await source.load(scene, levelId);
  if (!box.isConnected) return;
  const key = `${scene.id}:${source.id}`;
  drawList(box, list, { prefix: source.id, control, expanded, groupKey: (id) => `${scene.id}:${id}`,
    scroll: { get: () => scrolls.get(key) ?? 0, set: (top) => scrolls.set(key, top) } });
  box.style.minHeight = "";
  restoreFocus(box.closest("li.entry"));
}

/** The scene's splash pictures (top right, left of the cog): a click chooses the one shown on entry, or turns it off. */
const SPLASH = {
  id: "splash",
  label: "AIIMG.Splash.Button",
  title: "AIIMG.Splash.TitleOf",
  state: (tile) => ({ shown: true, count: tile.splashes }),
  async load(scene) {
    const flow = () => import("../splash/splash.mjs");
    const record = splashRecord(scene);
    const state = entryState(scene, game.modules.get("sketch-reveal"));
    const note = !record.items.length ? L("AIIMG.Splash.None") : state === "ok" ? "" : L(`AIIMG.Splash.Entry.${state}`);
    return {
      none: note,
      items: record.items.map((i) => ({
        id: i.id, path: i.path, thumb: i.path, name: splashStyle(i.style) ? L(styleNameKey(i.style)) : L("AIIMG.Splash.Button"),
        // the chosen one says so under the name, behind the eye
        note: record.current === i.id ? L("AIIMG.Splash.Chosen") : i.created ? new Date(i.created).toLocaleString(game.i18n.lang, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "",
        on: record.current === i.id, again: true, onText: "", tip: L("AIIMG.Splash.Choose"), onTip: L("AIIMG.Splash.TurnOff"),
        pick: () => flow().then((m) => m.chooseSplash(scene, i.id)),
        tools: [
          { id: "view", icon: "fa-solid fa-magnifying-glass", label: L("AIIMG.Splash.Preview"), run: () => flow().then((m) => m.previewSplash(scene, i.id)) },
          { id: "remove", icon: "fa-solid fa-trash", label: L("AIIMG.Splash.Remove"), run: () => flow().then((m) => m.removeSplash(scene, i.id)) }
        ]
      })),
      adds: [{ id: "new", label: L("AIIMG.Splash.New"), run: () => flow().then((m) => m.newSplash(scene)) }],
      // the right click on a picture is the picture's menu, not the scene's
      menu: [
        { label: "AIIMG.Splash.Edit", icon: "fa-solid fa-pen-to-square", visible: () => !!game.modules.get("sketch-reveal")?.active, run: (id) => flow().then((m) => m.editSplash(scene, id)) },
        { label: "AIIMG.Splash.Test", icon: "fa-solid fa-play", visible: () => !!game.modules.get("sketch-reveal")?.active, run: (id) => flow().then((m) => m.testSplash(scene, id)) },
        { label: "AIIMG.Splash.ShowAll", icon: "fa-solid fa-users", visible: () => !!game.modules.get("sketch-reveal")?.active, run: (id) => flow().then((m) => m.showSplash(scene, id)) },
        { label: "AIIMG.Splash.Choose", icon: "fa-solid fa-eye", visible: (id) => splashRecord(scene).current !== id, run: (id) => flow().then((m) => m.chooseSplash(scene, id)) },
        { label: "AIIMG.Splash.TurnOffMenu", icon: "fa-solid fa-eye-slash", visible: (id) => splashRecord(scene).current === id, run: (id) => flow().then((m) => m.chooseSplash(scene, id)) },
        { label: "AIIMG.Splash.Remove", icon: "fa-solid fa-trash", run: (id) => flow().then((m) => m.removeSplash(scene, id)) }
      ]
    };
  }
};

/** The level's map variants (bottom left). */
const VARIANTS = {
  id: "variants",
  label: "AIIMG.Variant.Button",
  title: "AIIMG.Variant.TitleOf",
  state: (tile) => ({ shown: tile.variants, count: tile.count }),
  async load(scene, levelId) {
    const flow = await import("../variant/variant-flow.mjs");
    const list = await flow.variantsOf(scene, levelId);
    const rows = variantRows(scene, list);
    return {
      none: rows.some((r) => r.id !== "base") ? "" : L("AIIMG.SceneTile.NoVariants"),
      items: rows.map((r) => ({
        ...r, name: L(r.nameKey), onText: L("AIIMG.Variant.OnShow"), tip: L("AIIMG.SceneTile.UseAsMap"),
        blocked: r.blocked ? L(`AIIMG.Variant.Blocked.${r.blocked}`) : "",
        pick: () => show(scene, list.levelId, r.id)
      })),
      adds: [{ id: "new", label: L("AIIMG.SceneTile.NewVariant"), run: () => newVariant(scene, list.levelId) }]
    };
  }
};
const newVariant = (scene, levelId) => import("../variant/variant-app.mjs").then((m) => m.VariantApp.open({ scene, levelId }));

/** The theatre pictures of the same scene (bottom right): "Mapa", each picture with its variants, then the two ways to add one. */
const THEATRE = {
  id: "theatre",
  label: "AIIMG.Theatre.Button",
  title: "AIIMG.Theatre.TitleOf",
  state: (tile) => ({ shown: tile.theatre, count: tile.pictures }),
  async load(scene) {
    const list = theatreRows(scene);
    const onText = L("AIIMG.Theatre.OnShow");
    const show = L("AIIMG.Theatre.Show"), back = L("AIIMG.Theatre.ShowMap");
    const map = { id: "map", path: list.map.path, thumb: list.map.thumb, name: L("AIIMG.Theatre.Map"), on: list.map.on, onText, again: true,
      tip: back, onTip: back, pick: () => showPicture(scene, "") };
    const pictures = list.pictures.map((p) => ({
      id: p.levelId, path: p.path, thumb: p.thumb, name: p.name, on: p.on, onText, again: true, tip: show, onTip: show,
      pick: () => showPicture(scene, p.levelId),
      tools: [{ id: "new", icon: "fa-solid fa-plus", label: L("AIIMG.Theatre.NewVariant"), run: () => newVariant(scene, p.levelId) }],
      variants: {
        label: F("AIIMG.Theatre.Variants", { name: p.name, n: p.count }), count: p.count,
        items: p.variants.map((v) => ({
          id: `${p.levelId}:${v.id}`, path: v.path, thumb: v.thumb, name: L(v.nameKey), note: v.note, on: v.on, current: v.current && !v.on,
          onText, again: true, tip: show, onTip: show, pick: () => showPicture(scene, p.levelId, { entry: v.id })
        }))
      }
    }));
    return {
      none: list.pictures.length ? "" : L("AIIMG.Theatre.None"),
      items: [map, ...pictures],
      adds: [
        { id: "new", label: L("AIIMG.Theatre.NewPicture"), run: () => import("./scene-gen.mjs").then((m) => m.generateTheatre(scene)) },
        { id: "file", label: L("AIIMG.Theatre.FromFile"), run: () => addFromFile(scene) }
      ]
    };
  }
};
/** The lists a tile can open, each with its own corner button (styles/module.css .aiimg-tile-<id>-toggle). */
const LISTS = [VARIANTS, THEATRE];

/**
 * Make entry `id` the level's map (variant-flow switchVariant), then renew the scene's thumbnail when that level is the map's
 * one (the tile would keep the old picture).
 */
async function show(scene, levelId, id) {
  const flow = await import("../variant/variant-flow.mjs");
  if (!(await flow.switchVariant(scene, { levelId, id }))) return;
  if (mapLevelOf(scene)?.id !== levelId || game.settings.get("core", "noCanvas")) return;
  try {
    const t = await scene.createThumbnail({ level: levelId });
    if (t?.thumb) await scene.update({ thumb: t.thumb }, { diff: false });
  } catch (e) { console.warn(`${MODULE_ID} | scene thumbnail`, e); }
}

/** Open list `source` of a scene's tile ("" = close). */
function setOpen(id, source) {
  if (source) open.set(id, source); else open.delete(id);
  refresh(id);
}

/** Redo the tiles of a scene (none given: all) on the sidebar tab and its popout. */
function refresh(id = "") {
  for (const li of tilesOf(id)) decorate(li, li.closest(".scenes-sidebar") === ui.scenes?.popout?.element ? ui.scenes.popout : ui.scenes);
}

/** ArrowDown in the search box: to the first tile that is not filtered out. */
function intoTiles(ev) {
  if (ev.key !== "ArrowDown" || !ev.target.matches?.("search input")) return;
  const first = [...ev.currentTarget.querySelectorAll(`li.${TILE} > .entry-name`)].find((n) => n.offsetParent);
  if (!first) return;
  ev.preventDefault();
  first.focus();
}

/** The click on a tile: view the scene (not while the canvas is still loading a second click's scene). */
function viewScene(event, target) {
  event.preventDefault();
  if (event.detail > 1) return null;
  const { entryId } = target.closest("[data-entry-id]").dataset;
  return game.scenes.get(entryId)?.view() ?? null;
}

let registered = false;
/** init: the hooks. The click itself is changed at setup, once the directory class is final. */
export function registerSceneTiles() {
  if (registered) return;
  registered = true;
  Hooks.once("setup", () => {
    const proto = CONFIG.ui.scenes?.prototype;
    if (!proto?._onClickEntry) return console.warn(`${MODULE_ID} | scene tiles: the Scenes tab has no entry click to change`);
    coreClick = proto._onClickEntry;
    proto._onClickEntry = function (event, target, ...rest) {
      return game.user.isGM ? viewScene(event, target) : coreClick.call(this, event, target, ...rest);
    };
  });
  Hooks.on("renderSceneDirectory", (app, html) => {
    if (!game.user?.isGM || !coreClick) return;
    const root = html instanceof HTMLElement ? html : app.element;
    wirePreview(app.element);
    previews.get(app.element).rerendered(app.element);
    for (const li of root.querySelectorAll("li.entry[data-entry-id]")) decorate(li, app);
    root.addEventListener("keydown", intoTiles);   // the same function: added once
  });
  Hooks.on("closeSceneDirectory", (app) => dropPreviews(app.element));
  // what a tile shows but core does not re-render the tab for: the active scene, the variants' record, a level's map
  const redraw = (id) => { if (game.user?.isGM && coreClick) refresh(id); };
  Hooks.on("updateScene", (scene, change) => {
    // activating one scene deactivates another without a hook of its own: all tiles, after core has finished
    if ("active" in change) setTimeout(() => redraw(""), 50);
    else if (foundry.utils.hasProperty(change, `flags.${MODULE_ID}`)) redraw(scene.id);
  });
  Hooks.on("updateLevel", (level, change) => {
    if (level.parent?.id && ["background.src", "name", "flags", "sort"].some((k) => foundry.utils.hasProperty(change, k))) redraw(level.parent.id);
  });
  for (const hook of ["createLevel", "deleteLevel"]) Hooks.on(hook, (level) => { if (level.parent?.id) redraw(level.parent.id); });
}
