// Cutout window (portrait menu "Wytnij tło"): the portrait and its cutout side by side over a checkerboard, the method
// (ToonOut in this browser, free / an OpenAI model or a Runware model, paid, with the estimate and the wallet like the other paid
// actions), Cut out, then Save (writes the PNG, remembers it, and makes it the Talking Heads bust picture when that is
// ticked). GM only. Logic: cutout-flow.mjs; settings: the type's tab "Wycinanie".
import { MODULE_ID } from "../constants.mjs";
import { settleHeld, releaseHeld } from "../batch/now-hold.mjs";
import { redact } from "../redact.mjs";
import { limitStatus, limitMessage, openLimitSettings } from "../limits.mjs";
import { moneyMeterHTML } from "../ui-kit/meter.mjs";
import { liveWallet } from "../ui-kit/live.mjs";
import { resolveTypeKey } from "../image-types.mjs";
import * as providers from "../providers/index.mjs";
import { TOONOUT_SIZE_MB, normalizeCutoutSettings, progressParts } from "./cutout-core.mjs";
import { toonoutProblem } from "./toonout.mjs";
import {
  settingsFor, cutoutModels, estimateOpenai, hasOpenaiKey, hasRunwareKey, estimateRunware, runCutout, previewUrl, saveCutout, cutoutOf, TH_ID
} from "./cutout-flow.mjs";
import { runwareModels } from "../runware/runware-core.mjs";
import { fmtSafe as F, loc as L, rerender } from "../ui-kit/util.mjs";
import { fmtUsd as money } from "../image-cost.mjs";
import { routeUrl } from "../route.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const fileName = (p) => { const s = String(p ?? "").split("/").pop() ?? ""; try { return decodeURIComponent(s); } catch { return s; } };

export class CutoutApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["aiimg-cutout"],
    tag: "form",
    window: { title: "AIIMG.Cutout.Title", icon: "fa-solid fa-scissors", resizable: true },
    position: { width: 640, height: "auto" },
    form: { handler: CutoutApp.#onSubmit, submitOnChange: false, closeOnSubmit: false },
    actions: {
      save: CutoutApp.#onSave,
      discard: CutoutApp.#onDiscard,
      cancelRun: CutoutApp.#onCancel,
      openConfig: CutoutApp.#onOpenConfig,
      openLimits: () => openLimitSettings()
    }
  };

  static PARTS = { body: { template: `modules/${MODULE_ID}/templates/cutout.hbs` } };

  static open(doc) {
    if (!game.user.isGM || !doc) return null;
    const id = `${MODULE_ID}-cutout-${String(doc.uuid).replace(/[^A-Za-z0-9_-]/g, "_")}`;
    const existing = foundry.applications.instances.get(id);
    if (existing) { existing.render({ force: true }); existing.bringToFront?.(); return existing; }
    const app = new CutoutApp({ doc, id });
    app.render({ force: true });
    return app;
  }

  constructor({ doc, ...options } = {}) {
    super(options);
    this.doc = doc;
    this.typeKey = resolveTypeKey(doc);
    this.s = settingsFor(this.typeKey);          // this run's choices (start: the type's tab)
    this.toTH = this.s.talkingHeads;
    this.result = null;                            // runCutout result
    this.held = [];                                // paid results of this window still waiting on disk (now-hold.mjs)
    this.gone = false;
    this.preview = "";                             // object URL of the result
    this.busy = "";                                // "" | "run" | "save"
    this.stage = "";
    this.progress = null;
    this.error = "";
    this.saved = null;
    this.toonout = null;                           // "" ok | problem code | null = not checked yet
    this.abort = null;
    this.size = null;                              // the portrait's natural size (the OpenAI estimate is made for it)
    toonoutProblem().then((p) => { this.toonout = p; rerender(this); });   // D200: may land while the first render builds
    if (doc?.img) {
      const im = new Image();
      im.onload = () => { this.size = { w: im.naturalWidth, h: im.naturalHeight }; if (this.s.method !== "toonout") rerender(this); };
      im.src = routeUrl(doc.img);
    }
  }

  get title() { return `${L("AIIMG.Cutout.Title")}: ${this.doc?.name ?? ""}`; }

  #limit = null;

  async _prepareContext() {
    const s = this.s;
    const isOpenai = s.method === "openai";
    const isRunware = s.method === "runware";
    const paid = isOpenai || isRunware;
    const models = cutoutModels();
    const est = isOpenai ? estimateOpenai(s, this.size?.w ?? 1024, this.size?.h ?? 1024)
      : isRunware ? estimateRunware(s, this.size?.w ?? 1024, this.size?.h ?? 1024) : null;
    const thActive = !!game.modules.get(TH_ID)?.active && this.doc?.documentName === "Actor";
    const rec = cutoutOf(this.doc);
    const stageText = this.#statusText();
    const noToonout = !paid && this.toonout ? L(`AIIMG.Cutout.Problem.${this.toonout}`) : "";
    const noKey = isOpenai ? !hasOpenaiKey() : isRunware && !hasRunwareKey();
    return {
      src: this.doc?.img ? routeUrl(this.doc.img) : "",
      srcName: fileName(this.doc?.img),
      preview: this.preview,
      busy: !!this.busy, running: this.busy === "run",
      methods: [
        { id: "toonout", label: L("AIIMG.Cutout.Method.toonout"), hint: L("AIIMG.Cutout.Method.toonoutHintShort"), checked: !isOpenai },
        { id: "openai", label: L("AIIMG.Cutout.Method.openai"), hint: L("AIIMG.Cutout.Method.openaiHint"), checked: isOpenai },
        { id: "runware", label: L("AIIMG.Cutout.Method.runware"), hint: L("AIIMG.Cutout.Method.runwareHint"), checked: isRunware }
      ],
      isOpenai, isRunware, paid,
      noKeyText: L(isRunware ? "AIIMG.Cutout.Problem.noRunwareKey" : "AIIMG.Cutout.Problem.noKey"),
      runwareModels: runwareModels("cutout").map((m) => ({ id: m.id, label: m.label, selected: m.id === s.runwareModel })),
      models: models.map((id) => ({ id, label: providers.getModel("openai", id)?.label ?? id, selected: id === s.model })),
      qualities: ["low", "medium", "high"].map((q) => ({ id: q, label: L(`AIIMG.Quality.${q}`), selected: q === s.quality })),
      keepPixels: s.keepPixels,
      estimate: paid && est != null ? F("AIIMG.Cutout.Estimate", { cost: money(est) }) : "",
      ...this.#money(paid ? est : 0),
      noKey, noToonout, checking: !paid && this.toonout === null,
      thActive, toTH: this.toTH,
      stageText,
      error: this.error,
      // T9: numbers, files and the model size go behind "Szczegóły"
      tech: [
        F("AIIMG.Cutout.Method.toonoutHint", { mb: TOONOUT_SIZE_MB }),
        this.result ? F("AIIMG.Cutout.ResultInfo", { w: this.result.w, h: this.result.h, s: (this.result.ms / 1000).toFixed(1), cost: money(this.result.cost) }) : "",
        rec ? F("AIIMG.Cutout.Current", { file: fileName(rec.path) }) : "",
        this.saved ? F("AIIMG.Cutout.Saved", { file: this.saved.path }) : ""
      ].filter(Boolean),
      saved: this.saved ? L(this.saved.th?.applied ? "AIIMG.Cutout.SavedShortTH" : "AIIMG.Cutout.SavedShort") : "",
      savedNote: this.saved && !this.saved.th?.applied && this.saved.th?.reason && !["off", "notActor", "inactive"].includes(this.saved.th.reason)
        ? L(`AIIMG.Cutout.THSkip.${this.saved.th.reason}`) : "",
      current: rec ? L("AIIMG.Cutout.CurrentShort") : "",
      canRun: !this.busy && !(isOpenai ? noKey || !models.length || this.#limit : isRunware ? noKey || this.#limit : !!this.toonout || this.toonout === null),
      canSave: !!this.result && !this.busy && !this.saved,
      runLabel: L(this.result ? "AIIMG.Cutout.Again" : "AIIMG.Cutout.Run")
    };
  }

  #money(est) {
    if (!est) { this.#limit = null; return { wallet: "", limitText: "" }; }
    let lim = null, wallet = "";
    try { lim = limitStatus(est, { count: 1, batch: false, perRequest: est }); } catch { lim = null; }
    try { wallet = moneyMeterHTML(liveWallet({ cost: est, count: 1, mode: "fast" }), { compact: true, line: true, limitAction: lim ? "openLimits" : "" }); } catch { wallet = ""; }
    this.#limit = lim;
    return { wallet, limitText: lim ? limitMessage(lim) : "" };
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    // choices change the view at once (method, model, quality, keep pixels, Talking Heads)
    this.element.querySelectorAll("[name]").forEach((el) => el.addEventListener("change", () => this.#readForm(true)));
  }

  #readForm(rerender = false) {
    const f = this.element;
    if (!f) return;
    const v = (n) => f.querySelector(`[name='${n}']:checked`)?.value ?? f.querySelector(`select[name='${n}']`)?.value;
    const raw = { ...this.s, method: v("method") ?? this.s.method, model: v("model") ?? this.s.model, quality: v("quality") ?? this.s.quality, runwareModel: v("runwareModel") ?? this.s.runwareModel };
    const kp = f.querySelector("input[name='keepPixels']");
    if (kp) raw.keepPixels = kp.checked;
    const th = f.querySelector("input[name='toTH']");
    if (th) this.toTH = th.checked;
    this.s = normalizeCutoutSettings(raw, cutoutModels(), this.s);
    if (rerender) this.render();
  }

  static async #onSubmit() {
    if (this.busy) return;
    this.#readForm();
    this.busy = "run"; this.error = ""; this.stage = ""; this.progress = null; this.saved = null;
    this.abort = new AbortController();
    this.render();
    let lastPaint = 0;
    try {
      const r = await runCutout(this.doc, {
        method: this.s.method, settings: this.s, signal: this.abort.signal,
        onStage: (st) => { this.stage = st; this.progress = null; this.#paintStatus(); },
        onProgress: (p) => { this.progress = p; const now = performance.now(); if (now - lastPaint > 250) { lastPaint = now; this.#paintStatus(); } }
      });
      if (this.preview) URL.revokeObjectURL(this.preview);
      if (r.held) this.held.push(r);
      this.result = r;
      if (this.gone) releaseHeld(this.held);
      this.preview = await previewUrl(r);
    } catch (e) {
      if (e?.name !== "AbortError") {
        console.error(`${MODULE_ID} | cutout`, e);
        this.error = redact(e?.message ?? String(e), 500);   // plain text: the template escapes it once
        if (e?.code === "gpuLost" || e?.code === "runtimeBroken") this.toonout = "reload";
      }
    } finally {
      this.busy = ""; this.stage = ""; this.progress = null; this.abort = null;
      rerender(this);
    }
  }

  /** "Downloading the model 37% (166 / 451 MB)", "Cutting out 12 / 23": the stage and its own honest progress. */
  #statusText() {
    if (!this.stage) return "";
    const head = L(`AIIMG.Cutout.Stage.${this.stage}`);
    const p = progressParts(this.progress);
    if (!p) return head;
    if (p.steps) return F("AIIMG.Cutout.ProgressSteps", { stage: head, n: p.step, of: p.steps });
    if (p.pct != null) return F("AIIMG.Cutout.ProgressBytes", { stage: head, pct: p.pct, mb: p.mb, of: p.totalMb });
    return F("AIIMG.Cutout.ProgressMb", { stage: head, mb: p.mb });
  }

  /** Status text in the empty result box only (a full render while running would reload the portrait picture). */
  #paintStatus() {
    const box = this.element?.querySelector(".aiimg-cutout-empty");
    if (!box) return;
    const text = this.#statusText();
    box.innerHTML = '<i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i> ';
    box.append(document.createTextNode(text));
  }

  static #onCancel() { this.abort?.abort(); }

  static async #onSave() {
    if (!this.result || this.busy) return;
    this.#readForm();
    this.busy = "save"; this.error = "";
    this.render();
    try {
      this.saved = await saveCutout(this.doc, this.result, { talkingHeads: this.toTH });
      settleHeld(this.held.splice(0));   // the GM chose this run over the earlier ones
      ui.notifications.info(F(this.saved.th?.applied ? "AIIMG.Cutout.SavedTH" : "AIIMG.Cutout.Saved", { file: fileName(this.saved.path) }));
    } catch (e) {
      console.error(`${MODULE_ID} | cutout save`, e);
      this.error = redact(e?.message ?? String(e), 500);
    } finally {
      this.busy = "";
      rerender(this);
    }
  }

  static #onDiscard() {
    settleHeld(this.held.splice(0));
    if (this.preview) URL.revokeObjectURL(this.preview);
    this.result = null; this.preview = ""; this.saved = null; this.error = "";
    this.render();
  }

  static async #onOpenConfig() {
    const { ImageConfigApp } = await import("../config-app.mjs");
    ImageConfigApp.open({ typeKey: this.typeKey, tab: "cutout" });
  }

  async _onClose(options) {
    this.abort?.abort();
    this.gone = true;
    releaseHeld(this.held);   // closed without saving or discarding: the paid pictures are listed in Pracownia
    if (this.preview) URL.revokeObjectURL(this.preview);
    return super._onClose?.(options);
  }
}
