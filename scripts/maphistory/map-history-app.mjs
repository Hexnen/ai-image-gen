// Map history window (GM): tab "Map" = the level's timeline (thumbnail, kind, time, note, files; "Show" jumps to a version,
// "Restore sketch" brings a sketch version's documents back), tab "AI tiles" = the scene's pasted AI tiles (before / after,
// state, "Revert" / "Bring back"). The work is map-history.mjs; the rules map-history-core.mjs. Looks like the variants window.
import { MODULE_ID } from "../constants.mjs";
import { esc, fmtSafe as F, loc as L, rerender } from "../ui-kit/util.mjs";
import { scope } from "../sync/scope.mjs";
import { HISTORY_FLAG, TILE_HISTORY_FLAG } from "./map-history-core.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const fileName = (p) => { const s = String(p ?? "").split("/").pop() ?? ""; try { return decodeURIComponent(s); } catch { return s; } };
const flow = () => import("./map-history.mjs");
const when = (t) => (t ? new Date(t).toLocaleString(game.i18n.lang || [], { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
const errText = (e) => {
  const k = e?.code ? `AIIMG.MapHistory.Err.${e.code}` : "";
  return k && game.i18n.has(k) ? L(k) : F("AIIMG.MapHistory.Failed", { error: esc(e?.message ?? e) });
};

export class MapHistoryApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["aiimg-upscale", "aiimg-variant", "aiimg-history-map"],
    window: { title: "AIIMG.MapHistory.Title", icon: "fa-solid fa-clock-rotate-left", resizable: true },
    position: { width: 600, height: "auto" },
    actions: {
      pickTab: MapHistoryApp.#onTab,   // not "tab": ApplicationV2 handles that action itself (its tab groups)
      jump: MapHistoryApp.#onJump,
      restoreSketch: MapHistoryApp.#onRestoreSketch,
      revertTile: MapHistoryApp.#onRevertTile,
      reshowTile: MapHistoryApp.#onReshowTile,
      openPicture: MapHistoryApp.#onOpenPicture
    }
  };

  static PARTS = { body: { template: `modules/${MODULE_ID}/templates/map-history.hbs` } };

  /** Open for a scene (default: the viewed one), level (default: the viewed / first one) and tab ("map" | "tiles"). */
  static open({ scene, levelId = "", tab = "map" } = {}) {
    if (!game.user.isGM) return null;
    const s = scene ?? canvas?.scene;
    if (!s) { ui.notifications.warn(L("AIIMG.Upscale.ErrScene")); return null; }
    const id = `${MODULE_ID}-map-history-${s.id}`;
    const existing = foundry.applications.instances.get(id);
    if (existing) { existing.tab = tab; existing.render({ force: true }); existing.bringToFront?.(); return existing; }
    const app = new MapHistoryApp({ scene: s, levelId, tab, id });
    app.render({ force: true });
    return app;
  }

  constructor({ scene, levelId = "", tab = "map", ...options } = {}) {
    super(options);
    this.scene = scene;
    this.levelId = levelId;
    this.tab = tab === "tiles" ? "tiles" : "map";
    this.busy = false;
    this.error = "";
    const mine = (doc) => doc?.parent?.id === this.scene.id;
    this.#hooks.on("updateScene", (doc, change) => {
      if (doc.id === this.scene.id && (foundry.utils.hasProperty(change, `flags.${MODULE_ID}.${HISTORY_FLAG}`) || foundry.utils.hasProperty(change, `flags.${MODULE_ID}.${TILE_HISTORY_FLAG}`)) && !this.busy) this.render();
    });
    this.#hooks.on("updateLevel", (doc) => { if (mine(doc) && !this.busy) this.render(); });
    for (const h of ["createTile", "deleteTile", "updateTile"]) this.#hooks.on(h, (doc) => { if (this.tab === "tiles" && mine(doc) && !this.busy) this.render(); });
  }

  get title() { return F("AIIMG.MapHistory.TitleOf", { name: this.scene?.name ?? "" }); }

  #hooks = scope();

  async _prepareContext() {
    const Fl = await flow();
    const h = await Fl.historyOf(this.scene, this.levelId);
    this.levelId ||= h.levelId;
    const levels = (this.scene.levels?.size ?? 1) > 1
      ? this.scene.levels.contents.map((l) => ({ id: l.id, name: l.name, selected: l.id === h.levelId })) : [];
    const entries = h.entries.map((e) => {
      const layout = e.kind === "layout";
      const info = e.info ?? {};
      const bits = [];
      if (e.kind === "variant" && info.p) bits.push(L(`AIIMG.Variant.Preset.${info.p}`));
      if (e.kind === "flatten" && info.t) bits.push(F("AIIMG.MapHistory.TilesBaked", { t: info.t }));
      if (e.kind === "upscale" && info.x) bits.push(`×${info.x}`);
      if (layout) bits.push(F("AIIMG.MapHistory.Counts", { w: info.w ?? 0, l: info.l ?? 0, o: info.o ?? 0, r: info.r ?? 0 }));
      if (e.note) bits.push(e.note);
      const on = !layout && e.path === h.current;
      return {
        id: e.id, on, layout, pending: !!e.pending,
        kind: layout && info.auto ? L("AIIMG.MapHistory.BeforeRestore") : L(`AIIMG.MapHistory.Kind.${e.kind}`),
        icon: layout ? "fa-pen-ruler" : "fa-map",
        thumb: e.thumb || "", full: layout ? e.thumb || "" : e.path,
        file: layout ? "" : fileName(e.path), when: when(e.at),
        info: bits.join(" · "),
        deps: (e.deps ?? []).filter((d) => d && d !== e.path).map(fileName).join(", "),
        unknown: e.fr === "?"
      };
    }).reverse();
    const tiles = this.tab === "tiles" ? Fl.tilesOf(this.scene).map((e) => ({
      id: e.id, before: e.before, after: e.after, note: e.note, when: when(e.at), file: fileName(e.src),
      state: L(`AIIMG.MapHistory.TileState.${e.state}`), stateKey: e.state,
      canRevert: !e.blocked, canReshow: e.state === "reverted",
      blocked: e.blocked === "flattened" ? L("AIIMG.MapHistory.TileBlocked") : ""
    })) : [];
    const tileCount = this.scene.flags?.[MODULE_ID]?.[TILE_HISTORY_FLAG]?.items?.length ?? 0;
    return {
      busy: this.busy, error: this.error, tabMap: this.tab === "map", tabTiles: this.tab === "tiles",
      sceneName: this.scene.name, levels, levelName: levels.length ? h.level?.name ?? "" : "",
      entries, hasEntries: entries.length > 0, current: fileName(h.current),
      tiles, hasTiles: tiles.length > 0, tileCount
    };
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    const sel = this.element.querySelector("select[name=level]");
    sel?.addEventListener("change", () => { this.levelId = sel.value; this.render(); });
  }

  _onClose(options) {
    this.#hooks.dispose();
    super._onClose?.(options);
  }

  async #run(fn) {
    if (this.busy) return;
    this.busy = true; this.error = ""; this.render();
    try { await fn(); }
    catch (e) { console.error(`${MODULE_ID} | map history`, e); this.error = errText(e); }
    finally { this.busy = false; rerender(this); }
  }

  static #onTab(ev, el) { this.tab = el.dataset.tab === "tiles" ? "tiles" : "map"; this.render(); }

  static #onJump(ev, el) {
    const id = el.dataset.id;
    return this.#run(async () => {
      const r = await (await flow()).jumpTo(this.scene, { levelId: this.levelId, id });
      if (r.changed && (r.tiles.shown || r.tiles.hidden)) ui.notifications.info(F("AIIMG.MapHistory.Jumped", { shown: r.tiles.shown, hidden: r.tiles.hidden }));
    });
  }

  static async #onRestoreSketch(ev, el) {
    const id = el.dataset.id;
    const ok = await DialogV2.confirm({
      window: { title: L("AIIMG.MapHistory.RestoreSketch"), icon: "fa-solid fa-pen-ruler" },
      content: `<p>${esc(L("AIIMG.MapHistory.RestoreSketchAsk"))}</p>`, rejectClose: false
    }).catch(() => false);
    if (!ok) return;
    return this.#run(async () => {
      const r = await (await flow()).restoreLayout(this.scene, { levelId: this.levelId, id });
      ui.notifications.info(F("AIIMG.MapHistory.SketchRestored", { n: r.created }));
    });
  }

  static #onRevertTile(ev, el) {
    const id = el.dataset.id;
    return this.#run(async () => { await (await flow()).revertTile(this.scene, { id }); });
  }

  static #onReshowTile(ev, el) {
    const id = el.dataset.id;
    return this.#run(async () => { await (await flow()).reshowTile(this.scene, { id }); });
  }

  static #onOpenPicture(ev, el) {
    const src = el.dataset.src;
    if (!src) return;
    new foundry.applications.apps.ImagePopout({ src, window: { title: fileName(src) } }).render({ force: true });
  }
}
