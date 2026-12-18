// "Historia": the last versions of a document's images (portrait, prototype token, placed token), any one restorable.
// Restoring keeps the image shown now in the list, so nothing is lost. Files are never deleted.
import { MODULE_ID } from "./constants.mjs";
import { FIELD } from "./history-core.mjs";
import { historyOf, fieldValue, restoreVersion } from "./history.mjs";
import { safeMessage } from "./redact.mjs";
import { fmtSafe as t } from "./ui-kit/util.mjs";
import { scope } from "./sync/scope.mjs";
import { routeUrl } from "./route.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class HistoryApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["aiimg-history"],
    tag: "div",
    window: { title: "AIIMG.History.Title", icon: "fa-solid fa-clock-rotate-left", resizable: true },
    position: { width: 560, height: "auto" },
    actions: {
      restore: HistoryApp.#onRestore,
      zoom: HistoryApp.#onZoom
    }
  };

  static PARTS = { body: { template: `modules/${MODULE_ID}/templates/history.hbs` } };

  /** Open (or focus) the window for a document; `token` = a placed TokenDocument shown as its own slot. */
  static open(document, { token = null } = {}) {
    if (!document?.uuid) return null;
    const id = `${MODULE_ID}-history-${document.uuid.replace(/[^A-Za-z0-9]/g, "-")}`;
    const existing = foundry.applications.instances.get(id);
    if (existing) {
      if (token) existing.token = token;
      existing.render({ force: true });
      existing.bringToFront?.();
      return existing;
    }
    const app = new this({ id, document, token });
    app.render({ force: true });
    return app;
  }

  #busy = false;
  #error = "";
  #hooks = scope();   // C6: this window's hooks, dropped together on close

  constructor({ document, token, ...options }) {
    super(options);
    this.doc = document;
    this.token = token ?? null;
  }

  get title() {
    return t("AIIMG.History.TitleFor", { name: this.doc?.name ?? "" });
  }

  /** Slots shown: the image of any document; for actors also the prototype token and the placed token (if given). */
  #slots() {
    const d = this.doc;
    const out = [{ id: "portrait", label: t(d.documentName === "Actor" ? "AIIMG.Target.portrait" : "AIIMG.History.Image"), uuid: d.uuid, field: FIELD.portrait, slot: "portrait", doc: d }];
    if (d.documentName === "Actor") {
      out.push({ id: "token", label: t("AIIMG.History.PrototypeToken"), uuid: d.uuid, field: FIELD.token, slot: "token", doc: d });
      if (this.token) out.push({ id: "placed", label: t("AIIMG.History.PlacedToken"), uuid: this.token.uuid, field: FIELD.placedToken, slot: "token", doc: this.token });
    }
    return out;
  }

  async _prepareContext() {
    const when = (at) => (at ? new Date(at).toLocaleString(game.i18n?.lang || undefined) : "");
    const src = (p) => (p ? routeUrl(p) : "");
    const slots = this.#slots().map((s) => {
      const list = historyOf(s.doc, s.slot);
      return {
        id: s.id, label: s.label,
        current: src(fieldValue(s.doc, s.field)),
        currentPath: fieldValue(s.doc, s.field),
        versions: list.map((e, i) => ({
          index: i, src: src(e.path), path: e.path, when: when(e.at),
          source: e.source && game.i18n.has(`AIIMG.History.Source.${e.source}`) ? t(`AIIMG.History.Source.${e.source}`) : ""
        })),
        empty: !list.length
      };
    });
    return { slots, busy: this.#busy, error: this.#error, note: t("AIIMG.History.Note") };
  }

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    // follow changes made elsewhere (another apply, an undo from a toast, the GM's own edit)
    const re = (doc) => { if (doc === this.doc || doc === this.token) this.render(); };
    for (const h of ["updateActor", "updateItem", "updateMacro", "updateToken"]) this.#hooks.on(h, re);
  }

  _onClose(options) {
    super._onClose?.(options);
    this.#hooks.dispose();
  }

  static async #onRestore(event, target) {
    if (this.#busy) return;
    const s = this.#slots().find((x) => x.id === target.dataset.slot);
    if (!s) return;
    this.#busy = true;
    this.#error = "";
    try {
      const path = await restoreVersion(s, Number(target.dataset.index));
      if (path) ui.notifications.info(t("AIIMG.History.Restored", { slot: s.label }));
    } catch (e) {
      console.error(`${MODULE_ID} |`, e);
      this.#error = safeMessage(e?.message ?? String(e));
    }
    this.#busy = false;
    return this.render();
  }

  static #onZoom(event, target) {
    const Popout = foundry.applications.apps.ImagePopout;
    new Popout({ src: target.dataset.src, window: { title: this.doc?.name ?? "" } }).render({ force: true });
  }
}
