// 2026-11-30 phase 2: "Złóż ponownie z tłem" (portrait menu). The actor's figure (cut out earlier) over another
// background, free and without any new call: the same editor as the type tab "Tło", with the real figure in the
// preview. "Złóż" starts the pipeline with only the background step (+ the token crop when the type makes tokens from
// the portrait); its step list opens in this window's place. The bust and the figure's files stay as they are.
import { MODULE_ID } from "../constants.mjs";
import { resolveTypeKey } from "../image-types.mjs";
import { getConfig } from "../config-store.mjs";
import { ensureBgPartial, editorContext, readEditor, mountBgEditor } from "./background-editor.mjs";
import { figureForDoc, recordsOf, backgroundSettings } from "./background-flow.mjs";
import { loc as L } from "../ui-kit/util.mjs";
import { routeUrl } from "../route.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

export class BackgroundApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["aiimg-bgapp", "aiimg-config"],
    tag: "form",
    window: { title: "AIIMG.Bg.AppTitle", icon: "fa-solid fa-mountain-sun", resizable: true },
    position: { width: 760, height: "auto" },
    form: { handler: BackgroundApp.#onSubmit, closeOnSubmit: false, submitOnChange: false },
    actions: { cancel: BackgroundApp.#onCancel, fromType: BackgroundApp.#onFromType }
  };

  static PARTS = { body: { template: `modules/${MODULE_ID}/templates/background-app.hbs` } };

  /** Open (or focus) the window of an actor. */
  static async open(doc) {
    if (!game.user?.isGM || !doc) return null;
    const id = `${MODULE_ID}-bg-${doc.id}`;
    const existing = foundry.applications.instances.get(id);
    if (existing) { existing.bringToFront?.(); return existing; }
    const figure = await figureForDoc(doc);
    if (!figure) { ui.notifications.warn(L("AIIMG.Bg.Err.noFigure")); return null; }
    const app = new this({ id, doc, figure });
    app.render({ force: true });
    return app;
  }

  constructor({ doc, figure, ...options }) {
    super(options);
    this.doc = doc;
    this.figure = figure;
    const typeKey = resolveTypeKey(doc);
    this.typeKey = typeKey;
    // start from the background this actor was composed with, else the type's
    this.bg = recordsOf(doc).background ?? backgroundSettings(typeKey);
    this.editor = null;
  }

  get title() { return game.i18n.format("AIIMG.Bg.AppTitleFor", { name: this.doc?.name ?? "" }); }

  async _prepareContext() {
    await ensureBgPartial();
    let w = 1024, h = 1536;
    try {
      const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = routeUrl(this.figure.cutout); });
      w = img.naturalWidth || w; h = img.naturalHeight || h;
    } catch { const c = getConfig(this.typeKey); w = c.width ?? w; h = c.height ?? h; }
    const type = backgroundSettings(this.typeKey);
    return {
      bg: editorContext(this.bg, { prefix: "bgapp", idp: `aiimg-bgapp-${this.doc.id}`, w, h, canEdit: true, figure: this.figure.cutout }),
      hasType: !!type.src,
      note: L("AIIMG.Bg.AppNote")
    };
  }

  _onRender(ctx, opts) {
    super._onRender?.(ctx, opts);
    this.editor?.destroy();
    this.editor = mountBgEditor(this.element, { onChange: (bg) => { this.bg = bg; this.#syncButton(); } });
    this.#syncButton();
  }

  _onClose(opts) {
    this.editor?.destroy();
    super._onClose?.(opts);
  }

  #syncButton() {
    const b = this.element?.querySelector("button[type=submit]");
    if (b) b.disabled = !readEditor(this.element)?.src;
  }

  static #onCancel() { this.close(); }

  /** Back to the type's own background (tab "Tło"). */
  static #onFromType() {
    this.bg = backgroundSettings(this.typeKey);
    this.render();
  }

  static async #onSubmit() {
    const bg = readEditor(this.element);
    if (!bg?.src) return;
    const { startPipeline, pipelineSettings } = await import("../pipeline/pipeline-run.mjs");
    const s = pipelineSettings(this.typeKey);
    const run = await startPipeline({
      doc: this.doc, typeKey: this.typeKey, source: "recomposite", background: bg,
      row: { cutout: false, depth: false, background: true, token: s.token === "crop", bust: false }
    });
    if (!run) { ui.notifications.warn(L("AIIMG.Bg.Err.noFigure")); return; }
    const { PipelineApp } = await import("../pipeline/pipeline-app.mjs");
    PipelineApp.open(run.id, { position: this.position });
    this.close();
  }
}
