// 2026-11-30 character pipeline: the step list. Opens where the preview was (after "Użyj tej"), or from Pracownia.
// One row per step: state, a plain-words note, and the one next action when it stopped (free retry, the paid choice
// with its price, save the paid picture again). Technical details (model, files, times) sit behind "Szczegóły".
// Closing never stops the run: it finishes in the background and Pracownia keeps its row.
import { MODULE_ID } from "../constants.mjs";
import { getRun, runOf, retryFree, approvePaid, recoverStep, cancelRun, showBust, decideUpscale } from "./pipeline-run.mjs";
import { fmtSafe as F, loc as L, rerender } from "../ui-kit/util.mjs";
import { scope } from "../sync/scope.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const money = (v) => `$${Number(v || 0).toFixed(3)}`;
const ICON = { wait: "fa-regular fa-circle", run: "fa-solid fa-spinner fa-spin", done: "fa-solid fa-circle-check", skip: "fa-solid fa-circle-minus", fail: "fa-solid fa-circle-exclamation", approve: "fa-solid fa-hand" };
const secs = (ms) => (ms > 0 ? `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s` : "");

export class PipelineApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["aiimg-pipe"],
    tag: "div",
    window: { title: "AIIMG.Pipe.Title", icon: "fa-solid fa-diagram-next", resizable: true },
    position: { width: 520, height: "auto" },
    actions: {
      retry: PipelineApp.#onRetry,
      paid: PipelineApp.#onPaid,
      recover: PipelineApp.#onRecover,
      upAsk: PipelineApp.#onUpAsk,
      cancel: PipelineApp.#onCancel,
      stage: PipelineApp.#onStage,
      pracownia: () => import("../workshop/pracownia-app.mjs").then((m) => m.PracowniaApp.open()),
      closeWin: PipelineApp.#onClose
    }
  };

  static PARTS = { body: { template: `modules/${MODULE_ID}/templates/pipeline.hbs` } };

  /** Open (or focus) the window of a run (id) or of an actor's newest run (uuid). `position` = where the preview was. */
  static open(idOrUuid, { position = null } = {}) {
    const run = getRun(idOrUuid) ?? runOf(idOrUuid);
    if (!run) return null;
    const id = `${MODULE_ID}-pipe-${run.id}`;
    const existing = foundry.applications.instances.get(id);
    if (existing) { existing.bringToFront?.(); return existing; }
    const app = new this({ id, runId: run.id, ...(position ? { position: { left: position.left, top: position.top, width: Math.max(480, Math.min(620, position.width ?? 520)), height: "auto" } } : {}) });
    app.render({ force: true });
    return app;
  }

  constructor({ runId, ...options }) {
    super(options);
    this.runId = runId;
    this.hooks = scope();   // C6: this window's hooks, dropped together on close
  }

  get run() { return getRun(this.runId); }
  get title() { return F("AIIMG.Pipe.TitleFor", { name: this.run?.name ?? "" }); }

  _onFirstRender(ctx, opts) {
    super._onFirstRender?.(ctx, opts);
    const re = foundry.utils.debounce(() => rerender(this), 80);
    this.hooks.on("moinensAiGen.pipelineUpdate", (run) => { if (run?.id === this.runId) re(); });
  }

  _onClose(opts) {
    super._onClose?.(opts);
    this.hooks.dispose();
  }

  async _prepareContext() {
    const run = this.run;
    if (!run) return { gone: true };
    // phase 2: the background step of a type without a texture is not listed (nothing the GM did is skipped)
    const steps = run.steps.filter((s) => s.want && !(s.id === "background" && s.reason === "noTexture")).map((s) => {
      const o = s.offer ?? {};
      const actions = [];
      if (s.state === "fail" && o.free) actions.push({ act: "retry", icon: "fa-solid fa-rotate", label: L("AIIMG.Pipe.RetryFree") });
      if (s.state === "fail" && o.recover) actions.push({ act: "recover", icon: "fa-solid fa-floppy-disk", label: L("AIIMG.Pipe.Recover") });
      if (s.state === "fail" && o.paid) actions.push({ act: "paid", kind: "alt", icon: "fa-solid fa-coins", label: F(`AIIMG.Pipe.Alt.${s.id}${o.paid.kind === "runware" || o.paid.runware ? "Runware" : ""}`, { price: o.paid.price != null ? money(o.paid.price) : "?" }) });
      if (s.state === "fail" && o.paidAgain) actions.push({ act: "paid", kind: "again", icon: "fa-solid fa-coins", label: F("AIIMG.Pipe.PaidAgain", { price: money(o.paidAgain.price) }) });
      // D221: the upscale step holds on an old job with paid tiles: finish it (when the pipeline can), replace it, or no upscale
      if (s.state === "approve" && s.ask) {
        const a = s.ask;
        if (a.canResume) actions.push({ act: "upAsk", kind: "resume", icon: "fa-solid fa-play", label: a.price > 0 ? F("AIIMG.Pipe.UpAsk.Resume", { price: money(a.price) }) : L("AIIMG.Pipe.UpAsk.ResumeFree") });
        actions.push({ act: "upAsk", kind: "replace", icon: "fa-solid fa-trash-can", label: F("AIIMG.Pipe.UpAsk.Replace", { n: a.tiles }) });
        actions.push({ act: "upAsk", kind: "skip", icon: "fa-solid fa-forward", label: L("AIIMG.Pipe.UpAsk.Skip") });
      } else if (s.state === "approve") actions.push({ act: "paid", kind: "approve", icon: "fa-solid fa-check", label: F("AIIMG.Pipe.Approve", { price: money(s.price) }) });
      if (s.state === "skip" && s.reason === "needsCutout" && s.afterRetry) { /* waits for the cutout's retry */ }
      const why = s.state === "skip" ? L(`AIIMG.Pipe.Why.${s.reason || "off"}`) : "";
      const state = L(`AIIMG.Pipe.State.${s.state}`);
      return {
        id: s.id, label: L(`AIIMG.Pipe.Step.${s.id}`), icon: ICON[s.state] ?? ICON.wait, state: s.state, stateText: state,
        note: s.state === "run" ? s.detail || state : s.state === "skip" ? why : s.note,
        price: s.paid ? (s.cost > 0 ? money(s.cost) : `~${money(s.price)}`) : L("AIIMG.Pipe.Free"),
        time: s.state === "done" ? secs(s.ms) : "", actions,
        needsReload: s.state === "fail" && !!o.needsReload,
        tech: s.tech ?? ""
      };
    });
    const running = run.steps.some((s) => s.state === "run" || s.state === "wait");
    const spent = run.steps.reduce((a, s) => a + (s.cost || 0), 0);
    return {
      steps,
      running,
      done: !running,
      spent: spent > 0 ? F("AIIMG.Pipe.Spent", { usd: money(spent) }) : "",
      canStage: !running && !!run.ctx.bustReady && !!game.modules.get("moinens-talking-heads")?.api?.show,
      hasTech: steps.some((s) => s.tech)
    };
  }

  static #onRetry(ev, target) { retryFree(this.runId, target.dataset.step); }
  static #onPaid(ev, target) { approvePaid(this.runId, target.dataset.step, target.dataset.kind); }
  static #onRecover(ev, target) { recoverStep(this.runId, target.dataset.step); }
  static #onUpAsk(ev, target) { decideUpscale(this.runId, target.dataset.kind); }
  static #onCancel() { cancelRun(this.runId); }
  static async #onStage(ev, target) {
    target.disabled = true;
    try { if (await showBust(this.runId)) ui.notifications.info(F("AIIMG.Pipe.Staged", { name: this.run?.name ?? "" })); }
    catch (e) { ui.notifications.error(String(e?.message ?? e)); target.disabled = false; }
  }
  static #onClose() { this.close(); }
}
