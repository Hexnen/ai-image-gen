// W7-A AI Tile: okno promptu (podgląd wycinka, opcje, koszt, Teraz / Batch) i okno przeglądu wariantów z podglądem
// na mapie (Akceptuj / Odrzuć / Powtórz). Tylko MG.
import { MODULE_ID, DATA_ROOT } from "../constants.mjs";
import { safeMessage } from "../redact.mjs";
import { reasonSentence } from "../reason-text.mjs";
import { getBatch, claimPick, releasePick } from "../batch/record.mjs";
import { settleHeld, releaseHeld, finishPickRecord, isHeld } from "../batch/now-hold.mjs";
import { keepRawFiles } from "../save-image.mjs";
import { drawShape } from "./tile-draw.mjs";
import {
  prepareJob, tileOptions, saveTileOptions, estimateJob, readinessFor, generateTileVariants, acceptVariant,
  submitTileBatch, createTile, geomFromMeta, buildJobPrompt, tileDir, setJobGuide, setCandidateCrop
} from "./tile-flow.mjs";
import { keepPicked, candidateDir } from "../batch/apply.mjs";
import { itemDescription } from "../batch/secrets.mjs";
import { TILE_TYPE_KEY, CONTEXT_FACTORS, normalizeTileOptions, normalizeStrokes, strokesIn } from "./tile-core.mjs";
import { maskUsed, normalizeMask } from "./tile-mask.mjs";
import { limitStatus, limitMessage, openLimitSettings } from "../limits.mjs";
import { moneyMeterHTML } from "../ui-kit/meter.mjs";
import { liveWallet } from "../ui-kit/live.mjs";
import { fmtSafe as F, loc as L, rerender } from "../ui-kit/util.mjs";
import { fmtUsd as money } from "../image-cost.mjs";
import { scope } from "../sync/scope.mjs";
import { routeUrl } from "../route.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

/**
 * Start z przycisku: rysowanie prostokąta (i szkicu) -> okno. Powrót z okna („Zmień prostokąt” / „Szkic”) podaje
 * prostokąt, szkic, tryb i opis, więc nic z tego nie przepada.
 */
export async function startAiTile({ points, strokes = [], mask = null, mode = "rect", description = "" } = {}) {
  if (!game.user.isGM) return null;
  if (!canvas?.ready || !canvas.scene) { ui.notifications.warn(L("AIIMG.Tile.ErrScene")); return null; }
  const { brush, maskSize } = tileOptions();
  const drawn = await drawShape({
    points, strokes, mask, mode, brush, maskSize,
    onBrush: (b) => saveTileOptions({ ...tileOptions(), brush: b }),
    onMaskSize: (s) => saveTileOptions({ ...tileOptions(), maskSize: s })
  });
  if (!drawn) return null;
  return TileDialog.open({ scene: canvas.scene, points: drawn.points, strokes: drawn.strokes ?? [], mask: drawn.mask ?? null, description });
}

// =====================================================================================================================

export class TileDialog extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-tile`,
    classes: ["aiimg-tile-dialog"],
    tag: "form",
    window: { title: "AIIMG.Tile.Title", icon: "fa-solid fa-vector-square", resizable: true },
    position: { width: 560, height: "auto" },
    form: { handler: TileDialog.#onSubmit, submitOnChange: false, closeOnSubmit: false },
    actions: {
      redraw: TileDialog.#onRedraw,
      sketch: TileDialog.#onSketch,
      clearSketch: TileDialog.#onClearSketch,
      mask: TileDialog.#onMask,
      clearMask: TileDialog.#onClearMask,
      openConfig: TileDialog.#onOpenConfig,
      cancelRun: TileDialog.#onCancelRun,
      openLimits: TileDialog.#onOpenLimits
    }
  };

  static PARTS = { body: { template: `modules/${MODULE_ID}/templates/tile-dialog.hbs` } };

  static open(o) {
    const old = foundry.applications.instances.get(`${MODULE_ID}-tile`);
    if (old) old.close({ force: true });
    const app = new this(o);
    app.render({ force: true });
    return app;
  }

  constructor({ scene, points, strokes = [], mask = null, description = "", ...options } = {}) {
    super(options);
    this.scene = scene;
    this.points = points;
    this.strokes = normalizeStrokes(strokes);
    this.mask = mask;
    this.description = description;
    this.opts = tileOptions();
    this.mode = "fast";
    this.job = null;
    this.urls = [];
    this.busy = false;
    this.error = "";
    this.prepared = this.#prepare();
  }

  async #prepare() {
    this.error = "";
    // a newer prepare (option changed meanwhile) wins: an older one finishing later must not overwrite its job
    const seq = ++this.#prepSeq;
    let job = null, error = "";
    try {
      job = await prepareJob({ scene: this.scene, points: this.points, strokes: this.strokes, mask: this.mask, opts: this.opts, description: this.description, mode: this.mode });
    } catch (e) {
      console.error(`${MODULE_ID} | AI Tile prepare`, e);
      error = e?.message ?? String(e);
    }
    if (seq !== this.#prepSeq) return this.prepared;
    this.job = job;
    this.error = error;
    rerender(this);   // D200: queued behind a render in flight (the first one too)
    return this.job;
  }

  #estimateText() {
    const n = this.opts.count;
    return F("AIIMG.Tile.Estimate", { cost: money(estimateJob(this.job, n, this.mode)), n });
  }

  /**
   * Bugfix H-09: the money of this run like the generate dialog: the meter (spent / committed / this run against the
   * main limit) and the limit that stops it now (the button is off with the reason and "Otwórz limity").
   */
  #money() {
    if (!this.job) return { wallet: "", limitText: "" };
    const n = this.opts.count;
    const cost = estimateJob(this.job, n, this.mode);
    let lim = null, wallet = "";
    try { lim = cost > 0 ? limitStatus(cost, { count: n, batch: this.mode === "batch" }) : null; } catch { lim = null; }
    try { wallet = moneyMeterHTML(liveWallet({ cost, count: n, mode: this.mode }), { compact: true, line: true, limitAction: lim ? "openLimits" : "" }); } catch { wallet = ""; }
    this.#limit = lim;
    return { wallet, limitText: lim ? limitMessage(lim) : "" };
  }

  /** @type {object|null} the limit that stops the run as last checked */
  #limit = null;

  /** The count changed: estimate, meter, limit line and button in place (no re-render: see the change handler). */
  #refreshMoney() {
    const el = this.element;
    if (!el || !this.job) return;
    const est = el.querySelector("[data-role=estimate]");
    if (est) est.textContent = this.#estimateText();
    const m = this.#money();
    const w = el.querySelector("[data-role=wallet]");
    if (w) w.innerHTML = m.wallet;
    const line = el.querySelector("[data-role=limit]");
    if (line) { line.hidden = !m.limitText; const t = line.querySelector("[data-role=limitText]"); if (t) t.textContent = m.limitText; }
    const go = el.querySelector("button[type=submit]");
    if (go && !this.busy) go.disabled = !this.job || !!m.limitText;
  }

  static #onOpenLimits() { openLimitSettings(this.#limit?.which ?? "monthly"); }

  #url(blob) { if (!blob) return ""; const u = URL.createObjectURL(blob); this.urls.push(u); return u; }

  async _prepareContext() {
    const job = this.job;
    const ready = job ? readinessFor(job.cfg) : null;
    const count = this.opts.count;
    return {
      id: this.id,
      busy: this.busy, error: this.error, preparing: !job && !this.error,
      description: this.description, count, maxVersions: 8, mode: this.mode,
      feather: this.opts.feather,
      ...this.#sketchContext(),
      ...this.#maskContext(),
      contextOptions: CONTEXT_FACTORS.map((f) => ({ value: f, label: `${String(f).replace(".", game.i18n.lang === "pl" ? "," : ".")}×`, selected: f === this.opts.context })),
      ready,
      hasKey: ready?.hasKey ?? true,
      canBatch: ready?.canBatch ?? false,
      noBatch: ready && !ready.canBatch ? L(ready.noBatchReason === "model" ? "AIIMG.Tile.NoBatchModel" : "AIIMG.Tile.NoBatchProvider") : "",
      send: job ? this.#url(job.sendBlob) : "",
      facts: job ? F("AIIMG.Tile.Facts", {
        bw: job.plan.bbox.width, bh: job.plan.bbox.height,
        req: job.plan.request.aspect ? `${job.plan.request.aspect}${job.plan.request.imageSize ? ` ${job.plan.request.imageSize}` : ""}` : `${job.plan.request.width}×${job.plan.request.height}`,
        cw: job.plan.region.width, ch: job.plan.region.height,
        method: L(`AIIMG.Tile.Method.${job.captureMethod}`)
      }) : "",
      clipped: !!job?.plan.clipped,
      inputs: job ? (job.input.tokens != null
        ? F("AIIMG.Tile.InputsTokens", { w: job.input.sent.width, h: job.input.sent.height, t: job.input.tokens })
        : F("AIIMG.Tile.Inputs", { w: job.input.sent.width, h: job.input.sent.height })) : "",
      estimate: job ? this.#estimateText() : "",
      ...this.#money(),
      prompt: job ? buildJobPrompt(job, this.description || "…") : ""
    };
  }

  /** Szkic w oknie: liczba kresek w prostokącie, przełącznik, czy idzie do modelu. */
  #sketchContext() {
    const bbox = this.job?.tileRect;
    const n = bbox ? strokesIn(this.strokes, bbox).length : this.strokes.length;
    return {
      sketchCount: n,
      hasSketch: n > 0,
      guide: this.opts.guide,
      guideSent: !!this.job?.guide,
      sketchInfo: n ? F(this.opts.guide ? "AIIMG.Tile.SketchOn" : "AIIMG.Tile.SketchOff", { n }) : L("AIIMG.Tile.SketchNone")
    };
  }

  /** Freehand mask in the window: painted or not, inverted, sent how (OpenAI also gets a mask file); its overlay on the preview. */
  #maskContext() {
    const m = this.job ? this.job.mask : (maskUsed(this.mask) ? normalizeMask(this.mask) : null);
    const n = m?.ops.filter((o) => !o.e).length ?? 0;
    return {
      hasMask: !!m,
      maskView: this.job?.maskView ? this.#url(this.job.maskView) : "",
      maskInfo: m ? F(this.job?.maskBlob ? "AIIMG.Tile.MaskOnFile" : "AIIMG.Tile.MaskOn", { n }) + (m.inv ? ` ${L("AIIMG.Tile.MaskInverted")}` : "") : L("AIIMG.Tile.MaskNone")
    };
  }

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    // The <form> element survives re-renders (only the part is replaced): one delegated listener for the window's life.
    // opcje zmieniające wycinek: przygotuj ponownie (z opóźnieniem); pozostałe tylko przeliczają podgląd
    this.element.addEventListener("change", (ev) => {
      const n = ev.target?.name;
      if (!n) return;
      this.#readForm();
      if (["feather", "context", "mode"].includes(n)) {
        clearTimeout(this.#prepTimer);
        this.#prepTimer = setTimeout(() => { this.job = null; this.render(); this.prepared = this.#prepare(); saveTileOptions(this.opts); }, 150);
      } else if (n === "count") {
        // update the estimate in place: a re-render here (change fires on blur, at the mousedown of the next click)
        // replaced the Generate button under the pointer and that click was lost
        saveTileOptions(this.opts);
        // no re-render any more, so show the clamped value (1-8) the job will use; an out-of-range value
        // left in the field would also fail the browser's min/max check when Generate is clicked
        if (ev.target.value !== String(this.opts.count)) ev.target.value = this.opts.count;
        this.#refreshMoney();
      }
      else if (n === "guide") {
        // the sketch toggle changes only the sent picture and the prompt: no new capture
        saveTileOptions(this.opts);
        this.#regenGuide();
      }
    });
  }

  #prepTimer = null;
  #prepSeq = 0;

  /** caret of the description field before a re-render (core restores focus only, which puts the caret at 0) */
  #caret = null;

  async _preRender(context, options) {
    await super._preRender?.(context, options);
    const ta = this.element?.querySelector("textarea[name=description]");
    this.#caret = ta && document.activeElement === ta ? [ta.selectionStart, ta.selectionEnd] : null;
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    const el = this.element;
    const ta = el.querySelector("textarea[name=description]");
    // focus the prompt on open only; later renders (prepare done, count change) keep the user's focus and caret
    if (options?.isFirstRender) { ta?.focus(); ta?.setSelectionRange(ta.value.length, ta.value.length); }
    else if (ta && this.#caret && document.activeElement === ta) ta.setSelectionRange(...this.#caret);
    this.#caret = null;
    // D200: a capture finishing while this render built is shown by the render #prepare queued (rerender), no re-check here
    ta?.addEventListener("input", (ev) => {
      this.description = ev.target.value;
      const p = el.querySelector("[data-role=prompt]");
      if (p && this.job) p.textContent = buildJobPrompt(this.job, this.description || "…");
    });
  }

  #readForm() {
    const fd = new foundry.applications.ux.FormDataExtended(this.element).object;
    this.description = String(fd.description ?? this.description);
    this.opts = normalizeTileOptions({
      ...this.opts,
      count: fd.count,
      feather: Number(fd.feather) || 0,
      context: fd.context === undefined ? this.opts.context : Number(fd.context),
      guide: fd.guide === undefined ? this.opts.guide : !!fd.guide
    });
    this.mode = fd.mode === "batch" ? "batch" : "fast";
  }

  _onClose(options) {
    super._onClose?.(options);
    clearTimeout(this.#prepTimer);
    for (const u of this.urls) URL.revokeObjectURL(u);
    this.abort?.abort();
  }

  /** Nowy obraz i prompt po zmianie szkicu / przełącznika (wycinek zostaje); bez zadania nic do zrobienia. */
  async #regenGuide() {
    const job = this.job;
    if (!job) return;
    try { await setJobGuide(job, { guide: this.opts.guide, strokes: this.strokes, mask: this.mask }); }
    catch (e) { console.error(`${MODULE_ID} | AI Tile sketch`, e); this.error = safeMessage(e?.message ?? String(e)); }
    if (this.job === job) this.render();
  }

  #back(mode) {
    this.#readForm();
    const { points, strokes, mask, description } = this;
    this.close({ force: true });
    return startAiTile({ points, strokes, mask, description, mode });
  }

  static #onRedraw() { return this.#back("rect"); }

  static #onSketch() { return this.#back("sketch"); }

  static #onClearSketch() {
    if (this.busy) return;
    this.strokes = [];
    return this.#regenGuide();
  }

  static #onMask() { return this.#back("mask"); }

  static #onClearMask() {
    if (this.busy) return;
    this.mask = null;
    return this.#regenGuide();
  }

  static #onOpenConfig() {
    import("../config-app.mjs").then((m) => {
      const app = m.ImageConfigApp.open();
      // select the AI Tile type unless the GM has unsaved edits of another type open
      if (!app.draft && app.selectedKey !== TILE_TYPE_KEY) { app.selectedKey = TILE_TYPE_KEY; app.render(); }
    }).catch((e) => console.error(`${MODULE_ID} | config window`, e));
  }

  static #onCancelRun() { this.abort?.abort(); }

  static async #onSubmit() {
    if (this.busy) return;
    this.#readForm();
    if (!this.description.trim()) { ui.notifications.warn(L("AIIMG.Tile.ErrPrompt")); return; }
    await this.prepared;
    if (!this.job) return;
    // bugfix H-09: a run the limits stop is not sent (the button is off; this catches a count typed just before the click)
    if (this.#money().limitText) { this.#refreshMoney(); return; }
    this.job.description = this.description;
    // the review window starts with the remembered "cut to the red frame" choice
    this.job.opts = { ...this.job.opts, crop: tileOptions().crop };
    this.job.prompt = buildJobPrompt(this.job, this.description);
    await saveTileOptions(this.opts);
    this.busy = true;
    this.error = "";
    this.abort = new AbortController();
    await this.render();
    try {
      if (this.mode === "batch") {
        const rec = await submitTileBatch(this.job, { count: this.opts.count });
        ui.notifications.info(F("AIIMG.Tile.BatchSent", { id: rec.id }));
        this.busy = false;
        return this.close({ force: true });
      }
      const res = await generateTileVariants(this.job, { count: this.opts.count, signal: this.abort.signal });
      if (res.failed.length) ui.notifications.warn(F("AIIMG.Tile.SomeFailed", { n: res.failed.length, error: reasonSentence(safeMessage(res.failed[0].error)) }));
      if (!res.candidates.length) throw new Error(res.failed[0]?.error ?? "No image.");
      TileReviewApp.open({ job: this.job, candidates: res.candidates, count: this.opts.count });
      this.busy = false;
      return this.close({ force: true });
    } catch (e) {
      // a limit refusal is an answer, not a crash: no stack in the console; the line with "Otwórz limity" shows it
      if (e?.aiimgLimit) console.warn(`${MODULE_ID} | AI Tile: ${e.message}`);
      else console.error(`${MODULE_ID} | AI Tile`, e);
      this.error = e?.name === "AbortError" ? L("AIIMG.Tile.Cancelled") : safeMessage(e?.message ?? String(e));
      this.busy = false;
      return this.render();
    }
  }
}

// =====================================================================================================================

/** Podgląd na mapie: sprite w prostokącie kafelka (nad wszystkim, bez interakcji). */
class MapPreview {
  constructor(rect) {
    this.rect = rect;
    this.container = new PIXI.Container();
    this.container.eventMode = "none";
    this.frame = new PIXI.Graphics();
    (canvas.controls ?? canvas.interface).addChild(this.container);
    this.container.addChild(this.frame);
    this.sprite = null;
    this.hook = Hooks.on("canvasPan", () => this.#frame());
    this.#frame();
  }
  /** W9: wariant może mieć inny (powiększony) prostokąt niż zaznaczenie. */
  setRect(rect) {
    if (!rect) return;
    this.rect = rect;
    this.#frame();
    if (this.sprite) { this.sprite.position.set(rect.x, rect.y); this.sprite.width = rect.width; this.sprite.height = rect.height; }
  }
  #frame() {
    const z = canvas.stage.scale.x || 1, r = this.rect;
    this.frame.clear();
    this.frame.lineStyle({ width: 1.5 / z, color: 0xff8a00, alpha: 0.9 });
    this.frame.drawRect(r.x, r.y, r.width, r.height);
  }
  show(source) {
    this.sprite?.destroy({ texture: true, baseTexture: true });
    this.sprite = null;
    if (!source) return;
    const tex = PIXI.Texture.from(source);
    const s = new PIXI.Sprite(tex);
    s.position.set(this.rect.x, this.rect.y);
    s.width = this.rect.width;
    s.height = this.rect.height;
    this.container.addChildAt(s, 0);
    this.sprite = s;
  }
  set visible(v) { if (this.sprite) this.sprite.visible = v; }
  destroy() {
    Hooks.off("canvasPan", this.hook);
    this.container.destroy({ children: true, texture: true, baseTexture: true });
  }
}

export class TileReviewApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["aiimg-tile-review"],
    tag: "div",
    window: { title: "AIIMG.Tile.ReviewTitle", icon: "fa-solid fa-vector-square", resizable: true },
    position: { width: 520, height: "auto", top: 80 },
    actions: {
      select: TileReviewApp.#onSelect,
      accept: TileReviewApp.#onAccept,
      discard: TileReviewApp.#onDiscard,
      retry: TileReviewApp.#onRetry,
      toggle: TileReviewApp.#onToggle,
      crop: TileReviewApp.#onCrop,
      pan: TileReviewApp.#onPan,
      reveal: TileReviewApp.#onReveal,
      done: TileReviewApp.#onDone
    }
  };

  static PARTS = { body: { template: `modules/${MODULE_ID}/templates/tile-review.hbs` } };

  /**
   * @param {object} p
   * @param {object} [p.job]          Fast: zadanie z prepareJob
   * @param {object[]} p.candidates   Fast: {index, tile:HTMLCanvasElement, cost, logId}; Batch: {path, cost}
   * @param {object} [p.batch]        Batch: {rec, geom, scene}
   */
  static open(p) {
    // same batch already in review (notification clicked twice, Batches window): reuse it. A second instance with the
    // same id would replace the first one's DOM without closing it, leaving its map preview on the canvas for good.
    const id = TileReviewApp.idFor(p);
    const existing = foundry.applications.instances.get(id);
    if (existing) { existing.bringToFront?.(); return existing; }
    const app = new this({ ...p, id });
    app.render({ force: true });
    return app;
  }

  static idFor({ job, batch } = {}) {
    return `${MODULE_ID}-tile-review-${batch?.rec?.id ?? job?.id ?? foundry.utils.randomID()}`;
  }

  constructor({ job, candidates, count = 1, batch, id, ...options }) {
    super({ id: id ?? TileReviewApp.idFor({ job, batch }), ...options });
    this.job = job ?? null;
    this.batch = batch ?? null;
    this.count = count;
    this.cands = [];
    this.next = 0;
    this.active = null;
    this.original = false;
    this.busy = false;
    this.error = "";
    this.decided = false;
    this.pasted = null;   // W8: {tileId, sceneId, revealed} po wklejeniu (kafelek ukryty przed graczami)
    // owner 2026-11-27: cut to the red frame (default) or grow over the model's changes outside it; Fast only (a batch
    // result is already cut and saved)
    this.crop = job ? job.opts?.crop !== false : true;
    this.rect = job?.tileRect ?? batch?.geom?.tileRect;
    this.sceneId = job?.sceneId ?? batch?.geom?.sceneId;
    this.preview = this.#onScene() ? new MapPreview(this.rect) : null;
    this.#add(candidates);
    if (this.cands.length) this.#select(this.cands[0]);
    // the preview lives on canvas.controls, which outlasts a scene change: drop it off its scene, rebuild it on return
    this.hooks = scope();   // C6: this window's hooks, dropped together on close
    this.hooks.on("canvasReady", () => this.#syncPreview());
  }

  #syncPreview() {
    const want = this.#onScene() && !this.pasted;
    if (want && !this.preview) {
      this.preview = new MapPreview(this.rect);
      if (this.active) this.#select(this.active);
    } else if (!want && this.preview) {
      this.preview.destroy();
      this.preview = null;
    } else return;
    if (this.state >= ApplicationV2.RENDER_STATES.RENDERING) this.render();
  }

  #onScene() { return canvas?.ready && canvas.scene?.id === this.sceneId; }

  #add(list) {
    for (const c of list) {
      const uid = `t${++this.next}`;
      const src = c.tile ? c.tile.toDataURL("image/png") : routeUrl(c.path);
      this.cands.push({ ...c, uid, n: this.next, src });
    }
  }

  #select(c) {
    this.active = c;
    if (c.rect) this.rect = c.rect;
    if (!this.preview) return;
    this.preview.setRect(this.rect);
    this.preview.show(c.tile ?? c.src);
    this.preview.visible = !this.original;
  }

  async _prepareContext() {
    return {
      cands: this.cands.map((c) => ({
        uid: c.uid, n: c.n, src: c.src, cost: c.cost > 0 ? money(c.cost) : "", active: c === this.active,
        expanded: !c.crop && c.expansion?.expanded ? F("AIIMG.Tile.Expanded", { w: c.rect.width, h: c.rect.height }) : "",
        outside: c.crop && c.expansion?.expanded
      })),
      // a freehand mask: the tile is always the rectangle and only the mask's pixels change (nothing to grow over)
      canCrop: !!this.job && !this.job.mask && !this.pasted,
      masked: !!(this.job?.mask ?? this.batch?.geom?.mask),
      crop: this.crop,
      busy: this.busy, error: this.error, original: this.original,
      canRetry: !!this.job, onScene: !!this.preview,
      // plain text: the template escapes it ({{offScene}}); escaping here too showed "&amp;" for "&"
      offScene: F("AIIMG.Tile.OffScene", { scene: game.scenes.get(this.sceneId)?.name ?? "?" }),
      hasActive: !!this.active,
      pasted: this.pasted ? { revealed: !!this.pasted.revealed, gone: !this.#pastedDoc() } : null
    };
  }

  _onClose(options) {
    super._onClose?.(options);
    this.hooks.dispose();
    this.preview?.destroy();
    this.preview = null;
    // gone without a decision: the paid versions are listed in Pracownia
    if (!this.decided) releaseHeld(this.cands);
  }

  async close(options = {}) {
    if (this.busy && !options.force) return this;
    if (!this.decided && this.cands.length && this.job && !options.force) {
      const ok = await DialogV2.confirm({
        window: { title: L("AIIMG.Tile.DiscardTitle") },
        content: `<p>${F("AIIMG.Tile.DiscardBody", { n: this.cands.length })}</p>`, rejectClose: false
      });
      if (!ok) return this;
      settleHeld(this.cands);   // the GM discarded them
    }
    return super.close(options);
  }

  static #onSelect(ev, target) {
    const c = this.cands.find((x) => x.uid === target.dataset.uid);
    if (!c) return;
    this.#select(c);
    this.render();
  }

  /** Przytnij do czerwonej ramki / nie: wszystkie wersje przeliczone z tego samego wyniku modelu (bez nowego żądania). */
  static async #onCrop(ev, target) {
    if (this.busy || !this.job) return;
    const crop = !this.crop;
    this.busy = true;
    try {
      for (const c of this.cands) {
        if (!c.blob) continue;
        await setCandidateCrop(this.job, c, crop);
        c.src = c.tile.toDataURL("image/png");
      }
      this.crop = crop;
      this.job.opts = { ...this.job.opts, crop };
      saveTileOptions({ ...tileOptions(), crop });
      if (this.active) this.#select(this.active);
    } catch (e) {
      console.error(`${MODULE_ID} | AI Tile crop`, e);
      this.error = safeMessage(e?.message ?? String(e));
    }
    this.busy = false;
    return this.render();
  }

  static #onToggle() {
    this.original = !this.original;
    if (this.preview) this.preview.visible = !this.original;
    this.render();
  }

  static #onPan() {
    const r = this.rect;
    if (this.#onScene()) canvas.animatePan({ x: r.x + r.width / 2, y: r.y + r.height / 2 });
  }

  static async #onAccept() {
    if (this.busy || !this.active || this.pasted) return;
    this.busy = true; this.error = "";
    await this.render();
    let tile = null;
    let claimed = null;   // bughunt r3: the batch whose pick this client claimed (released again if the accept fails)
    try {
      if (this.job) {
        ({ tile } = await acceptVariant(this.job, this.active));
        settleHeld(this.cands);
        ui.notifications.info(F("AIIMG.Tile.PastedHidden", { id: tile?.id ?? "" }));
      } else {
        const { rec, geom } = this.batch;
        // bughunt r3: claim the pick before the slow copy, so a second GM client (or tab) cannot create a second tile
        if (getBatch(rec.id)?.status !== "awaiting-pick" || !(await claimPick(rec.id))) throw new Error(L("AIIMG.Pick.AlreadyDecided"));
        claimed = rec.id;
        const scene = game.scenes.get(geom.sceneId);
        // bugfix H-04: the picked variant is copied to the scene's tile folder (the candidates folder may be deleted)
        let path = this.active.path;
        try { path = await keepPicked(this.active.path, { dir: tileDir(scene), name: "ai-tile" }); }
        catch (e) {
          console.warn(`${MODULE_ID} | AI Tile: copying the chosen variant out of the candidates folder failed`, e);
          ui.notifications.warn(F("AIIMG.Pick.KeepFailed", { folder: candidateDir(rec.id) }));
        }
        tile = await createTile(scene, geom.tileRect, path, { key: `${rec.id}-pick`, batchId: rec.id, prompt: itemDescription(rec.id, rec.items?.[0]).slice(0, 500), provider: rec.provider, model: rec.model }, geom.levelId);
        await finishPickRecord(rec.id, { candidates: undefined, pickClaim: undefined, status: "done", picked: path });
        ui.notifications.info(F("AIIMG.Tile.PastedHidden", { id: tile?.id ?? "" }));
      }
      this.decided = true;
      this.busy = false;
      // W8: okno zostaje z informacją, że kafelek widzi tylko MG, i przyciskiem „Pokaż graczom”
      this.pasted = { tileId: tile?.id ?? null, sceneId: tile?.parent?.id ?? this.sceneId, revealed: false };
      this.preview?.destroy();
      this.preview = null;
      return this.render();
    } catch (e) {
      console.error(`${MODULE_ID} | AI Tile accept`, e);
      if (claimed) releasePick(claimed).catch(() => {});
      this.error = safeMessage(e?.message ?? String(e));
      this.busy = false;
      return this.render();
    }
  }

  #pastedDoc() {
    const p = this.pasted;
    return p?.tileId ? game.scenes.get(p.sceneId)?.tiles.get(p.tileId) ?? null : null;
  }

  /** W8: odkryj wklejony kafelek graczom (u wszystkich zagra fade-in, tile-fade.mjs). */
  static async #onReveal() {
    const doc = this.#pastedDoc();
    if (!doc || this.busy) return;
    this.busy = true;
    try {
      await doc.update({ hidden: false });
      this.pasted.revealed = true;
      ui.notifications.info(L("AIIMG.Tile.Revealed"));
    } catch (e) {
      this.error = safeMessage(e?.message ?? String(e));
    }
    this.busy = false;
    return this.render();
  }

  static #onDone() { return this.close({ force: true }); }

  static async #onDiscard() {
    if (this.busy) return;
    if (this.batch) {
      // bughunt r4: the same claim as Accept, so a discard cannot pass while another window / GM is placing a version
      const id = this.batch.rec.id;
      if (getBatch(id)?.status !== "awaiting-pick" || !(await claimPick(id))) {
        ui.notifications.warn(L("AIIMG.Pick.AlreadyDecided"));
        this.decided = true;
        return this.close({ force: true });
      }
      const emptied = !!getBatch(id)?.nowHold && !keepRawFiles();
      await finishPickRecord(id, { candidates: undefined, pickClaim: undefined, status: "done", picked: null, discarded: true });
      if (!emptied) (await import("../pick-app.mjs")).discardedDiskNote(candidateDir(id));
    }
    this.decided = true;
    return this.close({ force: true });
  }

  static async #onRetry() {
    if (this.busy || !this.job) return;
    this.busy = true; this.error = "";
    await this.render();
    try {
      this.job.opts = { ...this.job.opts, crop: this.crop };
      const res = await generateTileVariants(this.job, { count: this.count });
      if (res.failed.length) ui.notifications.warn(F("AIIMG.Tile.SomeFailed", { n: res.failed.length, error: reasonSentence(safeMessage(res.failed[0].error)) }));
      const before = this.cands.length;
      this.#add(res.candidates);
      if (this.cands.length > before) this.#select(this.cands[before]);
    } catch (e) {
      this.error = safeMessage(e?.message ?? String(e));
    }
    this.busy = false;
    return this.render();
  }
}

/** Batch z kilkoma wariantami kafelka czeka na wybór: okno przeglądu (podgląd, gdy scena jest na płótnie). */
export async function openTileBatchPick(rec) {
  if (isHeld(rec)) { ui.notifications.warn(L("AIIMG.Hold.StillOpen")); return null; }
  const geom = geomFromMeta(rec.items[0].meta.tile);
  const scene = game.scenes.get(geom.sceneId);
  if (!scene) { ui.notifications.error(L("AIIMG.Tile.ErrSceneGone")); return null; }
  return TileReviewApp.open({ batch: { rec, geom }, candidates: rec.candidates.map((c) => ({ path: c.path, cost: c.cost })) });
}
