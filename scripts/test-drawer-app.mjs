import { MODULE_ID } from "./constants.mjs";
import { dockDrawer } from "./config-ui-model.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const TAB_W = 32;
const PANEL_W = 430;
const MIN_PANEL_W = 280;
const HEADER_H = 38;

/** Right edge of Foundry's scene controls column (left UI), 0 when it is not on screen. */
function sceneControlsRight() {
  const sc = document.getElementById("scene-controls");
  if (!sc || !sc.isConnected) return 0;
  const b = sc.getBoundingClientRect();
  return b.width > 0 && b.height > 0 && b.left < window.innerWidth / 2 ? Math.ceil(b.right) + 4 : 0;
}

/**
 * Test drawer: a frameless side panel docked to the right edge of the config window (outside it, because
 * the window clips its own overflow). The config window owns all the state; this app only renders it,
 * forwards its actions and keeps itself glued to the window (move / resize / z-order / minimize / close).
 */
export class TestDrawerApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-test-drawer`,
    classes: ["aiimg-drawer"],
    tag: "aside",
    window: { frame: false, positioned: false },
    actions: {
      toggle: TestDrawerApp.#onToggle,
      runTest: TestDrawerApp.#onRunTest,
      saveTest: TestDrawerApp.#onSaveTest,
      zoomTest: TestDrawerApp.#onZoomTest,
      loadTry: TestDrawerApp.#onLoadTry,
      openSettings: TestDrawerApp.#onOpenSettings
    }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/test-drawer.hbs`, scrollable: [".aiimg-drawer-body"] }
  };

  /** @param {import("./config-app.mjs").ImageConfigApp} owner */
  constructor(owner) {
    // Unique id: closing is async, so a window reopened right away must not collide with the previous drawer.
    super({ id: `${MODULE_ID}-test-drawer-${foundry.utils.randomID(6)}` });
    this.owner = owner;
  }

  #observer = null;
  #onResize = () => this.dock();

  async _prepareContext() {
    return this.owner.drawerContext();
  }

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    window.addEventListener("resize", this.#onResize);
    const cfg = this.owner.element;
    if (cfg && typeof ResizeObserver === "function") {
      this.#observer = new ResizeObserver(() => this.dock());
      this.#observer.observe(cfg);
    }
  }

  _onClose(options) {
    super._onClose?.(options);
    window.removeEventListener("resize", this.#onResize);
    this.#observer?.disconnect();
    this.#observer = null;
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    this.owner.wireDrawer(this.element);
    this.dock();
  }

  /** Glue the drawer to the config window: right edge (or left when there is no room), same height and z-index. */
  dock() {
    const el = this.element;
    const cfg = this.owner.element;
    if (!el || !cfg) return;
    const hidden = cfg.classList.contains("minimized") || !cfg.isConnected;
    el.hidden = hidden;
    if (hidden) return;
    const open = !!this.owner.test.open;
    const r = cfg.getBoundingClientRect();
    // Prefer the right edge, then the left; then a narrower panel on the roomier side. UX N10: never over the scene
    // controls on the left: with no room outside the window, the drawer overlays the window's own right edge.
    const { left, width, flip, overlay } = dockDrawer({
      win: r, viewportW: window.innerWidth, open, safeLeft: sceneControlsRight(), tab: TAB_W, panel: PANEL_W, minPanel: MIN_PANEL_W
    });
    el.classList.toggle("open", open);
    el.classList.toggle("flip", flip);
    el.classList.toggle("overlay", overlay);
    el.style.width = `${width}px`;
    el.style.top = `${r.top + HEADER_H}px`;
    // N6: an overlay must not cover the window's Save / Reset footer, so it stops above it
    const footerH = overlay ? Math.ceil(cfg.querySelector(".aiimg-footer")?.getBoundingClientRect().height ?? 0) : 0;
    el.style.height = `${Math.max(120, r.height - HEADER_H - footerH)}px`;
    el.style.left = `${left}px`;
    el.style.zIndex = cfg.style.zIndex || "";
  }

  static #onToggle() {
    this.owner.toggleDrawer();
  }

  static #onRunTest() {
    return this.owner.runTest();
  }

  static #onSaveTest(event, target) {
    return this.owner.saveTest(Number(target.dataset.index));
  }

  static #onZoomTest(event, target) {
    this.owner.zoomTest(Number(target.dataset.index));
  }

  static #onLoadTry(event, target) {
    this.owner.loadTry(target.dataset.id);
  }

  static #onOpenSettings() {
    if (!game.modules.get(MODULE_ID)?.api?.openKeys?.()) game.settings.sheet.render({ force: true });   // W5-F: keys window
  }
}
