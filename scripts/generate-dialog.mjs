import { MODULE_ID } from "./constants.mjs";
import { optimizeEnabled, outputOptsFromConfig, fmtBytes } from "./optimize.mjs";
import { redact } from "./redact.mjs";
import {
  readiness, runBatch, generateCandidates, estimateTotalInfo, buildPrompt, MAX_VERSIONS, MAX_EXTRA_REF_BYTES
} from "./generate-flow.mjs";
import { sourceTag } from "./cost-learning.mjs";
import { ImageConfigApp } from "./config-app.mjs";
import { PickApp } from "./pick-app.mjs";
import { saveRefFile } from "./save-image.mjs";
import { resolveTypeKey, detectImageTypes } from "./image-types.mjs";
import { getConfig, setConfig, isConfigured, clampCount, fitConfig } from "./config-store.mjs";
import { supportsTransparent } from "./providers/index.mjs";
import { createEnhanceStore, mountEnhance, resetEnhance, cancelEnhance } from "./enhance/ui.mjs";
import { refOptsFor, purposeOverride, measureRef, refLine, costBreakdown, estimateSettings, fmtUsd } from "./ref-convert.mjs";
import { PURPOSE_IDS, REF_PURPOSES, usd } from "./image-cost.mjs";
import { limitStatus, limitMessage, budgetSnapshot, openLimitSettings } from "./limits.mjs";
import { runBlockers, runOutcome, classifyError, fmtMoney } from "./gen-rules.mjs";
import { targetChoices, defaultTarget, resolveTargets, configKeyFor, portraitKeyOf } from "./history-core.mjs";
import { hasHistory } from "./history.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const PREFS_KEY = `${MODULE_ID}.dialogPrefs`;
const loadPrefs = () => {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY)) ?? {}; } catch { return {}; }
};
const savePrefs = (p) => {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...p })); } catch { /* storage unavailable */ }
};

const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));
/** The one price of a run (the same number the limits check), as "do ~$0.040". */
const upTo = (v) => (v > 0 ? game.i18n.format("AIIMG.Gen.UpTo", { usd: fmtMoney(v) }) : "?");
const mmss = (ms) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/**
 * UX F11/I-12: an error as {kind, title, hint, action, actionLabel, detail}: a localized title, one next step,
 * the raw provider text (redacted) only behind "Szczegóły". Pre-flight errors from the flow are already localized.
 */
export function describeError(e, { isGM = game.user?.isGM } = {}) {
  const L = (k) => game.i18n.localize(k);
  const { kind, action: rawAction } = classifyError(e);
  const msg = String(e?.message ?? e ?? "");
  let hint = L(`AIIMG.Err.${kind}.Hint`);
  let detail = redact(msg, 1500);
  // the keys and the limits are GM-only windows: a player gets the hint without the button
  const action = (rawAction === "openKeys" || rawAction === "openLimits") && !isGM ? "" : rawAction;
  if (kind === "limit") { hint = msg + (isGM ? "" : ` ${L("AIIMG.Gen.LimitsNoAccess")}`); detail = ""; }
  else if (kind === "key" && !isGM) hint = L("AIIMG.Err.key.HintPlayer");
  else if (kind === "other" && e?.code) { hint = msg; detail = ""; } // our own localized pre-flight message
  else if (kind === "cancelled") detail = "";
  return { kind, action, hint, detail, title: L(`AIIMG.Err.${kind}.Title`), actionLabel: action ? L(`AIIMG.Err.${kind}.Action`) : "" };
}

/** Jak zapiszemy wynik (Output z konfiguracji typu): format, limit boku, jakość. */
function outputSummary(cfg) {
  if (!optimizeEnabled()) return game.i18n.localize("AIIMG.Gen.OutputOff");
  const o = outputOptsFromConfig(cfg);
  const edge = o.maxEdge ? `≤ ${o.maxEdge} px` : game.i18n.localize("AIIMG.Config.OutNoResize");
  return `${o.format.toUpperCase()} · ${edge} · ${Math.round(o.quality * 100)}%`;
}

/** Modal: opis, dodatkowe referencje, liczba wersji + Fast / Batch dla jednego dokumentu. */
export class GenerateDialog extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["aiimg-generate"],
    tag: "div",
    window: { title: "AIIMG.Gen.Title", icon: "fa-solid fa-wand-magic-sparkles", resizable: false },
    position: { width: 460, height: "auto" },
    actions: {
      runFast: GenerateDialog.#onFast,
      runBatch: GenerateDialog.#onBatch,
      openConfig: GenerateDialog.#onOpenConfig,
      cancelRun: GenerateDialog.#onCancel,
      errorAction: GenerateDialog.#onErrorAction,
      blockAction: GenerateDialog.#onBlockAction,
      addRefs: GenerateDialog.#onAddRefs,
      removeRef: GenerateDialog.#onRemoveRef,
      openHistory: GenerateDialog.#onOpenHistory
    }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/generate.hbs` }
  };

  /**
   * Open (or focus) the dialog for a document. `token` (UX F3): the placed TokenDocument when opened from the token HUD:
   * the run then targets the token (prototype + this placed token) by default.
   */
  static open(document, { token = null } = {}) {
    // An unsaved document has no uuid: the image would be paid for and then have nowhere to go.
    if (!document?.uuid || !document.id) {
      ui.notifications.warn(game.i18n.localize("AIIMG.Gen.Unsaved"));
      return null;
    }
    const key = document.uuid;
    const id = `${MODULE_ID}-generate-${key.replace(/[^A-Za-z0-9]/g, "-")}`;
    const existing = foundry.applications.instances.get(id);
    if (existing) {
      if (token && !existing.busy) { existing.token = token; existing.target = "token"; existing.render(); }
      existing.bringToFront?.();
      return existing;
    }
    const app = new this({ id, document, token });
    app.render({ force: true });
    return app;
  }

  /** @type {{uid:string, blob:Blob, name:string, url:string, purpose:string}[]} dodatkowe referencje tylko na to wywołanie (purpose "" = domyślne typu) */
  extraRefs = [];

  /** Różdżka przy opisie (Claude): stan cofnięcia i trwającego żądania, przeżywa re-render. */
  #enhance = createEnhanceStore();

  /** F9: the Teraz run in flight (abort + elapsed timer); `#detached` = the window was closed while it ran. */
  #runCtl = null;
  #runStart = 0;
  #tick = null;
  #detached = false;
  #lastMode = "fast";
  /** F24: what the buttons depend on besides the description (from the last render; the description is live). */
  #gate = null;

  constructor({ document, token = null, ...options }) {
    super(options);
    this.document = document;
    /** UX F3: a placed token (token HUD) and the target: "portrait" | "token" | "both" (actors only). */
    this.token = token;
    this.target = defaultTarget(document.documentName, { fromToken: !!token });
    this.description = "";
    this.busy = null; // "fast" | "batch" | null
    /** @type {null|{kind:string, title:string, hint:string, action:string, actionLabel:string, detail:string}} */
    this.error = null;
    const prefs = loadPrefs();
    // A type with saved settings starts from its own versions-per-run; otherwise the last count used.
    const key = resolveTypeKey(document);
    this.count = key && isConfigured(key)
      ? clampCount(getConfig(key).defaultCount)
      : Math.min(MAX_VERSIONS, Math.max(1, Math.floor(Number(prefs.count)) || 1));
    this.promptOpen = !!prefs.promptOpen;
    this.saveRef = false;
    // One-off override of the type's transparent background; starts from the type's own setting.
    this.transparent = !!(key && getConfig(key).transparent);
  }

  /** The image type of this run: the token sub-type for "token", the document's own type otherwise. */
  #typeKey() {
    return configKeyFor(resolveTypeKey(this.document), this.target);
  }

  /** Where the result goes: [{uuid, field, slot}] (portrait, prototype token, the placed token from the HUD). */
  #targets() {
    return resolveTargets(this.target, { uuid: this.document.uuid, documentName: this.document.documentName, tokenUuid: this.token?.uuid });
  }

  /** Overrides sent with this run (only for models that support them). */
  #overrides(cfg) {
    return supportsTransparent(cfg.provider, cfg.model) ? { transparent: this.transparent } : undefined;
  }

  get title() {
    return game.i18n.format("AIIMG.Gen.TitleFor", { name: this.document.name });
  }

  /** W6-D: sizes of the type's and the extra references as they will be sent, and the token/cost estimate. */
  async #refsInfo(cfg) {
    const ro = refOptsFor(cfg);
    const { inPrice } = estimateSettings();
    const L = (k) => game.i18n.localize(k);
    const typeM = await Promise.all((cfg.refs ?? []).map((p) => measureRef(p, { ...ro, purpose: purposeOverride(cfg, p) || ro.purpose })));
    const extra = await Promise.all(this.extraRefs.map(async (x) => {
      const m = await measureRef({ key: x.uid, blob: x.blob }, { ...ro, purpose: x.purpose || ro.purpose });
      const line = refLine(m, inPrice);
      return {
        uid: x.uid, url: x.url, name: x.name, text: line.text, warn: line.warn, tokens: m?.error ? null : m?.tokens ?? null,
        options: [{ id: "", label: game.i18n.format("AIIMG.RefPurpose.TypeDefault", { p: L(`AIIMG.RefPurpose.${ro.purpose}`) }), selected: !x.purpose },
          ...PURPOSE_IDS.map((id) => ({ id, label: `${L(`AIIMG.RefPurpose.${id}`)} · ${REF_PURPOSES[id]} px`, selected: id === x.purpose }))]
      };
    }));
    const typeTok = typeM.map((m) => (m?.error ? null : m?.tokens ?? null));
    const tiles = ro.rules === "openai";
    const sum = typeTok.reduce((a, t) => a + (t ?? 0), 0);
    let typeLine = "";
    if (typeM.length) {
      const sent = typeM.filter((m) => m && !m.error);
      const bytes = (k) => sent.reduce((a, m) => a + m[k].bytes, 0);
      typeLine = game.i18n.format("AIIMG.RefSize.TypeRefs", { n: typeM.length, before: fmtBytes(bytes("src")), after: fmtBytes(bytes("sent")) })
        + (tiles ? ` · ${game.i18n.format("AIIMG.RefSize.Tokens", { tok: sum, usd: fmtUsd(usd(sum, inPrice)) })}` : "");
    }
    return { extra, typeLine, tiles, refTokens: tiles ? [...typeTok, ...extra.map((e) => e.tokens)] : [] };
  }

  async _prepareContext() {
    const typeKey = this.#typeKey();
    const r = readiness(this.document, typeKey);
    const refsTotal = (r.cfg.refs?.length ?? 0) + this.extraRefs.length;
    const canTransparent = supportsTransparent(r.cfg.provider, r.cfg.model);
    const effCfg = canTransparent ? fitConfig({ ...r.cfg, transparent: this.transparent }) : r.cfg;
    // N4/F8: ONE price. The run's estimate exactly as the limits check it (same function, config and reference count);
    // the summary, the buttons and the limit refusal all show this number.
    const est = (mode) => estimateTotalInfo(this.document, { count: this.count, extraRefs: this.extraRefs.length, mode, cfg: effCfg, typeKey });
    const fastI = est("fast"), batchI = est("batch");
    const fast = fastI.cost, batch = batchI.cost;
    this.#gate = {
      hasKey: r.hasKey, provider: r.providerLabel, refsTotal, maxRefs: r.maxRefs, canBatch: r.canBatch,
      fastLimit: limitStatus(fast, { count: this.count, perRequest: fastI.perImage }),
      batchLimit: r.canBatch ? limitStatus(batch, { count: this.count, batch: true, perRequest: batchI.perImage }) : null
    };
    const F = (k, d) => game.i18n.format(k, d);
    const b = budgetSnapshot();
    const budget = [
      Number.isFinite(b.dailyCap) ? F("AIIMG.Gen.BudgetDay", { spent: fmtMoney(b.day), cap: fmtMoney(b.dailyCap) }) : F("AIIMG.Gen.BudgetDayNoCap", { spent: fmtMoney(b.day) }),
      Number.isFinite(b.monthlyCap) ? F("AIIMG.Gen.BudgetMonth", { spent: fmtMoney(b.month), cap: fmtMoney(b.monthlyCap) }) : F("AIIMG.Gen.BudgetMonthNoCap", { spent: fmtMoney(b.month) }),
      ...(b.committed > 0 ? [F("AIIMG.Gen.BudgetPending", { c: fmtMoney(b.committed) })] : [])
    ].join(" · ");
    // One source note when both numbers come from the same place; otherwise each number says its own.
    const showBatch = r.canBatch;
    const sameSource = !showBatch || (fastI.source === batchI.source && fastI.n === batchI.n);
    const prompt = buildPrompt(this.document, this.description, r.cfg);
    const ri = await this.#refsInfo(r.cfg);
    let breakdown = null;
    try { breakdown = costBreakdown(effCfg, { refTokens: ri.refTokens, count: this.count, mode: "fast" }); } catch { /* no table */ }
    // Tokens only: the breakdown's own dollar figures would be a second price next to the one on the buttons (N4).
    const tokensLine = breakdown ? F("AIIMG.Gen.TokensLine", { out: breakdown.outTokens ?? "?", refs: breakdown.refTokens ?? 0 }) : "";
    return {
      refTypeLine: ri.typeLine,
      refTiles: ri.tiles,
      breakdown,
      tokensLine,
      description: this.description,
      descId: `${this.id}-description`,
      prompt,
      promptChars: prompt.length,
      promptEmpty: !prompt.trim(),
      promptOpen: this.promptOpen,
      promptFromConfig: r.configured,
      refsExtraSeparate: refsTotal,
      cfg: r.cfg,
      providerLabel: r.providerLabel,
      modelLabel: r.modelLabel,
      configured: r.configured,
      hasKey: r.hasKey,
      canBatch: r.canBatch,
      noBatchTip: r.noBatchReason === "model" ? "AIIMG.Gen.NoBatchModelTip" : "AIIMG.Gen.NoBatchTip",
      busy: !!this.busy,
      busyFast: this.busy === "fast",
      busyBatch: this.busy === "batch",
      cancelling: !!this.#runCtl?.signal.aborted,
      batchDisabled: !r.canBatch || !!this.busy,
      fastDefault: r.cfg.defaultMode === "fast",
      batchDefault: r.cfg.defaultMode === "batch" && r.canBatch,
      fastOutcome: game.i18n.localize(`AIIMG.Gen.Outcome.${runOutcome("fast", this.count)}`),
      batchOutcome: game.i18n.localize(`AIIMG.Gen.Outcome.${r.canBatch ? runOutcome("batch", this.count) : "noBatch"}`),
      // F29: what the version count means, in plain words, right under it
      versionsNote: game.i18n.localize(this.count === 1 ? "AIIMG.Gen.VersionsNote.one" : "AIIMG.Gen.VersionsNote.many"),
      // UX F3: Portret / Token / Oba for actors
      targets: targetChoices(this.document.documentName).length > 1
        ? targetChoices(this.document.documentName).map((id) => ({ id, label: game.i18n.localize(`AIIMG.Target.${id}`), checked: id === this.target }))
        : null,
      targetNote: this.#targetNote(r),
      canHistory: hasHistory(this.document) || hasHistory(this.token),
      budget,
      error: this.error,
      extraRefs: ri.extra,
      refsTotal,
      maxRefs: r.maxRefs,
      refsOver: refsTotal > r.maxRefs,
      count: this.count,
      maxVersions: MAX_VERSIONS,
      estFast: upTo(fast),
      estBatch: r.canBatch ? upTo(batch) : "",
      estTag: sameSource ? sourceTag(fastI.source, fastI.n) : "",
      estFastTag: sameSource ? "" : sourceTag(fastI.source, fastI.n),
      estBatchTag: sameSource ? "" : sourceTag(batchI.source, batchI.n),
      outputSummary: outputSummary(effCfg),
      canTransparent,
      transparent: canTransparent && this.transparent,
      maxMb: MAX_EXTRA_REF_BYTES / 1048576,
      canSaveRef: game.user.isGM && !!resolveTypeKey(this.document) && this.extraRefs.length > 0,
      saveRef: this.saveRef
    };
  }

  /** One line under the target choice: what gets replaced and which settings the run uses. */
  #targetNote(r) {
    if (this.document.documentName !== "Actor") return "";
    const L = (k, d) => game.i18n.format(k, d ?? {});
    const where = L(`AIIMG.Target.Note.${this.target}${this.token && this.target !== "portrait" ? "Placed" : ""}`);
    const cfgNote = this.target === "token" ? L(r.derivedToken ? "AIIMG.Target.Derived" : "AIIMG.Target.OwnConfig") : "";
    return [where, cfgNote].filter(Boolean).join(" ");
  }

  #paste = (ev) => {
    // Only the window the user is working in takes a pasted image (two open dialogs would both get it).
    const active = document.activeElement;
    const inside = !!this.element?.contains(active);
    const focusFree = !active || active === document.body;
    if (!inside && !(focusFree && ui.activeWindow === this)) return;
    const files = [...(ev.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"));
    if (!files.length) return;
    ev.preventDefault();
    this.#addFiles(files);
  };

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    document.addEventListener("paste", this.#paste);
    const el = this.element;
    el.addEventListener("dragover", (ev) => {
      if ([...(ev.dataTransfer?.types ?? [])].includes("Files")) { ev.preventDefault(); el.classList.add("aiimg-dragging"); }
    });
    el.addEventListener("dragleave", (ev) => {
      if (ev.target === el || !el.contains(ev.relatedTarget)) el.classList.remove("aiimg-dragging");
    });
    el.addEventListener("drop", (ev) => {
      el.classList.remove("aiimg-dragging");
      const files = [...(ev.dataTransfer?.files ?? [])].filter((f) => f.type.startsWith("image/"));
      if (!files.length) return;
      ev.preventDefault();
      ev.stopPropagation();
      this.#addFiles(files);
    });
  }

  _onClose(options) {
    super._onClose?.(options);
    // F9: closing does not stop a run; its outcome arrives as a notification.
    if (this.busy) {
      this.#detached = true;
      ui.notifications.info(game.i18n.format("AIIMG.Gen.KeepsRunning", { name: esc(this.document.name) }));
    }
    document.removeEventListener("paste", this.#paste);
    for (const r of this.extraRefs) URL.revokeObjectURL(r.url);
    resetEnhance(this.#enhance);
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    const el = this.element;
    el.querySelector("textarea[name=description]")
      ?.addEventListener("input", (ev) => { this.description = ev.target.value; this.#refreshPrompt(); this.#refreshBlockers(); });
    mountEnhance(this.#enhance, {
      textarea: el.querySelector("textarea[name=description]"),
      slot: el.querySelector("[data-role=enhance]"),
      statusEl: el.querySelector("[data-role=enhanceStatus]"),
      disabled: !!this.busy,
      // Ta sama etykieta typu co w szufladzie testu („Superhero”), nie wewnętrzny klucz („invincible.Actor.superhero”).
      getContext: () => {
        const key = resolveTypeKey(this.document);
        const label = key ? detectImageTypes().find((t) => t.key === key)?.label : null;
        return { name: this.document.name, type: label || this.document.documentName };
      }
    });
    el.querySelector("details.aiimg-prompt")?.addEventListener("toggle", (ev) => {
      this.promptOpen = ev.target.open;
      savePrefs({ promptOpen: this.promptOpen });
    });
    el.querySelector("[data-action=copyPrompt]")?.addEventListener("click", async (ev) => {
      ev.preventDefault();
      try {
        await navigator.clipboard.writeText(this.#currentPrompt());
        ui.notifications.info(game.i18n.localize("AIIMG.Gen.PromptCopied"));
      } catch { ui.notifications.warn(game.i18n.localize("AIIMG.Gen.PromptCopyFailed")); }
    });
    el.querySelector("input[name=count]")?.addEventListener("change", (ev) => {
      this.count = Math.min(MAX_VERSIONS, Math.max(1, Math.floor(Number(ev.target.value)) || 1));
      savePrefs({ count: this.count });
      this.render();
    });
    el.querySelectorAll("input[name=target]").forEach((inp) => inp.addEventListener("change", (ev) => {
      if (!ev.target.checked) return;
      this.target = ev.target.value;
      this.render(); // price, size, prompt and the summary follow the target's settings
    }));
    el.querySelector("input[name=transparent]")?.addEventListener("change", (ev) => { this.transparent = ev.target.checked; this.render(); });
    el.querySelector("input[name=saveRef]")?.addEventListener("change", (ev) => { this.saveRef = ev.target.checked; });
    el.querySelectorAll("select[data-ref-purpose]").forEach((sel) => sel.addEventListener("change", () => {
      const x = this.extraRefs.find((r) => r.uid === sel.dataset.uid);
      if (!x) return;
      x.purpose = sel.value;
      const uid = x.uid;
      this.render().then(() => this.element?.querySelector(`select[data-ref-purpose][data-uid="${uid}"]`)?.focus());
    }));
    el.querySelector("input[name=refFiles]")?.addEventListener("change", (ev) => {
      this.#addFiles([...ev.target.files]);
      ev.target.value = "";
    });
    this.#refreshBlockers();
    this.#updateElapsed();
  }

  /** Reasons the buttons are off right now (F24). Live: the description changes without a re-render. */
  #blockers() {
    const g = this.#gate;
    if (!g) return { fast: [], batch: [] };
    const common = runBlockers({
      hasKey: g.hasKey, description: this.description, prompt: this.#currentPrompt(),
      refsTotal: g.refsTotal, maxRefs: g.maxRefs
    });
    const withLimit = (info) => (info ? [...common, { id: "limit", action: "openLimits", info }] : common);
    return { fast: withLimit(g.fastLimit), batch: withLimit(g.batchLimit) };
  }

  /** Text of one blocker. */
  #blockText(b) {
    const g = this.#gate;
    const L = (k) => game.i18n.localize(k);
    if (b.id === "noKey") return game.i18n.format(game.user.isGM ? "AIIMG.Gen.Block.noKey" : "AIIMG.Gen.Block.noKeyPlayer", { provider: g.provider });
    if (b.id === "tooManyRefs") return game.i18n.format("AIIMG.Gen.Block.tooManyRefs", { total: g.refsTotal, max: g.maxRefs });
    if (b.id === "limit") return limitMessage(b.info) + (game.user.isGM ? "" : ` ${L("AIIMG.Gen.LimitsNoAccess")}`);
    return L(`AIIMG.Gen.Block.${b.id}`);
  }

  /** F24: Teraz / Batch are off with the reason next to them (and in the tooltip); no click, no log row. */
  #refreshBlockers() {
    const el = this.element;
    if (!el || this.busy) return;
    const { fast, batch } = this.#blockers();
    const set = (action, list) => {
      const btn = el.querySelector(`button[data-action=${action}]`);
      const wrap = btn?.closest("[data-role=btnwrap]");
      if (!btn || !wrap) return;
      if (action === "runBatch" && !this.#gate?.canBatch) return; // stays off with its own "no batch" tooltip
      btn.disabled = list.length > 0;
      if (list.length) wrap.dataset.tooltip = list.map((b) => this.#blockText(b)).join(" ");
      else delete wrap.dataset.tooltip;
    };
    set("runFast", fast);
    set("runBatch", batch);
    // One reason line per cause (Teraz's, plus a limit that stops only Batch), each with at most one action button.
    const box = el.querySelector("[data-role=block]");
    if (!box) return;
    const all = [...fast, ...(this.#gate?.canBatch ? batch.filter((b) => b.id === "limit") : [])];
    const seen = new Set();
    box.replaceChildren();
    for (const b of all) {
      const text = this.#blockText(b);
      if (seen.has(text)) continue;
      seen.add(text);
      const p = document.createElement("p");
      p.className = "aiimg-block-line";
      const icon = document.createElement("i");
      icon.className = "fa-solid fa-circle-info";
      icon.setAttribute("aria-hidden", "true");
      const span = document.createElement("span");
      span.className = "aiimg-block-text";
      span.textContent = text;
      p.append(icon, span);
      if (b.action && game.user.isGM) {
        const act = document.createElement("button");
        act.type = "button";
        act.className = "aiimg-block-act";
        act.dataset.action = "blockAction";
        act.dataset.do = b.action;
        act.textContent = game.i18n.localize(b.action === "openKeys" ? "AIIMG.Gen.OpenKeys" : "AIIMG.Gen.OpenLimits");
        p.append(act);
      }
      box.append(p);
    }
    box.hidden = !box.childElementCount;
  }

  /** F9: elapsed time of a Teraz run, updated in place. */
  #updateElapsed() {
    const span = this.element?.querySelector("[data-role=elapsed]");
    if (span && this.#runStart) span.textContent = game.i18n.format("AIIMG.Gen.Running", { time: mmss(Date.now() - this.#runStart) });
  }

  #currentPrompt() {
    return buildPrompt(this.document, this.description, readiness(this.document, this.#typeKey()).cfg);
  }

  /** Update the Final prompt block in place (no re-render: keeps focus, caret and uploaded refs). */
  #refreshPrompt() {
    const el = this.element;
    const pre = el?.querySelector(".aiimg-prompt-text");
    if (!pre) return;
    const prompt = this.#currentPrompt();
    pre.textContent = prompt;
    const chars = el.querySelector(".aiimg-prompt-chars");
    if (chars) chars.textContent = game.i18n.format("AIIMG.Gen.PromptChars", { n: prompt.length });
    el.querySelector(".aiimg-prompt-empty")?.toggleAttribute("hidden", !!prompt.trim());
  }

  #addFiles(files) {
    const maxBytes = MAX_EXTRA_REF_BYTES;
    const rejected = [];
    for (const f of files) {
      if (!f.type.startsWith("image/")) { rejected.push(f.name); continue; }
      if (f.size > maxBytes) { rejected.push(`${f.name} (>${maxBytes / 1048576} MB)`); continue; }
      this.extraRefs.push({ uid: foundry.utils.randomID(), blob: f, name: f.name || "pasted", url: URL.createObjectURL(f), purpose: "" });
    }
    if (rejected.length) ui.notifications.warn(game.i18n.format("AIIMG.Gen.RefsRejected", { files: rejected.join(", ") }));
    return this.render();
  }

  async #run(mode) {
    if (this.busy) return;
    this.#lastMode = mode;
    // F24: the buttons are off for these; a stray click (keyboard, stale render) does nothing and logs nothing.
    if (this.#blockers()[mode === "batch" ? "batch" : "fast"].length) return this.#refreshBlockers();
    cancelEnhance(this.#enhance); // generujemy z tym, co jest w polu; trwające ulepszanie przerywamy (cofnięcie zostaje)
    this.error = null;
    const refs = this.extraRefs.map((r) => r.blob);
    const extraRefPurposes = this.extraRefs.map((r) => r.purpose || "");
    const refsFiles = this.saveRef ? [...refs] : [];
    const count = this.count;
    const typeKey = this.#typeKey();
    const targets = this.#targets();
    const overrides = this.#overrides(readiness(this.document, typeKey).cfg);
    const name = esc(this.document.name);
    this.busy = mode;
    this.#detached = false;
    if (mode === "fast") {
      this.#runCtl = new AbortController();
      this.#runStart = Date.now();
      this.#tick = setInterval(() => this.#updateElapsed(), 1000);
    }
    const signal = this.#runCtl?.signal;
    await this.render();
    try {
      if (mode === "fast") {
        // Owner decision B: nothing is applied unseen. One version opens as a preview next to the current image
        // (Use / Discard / Again); more versions open the picker. "Use" keeps the old image in the history.
        const description = this.description;
        const res = await generateCandidates(this.document, description, { count, extraRefs: refs, extraRefPurposes, overrides, signal, typeKey });
        if (res.failed.length) {
          const d = describeError({ message: res.failed[0].error });
          ui.notifications.warn(game.i18n.format("AIIMG.Gen.SomeFailed", { failed: res.failed.length, total: count, error: esc(d.title) }));
        }
        PickApp.open({
          document: this.document, candidates: res.candidates, meta: res.meta, source: "memory", targets,
          regenerate: () => generateCandidates(this.document, description, { count, extraRefs: refs, extraRefPurposes, overrides, typeKey })
        });
      } else {
        await runBatch(this.document, this.description, { count, extraRefs: refs, extraRefPurposes, overrides, typeKey, targets });
        ui.notifications.info(game.i18n.format(count > 1 ? "AIIMG.Gen.QueuedMany" : "AIIMG.Gen.Queued", { name, n: count }));
      }
      savePrefs({ count: this.count });
      await this.#persistRefs(refsFiles);
      this.#endRun();
      return this.#detached ? undefined : this.close();
    } catch (e) {
      console.error(`${MODULE_ID} |`, e);
      this.#endRun();
      const d = describeError(e);
      if (this.#detached) {
        // F9: the window is gone, so the outcome becomes a notification instead of an inline box nobody sees.
        if (d.kind === "cancelled") ui.notifications.info(game.i18n.format("AIIMG.Gen.CancelledFor", { name }));
        else ui.notifications.error(game.i18n.format("AIIMG.Gen.FailedFor", { name, title: esc(d.title), hint: esc(d.hint || d.detail) }));
        return;
      }
      // Shown inline in the dialog (it stays open), so no toast with the same text.
      this.error = d;
      return this.render();
    }
  }

  #endRun() {
    clearInterval(this.#tick);
    this.#tick = null;
    this.#runCtl = null;
    this.#runStart = 0;
    this.busy = null;
  }

  /** After a successful run: upload the extra references to _refs/ and append them to the type config. */
  async #persistRefs(files) {
    if (!files.length || !game.user.isGM) return;
    // the run's own type; a token that still borrows the portrait's settings keeps them there (no frozen copy)
    const own = this.#typeKey();
    const key = own && readiness(this.document, own).derivedToken ? portraitKeyOf(own) : own;
    if (!key) return;
    try {
      const paths = [];
      for (const f of files) paths.push(await saveRefFile(f, key));
      const cfg = getConfig(key);
      await setConfig(key, { ...cfg, refs: [...new Set([...cfg.refs, ...paths])] });
      ui.notifications.info(game.i18n.format("AIIMG.Gen.RefsSaved", { n: paths.length }));
    } catch (e) {
      console.error(`${MODULE_ID} |`, e);
      ui.notifications.warn(game.i18n.format("AIIMG.Gen.RefsSaveFailed", { error: esc(redact(e.message, 500)) }));
    }
  }

  static #onFast() { return this.#run("fast"); }
  static #onBatch() { return this.#run("batch"); }
  /** F13: open the settings on THIS document's type. */
  static #onOpenConfig() { ImageConfigApp.open({ typeKey: this.#typeKey() }); }

  /** UX phase 1: the last versions of this document's images (portrait, token), any one restorable. */
  static async #onOpenHistory() {
    const { HistoryApp } = await import("./history-app.mjs");
    HistoryApp.open(this.document, { token: this.token });
  }

  /** F9: stop waiting for the Teraz run (the provider may still bill a request already sent). */
  static #onCancel(event, target) {
    if (!this.#runCtl || this.#runCtl.signal.aborted) return;
    this.#runCtl.abort();
    target.disabled = true;
    target.textContent = game.i18n.localize("AIIMG.Gen.Cancelling");
  }

  /** The one next step of an error box (F11/I-12). */
  static #onErrorAction() {
    const act = this.error?.action;
    if (act === "retry") return this.#run(this.#lastMode);
    return this.#doAction(act);
  }

  static #onBlockAction(event, target) { return this.#doAction(target.dataset.do); }

  async #doAction(act) {
    if (act === "openKeys") {
      const { openKeys } = await import("./keys-app.mjs");
      return openKeys();
    }
    if (act === "openLimits") return openLimitSettings();
    if (act === "editDescription") {
      const ta = this.element?.querySelector("textarea[name=description]");
      ta?.focus();
      ta?.select();
    }
  }

  static #onAddRefs() { this.element.querySelector("input[name=refFiles]")?.click(); }
  static #onRemoveRef(event, target) {
    const i = this.extraRefs.findIndex((r) => r.uid === target.dataset.uid);
    if (i < 0) return;
    URL.revokeObjectURL(this.extraRefs[i].url);
    this.extraRefs.splice(i, 1);
    return this.render();
  }
}
