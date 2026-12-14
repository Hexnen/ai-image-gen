// Map variants window (GM): the level's list (original + variants: show one, take one off the list), a new variant (which,
// the GM's text, one request or tiles, show it at once or keep it for later, Now or Batch) with its price before anything is
// sent, the running job's progress, and "Finish" when a batch is back. The work is variant-flow.mjs; the prompts are the
// variant types' (Image tab, "Prompt settings" opens it).
import { MODULE_ID } from "../constants.mjs";
import { safeMessage } from "../redact.mjs";
import { limitStatus, limitMessage, openLimitSettings } from "../limits.mjs";
import { moneyMeterHTML } from "../ui-kit/meter.mjs";
import { liveWallet } from "../ui-kit/live.mjs";
import { fmtSafe as F, loc as L, rerender } from "../ui-kit/util.mjs";
import { fmtUsd as money } from "../image-cost.mjs";
import { jobProgress, todoTiles } from "../upscale/upscale-core.mjs";
import { scope } from "../sync/scope.mjs";
import * as V from "./variant-core.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const fileName = (p) => { const s = String(p ?? "").split("/").pop() ?? ""; try { return decodeURIComponent(s); } catch { return s; } };
const flow = () => import("./variant-flow.mjs");
const up = () => import("../upscale/upscale-flow.mjs");

export class VariantApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["aiimg-upscale", "aiimg-variant"],
    tag: "form",
    window: { title: "AIIMG.Variant.Title", icon: "fa-solid fa-cloud-moon", resizable: true },
    position: { width: 580, height: "auto" },
    form: { handler: VariantApp.#onSubmit, submitOnChange: false, closeOnSubmit: false },
    actions: {
      show: VariantApp.#onShow,
      remove: VariantApp.#onRemove,
      finish: VariantApp.#onFinish,
      cancelRun: VariantApp.#onCancel,
      discard: VariantApp.#onDiscard,
      openConfig: VariantApp.#onOpenConfig,
      openLimits: () => openLimitSettings(),
      openPicture: VariantApp.#onOpenPicture
    }
  };

  static PARTS = { body: { template: `modules/${MODULE_ID}/templates/variant-dialog.hbs` } };

  /** Open for a scene (default: the viewed one) and level (default: the viewed / first one). */
  static open({ scene, doc, levelId = "" } = {}) {
    if (!game.user.isGM) return null;
    const s = scene ?? doc ?? canvas?.scene;
    if (!s) { ui.notifications.warn(L("AIIMG.Upscale.ErrScene")); return null; }
    const id = `${MODULE_ID}-variants-${s.id}`;
    const existing = foundry.applications.instances.get(id);
    if (existing) {
      // 2026-12-14: another level asked for (a theatre picture's "+ wariant"): the open window turns to it
      if (levelId && existing.levelId && existing.levelId !== levelId) existing.showLevel(levelId);
      existing.render({ force: true }); existing.bringToFront?.(); return existing;
    }
    const app = new VariantApp({ scene: s, levelId, id });
    app.render({ force: true });
    return app;
  }

  constructor({ scene, levelId = "", ...options } = {}) {
    super(options);
    this.scene = scene;
    this.levelId = levelId;
    this.choice = { preset: "night", hint: "", split: "auto", context: true, apply: "show", mode: "fast" };
    this.prep = null;
    this.list = null;
    this.error = "";
    this.busy = "";   // "" | "start" | "run" | "batch" | "finish" | "switch"
    this.stitchText = "";
    this.abort = null;
    this.#fromJob();
    this.#prepare();
    this.#hooks.on("updateScene", (doc, change) => {
      if (doc.id === this.scene.id && foundry.utils.hasProperty(change, `flags.${MODULE_ID}`) && !this.busy) this.#refresh();
    });
    this.#hooks.on("updateLevel", (doc) => { if (doc.parent?.id === this.scene.id && !this.busy) this.#refresh(); });
  }

  get title() { return F("AIIMG.Variant.TitleOf", { name: this.scene?.name ?? "" }); }

  /** Another level of the same scene (not while something runs). */
  showLevel(levelId) {
    if (this.busy) return;
    this.levelId = levelId;
    this.prep = null; this.list = null;
    this.#prepare();
  }

  #hooks = scope();
  #seq = 0;
  #limit = null;
  #timer = null;

  /** A running job fills the form with its own choices (so "Continue" resumes it, not a new one). */
  #fromJob() {
    const st = this.scene.getFlag(MODULE_ID, V.VARIANT_JOB_FLAG);
    const v = st?.variant;
    if (!v) return;
    this.levelId ||= st.levelId ?? "";
    Object.assign(this.choice, { preset: v.preset ?? this.choice.preset, hint: v.hint ?? "", apply: v.apply ?? "show", split: st.whole ? "whole" : "tiles", context: !!st.opts?.context });
  }

  async #prepare() {
    const seq = ++this.#seq;
    try {
      const F_ = await flow();
      const [list, p] = await Promise.all([F_.variantsOf(this.scene, this.levelId), F_.prepareVariant(this.scene, { ...this.choice, levelId: this.levelId })]);
      if (seq !== this.#seq) return;
      this.list = list; this.prep = p; this.error = "";
      this.levelId ||= list.levelId;
    } catch (e) {
      if (seq !== this.#seq) return;
      this.error = safeMessage(e?.message ?? String(e));
    }
    rerender(this);
  }

  async #refresh() {
    try { this.list = await (await flow()).variantsOf(this.scene, this.levelId); } catch { /* the next prepare says why */ }
    const st = this.scene.getFlag(MODULE_ID, V.VARIANT_JOB_FLAG);
    if ((st?.jobId ?? null) !== (this.prep?.state?.jobId ?? null)) return this.#prepare();
    this.render();
  }

  async _prepareContext() {
    const p = this.prep, f = this.choice, lang = game.i18n.lang;
    const U = await up();
    const st = U.readState({ doc: this.scene, flag: V.VARIANT_JOB_FLAG });
    const job = st?.jobId ? st : null;
    const prog = job ? jobProgress(job) : null;
    const resumable = !!p?.resumable;
    const ready = p ? U.readinessFor(p.cfg) : null;
    const stub = !!U.upscaleTestHooks.execute;
    const est = p ? U.estimateRun(p, f.mode) : null;
    const totm = (p?.target?.mode ?? "map") === "totm";
    const list = this.list;
    const entries = (list?.entries ?? []).map((e) => ({
      ...e, file: fileName(e.path), on: e.path === list.current,
      name: L(V.entryNameKey(e)),
      note: e.label || "", cost: e.cost ? money(e.cost) : "", removable: e.id !== "base",
      // a flattened map's baked tiles do not match the level's flattening (flatten-core "the chain"): it cannot be shown now
      blocked: e.blocked ? L(`AIIMG.Variant.Blocked.${e.blocked}`) : ""
    }));
    const elsewhere = list?.record && !list.active;   // the level shows a picture another tool set (not in the list)
    const facts = !p ? "" : p.whole
      ? F("AIIMG.Variant.FactsWhole", { w: p.plan.out.width, h: p.plan.out.height, rw: p.cfg.width, rh: p.cfg.height })
      : F("AIIMG.Variant.FactsTiles", { w: p.plan.out.width, h: p.plan.out.height, n: p.plan.tiles.length, c: p.plan.cols.length, r: p.plan.rows.length, t: p.plan.T, o: p.plan.O });
    const failedErrors = job ? job.errors.map((e, i) => (job.status[i] === "f" ? `#${i + 1}: ${e}` : "")).filter(Boolean).slice(0, 3) : [];
    const complete = !!prog?.complete;
    const todo = job && resumable ? todoTiles(job, { includeBatch: U.batchFinished(job) }).length : 0;
    return {
      id: this.id, busy: !!this.busy, running: this.busy === "run", error: this.error, preparing: !p && !this.error,
      sceneName: this.scene.name, levelName: (this.scene.levels?.size ?? 1) > 1 ? list?.level?.name ?? "" : "",
      modeLabel: L(totm ? "AIIMG.Variant.ModeTotm" : "AIIMG.Variant.ModeMap"),
      srcName: p ? fileName(p.src) : "", srcSize: p ? `${p.srcW}×${p.srcH}` : "",
      fromOriginal: !!p && p.src !== list?.current,
      elsewhere: elsewhere ? F("AIIMG.Variant.Elsewhere", { file: fileName(list.current) }) : "",
      entries, hasEntries: entries.length > 0,
      presets: V.VARIANT_PRESETS.map((x) => ({ value: x, label: L(`AIIMG.Variant.Preset.${x}`), selected: x === f.preset })),
      splits: V.SPLITS.map((x) => ({ value: x, label: L(`AIIMG.Variant.Split.${x}`), selected: x === f.split })),
      hint: f.hint, context: f.context && !p?.whole, contextOff: !!p?.whole, apply: f.apply, mode: f.mode,
      applyShow: L(totm ? "AIIMG.Variant.ApplyShowTotm" : "AIIMG.Variant.ApplyShow"),
      hintLabel: L(f.preset === "custom" ? "AIIMG.Variant.HintCustom" : f.preset === "restyle" ? "AIIMG.Variant.HintRestyle" : "AIIMG.Variant.Hint"),
      needsHint: !!p?.needsHint,
      facts, ready, hasKey: (ready?.hasKey ?? true) || stub,
      canBatch: ready?.canBatch ?? false,
      noBatch: ready && !ready.canBatch ? L(ready.noBatchReason === "model" ? "AIIMG.Variant.NoBatchModel" : "AIIMG.Upscale.NoBatchProvider") : "",
      estimate: est ? F(resumable && prog?.done ? "AIIMG.Upscale.EstimateLeft" : "AIIMG.Upscale.Estimate", { n: est.tiles, per: money(est.perTile), total: money(est.total) }) : "",
      ...this.#money(est),
      progress: prog ? {
        ...prog, pct: Math.round((prog.done / Math.max(1, prog.total)) * 100), spent: money(job.spent),
        text: F("AIIMG.Upscale.Progress", { done: prog.done, total: prog.total }),
        what: L(`AIIMG.Variant.Preset.${job.variant?.preset ?? "custom"}`),
        extra: [prog.failed ? F("AIIMG.Upscale.Failed", { n: prog.failed }) : "", prog.batch ? F("AIIMG.Upscale.InBatch", { n: prog.batch }) : ""].filter(Boolean).join(" · ")
      } : null,
      failedErrors, stitchText: this.stitchText,
      canStart: !!p && p.plan.ok && !this.busy && !p.needsHint && (!resumable || todo > 0) && !complete,
      startLabel: L(f.mode === "batch" ? "AIIMG.Upscale.SendBatch" : resumable && prog?.done ? "AIIMG.Upscale.Resume" : "AIIMG.Variant.Start"),
      canFinish: complete && !this.busy,
      hasJob: !!job
    };
  }

  #money(est) {
    if (!est || !est.total) { this.#limit = null; return { wallet: "", limitText: "" }; }
    let lim = null, wallet = "";
    try { lim = limitStatus(est.total, { count: est.tiles, batch: this.choice.mode === "batch", perRequest: est.perTile }); } catch { lim = null; }
    try { wallet = moneyMeterHTML(liveWallet({ cost: est.total, count: est.tiles, mode: this.choice.mode }), { compact: true, line: true, limitAction: lim ? "openLimits" : "" }); } catch { wallet = ""; }
    this.#limit = lim;
    return { wallet, limitText: lim ? limitMessage(lim) : "" };
  }

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    this.element.addEventListener("change", (ev) => {
      if (!ev.target?.name) return;
      this.#readForm();
      clearTimeout(this.#timer);
      // the plan, prompt and price depend on everything but "show / keep"
      if (ev.target.name === "apply") this.render();
      else this.#timer = setTimeout(() => this.#prepare(), 150);
    });
  }

  #readForm() {
    const fd = new foundry.applications.ux.FormDataExtended(this.element).object;
    const f = this.choice;
    this.choice = {
      preset: V.VARIANT_PRESETS.includes(fd.preset) ? fd.preset : f.preset,
      hint: String(fd.hint ?? f.hint).slice(0, 1000),
      split: V.SPLITS.includes(fd.split) ? fd.split : f.split,
      context: fd.context === undefined ? f.context : !!fd.context,
      apply: V.APPLY_MODES.includes(fd.apply) ? fd.apply : f.apply,
      mode: fd.mode === "batch" ? "batch" : "fast"
    };
  }

  async _onClose(options) {
    super._onClose?.(options);
    this.#hooks.dispose();
    this.abort?.abort();
    (await up()).releaseWorker();
  }

  // ---------- actions ----------

  static async #onSubmit() {
    if (this.busy || !this.prep) return;
    this.#readForm();
    if (this.#limit) { ui.notifications.warn(limitMessage(this.#limit)); return; }
    const F_ = await flow();
    let p = this.prep;
    try {
      if (!p.resumable) {
        const old = await F_.variantJob(this.scene);
        const paid = old ? jobProgress(old).done : 0;
        if (paid && !(await DialogV2.confirm({ window: { title: L("AIIMG.Upscale.NewJobTitle") }, content: `<p>${F("AIIMG.Upscale.NewJobBody", { n: paid })}</p>` }))) return;
        this.busy = "start";
        await F_.startVariant(p, { apply: this.choice.apply });
        p = this.prep = { ...p, state: await F_.variantJob(this.scene), resumable: true };
      }
      if (this.choice.mode === "batch") {
        this.busy = "batch"; this.render();
        const rec = await F_.sendVariantBatch(this.scene);
        if (rec) ui.notifications.info(F("AIIMG.Variant.BatchSent", { n: Object.keys(rec.items ?? {}).length || "" }));
      } else {
        this.busy = "run"; this.error = ""; this.abort = new AbortController(); this.render();
        const r = await F_.runVariant(this.scene, {
          signal: this.abort.signal, onProgress: () => this.render(),
          onStitch: (pr) => { this.stitchText = F("AIIMG.Upscale.Stitching", { done: pr.done, total: pr.total }); this.render(); }
        });
        if (r.stopped) this.error = safeMessage(r.stopped.message);
        if (r.finished) this.#done(r.finished);
      }
    } catch (e) {
      console.error(`${MODULE_ID} | variant`, e);
      this.error = safeMessage(e?.message ?? String(e));
    } finally {
      this.busy = ""; this.abort = null; this.stitchText = "";
      await this.#prepare();
    }
  }

  #done(r) {
    if (r.blocked) ui.notifications.warn(L(`AIIMG.Variant.Blocked.${r.blocked}`));
    ui.notifications.info(F(r.shown ? "AIIMG.Variant.DoneShown" : "AIIMG.Variant.DoneKept", { what: L(`AIIMG.Variant.Preset.${r.item.preset}`), s: ((r.ms?.total ?? 0) / 1000).toFixed(1) }));
  }

  static async #onFinish() {
    if (this.busy) return;
    this.busy = "finish"; this.error = ""; this.render();
    try {
      const r = await (await flow()).finishVariant(this.scene, { onProgress: (pr) => { this.stitchText = F("AIIMG.Upscale.Stitching", { done: pr.done, total: pr.total }); this.render(); } });
      this.#done(r);
    } catch (e) { console.error(`${MODULE_ID} | variant finish`, e); this.error = safeMessage(e?.message ?? String(e)); }
    finally { this.busy = ""; this.stitchText = ""; await this.#prepare(); }
  }

  static async #onShow(ev, el) {
    if (this.busy) return;
    this.busy = "switch"; this.render();
    try { await (await flow()).switchVariant(this.scene, { levelId: this.levelId, id: el.dataset.id }); }
    catch (e) { this.error = safeMessage(e?.message ?? String(e)); }
    finally { this.busy = ""; await this.#prepare(); }
  }

  static async #onRemove(ev, el) {
    if (this.busy) return;
    const ok = await DialogV2.confirm({ window: { title: L("AIIMG.Variant.RemoveTitle") }, content: `<p>${L("AIIMG.Variant.RemoveBody")}</p>` });
    if (!ok) return;
    try { await (await flow()).removeVariant(this.scene, { levelId: this.levelId, id: el.dataset.id }); }
    catch (e) { this.error = safeMessage(e?.message ?? String(e)); }
    await this.#prepare();
  }

  static #onCancel() { this.abort?.abort(); }

  static async #onDiscard() {
    const ok = await DialogV2.confirm({ window: { title: L("AIIMG.Variant.DiscardTitle") }, content: `<p>${L("AIIMG.Variant.DiscardBody")}</p>` });
    if (!ok) return;
    await (await flow()).discardVariantJob(this.scene).catch((e) => { this.error = safeMessage(e?.message ?? String(e)); });
    await this.#prepare();
  }

  static #onOpenConfig() {
    const typeKey = V.variantTypeKey(this.choice.preset);
    import("../config-app.mjs").then((m) => m.ImageConfigApp.open({ typeKey }));
  }

  static #onOpenPicture(ev, el) {
    const src = el.dataset.src;
    if (!src) return;
    new foundry.applications.apps.ImagePopout({ src, window: { title: fileName(src) } }).render({ force: true });
  }
}
