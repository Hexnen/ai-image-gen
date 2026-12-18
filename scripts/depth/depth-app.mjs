// W6-I: the "Dodaj głębię" window (GM only): pick an image, run, preview the depth map (before/after, mask, side by side
// with the other engine's result), timings, model, saved file, errors. No parallax shader here (a later step).
import { MODULE_ID } from "../constants.mjs";
import { getConfig } from "../config-store.mjs";
import { normalizeDepth, fmtMB, ENGINES } from "../depth-settings.mjs";
import { runwareDepthConfig, normalsDepthOf } from "./generative.mjs";
import { runDepth, runNormals, normalsTarget, isTokenPicture, previewUrl, realignDepth, activeGenerativeMap, sweepDepthCandidatesOnce } from "./run.mjs";
import { planPasses, drawsNormals, normalsByDefault, passCostText, passBadge, passSummary, normalsTargetText, normalsSource, pictureSize } from "./passes.mjs";
import { estimateSettings } from "../ref-convert.mjs";
import { normalizeImagePath } from "./depth-index.mjs";
import { fitHeight } from "../fit-window.mjs";

/** A known depth engine (anything else: the browser). */
const engineOf = (e) => (ENGINES.includes(e) ? e : "browser");
import { escapeHTML as esc, fmt as F, loc as L, rerender } from "../ui-kit/util.mjs";
import { fmtUsd as usd } from "../image-cost.mjs";
import { routeUrl } from "../route.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const ms = (v) => (v == null ? "" : v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`);
/**
 * W6-R: text of a run error. A known `code` with a localized text -> that text; anything else (DOMException codes are
 * numbers, unknown codes) -> the error's own message. `has` = game.i18n.has (injected for tests).
 */
export function depthErrorText(e, { has, localize } = {}) {
  const k = typeof e?.code === "string" && e.code ? `AIIMG.DepthRun.Err.${e.code}` : "";
  if (k && has?.(k)) return localize(k);
  return String(e?.message ?? e ?? "");
}

/**
 * W6-R: may a finished run's result be shown for the window's current state? Only for the same image (key) and the
 * engine it was run with; otherwise it is dropped (the map is saved and indexed anyway).
 */
export function resultMatches(result, { key, engine }) {
  return !!result && result.key === key && (!engine || result.engine === engine);
}


export class DepthApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-depth`,
    classes: ["aiimg-depthrun"],
    tag: "div",
    window: { title: "AIIMG.DepthRun.Title", icon: "fa-solid fa-layer-group", resizable: true },
    position: { width: 720, height: 760 },
    actions: {
      pick: DepthApp.#onPick,
      run: DepthApp.#onRun,
      view: DepthApp.#onView,
      passTab: DepthApp.#onPassTab,
      parallax: DepthApp.#onParallax,
      retrySave: DepthApp.#onRetrySave,
      realign: DepthApp.#onRealign
    }
  };

  static PARTS = { body: { template: `modules/${MODULE_ID}/templates/depth.hbs`, scrollable: [".aiimg-depthrun-body"] } };

  static #instance;

  /** Open (or refocus) the window. @param {{path?:string, typeKey?:string, depth?:object}} o  depth = unsaved settings (Depth tab draft) */
  static open({ path = "", typeKey = "", depth = null } = {}) {
    if (!game.user.isGM) return null;
    const app = (this.#instance ??= new this());
    // W6-R: while a run is busy the image / engine / settings stay as they are (the result belongs to them)
    if (app.busy) {
      if (path && path !== app.path) ui.notifications?.warn(L("AIIMG.DepthRun.BusyWait"));
      app.render({ force: true });
      return app;
    }
    if (path && path !== app.path) { app.#clear(); app.path = path; }
    if (typeKey) app.typeKey = typeKey;
    app.depthOverride = depth;
    // the window starts on the type's own engine (browser / Runware / image model); the select changes it for this window only
    app.engine = engineOf((depth ?? app.settings()).engine);
    app.render({ force: true });
    return app;
  }

  path = "";
  typeKey = "";
  depthOverride = null;
  engine = "browser";
  busy = false;
  error = "";
  statusText = "";
  view = "after";
  /** results per engine for the current source: {browser?, generative?} */
  results = {};
  /** W6-R: a paid generative picture whose map was not saved ({blob, candidatePath, cost, estimate, model, key}) */
  recover = null;
  /** 2026-11-29: the image's active generative map ({key, map|null}; looked up once per image) and the last "nothing
      changed" text of "Align to picture" */
  #genMap = null;
  realignMsg = "";
  /** 2026-12-14: the two generations of a run: the open tab, the ticks (normals null = as the depth model draws them) */
  passTab = "depth";
  passDepth = true;
  passNormals = null;
  /** the legacy alignment tick (null = as the type says, off by default) */
  passAlign = null;
  /** the normals file of this window's last normals-only run, the map they can go to and the picture's size (cached) */
  normalsDone = "";
  #target = null;
  #size = null;
  #urls = [];
  #abort = null;
  /** bughunt r3: this window started a run (so its close may free the models it loaded) */
  #ranModels = false;

  settings() {
    const base = this.depthOverride ?? (this.typeKey ? getConfig(this.typeKey).depth : null);
    return normalizeDepth(base ?? {}, { webgpu: !!navigator.gpu });
  }

  #clear() {
    for (const u of this.#urls) URL.revokeObjectURL(u);
    this.#urls = [];
    this.results = {};
    this.error = "";
    this.recover = null;
    this.#genMap = null;
    this.#target = null;
    this.realignMsg = "";
    this.normalsDone = "";
    this.view = "after";
  }

  /** The picture's size (the price of an image model follows it); a 2:3 portrait until a picture is picked. */
  async #pictureSize() {
    const path = this.path;
    if (!path) return { width: 1024, height: 1536 };
    if (this.#size?.path !== path) this.#size = { path, size: await pictureSize(path) };
    return this.#size.size;
  }

  /** The two ticks, their prices and the map normals alone would go to. */
  async #passes() {
    const depth = { ...this.settings(), engine: this.engine };
    const src = await this.#pictureSize();
    const depthOn = this.passDepth;
    const normalsOn = this.passNormals ?? normalsByDefault(depth, src);
    const key = this.key;
    if (key && this.#target?.key !== key) this.#target = { key, value: await normalsTarget({ path: key }).catch(() => ({ ok: false, why: "noMap" })) };
    const target = key ? this.#target.value : { ok: false, why: "noMap" };
    const plan = planPasses({ depth, src, depthOn, normalsOn, normalsSrc: normalsSource(src, target, depthOn), prices: estimateSettings() });
    return { depth, src, depthOn, normalsOn, target, plan };
  }

  /** Normalised key of the current path. */
  get key() { return normalizeImagePath(this.path, { origin: globalThis.location?.origin ?? "" }); }

  _onClose(options) {
    // W6-R: closing cancels a run before its paid call and stops post-processing after it (the paid picture is kept)
    this.#abort?.abort();
    this.#abort = null;
    this.#clear();
    // bughunt r3: only models this window ran, and only while no other run (readiness plan, api.depth.run) uses them
    if (this.#ranModels) import("./engine.mjs").then((E) => E.releaseIdle()).catch(() => {});
    return super._onClose?.(options);
  }

  /** The current image's active generative map, or null (cached per image; never throws). */
  async #activeGen() {
    const key = this.key;
    if (!key) return null;
    if (this.#genMap?.key !== key) {
      let map = null;
      try { map = await activeGenerativeMap(key); } catch { map = null; }
      if (key !== this.key) return null;
      this.#genMap = { key, map };
    }
    return this.#genMap.map;
  }

  async _prepareContext() {
    const d = this.settings();
    const gen = this.path ? await this.#activeGen() : null;
    const r = this.results[this.engine];
    // compare: the browser's map against a paid one (whichever paid engine this window ran last)
    const paidKey = this.engine === "browser" ? (this.results.runware ? "runware" : "generative") : this.engine;
    const other = this.results[this.engine === "browser" ? paidKey : "browser"];
    const src = this.path ? routeUrl(this.path) : "";
    const views = r ? [
      { id: "before", label: L("AIIMG.DepthRun.Before"), active: this.view === "before" },
      { id: "after", label: L("AIIMG.DepthRun.After"), active: this.view === "after" },
      ...(r.maskUrl ? [{ id: "mask", label: L("AIIMG.DepthRun.Mask"), active: this.view === "mask" }] : []),
      ...(other ? [{ id: "compare", label: L("AIIMG.DepthRun.Compare"), active: this.view === "compare" }] : [])
    ] : [];
    const t = r?.timings ?? {};
    const P = await this.#passes();
    const to = normalsTargetText(P.target, { depthOn: P.depthOn });
    const ng = normalsDepthOf(P.depth).gen;
    const passTab = (id, icon, e) => ({ id, icon, label: L(`AIIMG.Pass.${id === "depth" ? "Depth" : "Normals"}.Tab`), selected: this.passTab === id, badge: passBadge(e, usd) });
    const passes = {
      tabs: [passTab("depth", "fa-solid fa-mountain", P.plan.depth), passTab("normals", "fa-solid fa-compass", P.plan.normals)],
      depthTab: this.passTab === "depth", depthOn: P.depthOn, normalsOn: P.normalsOn,
      depthCost: passCostText(P.plan.depth, usd), normalsCost: passCostText(P.plan.normals, usd),
      normalsModel: P.depthOn && drawsNormals(P.depth, P.src) ? L("AIIMG.Pass.Normals.Same")
        : F("AIIMG.Pass.Normals.OwnModel", { model: P.plan.normals?.modelLabel ?? ng.model, tier: ng.imageSize === "auto" ? L("AIIMG.Pass.Auto") : ng.imageSize, thinking: L(`AIIMG.Thinking.${ng.thinkingLevel}`) }),
      target: P.normalsOn || !P.depthOn ? to.text : "",
      summary: passSummary(P.plan, usd), done: this.normalsDone,
      canRun: !!this.path && (P.depthOn || P.normalsOn) && !(P.normalsOn && !P.depthOn && to.blocked)
    };
    const timings = r ? [
      ["Read", t.readMs], ["Load", t.loadMs], ["Infer", t.inferMs], ["Generate", t.generateMs], ["MaskLoad", t.maskLoadMs], ["MaskInfer", t.maskInferMs],
      ["Align", t.alignMs], ["Post", t.postMs], ["Encode", t.encodeMs], ["Upload", t.uploadMs]
    ].filter(([, v]) => v != null).map(([k, v]) => ({ label: L(`AIIMG.DepthRun.T.${k}`), value: ms(v) })) : [];
    return {
      path: this.path, src, busy: this.busy, error: this.error, statusText: this.statusText, passes,
      engines: ENGINES.map((id) => ({ id, label: L(`AIIMG.Depth.Engine.${id}`), selected: this.engine === id })),
      generative: this.engine === "generative",
      alignOn: this.passAlign ?? !!P?.depth?.gen?.align,
      setLine: this.engine === "generative"
        ? F("AIIMG.DepthRun.SetGen", { provider: d.gen.provider, model: d.gen.model, quality: d.gen.provider === "gemini" ? `${d.gen.imageSize}, ${L(`AIIMG.Thinking.${d.gen.thinkingLevel}`)}` : d.gen.quality })
          + (d.gen.styleRef ? ` · ${F("AIIMG.DepthRun.SetGenStyle", { file: d.gen.styleRef.split("/").pop() })}` : "")
        : this.engine === "runware" ? F("AIIMG.DepthRun.SetRunware", { model: runwareDepthConfig(d, { width: 1024, height: 1024 }).model })
        : F("AIIMG.DepthRun.SetBrowser", { model: d.model, precision: d.precision, res: d.resolution, mask: d.mask.enabled ? d.mask.model : L("AIIMG.DepthRun.NoMask") }),
      // T9 (2026-11-30): plain words in the window; the model / precision line is in its tooltip and under "Szczegóły"
      plainLine: L(this.engine === "generative" ? "AIIMG.DepthRun.UsingGen" : this.engine === "runware" ? "AIIMG.DepthRun.UsingRunware" : "AIIMG.DepthRun.UsingBrowser"),
      typeKey: this.typeKey,
      recover: this.recover && !this.busy && this.recover.key === this.key ? {
        candidatePath: this.recover.candidatePath ?? "", cost: this.recover.cost != null ? usd(this.recover.cost) : ""
      } : null,
      realign: gen ? {
        file: gen.depthPath.split("/").pop(), path: gen.depthPath,
        state: gen.meta?.realign ? F("AIIMG.DepthRun.RealignStateDone", { summary: gen.meta.align?.summary ?? "" })
          : gen.meta?.align ? F("AIIMG.DepthRun.RealignStateChecked", { summary: gen.meta.align.summary ?? "" }) : L("AIIMG.DepthRun.RealignStateNone"),
        message: this.realignMsg
      } : null,
      result: r ? {
        url: r.url, maskUrl: r.maskUrl, model: r.model, device: r.device, dtype: r.dtype, depthPath: r.depthPath, maskPath: r.maskPath, metaPath: r.metaPath, candidatePath: r.candidatePath ?? "", realignOf: r.realign?.of ?? "",
        size: `${r.w}×${r.h}`, bytes: fmtMB(Math.round(r.bytes / 1e4) / 100), cost: r.cost != null ? usd(r.cost) : "",
        maskLine: r.mask ? (r.mask.ok ? F("AIIMG.DepthRun.MaskOk", { model: r.mask.model, device: r.mask.device, dtype: r.mask.dtype }) : F("AIIMG.DepthRun.MaskFailed", { error: r.mask.error ?? "" })) : "",
        gpuLine: r.gpu?.ok ? F("AIIMG.DepthRun.GpuYes", { desc: [r.gpu.vendor, r.gpu.architecture, r.gpu.description].filter(Boolean).join(" ") || "?", f16: r.gpu.f16 ? "shader-f16" : "no shader-f16" }) : F("AIIMG.DepthRun.GpuNo", { reason: r.gpu?.reason ?? "" }),
        notes: [...(r.notes ?? []).map((n) => (r.align ? F(`AIIMG.DepthRun.Note.${n}`, r.align) : L(`AIIMG.DepthRun.Note.${n}`))), ...(r.fallbackErrors ?? []).map((e) => F("AIIMG.DepthRun.FallbackErr", { error: e }))]
      } : null,
      compare: this.view === "compare" && r && other ? { a: { url: this.results.browser.url, label: `${L("AIIMG.Depth.Engine.browser")} · ${this.results.browser.model}` }, b: { url: this.results[paidKey].url, label: `${L(`AIIMG.Depth.Engine.${paidKey}`)} · ${this.results[paidKey].model}` } } : null,
      views, view: this.view, timings,
      showBefore: this.view === "before", showAfter: this.view === "after", showMask: this.view === "mask"
    };
  }

  _onRender(context, options) {
    const el = this.element;
    // D238: kept paid pictures nothing can use any more are emptied in the background (once per page load, GM only)
    if (options?.isFirstRender) sweepDepthCandidatesOnce();
    // layout pass: as tall as the content (source preview, later the result and its facts), up to the screen
    fitHeight(this, { scrollers: [".window-content"], min: 300, growOnly: !options?.isFirstRender, force: !!options?.isFirstRender });
    // W6-R: no path / engine change while a run is busy (the controls are disabled too)
    el.querySelector("input[name=path]")?.addEventListener("change", (ev) => { if (this.busy) { ev.target.value = this.path; return; } const v = ev.target.value.trim(); if (v !== this.path) { this.#clear(); this.path = v; this.render(); } });
    el.querySelector("select[name=engine]")?.addEventListener("change", (ev) => { if (this.busy) { ev.target.value = this.engine; return; } this.engine = engineOf(ev.target.value); this.view = "after"; this.render(); });
    el.querySelector("input[name=doDepth]")?.addEventListener("change", (ev) => { this.passDepth = ev.target.checked; this.render(); });
    el.querySelector("input[name=doNormals]")?.addEventListener("change", (ev) => { this.passNormals = ev.target.checked; this.render(); });
    el.querySelector("input[name=align]")?.addEventListener("change", (ev) => { this.passAlign = ev.target.checked; });
  }

  #setStatus(text) {
    this.statusText = text;
    const s = this.element?.querySelector("[data-role=status]");
    if (s) s.textContent = text;
  }

  #progress(p) {
    const bar = this.element?.querySelector("[data-role=progress]");
    if (!bar || !p?.total) return;
    bar.hidden = false;
    bar.max = p.total; bar.value = p.loaded;
    this.#setStatus(F("AIIMG.DepthRun.Downloading", { file: String(p.file ?? "").split("/").pop(), done: fmtMB(Math.round(p.loaded / 1e4) / 100), total: fmtMB(Math.round(p.total / 1e4) / 100) }));
  }

  static #onPick() {
    if (this.busy) return;
    const fp = new (foundry.applications.apps.FilePicker.implementation)({
      type: "image", current: this.path,
      callback: (p) => { if (this.busy) return; this.#clear(); this.path = p; this.render(); }
    });
    return fp.browse();
  }

  static #onPassTab(ev, target) { this.passTab = target.dataset.pass; return this.render(); }

  static #onView(ev, target) { this.view = target.dataset.view; return this.render(); }

  /** W6-L: open the parallax window on the source with every saved result of this window (browser and/or generative). */
  static #onParallax() {
    const depths = ENGINES.map((k) => this.results[k]).filter((r) => r?.depthPath)
      .map((r) => ({ name: `${L(`AIIMG.Depth.Engine.${r.engine}`)} · ${r.model ?? ""}`.trim(), path: r.depthPath, format: r.format ?? null }));
    if (!this.path || !depths.length) return;
    const cur = this.results[this.engine];
    if (cur?.depthPath) depths.sort((a, b) => (a.path === cur.depthPath ? -1 : b.path === cur.depthPath ? 1 : 0));
    const p = this.depthOverride?.parallax ?? (this.typeKey ? this.settings().parallax : null);
    import("../parallax/entry.mjs").then((m) => m.openParallax({ image: this.path, depths, parallax: p }));
  }

  static async #onRun() { return this.#run(null); }

  /**
   * 2026-11-29: align the active generative map to the picture (free: kept paid picture or the saved map, no paid call,
   * no download). A warped result = new map version, applied, shown as the generative result; otherwise the active map
   * stays and the numbers are shown under the button.
   */
  static async #onRealign() {
    if (this.busy || !this.path) return;
    this.busy = true;
    this.error = "";
    this.realignMsg = "";
    await this.render();
    const key = this.key;
    try {
      const r = await realignDepth({
        path: this.path, depth: this.settings(),
        ui: { status: (code) => this.#setStatus(F(`AIIMG.DepthRun.S.${code}`, { model: "", device: "", dtype: "" })) }
      });
      import("../parallax/entry.mjs").then((m) => m.forgetDepthChecks()).catch(() => {});
      this.#genMap = null;
      this.#target = null;
      const text = (r.notes ?? []).map((n) => F(`AIIMG.DepthRun.Note.${n}`, { ...(r.align ?? {}) })).join(" ");
      if (key !== this.key) return;
      if (!r.realign?.saved) { this.realignMsg = text; return; }
      ui.notifications.info(F("AIIMG.DepthRun.RealignSaved", { path: esc(r.depthPath) }));
      r.url = await previewUrl(r.depth, r.w, r.h);
      this.#urls.push(r.url);
      if (r.maskA) { r.maskUrl = await previewUrl(r.maskA, r.w, r.h); this.#urls.push(r.maskUrl); }
      delete r.depth; delete r.maskA;
      const old = this.results.generative;
      if (old?.url) URL.revokeObjectURL(old.url);
      this.results.generative = r;
      this.engine = "generative";
      this.view = "after";
    } catch (e) {
      console.error(`${MODULE_ID} | depth realign failed`, e);
      this.error = depthErrorText(e, { has: (k) => game.i18n.has(k), localize: L });
    } finally {
      this.busy = false;
      this.statusText = "";
      rerender(this);
    }
  }

  /** W6-R: save the kept paid picture again (no new paid call). */
  static async #onRetrySave() { if (this.recover && this.recover.key === this.key) return this.#run(this.recover); }

  /** A normals-only run of this window (or of a kept paid normals picture: `recover`). */
  async #runNormals(settings, signal, recover) {
    const r = await runNormals({
      path: this.path, depth: normalsDepthOf(settings), typeKey: this.typeKey, signal, recover,
      ui: { status: (code) => this.#setStatus(F(`AIIMG.DepthRun.S.${code}`, { model: "", device: "", dtype: "" })), confirmPaid: (est) => confirmPaid(est) }
    });
    this.#target = null;
    this.normalsDone = r.normalsPath;
    ui.notifications.info(F("AIIMG.DepthRun.NormalsSaved", { path: esc(r.normalsPath) }));
  }

  async #run(recover) {
    if (this.busy || !this.path) return;
    this.busy = true;
    this.error = "";
    this.normalsDone = "";
    const ac = new AbortController();
    this.#abort = ac;
    await this.render();
    const engine = recover ? "generative" : this.engine;
    const key = this.key;
    this.#ranModels = true;
    try {
      // 2026-12-14: what was ticked: the depth, the normals, or both (in one run when the depth model draws them, else after it)
      const P = recover ? null : await this.#passes();
      const depth = { ...this.settings(), engine };
      if (P) depth.gen = { ...depth.gen, normals: P.plan.together };
      if (this.passAlign !== null) depth.gen = { ...depth.gen, align: this.passAlign };
      if (recover?.normalsOnly) { await this.#runNormals(depth, ac.signal, recover); this.recover = null; return; }
      if (P && !P.depthOn) { if (P.normalsOn) await this.#runNormals(P.depth, ac.signal, null); return; }
      const r = await runDepth({
        path: this.path, depth, typeKey: this.typeKey, signal: ac.signal, recover,
        // 2026-12-09: a token's picture (any actor's prototype token, a token of the scene) is a token run (run.mjs cut-out rule)
        ...(isTokenPicture(this.path) ? { subject: { target: "token" } } : {}),
        ui: {
          status: (code, d) => this.#setStatus(F(`AIIMG.DepthRun.S.${code}`, { model: d?.label ?? "", device: d?.device ?? "", dtype: d?.dtype ?? "" })),
          progress: (p) => this.#progress(p),
          confirmDownload: (items) => confirmDownload(items),
          confirmSwap: (swap, step) => confirmSwap(swap, step),
          confirmPaid: (est) => confirmPaid(est)
        }
      });
      import("../parallax/entry.mjs").then((m) => m.forgetDepthChecks()).catch(() => {});
      this.#genMap = null;
      this.#target = null;
      this.realignMsg = "";
      ui.notifications.info(F("AIIMG.DepthRun.Saved", { path: esc(r.depthPath) }));
      if (recover) this.recover = null;
      // normals the depth model draws no picture of: a run of their own, on the map just saved
      if (P?.normalsOn && !P.plan.together && !ac.signal.aborted && this.key === key) {
        try { await this.#runNormals(P.depth, ac.signal, null); }
        catch (e) {
          if (e?.recover) this.recover = { ...e.recover, key };
          if (!e?.cancelled) { console.error(`${MODULE_ID} | normals failed`, e); this.error = depthErrorText(e, { has: (k) => game.i18n.has(k), localize: L }); }
        }
      }
      // W6-R: shown only for the image and engine it was made for (closed window / other image: dropped, map is saved)
      if (ac.signal.aborted || !resultMatches(r, { key: this.key, engine })) return;
      r.url = await previewUrl(r.depth, r.w, r.h);
      this.#urls.push(r.url);
      if (r.maskA) { r.maskUrl = await previewUrl(r.maskA, r.w, r.h); this.#urls.push(r.maskUrl); }
      delete r.raw; delete r.depth; delete r.maskA;
      const old = this.results[engine];
      if (old?.url) URL.revokeObjectURL(old.url);
      this.results[engine] = r;
      r.format ??= depth.output.format === "png-rg16" ? "png-rg16" : "png16";
      this.engine = engine;
      this.view = "after";
    } catch (e) {
      // W6-R: a paid picture that did not become a map is kept for "Save again" (no new call)
      if (e?.recover) {
        this.recover = { ...e.recover, key };
        if (e.recover.candidatePath) ui.notifications.warn(F("AIIMG.DepthRun.Kept", { path: esc(e.recover.candidatePath) }));
      }
      if (!e?.cancelled) {
        console.error(`${MODULE_ID} | depth failed`, e);
        this.error = depthErrorText(e, { has: (k) => game.i18n.has(k), localize: L });
      }
    } finally {
      if (this.#abort === ac) this.#abort = null;
      // bugfix: closed during the first model load: _onClose's release found nothing yet, so free what the run loaded now
      if (ac.signal.aborted) import("./engine.mjs").then((E) => E.releaseIdle()).catch(() => {});
      this.busy = false;
      this.statusText = "";
      // bugfix: a window reopened during the run (old controller aborted) must still leave the busy state; D200: a closed
      // window stays closed (render without force), one rendering right now gets this render after its own
      rerender(this);
    }
  }
}

/** First download of model files: show what and how big, ask once per run. A fallback after a failed model
    (`swapFrom`) is asked here too, also when it is cached (never silent). */
async function confirmDownload(items) {
  const total = items.reduce((s, i) => s + (i.cached ? 0 : i.sizeMB ?? 0), 0);
  const rows = items.map((i) => `<li><strong>${esc(i.label)}</strong> <code>${esc(i.repo)}</code> · ${esc(i.dtype)} · ${esc(i.cached ? L("AIIMG.DepthRun.DlCached") : fmtMB(i.sizeMB))}</li>`).join("");
  const swap = items.find((i) => i.swapFrom);
  const head = swap ? `<p class="aiimg-warn">${esc(F("AIIMG.DepthRun.FallbackAsk", { from: swap.swapFrom, to: swap.label }))}</p>` : `<p>${esc(L("AIIMG.DepthRun.DlText"))}</p>`;
  return DialogV2.confirm({
    window: { title: L(swap ? "AIIMG.DepthRun.SwapTitle" : "AIIMG.DepthRun.DlTitle") },
    content: `${head}<ul>${rows}</ul>${total ? `<p>${esc(F("AIIMG.DepthRun.DlTotal", { total: fmtMB(Math.round(total * 10) / 10) }))}</p>` : ""}<p class="hint">${esc(L("AIIMG.DepthRun.DlLicence"))}</p>`,
    rejectClose: false, modal: true
  });
}

/** The chosen model cannot run in this browser: say so and why BEFORE any download; another model only on a yes. */
async function confirmSwap(swap, step) {
  return DialogV2.confirm({
    window: { title: L("AIIMG.DepthRun.SwapTitle") },
    content: `<p class="aiimg-warn">${esc(F("AIIMG.DepthRun.SwapText", { from: swap.from, reason: L(`AIIMG.DepthRun.SwapReason.${swap.reason}`) }))}</p>`
      + `<p>${esc(F("AIIMG.DepthRun.SwapAsk", { to: swap.to, device: step?.device ?? "", dtype: step?.dtype ?? "" }))}</p>`,
    rejectClose: false, modal: true
  });
}

/**
 * Paid generative call: always shown with the estimate, never automatic. Also the question of api.depth.run and the scene map's
 * depth (entry.mjs runDepthAsked) and of a scene map's depth batch (`est.mode` "batch"), so every paid depth map is asked alike.
 */
export async function confirmPaid(est) {
  // 2026-12-06: Runware's depth model (an estimator, not an image model drawing a map): model, size sent, documented price
  if (est.runware) {
    const rl = [
      F("AIIMG.DepthRun.PaidModel", { model: est.modelLabel, provider: est.providerLabel ?? est.provider, quality: "" }).replace(/,\s*$/, ""),
      F("AIIMG.DepthRun.PaidRunwareSize", { w: est.size.width, h: est.size.height }),
      F("AIIMG.DepthRun.PaidCost", { usd: usd(est.usd), source: L("AIIMG.DepthRun.SrcRunware") })
    ];
    return DialogV2.confirm({
      window: { title: L("AIIMG.DepthRun.PaidTitle") },
      content: `<p class="notes">${esc(L("AIIMG.DepthRun.PaidRunware"))}</p><ul>${rl.map((l) => `<li>${esc(l)}</li>`).join("")}</ul><p>${esc(L("AIIMG.DepthRun.PaidAsk"))}</p>`,
      rejectClose: false, modal: true
    });
  }
  // 2026-12-14: each call of a map that makes two, by name, with its own price
  const parts = est.normals && Array.isArray(est.parts) ? est.parts.filter((p) => p.usd != null).map((p) => F(`AIIMG.DepthRun.PaidPart.${p.kind}`, { usd: usd(p.usd) })) : [];
  const lines = [
    F("AIIMG.DepthRun.PaidModel", { model: est.modelLabel, provider: est.provider, quality: est.provider === "gemini" ? est.imageSize : est.quality }),
    F("AIIMG.DepthRun.PaidSize", { w: est.size.width, h: est.size.height, rw: est.ref.width, rh: est.ref.height }),
    // 2026-12-09 (Nano Banana 3): the size tier (picked from the picture's size, or the GM's) and the thinking level
    est.provider === "gemini" ? F("AIIMG.DepthRun.PaidTier", { tier: est.imageSize, how: L(est.autoSize ? "AIIMG.DepthRun.TierAuto" : "AIIMG.DepthRun.TierFixed"), thinking: est.thinkingLevel ? L(`AIIMG.Thinking.${est.thinkingLevel}`) : "-" }) : "",
    est.mode === "batch" ? L("AIIMG.DepthRun.PaidBatch") : "",
    // v7 (NB3 dense perception): the metric task and the second (normals) call, both in the price
    est.metric ? L("AIIMG.DepthRun.PaidMetric") : "",
    est.normals ? L("AIIMG.DepthRun.PaidNormals") : "",
    ...parts,
    est.normalsOnly ? L("AIIMG.DepthRun.PaidNormalsOnly") : "",
    est.styleRef ? F("AIIMG.DepthRun.PaidStyle", { w: est.styleRef.width, h: est.styleRef.height, file: String(est.stylePath ?? "").split("/").pop() }) : "",
    est.outTokens != null ? F("AIIMG.DepthRun.PaidTokens", { out: est.outTokens, ref: est.refTokens ?? "?", usd: usd(est.tokensUSD) }) : "",
    F("AIIMG.DepthRun.PaidCost", { usd: usd(est.usd), source: L(est.source === "learned" ? "AIIMG.DepthRun.SrcLearned" : "AIIMG.DepthRun.SrcTable") })
  ].filter(Boolean);
  return DialogV2.confirm({
    window: { title: L(est.normalsOnly ? "AIIMG.DepthRun.PaidTitleNormals" : "AIIMG.DepthRun.PaidTitle") },
    content: `${est.normalsOnly ? "" : `<p class="aiimg-warn">${esc(L("AIIMG.DepthRun.PaidExperimental"))}</p>`}<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join("")}</ul><p>${esc(L(est.normals ? "AIIMG.DepthRun.PaidAskTwo" : "AIIMG.DepthRun.PaidAsk"))}</p>`,
    rejectClose: false, modal: true
  });
}
