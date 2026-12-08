// Upscale: okno dla dowolnego obrazu (mapa sceny, portret, token, przedmiot, makro, kafelek): opcje biegu (domyślnie
// z zakładki Upscale typu), plan kafli, koszt przed startem, Teraz / Batch, postęp, zatrzymaj, kontynuuj, sklej, użyj
// obrazu / przywróć oryginał. Tylko MG. Logika: upscale-flow.mjs, upscale-core.mjs.
import { MODULE_ID } from "../constants.mjs";
import { safeMessage } from "../redact.mjs";
import { limitStatus, limitMessage, openLimitSettings } from "../limits.mjs";
import { moneyMeterHTML } from "../ui-kit/meter.mjs";
import { liveWallet } from "../ui-kit/live.mjs";
import {
  targetFor, prepareUpscale, estimateRun, readinessFor, startJob, runTiles, submitUpscaleBatch, stitchJob, useResult,
  restoreOriginal, discardJob, readState, batchFinished, releaseWorker, settingsOf, steppeProblemText, forgetSteppeProbe
} from "./upscale-flow.mjs";
import { STEPPE } from "./steppe-core.mjs";
import { RUNWARE, RUNWARE_LABEL, upscaleFactor } from "../runware/runware-core.mjs";
import { getKey } from "../settings.mjs";
import { getConfig } from "../config-store.mjs";
import * as providers from "../providers/index.mjs";
import { SCALES, OUT_EDGES, normalizeUpscaleOptions, jobProgress, todoTiles } from "./upscale-core.mjs";
import { upscalePicture } from "../scene/map-chain.mjs";
import { fmtSafe as F, loc as L, rerender } from "../ui-kit/util.mjs";
import { fmtUsd as money } from "../image-cost.mjs";

/** Side of what the model returns for one tile: the image models and Steppe a square of R px; Runware (2026-12-06) the tile
 *  at its own size times the model's factor (R is the SOURCE side of a Runware tile, not what comes back). */
function modelOut(p, o) {
  if (p.cfg?.provider !== RUNWARE) return { rw: p.plan.R, rh: p.plan.R };
  const f = upscaleFactor(p.cfg.model, o.scale), t = p.plan.tiles[0];
  return { rw: Math.round((t?.w ?? p.plan.T) * f), rh: Math.round((t?.h ?? p.plan.T) * f) };
}
import { scope } from "../sync/scope.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const fileName = (p) => { const s = String(p ?? "").split("/").pop() ?? ""; try { return decodeURIComponent(s); } catch { return s; } };

/** Największa tekstura GPU tej przeglądarki (null = nie wiadomo). */
function gpuMaxTexture() {
  try {
    const gl = canvas?.app?.renderer?.gl;
    return gl ? Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)) || null : null;
  } catch { return null; }
}

const appId = (t) => `${MODULE_ID}-upscale-${String(t.doc.uuid).replace(/[^A-Za-z0-9_-]/g, "_")}-${t.flag}`;

export class UpscaleApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["aiimg-upscale"],
    tag: "form",
    window: { title: "AIIMG.Upscale.Title", icon: "fa-solid fa-up-right-and-down-left-from-center", resizable: true },
    position: { width: 560, height: "auto" },
    form: { handler: UpscaleApp.#onSubmit, submitOnChange: false, closeOnSubmit: false },
    actions: {
      cancelRun: UpscaleApp.#onCancel,
      stitch: UpscaleApp.#onStitch,
      useResult: UpscaleApp.#onUse,
      restore: UpscaleApp.#onRestore,
      discard: UpscaleApp.#onDiscard,
      openConfig: UpscaleApp.#onOpenConfig,
      openLimits: () => openLimitSettings(),
      openResult: UpscaleApp.#onOpenResult,
      recheck: UpscaleApp.#onRecheck
    }
  };

  static PARTS = { body: { template: `modules/${MODULE_ID}/templates/upscale-dialog.hbs` } };

  /**
   * Otwórz dla dokumentu (domyślnie scena na płótnie). `field`: pole obrazu aktora (`img` albo
   * `prototypeToken.texture.src`); scena = tło poziomu.
   */
  static open({ doc, scene, field, levelId } = {}) {
    if (!game.user.isGM) return null;
    const d = doc ?? scene ?? canvas?.scene;
    if (!d) { ui.notifications.warn(L("AIIMG.Upscale.ErrScene")); return null; }
    const target = targetFor(d, { field, levelId });
    if (!target.typeKey) { ui.notifications.warn(L("AIIMG.Upscale.ErrNoType")); return null; }
    const id = appId(target);
    const existing = foundry.applications.instances.get(id);
    if (existing) { existing.render({ force: true }); existing.bringToFront?.(); return existing; }
    const app = new UpscaleApp({ target, id });
    app.render({ force: true });
    return app;
  }

  constructor({ target, ...options } = {}) {
    super(options);
    this.target = target;
    this.opts = null;          // opcje biegu: z zakładki Upscale typu przy pierwszym przygotowaniu
    this.mode = "fast";
    this.engine = "";          // 2026-12-01: "" = the type's Upscale tab, "steppe" = local Steppe, "paid" = the Image tab's model
    this.prep = null;
    this.error = "";
    this.busy = "";            // "" | "start" | "run" | "batch" | "stitch" | "apply"
    this.stitchProgress = null;
    this.lastStitch = null;
    this.abort = null;
    this.#prepare();
    this.#hooks.on(`update${target.doc.documentName}`, (doc, change) => {
      if (doc.uuid === this.target.doc.uuid && foundry.utils.hasProperty(change, `flags.${MODULE_ID}`) && this.busy !== "stitch") this.#softRefresh();   // D200: also during the first render
    });
  }

  get title() {
    return `${L("AIIMG.Upscale.Title")}: ${this.target?.name ?? ""}`;
  }

  #hooks = scope();   // C6: this window's hooks (the target's update hook), dropped together on close
  #prepSeq = 0;
  #limit = null;

  async #prepare() {
    const seq = ++this.#prepSeq;
    this.prep = null;
    try {
      const p = await prepareUpscale(this.target, { opts: this.opts ?? undefined, mode: this.mode, provider: this.#engineProvider() });
      if (seq !== this.#prepSeq) return;
      this.prep = p; this.error = "";
      this.opts ??= p.opts;
    } catch (e) {
      if (seq !== this.#prepSeq) return;
      this.error = safeMessage(e?.message ?? String(e));
    }
    rerender(this);   // D200: also when prepare finishes while the first render builds
  }

  /** Dostawca wybrany silnikiem okna ("" = jak w zakładce Upscale typu). */
  #engineProvider() {
    if (this.engine === STEPPE) return STEPPE;
    if (this.engine === RUNWARE) return RUNWARE;
    if (this.engine === "paid") { try { return getConfig(this.target.typeKey).provider || ""; } catch { return ""; } }
    return "";
  }

  /** Lista „Silnik”: zakładka typu, Steppe (lokalnie), model obrazu (płatny) — bez powtórzeń. */
  #engineOptions() {
    let typeProv = "", imageProv = "";
    try { typeProv = settingsOf(this.target).provider || ""; imageProv = getConfig(this.target.typeKey).provider || ""; } catch { /* no type */ }
    const label = (id) => (id === STEPPE ? L("AIIMG.Steppe.Label") : id === RUNWARE ? RUNWARE_LABEL : providers.PROVIDERS[id]?.label ?? id);
    const typeLabel = F("AIIMG.Steppe.EngineType", { v: label(typeProv || imageProv) });
    const opts = [{ value: "", label: typeLabel }];
    if (typeProv !== STEPPE) opts.push({ value: STEPPE, label: L("AIIMG.Steppe.EngineLocal") });
    else opts.push({ value: "paid", label: F("AIIMG.Steppe.EnginePaid", { v: label(imageProv) }) });
    // Runware (2026-12-06): offered when it has a key (or is chosen); its model is the Upscale tab's Runware model (default Real-ESRGAN)
    if (typeProv !== RUNWARE && (getKey(RUNWARE) || this.engine === RUNWARE)) opts.push({ value: RUNWARE, label: F("AIIMG.Upscale.EngineRunware", { v: RUNWARE_LABEL }) });
    if (this.engine && !opts.some((o) => o.value === this.engine)) this.engine = "";
    return opts.map((o) => ({ ...o, selected: o.value === this.engine }));
  }

  /** Stan z flagi zmienił się (kafel gotowy, batch): bez nowego wczytania obrazu; inne zadanie = przygotuj od nowa. */
  #softRefresh() {
    const st = readState(this.target);
    if (this.prep) {
      if (!this.busy && (st?.jobId ?? null) !== (this.prep.state?.jobId ?? null)) { this.#prepare(); return; }
      this.prep = { ...this.prep, state: st };
    }
    this.render();
  }

  async _prepareContext() {
    const p = this.prep;
    const t = this.target;
    const o = this.opts ?? normalizeUpscaleOptions({});
    const st = readState(t);
    const job = p?.resumable ? st : null;
    const ready = p ? readinessFor(p.cfg) : null;
    const prog = job ? jobProgress(job) : null;
    const est = p ? estimateRun(p, this.mode) : null;
    const gpu = gpuMaxTexture();
    const lang = game.i18n.lang;
    const warnings = [];
    if (p && !p.plan.ok) warnings.push(F("AIIMG.Upscale.WarnGain", { gain: p.plan.out.gain.toFixed(2) }));
    if (p && gpu && Math.max(p.plan.out.width, p.plan.out.height) > gpu) warnings.push(F("AIIMG.Upscale.WarnGpu", { max: gpu }));
    else if (p && Math.max(p.plan.out.width, p.plan.out.height) > 8192) warnings.push(L("AIIMG.Upscale.WarnBig"));
    if (p?.plan.out.capped && p.plan.ok) warnings.push(F("AIIMG.Upscale.WarnCapped", { s: p.plan.out.scale.toFixed(2) }));
    const failedErrors = job ? job.errors.map((e, i) => (job.status[i] === "f" ? `#${i + 1}: ${e}` : "")).filter(Boolean).slice(0, 3) : [];
    const isScene = t.kind === "scene";
    const levels = isScene ? t.doc?.levels?.size ?? 1 : 1;
    const result = st?.result && (!p || st.src === p.src) ? st.result : "";
    const steppe = p?.cfg?.provider === STEPPE;
    const noPrompt = steppe || p?.cfg?.provider === RUNWARE;   // no prompt, hint or context picture
    const steppeWhy = steppe && p.steppe && !p.steppe.ok ? steppeProblemText(p.steppe) : "";
    const estimate = !est ? "" : steppe
      ? F(job ? "AIIMG.Steppe.EstimateLeft" : "AIIMG.Steppe.Estimate", { n: est.tiles, passes: p.plan.passes, x: 2 ** p.plan.passes })
      : F(job ? "AIIMG.Upscale.EstimateLeft" : "AIIMG.Upscale.Estimate", { n: est.tiles, per: money(est.perTile), total: money(est.total) });
    return {
      id: this.id,
      busy: !!this.busy, running: this.busy === "run", stitching: this.busy === "stitch", error: this.error,
      preparing: !p && !this.error,
      icon: isScene ? "fa-map" : t.field === "img" ? "fa-image" : "fa-circle-user",
      docName: t.name ?? "",
      levelName: levels > 1 ? t.level?.name ?? "" : "",
      srcName: p ? fileName(p.src) : "",
      appliedNote: p && p.current !== p.src ? F("AIIMG.Upscale.AppliedNote", { file: fileName(p.current) }) : "",
      srcSize: p ? `${p.srcW}×${p.srcH}` : "",
      grid: isScene ? t.doc?.grid?.size ?? 0 : 0,
      alphaNote: p?.alpha ? L("AIIMG.Upscale.AlphaNote") : "",
      scaleOptions: SCALES.map((s) => ({ value: s, label: `${s}×`, selected: s === o.scale })),
      edgeOptions: OUT_EDGES.map((e) => ({ value: e, label: e.toLocaleString(lang), selected: e === o.maxEdge })),
      lock: o.lock, align: o.align, context: o.context, hint: o.hint,
      facts: p ? F(p.plan.tiles.length === 1 ? "AIIMG.Upscale.FactsOne" : "AIIMG.Upscale.Facts", {
        w: p.plan.out.width, h: p.plan.out.height, s: (Math.round(p.plan.out.scale * 100) / 100).toLocaleString(lang),
        n: p.plan.tiles.length, c: p.plan.cols.length, r: p.plan.rows.length, t: p.plan.T, o: p.plan.O, ...modelOut(p, o)
      }) : "",
      warnings,
      ready, hasKey: ready?.hasKey ?? true,
      canBatch: ready?.canBatch ?? false,
      noBatch: ready && !ready.canBatch ? L(ready.noBatchReason === "model" ? "AIIMG.Upscale.NoBatchModel" : "AIIMG.Upscale.NoBatchProvider") : "",
      mode: this.mode,
      estimate, steppe, noPrompt, steppeWhy, engineOptions: this.#engineOptions(),
      ...this.#money(est),
      job: !!job,
      progress: prog ? {
        ...prog, pct: Math.round((prog.done / Math.max(1, prog.total)) * 100), spent: money(job.spent),
        text: F("AIIMG.Upscale.Progress", { done: prog.done, total: prog.total }),
        extra: [prog.failed ? F("AIIMG.Upscale.Failed", { n: prog.failed }) : "", prog.batch ? F("AIIMG.Upscale.InBatch", { n: prog.batch }) : "",
          // P21: Steppe loads its model in this browser first (cache / download / sessions), or waits for another tab's GPU run
          steppe && this.busy === "run" && this.stage && this.stage !== "infer" ? L(`AIIMG.Steppe.Stage.${this.stage}`) : ""].filter(Boolean).join(" · ")
      } : null,
      failedErrors,
      stitchText: this.stitchProgress ? F("AIIMG.Upscale.Stitching", { done: this.stitchProgress.done, total: this.stitchProgress.total }) : "",
      canStart: !!p && p.plan.ok && !this.busy && !steppeWhy && (!job || todoTiles(job, { includeBatch: batchFinished(job) }).length > 0),
      startLabel: L(this.mode === "batch" ? "AIIMG.Upscale.SendBatch" : job && prog?.done ? "AIIMG.Upscale.Resume" : "AIIMG.Upscale.Start"),
      canStitch: !!job && prog.complete && !this.busy && !job.tilesCleared,   // D190: emptied tiles cannot be stitched again
      tilesCleared: !!st?.tilesCleared && !!result,
      result, resultName: fileName(result),
      resultInfo: this.lastStitch ? F("AIIMG.Upscale.StitchInfo", {
        w: this.lastStitch.width, h: this.lastStitch.height, s: (this.lastStitch.ms.total / 1000).toFixed(1),
        mb: (this.lastStitch.bytes / 1048576).toFixed(1)
      }) : "",
      applied: !!upscalePicture(st) && !!st?.original,   // a new job keeps the earlier upscale's Restore (priorResult)
      useLabel: L(isScene ? "AIIMG.Upscale.UseMap" : "AIIMG.Upscale.Use"),
      canUse: !!result && !this.busy && !(st?.applied && p?.current === result),
      hasState: !!st
    };
  }

  #money(est) {
    if (!est || !est.total) { this.#limit = null; return { wallet: "", limitText: "" }; }
    let lim = null, wallet = "";
    try { lim = limitStatus(est.total, { count: est.tiles, batch: this.mode === "batch", perRequest: est.perTile }); } catch { lim = null; }
    try { wallet = moneyMeterHTML(liveWallet({ cost: est.total, count: est.tiles, mode: this.mode }), { compact: true, line: true, limitAction: lim ? "openLimits" : "" }); } catch { wallet = ""; }
    this.#limit = lim;
    return { wallet, limitText: lim ? limitMessage(lim) : "" };
  }

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    this.element.addEventListener("change", (ev) => {
      const n = ev.target?.name;
      if (!n) return;
      this.#readForm();
      // plan / prompt / koszt zależą od skali, limitu, kontekstu, wskazówki i trybu; blokada i wyrównanie tylko od składania
      if (["scale", "maxEdge", "context", "hint", "mode", "engine"].includes(n)) { clearTimeout(this.#timer); this.#timer = setTimeout(() => this.#prepare(), 150); }
      else this.render();
    });
  }

  #timer = null;

  #readForm() {
    const fd = new foundry.applications.ux.FormDataExtended(this.element).object;
    const o = this.opts ?? normalizeUpscaleOptions({});
    this.opts = normalizeUpscaleOptions({
      scale: fd.scale ?? o.scale, maxEdge: fd.maxEdge ?? o.maxEdge,
      lock: !!fd.lock, align: !!fd.align, context: !!fd.context, hint: fd.hint ?? o.hint
    });
    this.mode = fd.mode === "batch" ? "batch" : "fast";
    if (fd.engine !== undefined) this.engine = [STEPPE, "paid", RUNWARE].includes(fd.engine) ? fd.engine : "";
    if (this.engine === STEPPE) this.mode = "fast";
  }

  async _onClose(options) {
    super._onClose?.(options);
    this.#hooks.dispose();
    this.abort?.abort();
    releaseWorker();   // obraz w pamięci workera nie jest już potrzebny
  }

  // ---------- akcje ----------

  static async #onSubmit() {
    if (this.busy || !this.prep) return;
    this.#readForm();
    if (this.#limit) { ui.notifications.warn(limitMessage(this.#limit)); return; }
    const p = this.prep;
    const t = this.target;
    try {
      if (!p.resumable) {
        const old = readState(t);
        const paid = old ? jobProgress(old).done : 0;
        if (paid && !(await DialogV2.confirm({ window: { title: L("AIIMG.Upscale.NewJobTitle") }, content: `<p>${F("AIIMG.Upscale.NewJobBody", { n: paid })}</p>` }))) return;
        this.busy = "start";   // the flag update of the new job must not re-prepare the window under this run
        await startJob(p);
        this.prep = { ...p, state: readState(t), resumable: true };
      }
      if (this.mode === "batch") {
        this.busy = "batch"; this.render();
        const rec = await submitUpscaleBatch(t);
        if (rec) ui.notifications.info(F("AIIMG.Upscale.BatchSent", { n: Object.keys(rec.items ?? {}).length || "" }));
      } else {
        this.busy = "run"; this.error = ""; this.abort = new AbortController(); this.render();
        this.stage = "";
        const r = await runTiles(t, { signal: this.abort.signal, onProgress: () => this.render(), onStage: (x) => { this.stage = x; this.render(); } });
        if (r.stopped) this.error = safeMessage(r.stopped.message);
        this.busy = "";
        if (!r.cancelled && !r.stopped && jobProgress(r.state).complete) await this.#stitch();
      }
    } catch (e) {
      console.error(`${MODULE_ID} | upscale`, e);
      this.error = safeMessage(e?.message ?? String(e));
    } finally {
      this.busy = ""; this.abort = null;
      this.prep = this.prep ? { ...this.prep, state: readState(t) } : null;
      rerender(this);
    }
  }

  async #stitch() {
    this.busy = "stitch"; this.stitchProgress = { done: 0, total: this.prep?.plan.tiles.length ?? 0 }; this.render();
    try {
      const o = this.opts ?? {};
      this.lastStitch = await stitchJob(this.target, {
        opts: { lock: o.lock, align: o.align },
        onProgress: (pr) => {
          this.stitchProgress = pr;
          const el = this.element?.querySelector("[data-role=stitch]");
          if (el) el.textContent = F("AIIMG.Upscale.Stitching", { done: pr.done, total: pr.total });
        }
      });
      console.info(`${MODULE_ID} | upscale stitched`, { ms: this.lastStitch.ms, memory: this.lastStitch.memory, shifts: this.lastStitch.shifts });
    } catch (e) {
      console.error(`${MODULE_ID} | upscale stitch`, e);
      this.error = safeMessage(e?.message ?? String(e));
    } finally {
      this.busy = ""; this.stitchProgress = null;
      rerender(this);
    }
  }

  static #onCancel() { this.abort?.abort(); }

  static async #onStitch() { if (!this.busy) await this.#stitch(); }

  static async #onUse() {
    this.busy = "apply"; this.render();
    try {
      await useResult(this.target);
      ui.notifications.info(L(this.target.kind === "scene" ? "AIIMG.Upscale.AppliedMap" : "AIIMG.Upscale.Applied"));
      this.busy = ""; await this.#prepare();
    } catch (e) { this.error = safeMessage(e?.message ?? String(e)); }
    finally { this.busy = ""; this.render(); }
  }

  static async #onRestore() {
    this.busy = "apply"; this.render();
    try {
      const r = await restoreOriginal(this.target);
      ui.notifications.info(L(r && r.bgRestored === false ? "AIIMG.Upscale.RestoredKept" : "AIIMG.Upscale.Restored"));
      this.busy = ""; await this.#prepare();
    }
    catch (e) { this.error = safeMessage(e?.message ?? String(e)); }
    finally { this.busy = ""; this.render(); }
  }

  static async #onDiscard() {
    const ok = await DialogV2.confirm({ window: { title: L("AIIMG.Upscale.DiscardTitle") }, content: `<p>${L("AIIMG.Upscale.DiscardBody")}</p>` });
    if (!ok) return;
    if (readState(this.target)?.applied) await restoreOriginal(this.target).catch(() => {});
    // refused while the used result lies under another tool's (its record would be forgotten): that tool's Restore first
    try { await discardJob(this.target); }
    catch (e) { ui.notifications.error(safeMessage(e?.message ?? String(e))); return; }
    this.lastStitch = null;
    await this.#prepare();
  }

  static #onOpenConfig() {
    const typeKey = this.target.typeKey;
    import("../config-app.mjs").then((m) => {
      const app = m.ImageConfigApp.open({ typeKey });
      if (app) { app.activeTab = "upscale"; app.render?.(); }
    });
  }

  /** Steppe: ask again whether this browser can run it (e.g. after the model was installed). */
  static async #onRecheck() {
    forgetSteppeProbe();
    await this.#prepare();
  }

  static #onOpenResult() {
    const src = readState(this.target)?.result;
    if (!src) return;
    const Popout = foundry.applications.apps.ImagePopout;
    new Popout({ src, window: { title: fileName(src) } }).render({ force: true });
  }
}
