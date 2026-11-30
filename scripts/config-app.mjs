import { MODULE_ID } from "./constants.mjs";
import { MAX_EDGES, FORMATS, OPTIMIZER_ID, optimizeEnabled, optimizerApi, outputOptsFromConfig, fmtBytes } from "./optimize.mjs";
import { safeMessage } from "./redact.mjs";
import { detectImageTypes, virtualGroups } from "./image-types.mjs";
import { getConfig, setConfig, resetConfig, isConfigured, sizePresetsFor, fitConfig, clampCount, depthEnv } from "./config-store.mjs";
import {
  ENGINES, PRECISIONS, OUTPUT_FORMATS, MASK_MODELS, RANGES, modelByKey, maskByKey, modelsFor, defaultModelKey,
  depthFromForm, fmtMB, sizeLine, GEN_PROMPT_DEFAULT
} from "./depth-settings.mjs";
import * as providers from "./providers/index.mjs";
import { getUsage } from "./limits.mjs";
import { saveRefFile, saveTestExampleEx } from "./save-image.mjs";
import { getKey } from "./settings.mjs";
import { buildTestPrompt, fitTestConfig, estimateTest, estimateTestInfo, generateTest, estimateInfo } from "./generate-flow.mjs";
import { genDepthConfig, genEstimate, genModelsFor } from "./depth/generative.mjs";
import { sourceTag } from "./cost-learning.mjs";
import { TestDrawerApp } from "./test-drawer-app.mjs";
import { aspectInfo } from "./aspect.mjs";
import { createEnhanceStore, mountEnhance, resetEnhance, cancelEnhance } from "./enhance/ui.mjs";
import { generatedSize, outputPreview, edgeIsNoop } from "./output-preview.mjs";
import { refOptsFor, purposeOverride, measureRef, refLine, costBreakdown, estimateSettings, fmtUsd } from "./ref-convert.mjs";
import { PURPOSE_IDS, REF_PURPOSES, REF_TIERS, usd, outputFamily, outputTokens } from "./image-cost.mjs";
import {
  draftSignature, rebaseDraft, refSendEdge, diffSnippets, PART_IDS, DEFAULT_PARTS, applyParts, diffParts, siblingTypes, startersFor, applyStarter
} from "./config-ui-model.mjs";
import { pluralForm } from "./log-logic.mjs";
import { kindOfTypeKey } from "./tiers.mjs";
import { isTokenKey } from "./history-core.mjs";
import { openKeys } from "./keys-app.mjs";
import { fitHeight } from "./fit-window.mjs";
import { normalizePipelineSettings } from "./pipeline/pipeline-core.mjs";
import { GEN_BG, KEY_CHOICES } from "./keycut/keycut-core.mjs";
import { ensureBgPartial, editorContext as bgEditorContext, readEditor as readBgEditor, mountBgEditor } from "./background/background-editor.mjs";
import { normalizeCutoutSettings, transparentModels, DEFAULT_CUTOUT_PROMPT, TOONOUT_SIZE_MB, TOONOUT_DIR, TOONOUT_FILE, openaiSize } from "./cutout/cutout-core.mjs";
import { SCALES, OUT_EDGES, GEMINI_DEFAULT_SIZE, normalizeUpscaleSettings } from "./upscale/upscale-core.mjs";
import { requestConfig, perTileEstimate } from "./upscale/upscale-flow.mjs";
import { normalizeCharRefSettings, sheetSize, ASPECTS, DEFAULT_CHARREF_PROMPT, SEND_SIZES } from "./charref/charref-core.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const MAX_TEST_VERSIONS = 4;
const MAX_RUNS = 10;
const ALL_QUALITIES = ["low", "medium", "high", "xhigh", "max", "auto"];
const ALL_IMAGE_SIZES = ["0.5K", "1K", "2K", "4K"];
const ALL_THINKING = ["minimal", "medium", "high"];
const filePicker = () => foundry.applications.apps.FilePicker.implementation;
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));
/** W6-G: editor tabs (Obraz / Głębia), in tab order. */
const TABS = [
  { id: "image", icon: "fa-solid fa-image", label: "AIIMG.Tabs.Image" },
  { id: "depth", icon: "fa-solid fa-layer-group", label: "AIIMG.Tabs.Depth" },
  { id: "upscale", icon: "fa-solid fa-up-right-and-down-left-from-center", label: "AIIMG.Tabs.Upscale" },
  // character reference sheets (dev/charref-notes.md): only on actor portrait types
  { id: "charref", icon: "fa-solid fa-id-card", label: "AIIMG.Tabs.CharRef" },
  // background removal of portraits (scripts/cutout/): only on actor portrait types, like Karta postaci
  { id: "cutout", icon: "fa-solid fa-scissors", label: "AIIMG.Tabs.Cutout" },
  // 2026-11-30 phase 2: the background texture behind the cut-out figure (portrait + token; bust / edits get the figure)
  { id: "background", icon: "fa-solid fa-mountain-sun", label: "AIIMG.Tabs.Background" },
  // 2026-11-30 character pipeline: what runs after "Użyj tej" on a portrait (actor portrait types only)
  { id: "pipeline", icon: "fa-solid fa-diagram-next", label: "AIIMG.Tabs.Pipeline" }
];
const PORTRAIT_TABS = new Set(["charref", "cutout", "background", "pipeline"]);
/** Readout of a depth slider: px, percent of 0..1, or two decimals (gamma). */
const fmtSlider = (fmt, v) => {
  const n = Number(v);
  if (fmt === "px") return `${n} px`;
  if (fmt === "pct") return `${Math.round(n * 100)}%`;
  return n.toFixed(2);
};

export class ImageConfigApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-config`,
    classes: ["aiimg-config"],
    tag: "div",
    window: { title: "AIIMG.Config.Title", icon: "fa-solid fa-wand-magic-sparkles", resizable: true },
    position: { width: 980, height: 680 },
    actions: {
      selectType: ImageConfigApp.#onSelectType,
      filter: ImageConfigApp.#onFilter,
      addRef: ImageConfigApp.#onAddRef,
      uploadRefs: ImageConfigApp.#onUploadRefs,
      removeRef: ImageConfigApp.#onRemoveRef,
      save: ImageConfigApp.#onSave,
      reset: ImageConfigApp.#onReset,
      depthTry: ImageConfigApp.#onDepthTry,
      depthStyleRef: ImageConfigApp.#onDepthStyleRef,
      depthStyleClear: ImageConfigApp.#onDepthStyleClear,
      depthPromptDefault: ImageConfigApp.#onDepthPromptDefault,
      charRefTemplate: ImageConfigApp.#onCharRefTemplate,
      charRefTemplateClear: ImageConfigApp.#onCharRefTemplateClear,
      charRefPromptDefault: ImageConfigApp.#onCharRefPromptDefault,
      cutoutPromptDefault: ImageConfigApp.#onCutoutPromptDefault,
      pipeTab: ImageConfigApp.#onPipeTab,
      openKeys: ImageConfigApp.#onOpenKeys,
      copyFrom: ImageConfigApp.#onCopyFrom,
      applyGroup: ImageConfigApp.#onApplyGroup,
      starter: ImageConfigApp.#onStarter
    }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/config.hbs`, scrollable: [".aiimg-form", ".aiimg-types ul"] }
  };

  static #instance;

  /**
   * Open (or focus) the single config window. UX F13: `typeKey` opens it on that type (e.g. the Generate dialog's
   * document type). A window that is already open switches like a click on the type in the list (unsaved edits are
   * asked about first). A group filter that hides the type is cleared, so the list always shows the type being edited.
   */
  static open({ typeKey, tab } = {}) {
    this.#instance ??= new this();
    const app = this.#instance;
    if (tab && TABS.some((t) => t.id === tab)) app.activeTab = tab; // e.g. "charref" from the Karta postaci window
    const wasOpen = app.rendered;
    if (typeKey && !wasOpen) {
      if (typeKey !== app.selectedKey) { app.selectedKey = typeKey; app.draft = null; }
      app.#unfilterFor(typeKey);
    }
    const shown = app.render({ force: true });
    if (typeKey && wasOpen && typeKey !== app.selectedKey) Promise.resolve(shown).then(() => app.#showType(typeKey));
    return app;
  }

  /** The group filter hides this type: show all groups. */
  #unfilterFor(key) {
    const type = detectImageTypes().find((t) => t.key === key);
    if (type && this.groupFilter !== "all" && type.group !== this.groupFilter) this.groupFilter = "all";
    return type;
  }

  /** open({typeKey}) on an open window: the same as a click on the type (F7 question first), filter cleared if needed. */
  async #showType(key) {
    if (key === this.selectedKey || !detectImageTypes().some((t) => t.key === key)) return;
    this.#readForm();
    this.#readTest();
    if (!(await this.#confirmLeave())) return; // F7: unsaved edits: Zapisz / Odrzuć / Anuluj
    this.#unfilterFor(key);
    this.selectedKey = key;
    this.draft = null;
    this.render();
  }

  selectedKey = null;
  /** Name of the radio group to re-focus after the next render (keyboard users keep their place). */
  #focusAfterRender = null;
  /** {draft, text}: size adjusted by the last provider/model change (shown only while that draft is open). */
  sizeNote = null;
  /** {draft, text}: transparent background turned off by the last provider/model change (shown only while that draft is open). */
  transparentNote = null;
  groupFilter = "all";
  /** Unsaved edits for the selected type; discarded on type switch. */
  draft = null;
  /** W6-G: open editor tab; kept across type switches and while this page lives (the window is a singleton). */
  activeTab = "image";
  /** N6: the Depth tab's "advanced" section is open (kept across re-renders and type switches). */
  depthAdvanced = false;
  /** W6-G: a tab had keyboard focus before the re-render (its id), so focus returns to it afterwards. */
  #tabFocus = null;
  /** W6-G: name of a depth control to re-focus after a re-render (engine / model radio groups). */
  #focusDepth = null;
  /** phase 2: the live background editor of the tab "Tło" ({redraw, destroy}) */
  #bgEditor = null;

  /**
   * Test drawer state. Runs live in memory only (Blob + object URL), newest first, max MAX_RUNS; nothing
   * touches a document or the disk until the user saves an example.
   */
  test = { open: false, key: null, description: "", name: "", type: "", count: 1, running: false, confirming: false, runs: [], shown: null };
  /**
   * UX F23: paid test results per type key ({runs, shown}). They survive a type switch and closing the window (the
   * window is a singleton), so a result that arrives after the GM moved on is kept, not thrown away. Lost on reload only.
   */
  #testRuns = new Map();

  /** UX F7: signature of the draft as it was when opened (after the first form read), and which draft it belongs to. */
  #baseline = null;
  #baselineDraft = null;
  /** bughunt r4: copy of the draft as opened (same moment as #baseline), to rebase Save on the type stored now. */
  #origin = null;
  /** an unsaved-changes question is open (a second close / switch waits for it instead of stacking dialogs) */
  #asking = null;
  #dirtyFrame = 0;

  /** The side panel docked to this window (GM only). */
  #drawer = null;

  /** W6-D: tokeny referencji szkicu z ostatniego pomiaru (null = nieznane), do szacunku w karcie modelu bez re-renderu. */
  #refTokens = [];
  /** W6-D: indeks selecta przeznaczenia referencji do ponownego fokusu po re-renderze. */
  #focusRefSelect = null;

  /** Różdżka (Claude) przy przykładowym opisie w szufladzie testu; cofnięcie czyści się przy zmianie typu. */
  #enhanceTest = createEnhanceStore();

  /**
   * UX F7: closing with unsaved edits asks first (Zapisz / Odrzuć / Anuluj). `options.discard` skips the question
   * (the caller already decided). The draft is dropped after the window closes (_onClose).
   */
  async close(options = {}) {
    if (this.rendered && !options.discard && !(await this.#confirmLeave())) return this;
    return super.close(options);
  }

  /** Closing drops the draft (the window is a singleton and would otherwise keep it). Test results stay (F23). */
  _onClose(options) {
    this.draft = null;
    this.#baseline = this.#baselineDraft = null;
    resetEnhance(this.#enhanceTest);
    this.test.key = null; // an in-flight test keeps `running` until it settles, so a reopened window cannot start a second one
    this.#drawer?.close();
    this.#drawer = null;
    return super._onClose?.(options);
  }

  _onPosition(position) {
    super._onPosition?.(position);
    this.#drawer?.dock();
  }

  bringToFront() {
    super.bringToFront();
    this.#drawer?.dock();
  }

  /** F23: the remembered test results of one type ({runs, shown}), created on first use. */
  #runsOf(key) {
    let e = this.#testRuns.get(key);
    if (!e) this.#testRuns.set(key, (e = { runs: [], shown: null }));
    return e;
  }

  /** Show one run of the selected type in the drawer (and remember it for that type). */
  #showRun(id) {
    this.test.shown = id;
    this.#runsOf(this.selectedKey).shown = id;
  }

  #storeKey() {
    return `${MODULE_ID}.test.${this.selectedKey}`;
  }

  /** Switch the drawer to the selected type: restore the remembered inputs and that type's results (F23: kept). */
  #syncTestKey(selected) {
    if (this.test.key === this.selectedKey) return;
    const kept = this.#runsOf(this.selectedKey);
    this.test.runs = kept.runs;
    this.test.shown = kept.shown;
    let saved = {};
    try { saved = JSON.parse(localStorage.getItem(this.#storeKey()) ?? "{}") ?? {}; } catch { /* no storage */ }
    this.test.key = this.selectedKey;
    this.test.description = String(saved.description ?? "");
    this.test.name = String(saved.name ?? "");
    this.test.type = String(saved.type ?? selected?.label ?? "");
    this.test.count = Math.min(MAX_TEST_VERSIONS, Math.max(1, Number(saved.count) || 1));
  }

  #persistTest() {
    const { description, name, type, count } = this.test;
    try { localStorage.setItem(this.#storeKey(), JSON.stringify({ description, name, type, count })); } catch { /* no storage */ }
  }

  /** Copy the drawer inputs into the state (and storage). */
  #readTest() {
    const el = this.#drawer?.element;
    if (!el) return;
    const v = (n) => el.querySelector(`[name=${n}]`)?.value;
    const t = this.test;
    t.description = v("testDescription") ?? t.description;
    t.name = v("testName") ?? t.name;
    t.type = v("testType") ?? t.type;
    t.count = Math.min(MAX_TEST_VERSIONS, Math.max(1, Number(v("testCount")) || t.count));
    this.#persistTest();
  }

  /** The draft completed with model-fitted values, exactly as a run would use it. */
  #testConfig() {
    return fitTestConfig(this.draft ?? getConfig(this.selectedKey));
  }

  /** Refresh prompt / counters / estimate in place (no re-render, so focus and caret survive). */
  /** "Estimated cost: ~0.056 USD · from 4 runs" for the drawer (same estimator as the form). */
  #testEstimate(cfg) {
    const i = estimateTestInfo(cfg, this.test.count);
    return game.i18n.format("AIIMG.Test.Estimate", { cost: i.cost.toFixed(3), source: sourceTag(i.source, i.n) });
  }

  #updateTestPreview() {
    const el = this.#drawer?.element;
    if (!el || !this.draft) return;
    const cfg = this.#testConfig();
    const prompt = buildTestPrompt(cfg, this.test);
    const set = (role, text) => { const n = el.querySelector(`[data-role=${role}]`); if (n) n.textContent = text; };
    set("testPrompt", prompt);
    set("testChars", game.i18n.format("AIIMG.Test.Chars", { n: prompt.length }));
    set("testRefs", game.i18n.format("AIIMG.Test.Refs", { n: cfg.refs.length }));
    set("testEstimate", this.#testEstimate(cfg));
    el.querySelector("[data-role=testEmpty]")?.toggleAttribute("hidden", !!prompt.trim());
    // N10: the run button says why it cannot run (no key / empty prompt / busy), live while typing
    const why = this.#testBlocked(cfg, prompt);
    const btn = el.querySelector("button[data-action=runTest]");
    if (btn) {
      btn.disabled = !!why || this.test.confirming;
      if (why) btn.dataset.tooltipText = why; else delete btn.dataset.tooltipText;
    }
  }

  /** N10: why the test cannot run now ("" = it can): busy, no API key for the provider, or an empty prompt. */
  #testBlocked(cfg, prompt) {
    const L = (k, d) => (d ? game.i18n.format(k, d) : game.i18n.localize(k));
    if (this.test.running) return L("AIIMG.Test.Running");
    if (!getKey(cfg.provider)) return L("AIIMG.Test.WhyNoKey", { provider: providers.PROVIDERS[cfg.provider]?.label ?? cfg.provider });
    if (!String(prompt ?? "").trim()) return L("AIIMG.Test.Empty");
    return "";
  }

  #testContext(cfg, selected) {
    this.#syncTestKey(selected);
    const t = this.test;
    const fitted = fitTestConfig(cfg);
    const prompt = buildTestPrompt(fitted, t);
    const run = t.runs.find((r) => r.id === t.shown) ?? t.runs[0];
    const fmt = (n) => Number(n || 0).toFixed(3);
    return {
      open: t.open,
      description: t.description,
      name: t.name,
      type: t.type,
      counts: Array.from({ length: MAX_TEST_VERSIONS }, (_, i) => ({ value: i + 1, selected: i + 1 === t.count })),
      prompt,
      chars: game.i18n.format("AIIMG.Test.Chars", { n: prompt.length }),
      refs: game.i18n.format("AIIMG.Test.Refs", { n: fitted.refs.length }),
      empty: !prompt.trim(),
      estimate: this.#testEstimate(fitted),
      hasKey: !!getKey(fitted.provider),
      running: t.running,
      busy: t.running || t.confirming,
      why: this.#testBlocked(fitted, prompt),
      results: (run?.items ?? []).map((it, index) => ({ index, url: it.url, cost: game.i18n.format("AIIMG.Test.Cost", { cost: fmt(it.cost) }) })),
      history: t.runs.map((r) => ({
        id: r.id,
        thumb: r.items[0]?.url,
        text: r.description.length > 70 ? `${r.description.slice(0, 70)}…` : r.description || "—",
        cost: game.i18n.format("AIIMG.Test.Cost", { cost: fmt(r.cost) }),
        seconds: game.i18n.format("AIIMG.Test.Seconds", { s: (r.durationMs / 1000).toFixed(1) }),
        active: r.id === run?.id
      }))
    };
  }

  /** Context for the docked test drawer (rendered by TestDrawerApp). */
  drawerContext() {
    const selected = detectImageTypes().find((t) => t.key === this.selectedKey);
    const cfg = (this.draft ??= getConfig(this.selectedKey));
    return { open: this.test.open, test: this.#testContext(cfg, selected) };
  }

  /** One-line model description: its note plus the catalogue price (never invented; OpenRouter is a rough guess). */
  #modelInfo(cfg, caps) {
    const L = (k) => game.i18n.localize(k);
    const m = providers.listModels(cfg.provider).find((x) => x.id === cfg.model);
    const parts = [];
    if (m?.note) parts.push(L(`AIIMG.ModelNote.${m.note}`));
    // W6-F: a model without batch on a provider that has it (gpt-image-2.6) says so right under the model choice
    if (providers.noBatchReason(cfg.provider, cfg.model) === "model") parts.push(L("AIIMG.ModelNote.noBatch"));
    const price = caps?.price ? caps.price[cfg.imageSize] ?? Object.values(caps.price)[0] : null;
    if (price != null) parts.push(game.i18n.format("AIIMG.Config.ModelFrom", { cost: String(Number(price)) }));
    else if (cfg.provider === "openrouter") parts.push(L("AIIMG.Config.ModelPriceRough"));
    return parts.join(" · ");
  }

  /** "≈ $0.053 / image (estimate)" for the current draft, same estimator as the test drawer. */
  #estPer(cfg) {
    let cost = 0, tag = "";
    try {
      const i = estimateTestInfo(fitTestConfig(cfg), 1);
      cost = i.cost;
      tag = sourceTag(i.source, i.n);
    } catch { /* unknown model: no estimate */ }
    return game.i18n.format("AIIMG.Config.EstPerImage", { cost: Number(cost || 0).toFixed(3), source: tag });
  }

  /** W6-D: rows of the reference list with original → sent size, tokens and cost (estimates), plus the total. */
  async #refsContext(cfg) {
    const L = (k) => game.i18n.localize(k);
    const ro = refOptsFor(cfg);
    const { inPrice } = estimateSettings();
    // N7: chips and per-image options show the size really sent (purpose size, cut by the type's limit when lower)
    const purposeLabel = (id) => `${L(`AIIMG.RefPurpose.${id}`)} · ${refSendEdge(REF_PURPOSES[id], ro.maxEdge).px} px`;
    const capTip = (id) => (refSendEdge(REF_PURPOSES[id], ro.maxEdge).capped
      ? game.i18n.format("AIIMG.RefSize.CappedTip", { from: REF_PURPOSES[id], px: ro.maxEdge }) : "");
    const send = refSendEdge(REF_PURPOSES[ro.purpose], ro.maxEdge);
    const sendLine = send.capped
      ? game.i18n.format("AIIMG.RefSize.SendCapped", { px: send.px, purpose: L(`AIIMG.RefPurpose.${ro.purpose}`), from: REF_PURPOSES[ro.purpose] })
      : game.i18n.format("AIIMG.RefSize.SendLine", { px: send.px, purpose: L(`AIIMG.RefPurpose.${ro.purpose}`) });
    const rows = await Promise.all(cfg.refs.map(async (path, index) => {
      const override = purposeOverride(cfg, path);
      const m = await measureRef(path, { ...ro, purpose: override || ro.purpose });
      const line = refLine(m, inPrice);
      return {
        path, index, text: line.text, warn: line.warn, tokens: m?.error ? null : m?.tokens ?? null,
        options: [{ id: "", label: game.i18n.format("AIIMG.RefPurpose.TypeDefault", { p: L(`AIIMG.RefPurpose.${ro.purpose}`) }), selected: !override },
          ...PURPOSE_IDS.map((id) => ({ id, label: purposeLabel(id), selected: id === override }))]
      };
    }));
    const tiles = ro.rules === "openai";
    this.#refTokens = tiles ? rows.map((r) => r.tokens) : [];
    const known = rows.filter((r) => r.tokens != null);
    const sum = known.reduce((a, r) => a + r.tokens, 0);
    return {
      rows,
      tiles,
      purposes: PURPOSE_IDS.map((id) => ({
        id, label: purposeLabel(id), selected: id === ro.purpose, capped: !!capTip(id),
        hint: [L(`AIIMG.RefPurpose.${id}Hint`), capTip(id)].filter(Boolean).join(" ")
      })),
      purposeHint: L(`AIIMG.RefPurpose.${ro.purpose}Hint`),
      sendLine,
      sendCapped: send.capped,
      maxEdges: REF_TIERS.map((v) => ({ value: v, label: `${v} px`, selected: v === ro.maxEdge })),
      total: tiles && rows.length
        ? game.i18n.format("AIIMG.RefSize.Total", { n: rows.length, tok: sum, usd: fmtUsd(usd(sum, inPrice)) }) + (known.length < rows.length ? ` ${L("AIIMG.Est.RefsPartial")}` : "")
        : ""
    };
  }

  /** W6-D: output + references estimate lines for the model card (null = no token table for this model). */
  #breakdown(cfg) {
    // bugfix L-6: a token type keeps its square frame (no "3:2 would be cheaper" tip)
    try { return costBreakdown(fitTestConfig(cfg), { refTokens: this.#refTokens, keepAspect: isTokenKey(this.selectedKey) }); } catch { return null; }
  }

  /** W6-G: context of the "Głębia" tab. Every model shows download size, licence and a speed class marked as estimate. */
  #depthContext(cfg) {
    const L = (k) => game.i18n.localize(k);
    const F = (k, d) => game.i18n.format(k, d);
    const env = depthEnv();
    const dp = cfg.depth;
    const model = modelByKey(dp.model);
    const mask = maskByKey(dp.mask.model);
    const slider = (name, key, value, fmt, hint) => {
      const [min, max, step] = RANGES[name];
      const id = `aiimg-d-${name}`;
      return { id, name: key, label: L(`AIIMG.Depth.${hint?.label ?? name[0].toUpperCase() + name.slice(1)}`), value, min, max, step, fmt, text: fmtSlider(fmt, value), hint: hint?.text ? L(hint.text) : "" };
    };
    return {
      ...dp,
      ranges: RANGES,
      isBrowser: dp.engine === "browser",
      isComfy: dp.engine === "comfyui",
      isGenerative: dp.engine === "generative",
      gen: this.#genContext(dp),
      webgpu: env.webgpu,
      webgpuText: L(env.webgpu ? "AIIMG.Depth.WebGPUYes" : "AIIMG.Depth.WebGPUNo"),
      engines: ENGINES.map((id) => ({ id, label: L(`AIIMG.Depth.Engine.${id}`), selected: id === dp.engine, soon: id === "comfyui", experimental: id === "generative" })),
      models: modelsFor(dp.engine === "generative" ? "browser" : dp.engine).map((m) => ({
        key: m.key, id: m.id, file: m.file ?? "", label: m.label, selected: m.key === dp.model,
        isDefault: m.key === defaultModelKey(dp.engine === "generative" ? "browser" : dp.engine, env), experimental: !!m.experimental,
        download: F("AIIMG.Depth.Download", { sizes: sizeLine(m) }),
        licence: F("AIIMG.Depth.Licence", { lic: m.licence }),
        speed: F("AIIMG.Depth.SpeedLine", { speed: L(`AIIMG.Depth.Speed.${m.speed}`) }),
        note: L(`AIIMG.Depth.ModelNote.${m.note}`)
      })),
      source: model?.source ?? "",
      sourceLabel: model?.id ?? "",
      precisions: PRECISIONS.map((p) => {
        const mb = model?.sizes?.[p];
        return { id: p, selected: p === dp.precision, disabled: mb == null, label: mb == null ? p : `${p} · ${model.sizesEstimated ? "~" : ""}${fmtMB(mb)}` };
      }),
      resolutions: (model?.resolutions ?? []).map((r) => ({
        px: r.px, selected: r.px === dp.resolution, experimental: !!r.experimental, label: `${r.px} px · ${L(`AIIMG.Depth.Tier.${r.tier}`)}`
      })),
      masks: MASK_MODELS.map((m) => ({
        key: m.key, selected: m.key === dp.mask.model,
        label: [m.label, sizeLine(m) || L("AIIMG.Depth.SizeUnknown"), m.licence, m.experimental ? L("AIIMG.Depth.Experimental") : ""].filter(Boolean).join(" · ")
      })),
      maskNote: mask ? L(`AIIMG.Depth.MaskNote.${mask.note}`) : "",
      outputs: OUTPUT_FORMATS.map((id) => ({ id, selected: id === dp.output.format, label: L(`AIIMG.Depth.Format.${id}`) })),
      postToggles: [
        { name: "depth.post.flyingPixels", label: L("AIIMG.Depth.FlyingPixels"), checked: dp.post.flyingPixels },
        { name: "depth.post.guided", label: L("AIIMG.Depth.Guided"), checked: dp.post.guided }
      ],
      postSliders: [
        slider("edgeSnap", "depth.post.edgeSnap", dp.post.edgeSnap, "pct"),
        slider("dilatePx", "depth.post.dilatePx", dp.post.dilatePx, "px", { label: "Dilate", text: "AIIMG.Depth.DilateHint" }),
        slider("smoothPx", "depth.post.smoothPx", dp.post.smoothPx, "px", { label: "Smooth" }),
        slider("gamma", "depth.post.gamma", dp.post.gamma, "dec", { label: "Gamma", text: "AIIMG.Depth.GammaHint" })
      ],
      parallaxSliders: [
        slider("strength", "depth.parallax.strength", dp.parallax.strength, "pct"),
        slider("sway", "depth.parallax.sway", dp.parallax.sway, "pct")
      ],
      parallaxToggles: ["light", "rim", "dust"].map((k) => ({ name: `depth.parallax.${k}`, label: L(`AIIMG.Depth.${k[0].toUpperCase()}${k.slice(1)}`), checked: dp.parallax[k] }))
    };
  }

  /**
   * Upscale tab: provider / model / quality / size ("" = like the Image tab), scale, size limit, seam options, hint and
   * prompt, plus the price of one tile for the effective choice (the same estimate the Upscale window multiplies).
   */
  #upscaleContext(cfg) {
    const L = (k) => game.i18n.localize(k);
    const F = (k, d) => game.i18n.format(k, d);
    const up = normalizeUpscaleSettings(cfg.upscale);
    let eff = null, R = 0, perTile = 0, perBatch = 0;
    try {
      ({ cfg: eff, R } = requestConfig(this.selectedKey, up, {}, cfg));
      perTile = perTileEstimate(eff, up, "fast");
      perBatch = providers.supportsBatchFor(eff.provider, eff.model) ? perTileEstimate(eff, up, "batch") : 0;
    } catch { /* unknown model: no estimate */ }
    const prov = up.provider || cfg.provider;
    const caps = eff ? providers.modelCaps(eff.provider, eff.model) : null;
    const same = (lbl) => F("AIIMG.Upscale.Cfg.Same", { v: lbl });
    const provLabel = (id) => providers.PROVIDERS[id]?.label ?? id;
    const modelLabel = (p, id) => providers.listModels(p).find((m) => m.id === id)?.label ?? id;
    const sameModel = prov === cfg.provider ? modelLabel(prov, cfg.model) : modelLabel(prov, providers.defaultModelId(prov));
    return {
      ...up,
      providers: [{ id: "", label: same(provLabel(cfg.provider)), selected: !up.provider },
        ...Object.keys(providers.PROVIDERS).map((id) => ({ id, label: provLabel(id), selected: id === up.provider }))],
      models: [{ id: "", label: same(sameModel), selected: !up.model },
        ...providers.listModels(prov).map((m) => ({ id: m.id, label: m.label ?? m.id, selected: m.id === up.model }))],
      qualities: eff?.provider === "openai" ? [{ id: "", label: same(L(`AIIMG.Quality.${cfg.quality}`)), selected: !up.quality },
        ...(caps?.qualities ?? providers.OPENAI_QUALITIES_25).map((q) => ({ id: q, label: L(`AIIMG.Quality.${q}`), selected: q === up.quality }))] : null,
      sizes: eff?.provider === "gemini" ? [{ id: "", label: same(GEMINI_DEFAULT_SIZE), selected: !up.imageSize },
        ...(caps?.sizes ?? ALL_IMAGE_SIZES).filter((v) => v !== "0.5K").map((v) => ({ id: v, label: v, selected: v === up.imageSize }))] : null,
      scales: SCALES.map((v) => ({ id: v, label: `×${v}`, selected: v === up.scale })),
      edges: OUT_EDGES.map((v) => ({ id: v, label: `${v} px`, selected: v === up.maxEdge })),
      toggles: ["lock", "align", "context"].map((k) => ({
        name: `upscale.${k}`, checked: !!up[k], label: L(`AIIMG.Upscale.${k[0].toUpperCase()}${k.slice(1)}`), hint: L(`AIIMG.Upscale.${k[0].toUpperCase()}${k.slice(1)}Hint`)
      })),
      estimate: eff ? F("AIIMG.Upscale.Cfg.Estimate", {
        R, provider: provLabel(eff.provider), model: modelLabel(eff.provider, eff.model), cost: perTile.toFixed(3),
        batch: perBatch ? F("AIIMG.Upscale.Cfg.EstimateBatch", { cost: perBatch.toFixed(3) }) : ""
      }) : "",
      hasKey: !!getKey(eff?.provider ?? prov)
    };
  }

  /**
   * Karta postaci tab: main prompt, template sheet, aspect, the type's style references on/off, and the price of one
   * sheet with one character image (+ template + style references), the same estimate the Karta postaci window shows.
   */
  #charRefContext(cfg) {
    const L = (k) => game.i18n.localize(k);
    const cr = normalizeCharRefSettings(cfg.charRef);
    const sheet = fitConfig({ ...cfg, ...sheetSize(cr.aspect), transparent: false });
    const n = 1 + (cr.template ? 1 : 0) + (cr.styleRefs ? cfg.refs?.length ?? 0 : 0);
    let est = 0;
    try { est = estimateInfo(sheet, n, "sync").limit; } catch { /* unknown model */ }
    return {
      ...cr,
      templateSrc: cr.template ? foundry.utils.getRoute?.(cr.template) ?? cr.template : "",
      aspects: Object.keys(ASPECTS).map((id) => ({ id, label: `${L(`AIIMG.CharRef.Aspect.${id}`)} · ${ASPECTS[id].width}×${ASPECTS[id].height}`, selected: id === cr.aspect })),
      sendSizes: Object.keys(SEND_SIZES).map((id) => ({ id, label: game.i18n.format(`AIIMG.CharRef.Send.${id}`, { px: SEND_SIZES[id] }), selected: id === cr.sendSize })),
      styleCount: cfg.refs?.length ?? 0,
      isDefaultPrompt: cr.prompt === DEFAULT_CHARREF_PROMPT,
      estimate: est > 0 ? game.i18n.format("AIIMG.CharRef.Cfg.Estimate", { usd: est.toFixed(3), n, w: sheet.width, h: sheet.height }) : ""
    };
  }

  /**
   * Wycinanie tab: the portrait-menu switch, the method (ToonOut in the browser, free / an OpenAI model with a transparent
   * background, paid), the OpenAI model, quality, "keep the portrait's pixels", the prompt, the Talking Heads switch, and
   * the price of one OpenAI cutout of a 2:3 portrait (the same estimate the cutout window shows).
   */
  #cutoutContext(cfg) {
    const L = (k) => game.i18n.localize(k);
    const ids = transparentModels(providers.listModels("openai"));
    const c = normalizeCutoutSettings(cfg.cutout, ids);
    let est = null;
    try {
      est = estimateInfo(fitConfig({ provider: "openai", model: c.model, quality: c.quality, ...openaiSize(1024, 1536), custom: false, refs: [], transparent: true }), 1, "sync").limit;
    } catch { est = null; }
    return {
      ...c,
      isOpenai: c.method === "openai",
      methods: ["toonout", "openai"].map((id) => ({ id, label: L(`AIIMG.Cutout.Method.${id}`), checked: id === c.method,
        hint: game.i18n.format(`AIIMG.Cutout.Method.${id}Hint`, { mb: TOONOUT_SIZE_MB }) })),
      models: ids.map((id) => ({ id, label: providers.getModel("openai", id)?.label ?? id, selected: id === c.model })),
      qualities: ["low", "medium", "high"].map((q) => ({ id: q, label: L(`AIIMG.Quality.${q}`), selected: q === c.quality })),
      isDefaultPrompt: c.prompt === DEFAULT_CUTOUT_PROMPT,
      modelPath: `Data/${TOONOUT_DIR}/${TOONOUT_FILE}`,
      thActive: !!game.modules.get("moinens-talking-heads")?.active,
      hasKey: !!getKey("openai"),
      estimate: est != null ? game.i18n.format("AIIMG.Cutout.Cfg.Estimate", { usd: est.toFixed(3) }) : ""
    };
  }

  /**
   * Potok tab (2026-11-30): the steps in run order with their switch, the method each uses (from the Wycinanie / Głębia
   * tabs, read here) and why a step cannot run now (a model not downloaded yet, Talking Heads off).
   */
  async #pipelineContext(cfg) {
    const L = (k) => game.i18n.localize(k);
    const F = (k, d) => game.i18n.format(k, d ?? {});
    const p = normalizePipelineSettings(cfg.pipeline);
    let plan = [];
    try {
      const { planFor } = await import("./pipeline/pipeline-run.mjs");
      plan = await planFor(this.selectedKey, { cutout: true, depth: true, background: true, token: true, bust: true }, { onChange: () => { if (this.rendered) this.render(); } });
    } catch (e) { console.warn(`${MODULE_ID} | pipeline plan`, e); }
    const why = (id) => { const s = plan.find((x) => x.id === id); return s?.reason && s.reason !== "off" ? L(`AIIMG.Pipe.Why.${s.reason}`) : ""; };
    const price = (id) => { const s = plan.find((x) => x.id === id); return s?.paid ? F("AIIMG.Pipe.PaidTip", { price: `$${s.price.toFixed(3)}` }) : L("AIIMG.Pipe.Free"); };
    const cut = normalizeCutoutSettings(cfg.cutout, transparentModels(providers.listModels("openai")));
    const eng = cfg.depth?.engine ?? "browser";
    // phase 3: what the generation paints behind the figure; "transparent" only for a model that takes it (else the
    // run falls back to the key colour, said here)
    const canT = providers.supportsTransparent(cfg.provider, cfg.model);
    const modelLabel = providers.getModel(cfg.provider, cfg.model)?.label ?? cfg.model;
    const gen = {
      modes: GEN_BG.map((id) => ({ id, label: L(`AIIMG.Pipe.Gen.${id}`), hint: L(`AIIMG.Pipe.Gen.Hint.${id}`), checked: p.genBg === id, disabled: id === "transparent" && !canT && p.genBg !== "transparent" })),
      warn: p.genBg === "transparent" && !canT ? F("AIIMG.Pipe.Gen.NoTransparent", { model: modelLabel }) : "",
      keys: KEY_CHOICES.map((id) => ({ id, label: L(`AIIMG.Key.${id}`), selected: p.keyColour === id })),
      showKeys: p.genBg !== "none"
    };
    const cutMethod = p.genBg === "none" ? `${L(`AIIMG.Cutout.Method.${cut.method}`)} · ${price("cutout")}`
      : `${L(p.genBg === "transparent" && canT ? "AIIMG.Pipe.Cfg.CutAlpha" : "AIIMG.Pipe.Cfg.CutKey")} · ${L("AIIMG.Pipe.Free")}`;
    return {
      auto: p.auto,
      gen,
      rows: [
        { id: "cutout", label: L("AIIMG.Pipe.Step.cutout"), checked: p.cutout, method: cutMethod, why: p.genBg === "none" ? why("cutout") : "", tab: "cutout", tabLabel: L("AIIMG.Pipe.Cfg.Change") },
        { id: "depth", label: L("AIIMG.Pipe.Step.depth"), checked: p.depth, method: `${L(`AIIMG.Pipe.Engine.${eng}`)} · ${price("depth")}`, why: why("depth"), tab: "depth", tabLabel: L("AIIMG.Pipe.Cfg.Change") },
        { id: "background", label: L("AIIMG.Pipe.Step.background"), checked: p.background, method: `${L("AIIMG.Pipe.Cfg.BgHint")} · ${price("background")}`, why: why("background"), tab: "background", tabLabel: L("AIIMG.Pipe.Cfg.Change") },
        { id: "token", label: L("AIIMG.Pipe.Step.token"), radio: true, method: L("AIIMG.Pipe.Cfg.TokenHint"),
          options: ["crop", "keep"].map((id) => ({ id, label: L(`AIIMG.Pipe.Token.${id}`), checked: p.token === id })) },
        { id: "bust", label: L("AIIMG.Pipe.Step.bust"), checked: p.bust, method: L("AIIMG.Pipe.Cfg.BustHint"), why: why("bust") }
      ]
    };
  }

  /** W6-I: generative depth engine (experimental): provider, model, quality / size, prompt and a cost estimate for a 2:3 portrait. */
  #genContext(dp) {
    const L = (k) => game.i18n.localize(k);
    const F = (k, d) => game.i18n.format(k, d);
    const g = dp.gen;
    let cfg = null, est = null;
    try {
      cfg = genDepthConfig(dp, { width: 1024, height: 1536 });
      // W6-M: a style example is a second input image (its real size is only known at run time: costed like a square 1024)
      const style = g.styleRef ? { width: 1024, height: 1024 } : null;
      const info = estimateInfo(cfg, style ? 2 : 1, "sync");
      est = genEstimate(cfg, { width: 1024, height: 1536 }, info.display, estimateSettings(), style);
    } catch (e) { console.warn(`${MODULE_ID} | depth estimate`, e); }
    const provider = cfg?.provider ?? g.provider;
    const model = providers.getModel(provider, cfg?.model ?? g.model);
    return {
      providers: Object.entries(providers.PROVIDERS).map(([id, p]) => ({ id, label: p.label ?? id, selected: id === provider })),
      models: genModelsFor(provider).map((m) => ({ id: m.id, label: m.label ?? m.id, selected: m.id === cfg?.model })),
      qualities: provider === "openai" ? (model?.qualities ?? ALL_QUALITIES).map((q) => ({ id: q, selected: q === cfg?.quality, label: game.i18n.has(`AIIMG.Quality.${q}`) ? L(`AIIMG.Quality.${q}`) : q })) : null,
      sizes: provider === "gemini" ? (model?.sizes ?? ALL_IMAGE_SIZES).map((s) => ({ id: s, selected: s === cfg?.imageSize, label: s })) : null,
      prompt: g.prompt,
      isDefaultPrompt: g.prompt === GEN_PROMPT_DEFAULT,
      maxLong: g.maxLong, maxLongRange: RANGES.genMaxLong,
      styleRef: g.styleRef,
      hasKey: !!getKey(provider),
      estimate: est ? F("AIIMG.Depth.GenEstimate", { usd: fmtUsd(est.usd), w: est.size.width, h: est.size.height, rw: est.ref.width, rh: est.ref.height }) : ""
    };
  }

  async _prepareContext() {
    const types = detectImageTypes();
    if (!this.selectedKey || !types.some((t) => t.key === this.selectedKey)) {
      this.selectedKey = types[0]?.key ?? null;
      this.draft = null;
    }
    const visible = types.filter((t) => this.groupFilter === "all" || t.group === this.groupFilter);
    const selected = types.find((t) => t.key === this.selectedKey);
    const cfg = (this.draft ??= getConfig(this.selectedKey));

    const providerList = Object.entries(providers.PROVIDERS).map(([id, p]) => ({
      id, label: p.label, selected: id === cfg.provider, noBatch: !p.supportsBatch && id !== cfg.provider
    }));
    const L = (k) => game.i18n.localize(k);
    const models = providers.listModels(cfg.provider).map((m) => ({
      id: m.id,
      label: m.label,
      selected: m.id === cfg.model
    }));
    const caps = providers.modelCaps(cfg.provider, cfg.model);
    const presets = sizePresetsFor(cfg.provider, cfg.model);
    const sizeId = `${cfg.width}x${cfg.height}`;
    const customSize = !!cfg.custom || !presets.some((s) => s.id === sizeId);
    const exactSize = cfg.provider === "openai"; // gpt-image-2.5: any WxH (x16)
    // W6-D: per-preset output estimate in the chip tooltip (same quality), so the cheaper frame is visible before choosing.
    const fam = outputFamily(cfg.provider, cfg.model);
    const est = estimateSettings();
    const sizeTip = (w, h) => {
      const tok = fam ? outputTokens(fam, cfg.quality, w, h, { tables: est.tables }) : null;
      return tok == null ? "" : game.i18n.format("AIIMG.Est.SizeTip", { tok, usd: fmtUsd(usd(tok, est.outPrice)) });
    };
    const sizes = presets.map((s) => ({
      ...s, label: `${s.width}×${s.height}`, selected: !customSize && s.id === sizeId, tip: sizeTip(s.width, s.height)
    }));
    const supportsBatch = providers.supportsBatchFor(cfg.provider, cfg.model);
    const noBatchWhy = providers.noBatchReason(cfg.provider, cfg.model);
    const usage = getUsage();
    const refInfo = this.selectedKey ? await this.#refsContext(cfg) : null;
    const crOn = kindOfTypeKey(this.selectedKey) === "portrait";
    if (PORTRAIT_TABS.has(this.activeTab) && !crOn) this.activeTab = "image";

    return {
      filters: [...new Set(["all", "Actor", "Item", "Macro", ...virtualGroups()])].map((g) => ({
        id: g,
        active: this.groupFilter === g,
        // document groups are localized; groups added by other modules are already display names
        label: g === "all" ? game.i18n.localize("AIIMG.Config.All") : game.i18n.has(`DOCUMENT.${g}`) ? game.i18n.localize(`DOCUMENT.${g}`) : g
      })),
      types: visible.map((t) => ({ ...t, active: t.key === this.selectedKey, configured: isConfigured(t.key) })),
      selected,
      showGroup: this.groupFilter === "all",
      cfg,
      providerList,
      models,
      sizes,
      customSize,
      aspect: this.#aspectContext(cfg.width, cfg.height),
      sizeNote: this.sizeNote?.draft === this.draft ? this.sizeNote.text : "",
      canTransparent: providers.supportsTransparent(cfg.provider, cfg.model),
      transparent: !!cfg.transparent,
      transparentNote: this.transparentNote?.draft === this.draft ? this.transparentNote.text : "",
      defaultCount: cfg.defaultCount,
      isFast: cfg.defaultMode === "fast",
      isBatch: cfg.defaultMode === "batch",
      supportsBatch,
      noBatchKey: noBatchWhy === "model" ? "AIIMG.Config.NoBatchModel" : "AIIMG.Config.NoBatch",
      batchFallbackKey: noBatchWhy === "model" ? "AIIMG.Config.BatchFallbackModel" : "AIIMG.Config.BatchFallback",
      isOpenAI: cfg.provider === "openai",
      isGemini: cfg.provider === "gemini",
      allowCustomSize: cfg.provider !== "openai" || exactSize,
      sizeStep: exactSize ? 16 : 64,
      sizeMax: exactSize ? 3840 : 4096,
      exactSize,
      qualities: ALL_QUALITIES.map((q) => {
        const ok = (caps?.qualities ?? providers.OPENAI_QUALITIES_25).includes(q);
        return { id: q, selected: q === cfg.quality, label: L(`AIIMG.Quality.${q}`), disabled: !ok };
      }),
      imageSizes: ALL_IMAGE_SIZES.filter((v) => (caps?.sizes ?? []).includes(v) || v !== "0.5K").map((v) => ({
        id: v, label: v, selected: v === cfg.imageSize, disabled: !(caps?.sizes ?? []).includes(v)
      })),
      hasThinking: !!caps?.thinking?.length,
      thinkingLevels: ALL_THINKING.map((v) => ({
        id: v, selected: v === (cfg.thinkingLevel || caps?.defaultThinking),
        label: L(`AIIMG.Thinking.${v}`) + (v === caps?.defaultThinking ? ` (${L("AIIMG.Thinking.default")})` : ""),
        disabled: !(caps?.thinking ?? []).includes(v)
      })),
      modelInfo: this.#modelInfo(cfg, caps),
      retiredNote: cfg.retiredModel ? game.i18n.format("AIIMG.Config.ModelRetired", { old: cfg.retiredModel, new: models.find((m) => m.selected)?.label ?? cfg.model }) : "",
      estPer: this.#estPer(cfg),
      outLossless: cfg.outFormat === "png",
      batchWarn: cfg.defaultMode === "batch" && !supportsBatch,
      outEdges: MAX_EDGES.map((v) => ({
        value: v, selected: v === cfg.outMaxEdge, label: v ? `${v} px` : game.i18n.localize("AIIMG.Config.OutNoResize"),
        noop: edgeIsNoop(generatedSize(cfg), v)
      })),
      outPrev: this.#outPreview(cfg),
      // JPEG has no alpha: unavailable while the transparent background is on
      outFormats: FORMATS.map((v) => ({ id: v, selected: v === cfg.outFormat, label: v.toUpperCase(), disabled: v === "jpeg" && !!cfg.transparent })),
      outQualityPct: Math.round((cfg.outQuality ?? 0.85) * 100),
      outOn: optimizeEnabled(),
      outVia: optimizerApi() ? game.i18n.format("AIIMG.Config.OutViaLmo", { v: game.modules.get(OPTIMIZER_ID)?.version ?? "" }) : game.i18n.localize("AIIMG.Config.OutViaBuiltin"),
      refs: refInfo?.rows ?? [],
      refInfo,
      breakdown: this.#breakdown(cfg),
      usage: { day: usage.day.toFixed(2), month: usage.month.toFixed(2) },
      isGM: game.user.isGM,
      // F5: keys reachable from this window; the selected provider without a key is named next to the button
      keyMissing: game.user.isGM && !getKey(cfg.provider)
        ? game.i18n.format("AIIMG.Config.KeyMissing", { provider: providers.PROVIDERS[cfg.provider]?.label ?? cfg.provider }) : "",
      depthAdvanced: this.depthAdvanced,
      // F26: copy / apply to the group / starter templates (a fresh type = nothing saved and nothing edited yet)
      hasSiblings: !!this.selectedKey && siblingTypes(types, this.selectedKey).length > 0,
      starters: this.selectedKey && !isConfigured(this.selectedKey) && !selected?.virtual && kindOfTypeKey(this.selectedKey) !== "tile"
        ? startersFor(kindOfTypeKey(this.selectedKey)).map((s) => ({ id: s.id, recommended: s.recommended, label: L(`AIIMG.Starter.${s.id}`), hint: L(`AIIMG.Starter.${s.id}Hint`) }))
        : null,
      // W6-G: tabs + depth settings (Karta postaci only on actor portrait types)
      tabs: TABS.filter((t) => !PORTRAIT_TABS.has(t.id) || crOn).map((t) => ({
        id: t.id, icon: t.icon, label: L(t.label), active: t.id === this.activeTab,
        badge: (t.id === "depth" && cfg.depth?.enabled) || (t.id === "background" && cfg.background?.src) ? L("AIIMG.Tabs.DepthOn") : ""
      })),
      tabImage: this.activeTab === "image",
      tabDepth: this.activeTab === "depth",
      depth: this.#depthContext(cfg),
      tabUpscale: this.activeTab === "upscale",
      upscale: this.#upscaleContext(cfg),
      tabCharRef: this.activeTab === "charref",
      charRef: crOn ? this.#charRefContext(cfg) : null,
      tabCutout: this.activeTab === "cutout",
      cutout: crOn ? this.#cutoutContext(cfg) : null,
      tabBackground: this.activeTab === "background",
      background: crOn ? (await ensureBgPartial(), bgEditorContext(cfg.background, { prefix: "background", idp: "aiimg-bg", w: cfg.width, h: cfg.height, canEdit: game.user.isGM })) : null,
      backgroundLight: cfg.background?.light ?? "",
      tabPipeline: this.activeTab === "pipeline",
      pipeline: crOn ? await this.#pipelineContext(cfg) : null
    };
  }

  /** Copy the form fields into the draft so re-renders keep unsaved edits. */
  #readForm() {
    const form = this.element?.querySelector("form.aiimg-form");
    if (!form || !this.draft) return;
    const fd = new foundry.applications.ux.FormDataExtended(form).object;
    const d = this.draft;
    d.provider = fd.provider ?? d.provider;
    d.model = fd.model ?? d.model;
    d.promptTemplate = fd.promptTemplate ?? d.promptTemplate;
    d.defaultMode = fd.defaultMode ?? d.defaultMode;
    if (fd.defaultCount !== undefined) d.defaultCount = clampCount(fd.defaultCount);
    d.quality = fd.quality ?? d.quality;
    const tEl = form.querySelector("input[name=transparent]");
    if (tEl) d.transparent = tEl.checked;
    d.imageSize = fd.imageSize ?? d.imageSize;
    d.thinkingLevel = fd.thinkingLevel ?? d.thinkingLevel;
    if (fd.outMaxEdge !== undefined) d.outMaxEdge = Number(fd.outMaxEdge);
    d.outFormat = fd.outFormat ?? d.outFormat;
    d.refPurpose = fd.refPurpose ?? d.refPurpose;
    if (fd.refMaxEdge !== undefined && fd.refMaxEdge !== "") d.refMaxEdge = Number(fd.refMaxEdge);
    if (fd.outQualityPct !== undefined && fd.outQualityPct !== "") d.outQuality = Number(fd.outQualityPct) / 100;
    // W6-G: the depth tab's fields are named depth.<path>; a field not in the form keeps the draft's value
    d.depth = depthFromForm(fd, d.depth, depthEnv());
    // Upscale tab: fields named upscale.<key>; checkboxes are read from the form (unchecked = absent in the data)
    if (form.querySelector("[name='upscale.provider']")) {
      const u = { ...(d.upscale ?? {}) };
      for (const k of ["provider", "model", "quality", "imageSize", "scale", "maxEdge", "hint", "prompt"]) if (fd[`upscale.${k}`] !== undefined) u[k] = fd[`upscale.${k}`];
      for (const k of ["enabled", "lock", "align", "context"]) {
        const c = form.querySelector(`input[name='upscale.${k}']`);
        if (c) u[k] = c.checked;
      }
      d.upscale = normalizeUpscaleSettings(u, normalizeUpscaleSettings(d.upscale));
    }
    // Karta postaci tab: fields named charRef.<key> (the checkbox read from the form)
    if (form.querySelector("[name='charRef.prompt']")) {
      const c = { ...(d.charRef ?? {}) };
      for (const k of ["prompt", "template", "aspect", "sendSize"]) if (fd[`charRef.${k}`] !== undefined) c[k] = fd[`charRef.${k}`];
      const st = form.querySelector("input[name='charRef.styleRefs']");
      if (st) c.styleRefs = st.checked;
      d.charRef = normalizeCharRefSettings(c, normalizeCharRefSettings(d.charRef));
    }
    // Wycinanie tab: fields named cutout.<key> (checkboxes read from the form)
    if (form.querySelector("[name='cutout.method']")) {
      const c = { ...(d.cutout ?? {}) };
      const m = form.querySelector("input[name='cutout.method']:checked");
      if (m) c.method = m.value;
      for (const k of ["model", "quality", "prompt"]) if (fd[`cutout.${k}`] !== undefined) c[k] = fd[`cutout.${k}`];
      for (const k of ["enabled", "keepPixels", "talkingHeads"]) {
        const el = form.querySelector(`input[name='cutout.${k}']`);
        if (el) c[k] = el.checked;
      }
      d.cutout = normalizeCutoutSettings(c, transparentModels(providers.listModels("openai")), normalizeCutoutSettings(d.cutout, transparentModels(providers.listModels("openai"))));
    }
    // Tło tab (phase 2): fields named background.<key>
    if (form.querySelector("[name='background.src']")) d.background = readBgEditor(form.querySelector("#aiimg-panel-background")) ?? d.background;
    // phase 3 (D9): the scene words that light a figure painted on a key colour (outside the shared editor partial)
    const lightEl = form.querySelector("[name='background.light']");
    if (lightEl && d.background) d.background = { ...d.background, light: String(lightEl.value ?? "").replace(/\s+/g, " ").trim().slice(0, 300) };
    // Potok tab: fields named pipeline.<key> (checkboxes read from the form)
    if (form.querySelector("[name='pipeline.auto']")) {
      const c = { ...(d.pipeline ?? {}) };
      for (const k of ["auto", "cutout", "depth", "background", "bust"]) {
        const el = form.querySelector(`input[name='pipeline.${k}']`);
        if (el) c[k] = el.checked;
      }
      const tk = form.querySelector("input[name='pipeline.token']:checked");
      if (tk) c.token = tk.value;
      const gb = form.querySelector("input[name='pipeline.genBg']:checked");
      if (gb) c.genBg = gb.value;
      const kc = form.querySelector("select[name='pipeline.keyColour']");
      if (kc) c.keyColour = kc.value;
      d.pipeline = normalizePipelineSettings(c);
    }
    if (fd.size && fd.size !== "custom") {
      const [w, h] = fd.size.split("x").map(Number);
      d.width = w;
      d.height = h;
    } else if (fd.width || fd.height) {
      d.width = Number(fd.width) || d.width;
      d.height = Number(fd.height) || d.height;
    }
  }

  /** W6-G: remember a focused tab, so the re-render can give the focus back to it. */
  async _preRender(context, options) {
    await super._preRender?.(context, options);
    const a = document.activeElement;
    this.#tabFocus = a && this.element?.contains(a) && a.matches?.("[role=tab][data-tab]") ? a.dataset.tab : null;
  }

  /** W6-G: WAI-ARIA tabs with automatic activation: click, Left/Right (wrapping), Home/End. No re-render on switch. */
  #wireTabs(el) {
    const tabs = [...el.querySelectorAll("[role=tab][data-tab]")];
    if (!tabs.length) return;
    const activate = (tab, focus) => {
      this.activeTab = tab.dataset.tab;
      for (const t of tabs) {
        const on = t === tab;
        t.setAttribute("aria-selected", String(on));
        t.tabIndex = on ? 0 : -1;
        t.classList.toggle("active", on);
        const panel = el.querySelector(`#${t.getAttribute("aria-controls")}`);
        if (panel) panel.hidden = !on;
      }
      if (focus) tab.focus();
    };
    tabs.forEach((tab, i) => {
      tab.addEventListener("click", () => activate(tab, true));
      tab.addEventListener("keydown", (ev) => {
        const n = tabs.length;
        const j = { ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[ev.key];
        if (j === undefined) return;
        ev.preventDefault();
        activate(tabs[j], true);
      });
    });
    if (this.#tabFocus) {
      tabs.find((t) => t.dataset.tab === this.#tabFocus)?.focus();
      this.#tabFocus = null;
    }
  }

  /** W6-G: engine / model change the lists below them (re-render); sliders update their readout in place. */
  #wireDepth(el) {
    const panel = el.querySelector("#aiimg-panel-depth");
    if (!panel) return;
    for (const name of ["depth.engine", "depth.model", "depth.gen.provider", "depth.gen.model", "depth.gen.quality", "depth.gen.imageSize"]) {
      panel.querySelectorAll(`input[name="${name}"], select[name="${name}"]`).forEach((r) => r.addEventListener("change", () => {
        this.#focusDepth = name;
        this.#readForm(); // normalisation moves model / precision / resolution to values the new choice has
        this.render();
      }));
    }
    panel.querySelectorAll("input[type=range][data-fmt]").forEach((r) => r.addEventListener("input", () => {
      const out = r.closest(".aiimg-range-row")?.querySelector("[data-role=rangeVal]");
      if (out) out.textContent = fmtSlider(r.dataset.fmt, r.value);
    }));
    panel.querySelector("select[name='depth.mask.model']")?.addEventListener("change", (ev) => {
      const m = maskByKey(ev.target.value);
      const note = panel.querySelector("[data-role=maskNote]");
      if (note) note.textContent = m ? game.i18n.localize(`AIIMG.Depth.MaskNote.${m.note}`) : "";
    });
    // the "on" badge on the Depth tab follows the checkbox without a re-render
    panel.querySelector("input[name='depth.enabled']")?.addEventListener("change", (ev) => {
      const tab = el.querySelector("#aiimg-tab-depth");
      let badge = tab?.querySelector(".aiimg-tag");
      if (ev.target.checked && tab && !badge) {
        badge = document.createElement("em");
        badge.className = "aiimg-tag";
        badge.textContent = game.i18n.localize("AIIMG.Tabs.DepthOn");
        tab.append(" ", badge);
      } else if (!ev.target.checked) badge?.remove();
    });
    if (this.#focusDepth) {
      panel.querySelector(`input[name="${this.#focusDepth}"]:checked, select[name="${this.#focusDepth}"]`)?.focus();
      this.#focusDepth = null;
    }
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    const el = this.element;
    // layout pass: the editor is long (Obraz ~1700 px, Głębia longer): open as tall as the screen allows, not at 680
    fitHeight(this, { scrollers: [".aiimg-form"], min: 420, growOnly: !options.isFirstRender, force: options.isFirstRender });
    this.#wireTabs(el);
    this.#wireDepth(el);
    // Tło tab (phase 2): live preview, drag / wheel framing, FilePicker (no re-render while editing)
    this.#bgEditor?.destroy();
    this.#bgEditor = mountBgEditor(el.querySelector("#aiimg-panel-background"));
    el.querySelector("#aiimg-tab-background")?.addEventListener("click", () => this.#bgEditor?.redraw());
    // Upscale tab: provider / model change the lists below them (re-render, focus back on the changed field)
    for (const name of ["upscale.provider", "upscale.model"]) {
      el.querySelector(`select[name="${name}"]`)?.addEventListener("change", () => {
        this.#readForm();
        if (name === "upscale.provider") Object.assign(this.draft.upscale, { model: "", quality: "", imageSize: "" });
        this.render().then(() => this.element?.querySelector(`select[name="${name}"]`)?.focus());
      });
    }
    // Wycinanie tab: the method shows / hides the OpenAI fields, model and quality change the estimate
    el.querySelectorAll("input[name='cutout.method'], select[name='cutout.model'], select[name='cutout.quality']").forEach((x) => x.addEventListener("change", () => {
      const name = x.name, val = x.value;
      this.#readForm();
      this.render().then(() => this.element?.querySelector(x.type === "radio" ? `input[name="${name}"][value="${val}"]` : `select[name="${name}"]`)?.focus());
    }));
    // Provider change: fall back to that provider's first model (and Fast if no batch).
    el.querySelectorAll("input[name=provider]").forEach((r) => r.addEventListener("change", () => {
      this.#focusAfterRender = "provider";
      this.#readForm();
      const prev = { w: this.draft.width, h: this.draft.height, t: !!this.draft.transparent };
      const models = providers.listModels(this.draft.provider);
      this.draft.model = models[0]?.id ?? "";
      this.draft.retiredModel = undefined; // the user chose a model: the "retired" note is no longer true
      if (!providers.supportsBatchFor(this.draft.provider, this.draft.model)) this.draft.defaultMode = "fast";
      Object.assign(this.draft, fitConfig(this.draft));
      this.draft.custom = false;
      this.#noteSizeFit(prev);
      this.#noteTransparentFit(prev);
      this.render();
    }));
    // Model change: re-clamp quality / size / thinking to what the new model supports.
    el.querySelector("select[name=model]")?.addEventListener("change", () => {
      this.#readForm();
      this.draft.retiredModel = undefined;
      const prev = { w: this.draft.width, h: this.draft.height, t: !!this.draft.transparent };
      // W6-F: gpt-image-2.6 has no Batch API: the default mode falls back to Fast (the Mode card says why)
      if (!providers.supportsBatchFor(this.draft.provider, this.draft.model)) this.draft.defaultMode = "fast";
      Object.assign(this.draft, fitConfig(this.draft));
      this.draft.custom = false;
      this.#noteSizeFit(prev);
      this.#noteTransparentFit(prev);
      this.render();
    });
    // Transparent background on: JPEG has no alpha, so the saved format moves to WebP (the row says so once).
    el.querySelector("input[name=transparent]")?.addEventListener("change", () => {
      this.#readForm();
      const d = this.draft;
      this.transparentNote = null;
      if (d.transparent && d.outFormat === "jpeg") {
        d.outFormat = "webp";
        this.transparentNote = { draft: d, text: game.i18n.localize("AIIMG.Config.TransparentJpeg") };
      }
      this.render();
    });
    // Switching to "custom" must keep the current numbers; switching away applies the preset.
    el.querySelectorAll("[name=size]").forEach((r) => r.addEventListener("change", (ev) => {
      this.#focusAfterRender = "size";
      const v = ev.target.value;
      if (v === "custom") {
        this.draft.custom = true; // keep the current numbers, just reveal the inputs
      } else {
        this.draft.custom = false;
        const [w, h] = v.split("x").map(Number);
        this.draft.width = w;
        this.draft.height = h;
      }
      this.#readFormExceptSize();
      this.render();
    }));
    // Quality / image size / thinking / custom width+height only change the draft and the live estimate
    // (no re-render, so focus and caret survive). Provider, model, size preset and mode re-render above.
    for (const n of ["size", "width", "height"]) {
      el.querySelectorAll(`[name=${n}]`).forEach((f) => f.addEventListener(n === "size" ? "change" : "input", () => { this.sizeNote = null; el.querySelector("[data-role=sizeNote]")?.remove(); }));
    }
    for (const n of ["quality", "imageSize", "thinkingLevel", "width", "height", "outMaxEdge", "outFormat", "outQualityPct"]) {
      el.querySelectorAll(`[name=${n}]`).forEach((f) =>
        f.addEventListener(f.tagName === "SELECT" || f.type === "radio" ? "change" : "input", () => this.#onDraftInput()));
    }
    // Radio groups re-render the window on provider/size changes; keep keyboard focus on the checked radio.
    if (this.#focusAfterRender) {
      el.querySelector(`input[name=${this.#focusAfterRender}]:checked`)?.focus();
      this.#focusAfterRender = null;
    }
    this.#wireRefZone(el.querySelector(".aiimg-refs"));
    // W6-D: reference sizing: type-wide purpose and limit, and per-image overrides (re-render: sizes are re-measured).
    el.querySelectorAll("input[name=refPurpose]").forEach((r) => r.addEventListener("change", () => {
      this.#focusAfterRender = "refPurpose";
      this.#readForm();
      this.render();
    }));
    el.querySelector("select[name=refMaxEdge]")?.addEventListener("change", () => {
      this.#readForm();
      this.render().then(() => this.element?.querySelector("select[name=refMaxEdge]")?.focus());
    });
    el.querySelectorAll("select[data-ref-purpose]").forEach((sel) => sel.addEventListener("change", () => {
      this.#readForm();
      const d = this.draft;
      const path = d.refs[Number(sel.dataset.index)];
      if (!path) return;
      d.refPurposes = (d.refPurposes ?? []).filter((x) => x.path !== path);
      if (sel.value) d.refPurposes.push({ path, purpose: sel.value });
      this.#focusRefSelect = sel.dataset.index;
      this.render();
    }));
    if (this.#focusRefSelect != null) {
      el.querySelector(`select[data-ref-purpose][data-index="${this.#focusRefSelect}"]`)?.focus();
      this.#focusRefSelect = null;
    }
    el.querySelector("textarea[name=promptTemplate]")?.addEventListener("input", () => this.#onDraftInput());
    if (game.user.isGM) {
      this.#drawer ??= new TestDrawerApp(this);
      this.#drawer.render({ force: true });
    }
    el.querySelector("input[name=refUpload]")?.addEventListener("change", (ev) => {
      this.#uploadFiles([...ev.target.files]);
      ev.target.value = "";
    });
    el.querySelectorAll("input[name=defaultMode]").forEach((r) =>
      r.addEventListener("change", () => {
        this.#readFormExceptSize();
        this.render();
      }));
    // N6: the Depth tab's advanced section remembers whether it is open
    el.querySelector("details.aiimg-advanced")?.addEventListener("toggle", (ev) => { this.depthAdvanced = ev.target.open; });
    // F7: baseline of a freshly opened draft (after the first form read, so normalisation is not an "edit"),
    // then a live dirty marker on the type in the list and on Save
    if (this.draft && this.#baselineDraft !== this.draft && game.user.isGM) {
      this.#readForm();
      this.#baseline = draftSignature(this.draft);
      this.#baselineDraft = this.draft;
      this.#origin = JSON.parse(JSON.stringify(this.draft));
    }
    const form = el.querySelector("form.aiimg-form");
    for (const ev of ["input", "change"]) form?.addEventListener(ev, () => this.#queueDirtyMarks());
    this.#updateDirtyMarks();
  }

  /** F7: the draft differs from what was opened (GM only; a player cannot save anyway). Reads the form first. */
  isDirty() {
    if (!game.user.isGM || !this.draft || this.#baselineDraft !== this.draft) return false;
    this.#readForm();
    return draftSignature(this.draft) !== this.#baseline;
  }

  #queueDirtyMarks() {
    if (this.#dirtyFrame) return;
    this.#dirtyFrame = requestAnimationFrame(() => { this.#dirtyFrame = 0; this.#updateDirtyMarks(); });
  }

  /** F7: "niezapisane" marker on the selected type in the list and on the Save button (no re-render). */
  #updateDirtyMarks() {
    const el = this.element;
    if (!el) return;
    const dirty = this.isDirty();
    el.querySelector(`.aiimg-types button[data-action=selectType][data-key="${CSS.escape(this.selectedKey ?? "")}"]`)?.classList.toggle("is-dirty", dirty);
    const save = el.querySelector("button[data-action=save]");
    if (save) save.classList.toggle("is-dirty", dirty);
    const note = el.querySelector("[data-role=dirtyNote]");
    if (note) note.hidden = !dirty;
  }

  /**
   * F7: before the draft is dropped (type switch, filter, close): ask Zapisz / Odrzuć / Anuluj when it has unsaved
   * edits. @returns {Promise<boolean>} true = go on (saved or discarded), false = stay.
   */
  async #confirmLeave() {
    if (this.#asking) return this.#asking;
    if (!this.isDirty()) return true;
    const label = detectImageTypes().find((t) => t.key === this.selectedKey)?.label ?? this.selectedKey;
    this.#asking = (async () => {
      const choice = await DialogV2.wait({
        window: { title: game.i18n.localize("AIIMG.Config.UnsavedTitle"), icon: "fa-solid fa-floppy-disk" },
        content: `<p>${game.i18n.format("AIIMG.Config.UnsavedBody", { type: esc(label) })}</p>`,
        buttons: [
          { action: "save", label: game.i18n.localize("AIIMG.Config.Save"), icon: "fa-solid fa-floppy-disk", default: true },
          { action: "discard", label: game.i18n.localize("AIIMG.Config.Discard"), icon: "fa-solid fa-trash-can" },
          { action: "cancel", label: game.i18n.localize("AIIMG.Config.Cancel"), icon: "fa-solid fa-xmark" }
        ],
        rejectClose: false
      });
      if (choice === "save") return this.#save();
      return choice === "discard";
    })();
    try { return await this.#asking; } finally { this.#asking = null; }
  }

  /** Typing in the template or the sample inputs updates the drawer preview without a re-render. */
  #onDraftInput() {
    this.#readForm();
    this.#readTest();
    this.#updateTestPreview();
    this.#updateAspect();
    this.#updateForm();
  }

  /** Text under the max-size chips: what the limit does to the image this draft generates. */
  #outPreview(cfg) {
    const gen = generatedSize(fitTestConfig(cfg)); // rozmiar po regułach modelu, nie surowy szkic (np. 1000 → 1008)
    const p = outputPreview(gen, cfg.outMaxEdge);
    if (!p) return { state: "none", text: "" };
    const mark = (box) => `${p.approx ? "≈ " : ""}${box.w}×${box.h}`;
    const L = game.i18n;
    if (p.state === "none") return { state: p.state, text: L.localize("AIIMG.Config.OutPrevNone") };
    if (p.state === "same") return { state: p.state, text: L.format("AIIMG.Config.OutPrevSame", { size: mark(p.from) }) };
    return { state: p.state, text: L.format("AIIMG.Config.OutPrevReduce", { from: mark(p.from), to: mark(p.to), pct: p.pct }) };
  }

  /** Refresh the max-size readout and mark chips that would change nothing (no re-render: focus survives). */
  #updateOutput() {
    const el = this.element;
    if (!el || !this.draft) return;
    const gen = generatedSize(fitTestConfig(this.draft));
    const prev = el.querySelector("[data-role=outPrev]");
    if (prev) {
      const o = this.#outPreview(this.draft);
      prev.textContent = o.text;
      prev.dataset.state = o.state;
    }
    for (const input of el.querySelectorAll("input[name=outMaxEdge]")) {
      const item = input.closest(".aiimg-seg-item");
      if (!item) continue;
      const noop = edgeIsNoop(gen, input.value);
      item.classList.toggle("is-noop", noop);
      if (noop) item.dataset.tooltip = "AIIMG.Config.OutNoEffect";
      else delete item.dataset.tooltip;
    }
  }

  /** Live bits of the form that depend on the draft: cost estimate, output quality readout, lossless state. */
  #updateForm() {
    const el = this.element;
    if (!el || !this.draft) return;
    this.#updateOutput();
    const est = el.querySelector("[data-role=estPer]");
    if (est) est.textContent = this.#estPer(this.draft);
    const bd = this.#breakdown(this.draft);
    const lines = el.querySelector("[data-role=estLines]");
    if (lines && bd) lines.textContent = bd.lines.join(" · ");
    const hint = el.querySelector("[data-role=estHint]");
    if (hint) { hint.textContent = bd?.hint ?? ""; hint.hidden = !bd?.hint; }
    // size chip tooltips follow the quality chosen without a re-render
    const fam = outputFamily(this.draft.provider, this.draft.model);
    const es = estimateSettings();
    for (const input of el.querySelectorAll("input[name=size]")) {
      const [w, h] = String(input.value).split("x").map(Number);
      const item = input.closest(".aiimg-seg-item");
      const tok = fam && w && h ? outputTokens(fam, this.draft.quality, w, h, { tables: es.tables }) : null;
      if (item && tok != null) item.dataset.tooltipText = game.i18n.format("AIIMG.Est.SizeTip", { tok, usd: fmtUsd(usd(tok, es.outPrice)) });
    }
    const q = el.querySelector("input[name=outQualityPct]");
    const val = el.querySelector("[data-role=outQualityVal]");
    if (val && q) val.textContent = `${q.value}%`;
    if (q && game.user.isGM) q.disabled = this.draft.outFormat === "png";
  }

  /** Remember (for this draft only) that the model change turned the transparent background off. */
  #noteTransparentFit(prev) {
    const d = this.draft;
    this.transparentNote = null;
    if (!prev.t || d.transparent) return;
    const m = providers.listModels(d.provider).find((x) => x.id === d.model);
    this.transparentNote = { draft: d, text: game.i18n.format("AIIMG.Config.TransparentOff", { model: m?.label ?? d.model }) };
  }

  /** Remember (for this draft only) that the model change adjusted the size, so the row can say so. */
  #noteSizeFit(prev) {
    const d = this.draft;
    if (d.width === prev.w && d.height === prev.h) { this.sizeNote = null; return; }
    const m = providers.listModels(d.provider).find((x) => x.id === d.model);
    this.sizeNote = {
      draft: d,
      text: game.i18n.format("AIIMG.Config.SizeAdjusted", {
        model: m?.label ?? d.model, from: `${prev.w}×${prev.h}`, to: `${d.width}×${d.height}`
      })
    };
  }

  /** Aspect data for the Resolution row (reduced ratio, decimal, rectangle size in px, aria text). */
  #aspectContext(width, height) {
    const a = aspectInfo(width, height);
    if (!a) return null;
    return { ...a, aria: game.i18n.format("AIIMG.Config.AspectAria", { ratio: a.text, dec: a.decText, w: a.w, h: a.h }) };
  }

  /** Refresh the ratio text and rectangle in place (no re-render, so the width/height caret survives). */
  #updateAspect() {
    const root = this.element?.querySelector("[data-role=aspect]");
    if (!root || !this.draft) return;
    const a = this.#aspectContext(this.draft.width, this.draft.height);
    if (!a) return;
    root.setAttribute("aria-label", a.aria);
    const rect = root.querySelector("[data-role=aspectRect]");
    if (rect) { rect.style.width = `${a.pw}px`; rect.style.height = `${a.ph}px`; }
    const t = root.querySelector("[data-role=aspectText]");
    if (t) t.textContent = a.text;
    const d = root.querySelector("[data-role=aspectDec]");
    if (d) d.textContent = a.decText;
  }

  /** Called by the drawer after each of its renders: hook its inputs up to the live preview. */
  wireDrawer(el) {
    const live = () => this.#onDraftInput();
    for (const n of ["testDescription", "testName", "testType"]) el.querySelector(`[name=${n}]`)?.addEventListener("input", live);
    el.querySelector("select[name=testCount]")?.addEventListener("change", live);
    mountEnhance(this.#enhanceTest, {
      textarea: el.querySelector("textarea[name=testDescription]"),
      slot: el.querySelector("[data-role=enhance]"),
      statusEl: el.querySelector("[data-role=enhanceStatus]"),
      scope: this.test.key,
      // Jak w oknie „Generuj obraz”: w trakcie (płatnego) testu różdżka nie podmienia opisu.
      disabled: this.test.running || this.test.confirming,
      getContext: () => ({ name: this.test.name, type: this.test.type })
    });
  }

  toggleDrawer() {
    this.test.open = !this.test.open;
    this.#drawer?.render();
  }

  /** Drag&drop and Ctrl+V (while the zone has focus) upload images as permanent references. */
  #wireRefZone(zone) {
    if (!zone || !game.user.isGM) return;
    const imgs = (list) => [...(list ?? [])].filter((f) => f.type?.startsWith("image/"));
    zone.addEventListener("dragover", (ev) => {
      if ([...(ev.dataTransfer?.types ?? [])].includes("Files")) { ev.preventDefault(); zone.classList.add("aiimg-dragging"); }
    });
    zone.addEventListener("dragleave", (ev) => {
      if (!zone.contains(ev.relatedTarget)) zone.classList.remove("aiimg-dragging");
    });
    zone.addEventListener("drop", (ev) => {
      zone.classList.remove("aiimg-dragging");
      const files = imgs(ev.dataTransfer?.files);
      if (!files.length) return;
      ev.preventDefault();
      ev.stopPropagation();
      this.#uploadFiles(files);
    });
    zone.addEventListener("paste", (ev) => {
      const files = imgs(ev.clipboardData?.files);
      if (!files.length) return;
      ev.preventDefault();
      this.#uploadFiles(files);
    });
  }

  /** Upload to _refs/<system>/<type>/ and append the stored paths to the draft (not saved until Save). */
  async #uploadFiles(files) {
    if (!files.length || !this.selectedKey || this.uploading) return;
    this.#readForm();
    // Snapshot: switching to another type mid-upload must not move the remaining files into that type's folder/draft.
    const key = this.selectedKey;
    const draft = this.draft;
    if (!draft) return;
    this.uploading = true;
    const errors = [];
    try {
      for (const f of files) {
        try {
          const path = await saveRefFile(f, key);
          if (!draft.refs.includes(path)) draft.refs.push(path);
        } catch (e) { errors.push(e.message); }
      }
    } finally {
      this.uploading = false;
    }
    if (errors.length) ui.notifications.warn(game.i18n.format("AIIMG.Config.UploadFailed", { error: safeMessage(errors.join("; ")) }));
    if (this.selectedKey === key && this.draft === draft) this.render();
  }

  /** Like #readForm but leaves width/height as the size handler set them. */
  #readFormExceptSize() {
    const { width, height } = this.draft;
    this.#readForm();
    this.draft.width = width;
    this.draft.height = height;
  }

  static async #onSelectType(event, target) {
    const key = target.dataset.key;
    if (key === this.selectedKey) return;
    this.#readForm();
    this.#readTest();
    if (!(await this.#confirmLeave())) return; // F7: unsaved edits: Zapisz / Odrzuć / Anuluj
    this.selectedKey = key;
    this.draft = null;
    this.render();
  }

  static async #onFilter(event, target) {
    const group = target.dataset.group;
    // Keep the editor in step with the list: if the open type is filtered out, open the first visible one.
    const visible = detectImageTypes().filter((t) => group === "all" || t.group === group);
    const leaves = visible.length && !visible.some((t) => t.key === this.selectedKey);
    if (leaves && !(await this.#confirmLeave())) return; // F7: only when the filter closes the edited type
    this.groupFilter = group;
    if (leaves) {
      this.selectedKey = visible[0].key;
      this.draft = null;
      this.sizeNote = null;
    } else this.#readForm();
    this.render();
  }

  /** F5 / phase 2: the API keys (the hub's Start section), reachable from this window too. */
  static #onOpenKeys() {
    openKeys();
  }

  static #onAddRef() {
    this.#readForm();
    new (filePicker())({
      type: "image",
      callback: (path) => {
        if (!this.draft.refs.includes(path)) this.draft.refs.push(path);
        this.render();
      }
    }).render({ force: true });
  }

  /** W6-M: pick the optional style-example depth map (path only; nothing is copied or bundled). */
  static #onDepthStyleRef() {
    if (!game.user.isGM) return;
    this.#readForm();
    new (filePicker())({
      type: "image", current: this.draft.depth?.gen?.styleRef || "",
      callback: (path) => {
        this.draft.depth = depthFromForm({ "depth.gen.styleRef": path }, this.draft.depth, depthEnv());
        this.render();
      }
    }).render({ force: true });
  }

  static #onDepthStyleClear() {
    if (!game.user.isGM) return;
    this.#readForm();
    this.draft.depth = depthFromForm({ "depth.gen.styleRef": "" }, this.draft.depth, depthEnv());
    this.render();
  }

  /** Karta postaci: pick the template sheet (path only; nothing copied). */
  static #onCharRefTemplate() {
    if (!game.user.isGM) return;
    this.#readForm();
    new (filePicker())({
      type: "image", current: this.draft.charRef?.template || "",
      callback: (path) => {
        this.draft.charRef = normalizeCharRefSettings({ ...this.draft.charRef, template: path });
        this.render();
      }
    }).render({ force: true });
  }

  static #onCharRefTemplateClear() {
    if (!game.user.isGM) return;
    this.#readForm();
    this.draft.charRef = normalizeCharRefSettings({ ...this.draft.charRef, template: "" });
    this.render();
  }

  static #onCharRefPromptDefault() {
    if (!game.user.isGM) return;
    this.#readForm();
    this.draft.charRef = normalizeCharRefSettings({ ...this.draft.charRef, prompt: DEFAULT_CHARREF_PROMPT });
    this.render();
  }

  /** Wycinanie: the default OpenAI prompt back into the draft (saved only with Save). */
  /** Potok tab: "Zmień" next to a step's method switches to its own tab (no re-render: like a tab click). */
  static #onPipeTab(event, target) {
    const tab = this.element?.querySelector(`[role=tab][data-tab="${target.dataset.tabTo}"]`);
    tab?.click();
    tab?.focus();
  }

  static #onCutoutPromptDefault() {
    if (!game.user.isGM) return;
    this.#readForm();
    this.draft.cutout = normalizeCutoutSettings({ ...this.draft.cutout, prompt: DEFAULT_CUTOUT_PROMPT }, transparentModels(providers.listModels("openai")));
    this.render();
  }

  /** W6-M: put the default depth prompt back into the draft (saved only with Save, like every other field). */
  static #onDepthPromptDefault() {
    if (!game.user.isGM) return;
    this.#readForm();
    this.draft.depth = depthFromForm({ "depth.gen.prompt": GEN_PROMPT_DEFAULT }, this.draft.depth, depthEnv());
    this.render();
  }

  static #onUploadRefs() {
    this.element.querySelector("input[name=refUpload]")?.click();
  }

  static #onRemoveRef(event, target) {
    this.#readForm();
    const [gone] = this.draft.refs.splice(Number(target.dataset.index), 1);
    this.draft.refPurposes = (this.draft.refPurposes ?? []).filter((x) => x.path !== gone);
    this.render();
  }

  #currentRun() {
    return this.test.runs.find((r) => r.id === this.test.shown) ?? this.test.runs[0];
  }

  /** Real (billed) call with the unsaved draft: confirm the estimate first; the core logs it as kind "test". */
  async runTest() {
    const t = this.test;
    if (t.running || t.confirming) return;
    // Trwające ulepszanie przerywamy: test idzie z tym, co jest w polu teraz, i potem nic go nie podmienia.
    cancelEnhance(this.#enhanceTest);
    this.#readForm();
    this.#readTest();
    const key = this.selectedKey;
    const draft = foundry.utils.deepClone(this.draft ?? getConfig(key));
    const cfg = fitTestConfig(draft);
    if (!getKey(cfg.provider)) return ui.notifications.warn(game.i18n.localize("AIIMG.Test.NoKey"));
    if (!buildTestPrompt(cfg, t).trim()) return ui.notifications.warn(game.i18n.localize("AIIMG.Test.Empty"));
    const count = t.count;
    // Lock BEFORE the dialog opens, so a second click cannot stack another confirmation (and another paid call).
    t.confirming = true;
    this.#drawer?.render();
    let ok = false;
    try {
      ok = await DialogV2.confirm({
        window: { title: game.i18n.localize("AIIMG.Test.ConfirmTitle") },
        content: `<p>${game.i18n.format("AIIMG.Test.ConfirmBody", {
          provider: esc(providers.PROVIDERS[cfg.provider]?.label ?? cfg.provider),
          model: esc(cfg.model), cost: estimateTest(cfg, count).toFixed(3), count
        })}</p>`,
        yes: { default: false },
        rejectClose: false // X/Esc resolves to null → treated as "no" (v14 default, explicit here)
      });
    } finally {
      t.confirming = false;
    }
    if (!ok) { this.#drawer?.render(); return; }
    const input = { description: t.description, name: t.name, type: t.type };
    t.running = true;
    this.#drawer?.render();
    const t0 = performance.now();
    try {
      const res = await generateTest(draft, key, { ...input, count });
      const items = res.candidates.map((c) => ({ blob: c.blob, cost: c.cost, url: URL.createObjectURL(c.blob) }));
      // F23: the paid results always go to the type they were made for, even when the window was closed or another
      // type was opened while the call ran; they wait there until the page is reloaded.
      const run = { id: foundry.utils.randomID(), ...input, prompt: res.prompt, cost: res.cost, durationMs: performance.now() - t0, items };
      const kept = this.#runsOf(key);
      kept.runs.unshift(run);
      for (const old of kept.runs.splice(MAX_RUNS)) for (const it of old.items) URL.revokeObjectURL(it.url);
      kept.shown = run.id;
      if (this.rendered && this.selectedKey === key) this.test.shown = run.id;
      else if (items.length) {
        const label = detectImageTypes().find((x) => x.key === key)?.label ?? key;
        ui.notifications.info(game.i18n.format("AIIMG.Test.KeptElsewhere", { n: items.length, type: esc(label) }));
      }
      if (res.failed.length) ui.notifications.warn(game.i18n.format("AIIMG.Test.PartFailed", { n: res.failed.length, count }));
    } catch (e) {
      ui.notifications.error(game.i18n.format("AIIMG.Test.Failed", { error: safeMessage(e.message) }));
    } finally {
      t.running = false;
      this.#drawer?.render();
    }
  }

  async saveTest(index) {
    const item = this.#currentRun()?.items[index];
    if (!item) return;
    try {
      const { path, stats } = await saveTestExampleEx(item.blob, this.selectedKey, this.test.name || "test", outputOptsFromConfig(this.#testConfig(), "test"));
      const size = stats?.changed ? ` (${fmtBytes(stats.bytesBefore)} → ${fmtBytes(stats.bytesAfter)})` : "";
      ui.notifications.info(game.i18n.format("AIIMG.Test.Saved", { path: esc(path) }) + size);
    } catch (e) {
      ui.notifications.error(game.i18n.format("AIIMG.Test.SaveFailed", { error: safeMessage(e.message) }));
    }
  }

  zoomTest(index) {
    const item = this.#currentRun()?.items[index];
    if (!item) return;
    new foundry.applications.apps.ImagePopout({
      src: item.url, window: { title: `${game.i18n.localize("AIIMG.Test.Title")} #${index + 1}` }
    }).render({ force: true });
  }

  /** Load a past try's inputs back into the drawer and show its results. */
  loadTry(id) {
    const run = this.test.runs.find((r) => r.id === id);
    if (!run) return;
    this.#readForm();
    resetEnhance(this.#enhanceTest); // wczytany opis z historii: stare cofnięcie nie dotyczy nowego tekstu
    Object.assign(this.test, { description: run.description, name: run.name, type: run.type, open: true });
    this.#showRun(run.id);
    this.#persistTest();
    this.#drawer?.render();
  }

  // ---- UX phase 2 (F26): copy from a type, apply to the group, starter templates ------------------------------------

  /** Localized name of a part / field / count (Polish plurals through Intl.PluralRules). */
  #plural(base, n) {
    const form = pluralForm(n, game.i18n.lang, (f) => game.i18n.has(`${base}.${f}`));
    return game.i18n.format(`${base}.${form}`, { n });
  }

  /** One value of a changed field, short and readable ("GPT Image 2.5 Flare", "3 obrazy", "„Portret …"”). */
  #fmtValue(field, v, cfg) {
    const L = (k) => game.i18n.localize(k);
    if (v === undefined || v === null || v === "") return "—";
    switch (field) {
      case "provider": return providers.PROVIDERS[v]?.label ?? String(v);
      case "model": return providers.listModels(cfg?.provider).find((m) => m.id === v)?.label ?? String(v);
      case "quality": return game.i18n.has(`AIIMG.Quality.${v}`) ? L(`AIIMG.Quality.${v}`) : String(v);
      case "transparent": return L(v ? "AIIMG.Copy.Yes" : "AIIMG.Copy.No");
      case "refs": return this.#plural("AIIMG.Copy.RefsN", v.length);
      case "refPurposes": return String(v.length);
      case "depth": return L(v?.enabled ? "AIIMG.Copy.DepthOn" : "AIIMG.Copy.DepthOff");
      case "outMaxEdge": return v ? `${v} px` : L("AIIMG.Config.OutNoResize");
      case "outQuality": return `${Math.round(Number(v) * 100)}%`;
      case "defaultMode": return L(v === "batch" ? "AIIMG.Copy.ModeBatch" : "AIIMG.Copy.ModeFast");
      case "promptTemplate": { const s = String(v).replace(/\s+/g, " ").trim(); return game.i18n.format("AIIMG.Copy.Quoted", { v: s.length > 48 ? `${s.slice(0, 48)}…` : s }); }
      default: return String(v);
    }
  }

  /** <ul> of what changes, grouped by part ("Model i jakość: model GPT Image 2.6 Flare → GPT Image 2.5 Flare; …"). */
  #changesHtml(changes, before, after) {
    const L = (k) => game.i18n.localize(k);
    if (!changes.length) return `<p class="aiimg-copy-none">${esc(L("AIIMG.Copy.NoChanges"))}</p>`;
    const byPart = new Map();
    for (const c of changes) { if (!byPart.has(c.part)) byPart.set(c.part, []); byPart.get(c.part).push(c); }
    const items = [...byPart].map(([part, list]) => {
      const fields = list.filter((c) => c.field !== "refPurposes" || list.length === 1).map((c) => {
        let [b, a] = [this.#fmtValue(c.field, c.before, before), this.#fmtValue(c.field, c.after, after)];
        // a long text shows the place where it differs, not just its (equal) start
        if (c.field === "promptTemplate") [b, a] = diffSnippets(c.before, c.after).map((v) => game.i18n.format("AIIMG.Copy.Quoted", { v }));
        return `${esc(L(`AIIMG.Copy.Field.${c.field}`))}: ${esc(b)} → ${esc(a)}`;
      });
      return `<li><strong>${esc(L(`AIIMG.Copy.Part.${part}`))}</strong>: ${fields.join("; ")}</li>`;
    });
    return `<ul class="aiimg-copy-changes">${items.join("")}</ul>`;
  }

  /** Part checkboxes (house style ticked by default). */
  #partsHtml() {
    const L = (k) => game.i18n.localize(k);
    const boxes = PART_IDS.map((p) => `<label class="aiimg-copy-part"><input type="checkbox" name="part" value="${p}"${DEFAULT_PARTS.includes(p) ? " checked" : ""}> ${esc(L(`AIIMG.Copy.Part.${p}`))}</label>`);
    return `<fieldset class="aiimg-copy-parts"><legend>${esc(L("AIIMG.Copy.What"))}</legend>${boxes.join("")}</fieldset>`;
  }

  static #checkedParts(root) {
    return [...root.querySelectorAll("input[name=part]:checked")].map((i) => i.value);
  }

  /** F26: "Kopiuj z typu…": take parts of another type into the editor (not saved until Save). Lists the changes live. */
  static async #onCopyFrom() {
    this.#readForm();
    const L = (k) => game.i18n.localize(k);
    const types = detectImageTypes().filter((t) => t.key !== this.selectedKey);
    if (!types.length) return ui.notifications.warn(L("AIIMG.Copy.NoOther"));
    const groups = new Map();
    for (const t of types) { const g = game.i18n.has(`DOCUMENT.${t.group}`) ? L(`DOCUMENT.${t.group}`) : t.group; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(t); }
    // the first saved type of the same group is the likely source
    const self = detectImageTypes().find((t) => t.key === this.selectedKey);
    const pick = types.find((t) => t.group === self?.group && !!t.token === !!self?.token && isConfigured(t.key)) ?? types.find((t) => isConfigured(t.key)) ?? types[0];
    const options = [...groups].map(([g, list]) => `<optgroup label="${esc(g)}">${list.map((t) =>
      `<option value="${esc(t.key)}"${t.key === pick.key ? " selected" : ""}>${esc(t.label)}${isConfigured(t.key) ? ` · ${esc(L("AIIMG.Copy.SavedTag"))}` : ""}</option>`).join("")}</optgroup>`).join("");
    const draft = this.draft;
    const preview = (root) => {
      const key = root.querySelector("select[name=source]")?.value;
      const parts = ImageConfigApp.#checkedParts(root);
      const after = fitConfig(applyParts(draft, getConfig(key), parts));
      const out = root.querySelector("[data-role=changes]");
      if (out) out.innerHTML = this.#changesHtml(diffParts(draft, after, parts), draft, after);
      const btn = root.querySelector("button[data-action=apply]");
      if (btn) btn.disabled = !parts.length;
    };
    const content = `<div class="aiimg-copy">
      <div class="form-group"><label for="aiimg-copy-src">${esc(L("AIIMG.Copy.From"))}</label><div class="form-fields"><select id="aiimg-copy-src" name="source">${options}</select></div></div>
      ${this.#partsHtml()}
      <p class="aiimg-copy-h">${esc(L("AIIMG.Copy.WillChange"))}</p>
      <div data-role="changes" aria-live="polite"></div>
      <p class="hint">${esc(L("AIIMG.Copy.NotSaved"))}</p></div>`;
    const res = await DialogV2.wait({
      window: { title: game.i18n.format("AIIMG.Copy.Title", { type: self?.label ?? "" }), icon: "fa-solid fa-copy" },
      position: { width: 520 },
      content,
      render: (event, dialog) => {
        const root = dialog.element;
        preview(root);
        root.querySelectorAll("select[name=source], input[name=part]").forEach((i) => i.addEventListener("change", () => preview(root)));
      },
      buttons: [
        { action: "apply", label: L("AIIMG.Copy.Apply"), icon: "fa-solid fa-copy", default: true,
          callback: (event, button) => ({ key: button.form.elements.source.value, parts: ImageConfigApp.#checkedParts(button.form) }) },
        { action: "cancel", label: L("AIIMG.Config.Cancel"), icon: "fa-solid fa-xmark" }
      ],
      rejectClose: false
    });
    if (!res?.key || !res.parts?.length) return;
    const after = fitConfig(applyParts(this.draft, getConfig(res.key), res.parts));
    if (!diffParts(this.draft, after, res.parts).length) return ui.notifications.info(L("AIIMG.Copy.NoChanges"));
    this.draft = Object.assign(this.draft, after);
    this.render();
    ui.notifications.info(L("AIIMG.Copy.Done"));
  }

  /**
   * F26: "Zastosuj do grupy…": write parts of this type (as it is in the editor) to its sibling types (same group, same
   * kind). Saves them at once; the dialog lists every type and what changes in it before anything is written.
   */
  static async #onApplyGroup() {
    this.#readForm();
    const L = (k) => game.i18n.localize(k);
    const types = detectImageTypes();
    const self = types.find((t) => t.key === this.selectedKey);
    const sibs = siblingTypes(types, this.selectedKey);
    if (!sibs.length) return ui.notifications.warn(L("AIIMG.Copy.NoSiblings"));
    const source = fitConfig({ ...this.draft });
    const dirty = this.isDirty();
    const plan = (root) => {
      const parts = ImageConfigApp.#checkedParts(root);
      const chosen = new Set([...root.querySelectorAll("input[name=target]:checked")].map((i) => i.value));
      return sibs.filter((t) => chosen.has(t.key)).map((t) => {
        const before = getConfig(t.key);
        const after = fitConfig(applyParts(before, source, parts));
        return { t, before, after, changes: diffParts(before, after, parts), saved: isConfigured(t.key) };
      });
    };
    const preview = (root) => {
      const rows = plan(root);
      const changing = rows.filter((r) => r.changes.length);
      const out = root.querySelector("[data-role=changes]");
      if (out) out.innerHTML = changing.length
        ? changing.map((r) => `<details class="aiimg-copy-type"><summary><strong>${esc(r.t.label)}</strong> · ${esc(this.#plural("AIIMG.Copy.ChangesN", r.changes.length))}${r.saved ? ` · <em>${esc(L("AIIMG.Copy.Overwrites"))}</em>` : ""}</summary>${this.#changesHtml(r.changes, r.before, r.after)}</details>`).join("")
        : `<p class="aiimg-copy-none">${esc(L("AIIMG.Copy.NoChanges"))}</p>`;
      const warn = root.querySelector("[data-role=overwrite]");
      if (warn) warn.hidden = !changing.some((r) => r.saved);
      const btn = root.querySelector("button[data-action=apply]");
      if (btn) {
        btn.disabled = !changing.length;
        const span = btn.querySelector("span") ?? btn;
        span.textContent = changing.length ? this.#plural("AIIMG.Copy.ApplyN", changing.length) : L("AIIMG.Copy.Apply");
      }
    };
    const targets = sibs.map((t) => `<label class="aiimg-copy-part"><input type="checkbox" name="target" value="${esc(t.key)}" checked> ${esc(t.label)}</label>`).join("");
    const content = `<div class="aiimg-copy">
      <p>${esc(game.i18n.format("AIIMG.Copy.GroupLead", { type: self?.label ?? "" }))}</p>
      ${dirty ? `<p class="aiimg-warn" role="status"><i class="fa-solid fa-circle-info" aria-hidden="true"></i> ${esc(L("AIIMG.Copy.GroupDirty"))}</p>` : ""}
      ${this.#partsHtml()}
      <fieldset class="aiimg-copy-parts"><legend>${esc(L("AIIMG.Copy.Targets"))}</legend>${targets}</fieldset>
      <p class="aiimg-copy-h">${esc(L("AIIMG.Copy.WillChange"))}</p>
      <div data-role="changes" aria-live="polite"></div>
      <p class="aiimg-warn" data-role="overwrite" role="status" hidden><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> ${esc(L("AIIMG.Copy.OverwriteWarn"))}</p></div>`;
    let rows = null;
    const ok = await DialogV2.wait({
      window: { title: game.i18n.format("AIIMG.Copy.GroupTitle", { type: self?.label ?? "" }), icon: "fa-solid fa-people-group" },
      position: { width: 560 },
      content,
      render: (event, dialog) => {
        const root = dialog.element;
        preview(root);
        root.querySelectorAll("input[name=part], input[name=target]").forEach((i) => i.addEventListener("change", () => preview(root)));
      },
      buttons: [
        { action: "apply", label: L("AIIMG.Copy.Apply"), icon: "fa-solid fa-check", default: false,
          callback: (event, button) => { rows = plan(button.form).filter((r) => r.changes.length); return true; } },
        { action: "cancel", label: L("AIIMG.Config.Cancel"), icon: "fa-solid fa-xmark", default: true }
      ],
      rejectClose: false
    });
    if (ok !== true || !rows?.length) return;
    let done = 0;
    const failed = [];
    for (const r of rows) {
      try { await setConfig(r.t.key, r.after); done++; }
      catch (e) { failed.push(`${r.t.label}: ${safeMessage(e.message)}`); }
    }
    if (done) ui.notifications.info(this.#plural("AIIMG.Copy.AppliedN", done));
    if (failed.length) ui.notifications.error(failed.join(" · "));
    this.render();
  }

  /** F26: a starter template into the editor of a fresh type (prompt, size, saved file); Save keeps it. */
  static #onStarter(event, target) {
    this.#readForm();
    this.draft = Object.assign(this.draft, fitConfig(applyStarter(this.draft, target.dataset.id)));
    this.render();
  }

  static async #onSave() {
    await this.#save();
    this.render();
  }

  /** Save the draft of the selected type. @returns {Promise<boolean>} false = failed (the unsaved edits stay). */
  async #save() {
    this.#readForm();
    try {
      // bughunt r4: only the fields edited here go over the type as stored NOW (references added by the Generate
      // dialog or another GM's save since this draft was opened are kept)
      const origin = this.#baselineDraft === this.draft ? this.#origin : null;
      await setConfig(this.selectedKey, rebaseDraft(origin, this.draft, getConfig(this.selectedKey)));
      ui.notifications.info(game.i18n.localize("AIIMG.Config.Saved"));
      this.draft = null; // only after success: a failed save keeps the unsaved edits
      return true;
    } catch (e) {
      ui.notifications.error(safeMessage(e.message));
      return false;
    }
  }

  /** W6-I: open "Dodaj głębię" with this type's settings as they are in the editor now (unsaved edits included). */
  static async #onDepthTry() {
    this.#readForm();
    const { DepthApp } = await import("./depth/depth-app.mjs");
    DepthApp.open({ typeKey: this.selectedKey, depth: this.draft?.depth ?? getConfig(this.selectedKey).depth });
  }

  static async #onReset() {
    // F7: Reset wipes the saved type (prompt template, references, output, depth): say what is lost and ask first
    this.#readForm();
    const label = detectImageTypes().find((t) => t.key === this.selectedKey)?.label ?? this.selectedKey;
    const saved = getConfig(this.selectedKey);
    const ok = await DialogV2.confirm({
      window: { title: game.i18n.localize("AIIMG.Config.ResetTitle"), icon: "fa-solid fa-rotate-left" },
      content: `<p>${game.i18n.format("AIIMG.Config.ResetBody", { type: esc(label), n: saved.refs?.length ?? 0 })}</p>`,
      yes: { label: game.i18n.localize("AIIMG.Config.Reset"), icon: "fa-solid fa-rotate-left", default: false },
      no: { label: game.i18n.localize("AIIMG.Config.Cancel"), default: true },
      rejectClose: false
    });
    if (!ok) return;
    try {
      await resetConfig(this.selectedKey);
    } catch (e) {
      ui.notifications.error(safeMessage(e.message));
    }
    this.draft = null;
    this.render();
  }
}
