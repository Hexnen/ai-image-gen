import { MODULE_ID } from "./constants.mjs";
import { optimizeEnabled, outputOptsFromConfig, fmtBytes } from "./optimize.mjs";
import { redact } from "./redact.mjs";
import { reasonSentence } from "./reason-text.mjs";
import {
  readiness, runBatch, generateCandidates, estimateTotalInfo, buildPrompt, effectiveConfig, MAX_VERSIONS, MAX_EXTRA_REF_BYTES,
  loadRefs, subjectOf, sheetSendEdge
} from "./generate-flow.mjs";
import { pickCurrentImage, SUBJECT_PURPOSE } from "./current-ref.mjs";
import { sheetFor } from "./charref/charref-flow.mjs";
import { sourceTag } from "./cost-learning.mjs";
import { ImageConfigApp } from "./config-app.mjs";
import { PickApp } from "./pick-app.mjs";
import { saveRefFile } from "./save-image.mjs";
import { resolveTypeKey, detectImageTypes } from "./image-types.mjs";
import { getConfig, setConfig, isConfigured, clampCount, sizePresetsFor } from "./config-store.mjs";
import { supportsTransparent, supportsBatchFor, noBatchReason, PROVIDERS, listModels, modelCaps } from "./providers/index.mjs";
import { getKey } from "./settings.mjs";
import { tierChoice, kindOfTypeKey, TIERS } from "./tiers.mjs";
import {
  initialChoices, tierOverrides, choiceOverrides, rememberDescription, initialDescription, templateUsesName, runButton, tierPriceNotes
} from "./generate-choices.mjs";
import { gcd } from "./aspect.mjs";
import { createEnhanceStore, mountEnhance, resetEnhance, cancelEnhance } from "./enhance/ui.mjs";
import { refOptsFor, purposeOverride, measureRef, refLine, costBreakdown, estimateSettings, fmtUsd } from "./ref-convert.mjs";
import { PURPOSE_IDS, REF_PURPOSES, usd } from "./image-cost.mjs";
import { limitStatus, limitMessage, openLimitSettings } from "./limits.mjs";
import { moneyMeterHTML } from "./ui-kit/index.mjs";
import { liveWallet } from "./ui-kit/live.mjs";
import { runBlockers, runOutcome, classifyError, fmtMoney } from "./gen-rules.mjs";
import { targetChoices, defaultTarget, resolveTargets, configKeyFor, portraitKeyOf } from "./history-core.mjs";
import { hasHistory } from "./history.mjs";
import { pipelineApplies, planFor, pipelineSettings } from "./pipeline/pipeline-run.mjs";
import { chainPrice, approvalOf, STEPS as PIPE_STEPS } from "./pipeline/pipeline-core.mjs";
import { figureReference } from "./background/background-core.mjs";
import { genPrep } from "./keycut/keycut-core.mjs";
import { currentImageProblem } from "./current-ref.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;

const PREFS_KEY = `${MODULE_ID}.dialogPrefs`;
const loadPrefs = () => {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY)) ?? {}; } catch { return {}; }
};
const savePrefs = (p) => {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...p })); } catch { /* storage unavailable */ }
};
/** UX phase 2: what was used last time for one image type (tier, timing, versions, a custom model). */
const typePrefs = (key) => loadPrefs().byType?.[key] ?? {};
const saveTypePrefs = (key, p) => {
  if (!key) return;
  const all = loadPrefs().byType ?? {};
  savePrefs({ byType: { ...all, [key]: { ...(all[key] ?? {}), ...p } } });
};
/** UX F15: the last description per document (client storage: no document write, nothing for players to see). */
const DESC_KEY = `${MODULE_ID}.descriptions`;
const loadDescs = () => {
  try { return JSON.parse(localStorage.getItem(DESC_KEY)) ?? {}; } catch { return {}; }
};
const saveDesc = (uuid, text) => {
  try { localStorage.setItem(DESC_KEY, JSON.stringify(rememberDescription(loadDescs(), uuid, text))); } catch { /* storage unavailable */ }
};

const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));
/** The one price of a run (the same number the limits check), as "do ~$0.040". */
const upTo = (v) => (v > 0 ? game.i18n.format("AIIMG.Gen.UpTo", { usd: fmtMoney(v) }) : "?");
/** "3 wersje" / "5 wersji": the key's .one/.few/.many/.other form for n in the client language. */
const plural = (base, n) => {
  let form = "other";
  try { form = new Intl.PluralRules(game.i18n.lang).select(n); } catch { /* unknown locale */ }
  const key = game.i18n.has(`${base}.${form}`) ? `${base}.${form}` : `${base}.other`;
  return game.i18n.format(key, { n });
};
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
  return {
    kind, action, hint, detail, title: L(`AIIMG.Err.${kind}.Title`), actionLabel: action ? L(`AIIMG.Err.${kind}.Action`) : "",
    limitWhich: e?.info?.which ?? "" // R-2: which limit refused, for "Otwórz limity"
  };
}

/** Jak zapiszemy wynik (Output z konfiguracji typu): format, limit boku, jakość. */
function outputSummary(cfg) {
  if (!optimizeEnabled()) return game.i18n.localize("AIIMG.Gen.OutputOff");
  const o = outputOptsFromConfig(cfg);
  const edge = o.maxEdge ? `≤ ${o.maxEdge} px` : game.i18n.localize("AIIMG.Config.OutNoResize");
  return `${o.format.toUpperCase()} · ${edge} · ${Math.round(o.quality * 100)}%`;
}

/**
 * UX phase 2: one document, four decisions in view (target, description, quality tier, timing) and one main button that
 * says the price and what happens next; model, quality, size, versions, references and the prompt sit in "Więcej opcji".
 */
export class GenerateDialog extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["aiimg-generate"],
    tag: "div",
    window: { title: "AIIMG.Gen.Title", icon: "fa-solid fa-wand-magic-sparkles", resizable: false },
    position: { width: 460, height: "auto" },
    actions: {
      run: GenerateDialog.#onRun,
      openConfig: GenerateDialog.#onOpenConfig,
      openPipeConfig: GenerateDialog.#onOpenPipeConfig,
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
  static open(document, { token = null, target = null, description = "", fresh = false } = {}) {
    // An unsaved document has no uuid: the image would be paid for and then have nowhere to go.
    if (!document?.uuid || !document.id) {
      ui.notifications.warn(game.i18n.localize("AIIMG.Gen.Unsaved"));
      return null;
    }
    const key = document.uuid;
    const id = `${MODULE_ID}-generate-${key.replace(/[^A-Za-z0-9]/g, "-")}`;
    const existing = foundry.applications.instances.get(id);
    // UX phase 4: the readiness board opens the dialog at a slot (portrait / token); bugfix H-01: "Ponów" opens it at
    // the failed job's slot (and its placed token), so a token retry never lands on the portrait
    const okTarget = target && targetChoices(document.documentName).includes(target) ? target : null;
    if (existing) {
      // the character flow (chargen "Dalej"): a sheet description the GM has not typed over replaces the field
      if (!existing.busy && description && !existing.descEdited) { existing.description = description; existing.descOrigin = "sheet"; existing.render(); }
      if (!existing.busy && (token || okTarget)) {
        if (token) existing.token = token;
        existing.#setTarget(okTarget ?? "token");
        existing.render();
      }
      existing.bringToFront?.();
      return existing;
    }
    // the slot is known before the first choices are made: they are that slot's type's remembered ones
    const app = new this({ id, document, token, target: okTarget, presetDescription: description, fresh });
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

  constructor({ document, token = null, target = null, presetDescription = "", fresh = false, ...options }) {
    super(options);
    this.doc = document;
    /** UX F3: a placed token (token HUD) and the target: "portrait" | "token" | "both" (actors only). */
    this.token = token;
    this.target = target && targetChoices(document.documentName).includes(target) ? target : defaultTarget(document.documentName, { fromToken: !!token });
    this.busy = null; // "fast" | "batch" | null
    /** @type {null|{kind:string, title:string, hint:string, action:string, actionLabel:string, detail:string}} */
    this.error = null;
    const prefs = loadPrefs();
    this.promptOpen = !!prefs.promptOpen;
    this.moreOpen = !!prefs.moreOpen;
    this.saveRef = false;
    // UX F15: the description used last time for this document; else its name (unless the template adds the name itself)
    const remembered = loadDescs()[document.uuid];
    const tpl = getConfig(this.#typeKey()).promptTemplate;
    this.description = initialDescription({ remembered, name: document.name, template: tpl });
    this.descOrigin = remembered?.t ? "remembered" : this.description ? "name" : "";
    // 2026-11-30 character flow: a description built from the sheet (chargen "Dalej: portret, token i popiersie")
    if (presetDescription) { this.description = String(presetDescription); this.descOrigin = "sheet"; }
    this.fresh = !!fresh;
    this.#startChoices({ keepCount: false });
  }

  /** Did the GM type in the description (the character flow then never replaces it)? */
  get descEdited() { return this.#descEdited; }

  /**
   * D2 (2026-11-30): the first portrait of a new character is always "Teraz" (preview), whatever the type remembers;
   * the remembered timing is not overwritten by it. New = opened from the chargen flow, or a portrait with no history
   * still on a default icon.
   */
  #firstPortrait() {
    if (this.target !== "portrait" || this.doc.documentName !== "Actor") return false;
    if (this.fresh) return true;
    const defaults = [globalThis.CONST?.DEFAULT_TOKEN, this.doc.constructor?.DEFAULT_ICON];
    return !hasHistory(this.doc) && currentImageProblem(this.doc.img, { defaults }) !== "";
  }

  /** The pipeline row's switches of this run (null = no pipeline for this target). */
  #pipeRow = null;
  #pipeKey = "";

  /** Start (or keep) the row for this run's type: the type's switches, all off when the type does not run it by itself. */
  #pipeRowFor(typeKey) {
    if (this.target !== "portrait" || !pipelineApplies(this.doc, typeKey)) { this.#pipeRow = null; this.#pipeKey = ""; return null; }
    if (this.#pipeKey !== typeKey || !this.#pipeRow) {
      const s = pipelineSettings(typeKey);
      this.#pipeRow = { cutout: s.auto && s.cutout, depth: s.auto && s.depth, background: s.auto && s.background, token: s.auto && s.token === "crop", bust: s.auto && s.bust };
      this.#pipeKey = typeKey;
    }
    return this.#pipeRow;
  }

  /** UX F15: the user typed in the description (it is then remembered on close, run or not). */
  #descEdited = false;

  /**
   * UX phase 2: tier, timing and versions for this run's image type, from what was used last time for the type (or the
   * tier its own settings already are). Called on open and when the target (so the type) changes; the description stays.
   */
  #startChoices({ keepCount = true } = {}) {
    const key = this.#typeKey();
    const cfg = getConfig(key);
    const lastCount = Math.floor(Number(loadPrefs().count)) || 1;
    const start = initialChoices({
      saved: typePrefs(key), cfg, choices: this.#tierChoices(key),
      typeCount: key && isConfigured(key) ? clampCount(cfg.defaultCount) : null, lastCount, maxCount: MAX_VERSIONS,
      batchFor: supportsBatchFor,
      // R-1: a remembered tier that needs a key this browser lacks is not the silent start (the type's own settings are)
      usable: (c) => !!getKey(c.provider)
    });
    this.tier = start.tier;
    /** R-1: the remembered tier that could not run and was replaced by the type's settings ("" = none). */
    this.fellBack = start.fellBack;
    this.mode = start.mode;
    /** D2: "Teraz" forced for this run (the type's remembered timing stays as it was). */
    this.modeForced = false;
    if (this.mode === "batch" && this.#firstPortrait()) { this.mode = "fast"; this.modeForced = true; }
    this.custom = start.custom;
    if (!keepCount) this.count = start.count;
    /** One-off size for this run ({width, height}) or null = the model's size from the type. */
    this.size = null;
    // One-off override of the type's transparent background; starts from the type's own setting.
    this.transparent = !!cfg.transparent;
    /** The current image sent as the subject: off until chosen, then remembered per image type (dev/current-ref-notes.md). */
    this.useCurrent = !!typePrefs(key).currentRef;
    /** The character sheet (Karta postaci) as the subject reference: ON when the actor has one, unless switched off for this type. */
    this.useSheet = typePrefs(key).sheetRef !== false;
  }

  /** The actor's character sheet in use ("" = none, or "use in generation" off in its window). */
  #sheet() {
    return sheetFor(this.doc);
  }

  /** Does this run send the character sheet? */
  #sheetOn(sheet = this.#sheet()) {
    return this.useSheet && !!sheet;
  }

  /** The document's current image for this target ({src, slot, problem}; src "" = nothing usable to send). */
  #current() {
    const defaults = [globalThis.CONST?.DEFAULT_TOKEN, this.doc.constructor?.DEFAULT_ICON];
    return pickCurrentImage(this.doc, this.target, { token: this.token, defaults });
  }

  /** Does this run send the current image? (chosen and there is one) */
  #subjectOn(cur = this.#current()) {
    return this.useCurrent && !!cur.src;
  }

  /** Images this run adds besides the type's references: the extra ones and the current image. */
  #extraCount(cur) {
    return this.extraRefs.length + (this.#subjectOn(cur) ? 1 : 0) + (this.#sheetOn() ? 1 : 0);
  }

  /** The image type of this run: the token sub-type for "token", the document's own type otherwise. */
  #typeKey() {
    return configKeyFor(resolveTypeKey(this.doc), this.target);
  }

  /** Where the result goes: [{uuid, field, slot}] (portrait, prototype token, the placed token from the HUD). */
  #targets() {
    return resolveTargets(this.target, { uuid: this.doc.uuid, documentName: this.doc.documentName, tokenUuid: this.token?.uuid });
  }

  /** {draft, good, best}: model and quality of each tier for this type (tiers.mjs, world overrides included). */
  #tierChoices(key = this.#typeKey()) {
    const base = getConfig(key);
    const kind = kindOfTypeKey(key);
    return Object.fromEntries(TIERS.map((t) => [t, tierChoice(kind, t, { base })]));
  }

  /**
   * Overrides sent with this run: the tier's (or the custom) model and quality, a one-off size, and the transparent
   * background where the resulting model takes it. `tier` (optional) = the overrides another tier would give.
   */
  #overrides(tier = this.tier) {
    const key = this.#typeKey();
    const ov = { ...tierOverrides(tier, this.#tierChoices(key), tier === this.tier ? this.custom : {}), ...(this.size ?? {}) };
    const c = effectiveConfig(key, ov);
    if (supportsTransparent(c.provider, c.model)) ov.transparent = this.transparent;
    // phase 3 (§5): a run whose pipeline cuts the figure out is painted on a key colour (buildPrompt adds it from
    // cfg.keyBg) or, for a model that takes it and a type set so, asks for the model's own transparent background
    const prep = this.#genPrep(key, c);
    if (prep.prep === "key") ov.keyBg = prep.key;
    else if (prep.prep === "alpha") { ov.transparent = true; ov.alphaBg = true; }   // D12: + the isolated-figure prompt
    return ov;
  }

  /** Phase 3: what this run's generation gets (keycut-core genPrep) for the config `c` it would use. */
  #genPrep(key, c) {
    const row = this.#pipeRowFor(key);
    const s = row ? pipelineSettings(key) : null;
    let avoid = [];
    try { avoid = this.doc.getFlag?.(MODULE_ID, "keyAvoid") ?? []; } catch { avoid = []; }
    return genPrep({
      mode: s?.genBg, applies: !!row, cutoutOn: !!row?.cutout, fast: this.#effMode(c) === "fast",
      canTransparent: supportsTransparent(c.provider, c.model), keyChoice: s?.keyColour,
      text: `${this.doc.name ?? ""} ${this.description ?? ""}`, avoid
    });
  }

  /** The timing this run really uses: "Taniej, później" only when the model has a Batch API. */
  #effMode(cfg) {
    return this.mode === "batch" && supportsBatchFor(cfg.provider, cfg.model) ? "batch" : "fast";
  }

  get title() {
    return game.i18n.format("AIIMG.Gen.TitleFor", { name: this.doc.name });
  }

  /** W6-D: sizes of the type's and the extra references as they will be sent, and the token/cost estimate. */
  async #refsInfo(cfg, cur = null) {
    const ro = refOptsFor(cfg);
    const subjM = cur?.src ? await measureRef(cur.src, { ...ro, purpose: SUBJECT_PURPOSE }) : null;
    const sheetPath = this.#sheet();
    const sheetM = sheetPath ? await measureRef(sheetPath, { ...ro, purpose: SUBJECT_PURPOSE, edge: sheetSendEdge(this.doc) }) : null;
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
    const subject = subjM ? { ...refLine(subjM, inPrice), tokens: subjM.error ? null : subjM.tokens ?? null } : null;
    const subjTok = subject && this.#subjectOn(cur) ? [subject.tokens] : [];
    const sheet = sheetM ? { ...refLine(sheetM, inPrice), tokens: sheetM.error ? null : sheetM.tokens ?? null } : null;
    const sheetTok = sheet && this.#sheetOn(sheetPath) ? [sheet.tokens] : [];
    return { extra, typeLine, tiles, subject, sheet, refTokens: tiles ? [...subjTok, ...sheetTok, ...typeTok, ...extra.map((e) => e.tokens)] : [] };
  }

  /** Model label and the quality word of a config ("GPT Image 2.5 Flare · Niska" / "Nano Banana 2 · 1K"). */
  #choiceText(c) {
    const model = listModels(c.provider).find((m) => m.id === c.model)?.label ?? c.model;
    const q = c.provider === "openai" ? game.i18n.localize(`AIIMG.Quality.${c.quality}`) : c.provider === "gemini" ? c.imageSize : "";
    return [model, q].filter(Boolean).join(" · ");
  }

  async _prepareContext() {
    const typeKey = this.#typeKey();
    const ov = this.#overrides();
    const r = readiness(this.doc, typeKey, ov);
    const effCfg = r.cfg; // the config this run really uses (tier / custom model, size, transparent), fitted to the model
    const cur = this.#current();
    const subjectOn = this.#subjectOn(cur);
    const extraCount = this.#extraCount(cur);
    const refsTotal = (effCfg.refs?.length ?? 0) + extraCount;
    const canTransparent = supportsTransparent(effCfg.provider, effCfg.model);
    const mode = this.#effMode(effCfg);
    // N4/F8: ONE price. Every number here is estimateTotalInfo (estimateInfo().limit), the amount the limits check, for
    // exactly the config the run would use: the tiers, the timings and the main button never disagree.
    const est = (m, cfg = effCfg) => estimateTotalInfo(this.doc, { count: this.count, extraRefs: extraCount, mode: m, cfg, typeKey });
    const runI = est(mode);
    const fastI = mode === "fast" ? runI : est("fast");
    const batchI = r.canBatch ? (mode === "batch" ? runI : est("batch")) : null;
    // 2026-11-30 pipeline row: what runs after "Użyj tej" and the price of its paid steps (approved with this button)
    const pipe = await this.#pipeContext(typeKey, effCfg, mode);
    const chainUsd = mode === "fast" ? pipe?.chain ?? 0 : 0;
    this.#gate = {
      hasKey: r.hasKey, provider: r.providerLabel, refsTotal, maxRefs: r.maxRefs, canBatch: r.canBatch, mode,
      template: effCfg.promptTemplate,
      // decision 7: the limits are checked for the whole chain before anything starts
      limit: limitStatus(runI.cost + chainUsd, { count: this.count, ...(mode === "batch" ? { batch: true } : {}), perRequest: runI.perImage })
    };
    const L = (k) => game.i18n.localize(k);
    const F = (k, d) => game.i18n.format(k, d);
    // UX phase 3 (I-6): the money meter in the footer: spent this month / committed / this order vs the main limit, the
    // same numbers the limit check uses (liveWallet: getUsage + committedCost; the order = this run's one price)
    const wallet = moneyMeterHTML(liveWallet({ cost: runI.cost, perImage: runI.perImage, count: this.count,
      mode: mode === "batch" ? "batch" : "fast", source: runI.source, n: runI.n }), { compact: true });
    const prompt = buildPrompt(this.doc, this.description, effCfg, subjectOf(effCfg, this.extraRefs.length, subjectOn, this.#sheetOn()));
    const ri = await this.#refsInfo(effCfg, cur);
    let breakdown = null;
    // bugfix L-6: a token (or "both", one image for both) must stay square: no tip to make it 3:2
    const keepAspect = this.doc.documentName === "Actor" && this.target !== "portrait";
    try { breakdown = costBreakdown(effCfg, { refTokens: ri.refTokens, count: this.count, mode: "fast", keepAspect }); } catch { /* no table */ }
    // Tokens only: the breakdown's own dollar figures would be a second price next to the one on the button (N4).
    const tokensLine = breakdown ? F("AIIMG.Gen.TokensLine", { out: breakdown.outTokens ?? "?", refs: breakdown.refTokens ?? 0 }) : "";

    // Quality tiers: each with the price of the run it would give (in the timing it would really run in).
    const choices = this.#tierChoices(typeKey);
    // R-6: the type's own settings ("Własne") are always offered; "Ręczne" only while a "Więcej opcji" choice is active
    const tierIds = this.tier === "custom" ? [...TIERS, "type", "custom"] : [...TIERS, "type"];
    const tierCost = {};
    const tiers = tierIds.map((id) => {
      const c = id === this.tier ? effCfg : effectiveConfig(typeKey, this.#overrides(id));
      const p = est(this.#effMode(c), c).cost;
      tierCost[id] = p;
      const tip = id === "custom" ? F("AIIMG.GenUi.TierTip.customMore", { choice: this.#choiceText(c) })
        : id === "type" ? F("AIIMG.GenUi.TierTip.type", { choice: this.#choiceText(c) })
        : F(choices[id]?.source === "override" ? "AIIMG.GenUi.TierTip.override" : "AIIMG.GenUi.TierTip.default", { choice: this.#choiceText(c) });
      return { id, label: L(`AIIMG.GenUi.Tier.${id}`), price: upTo(p), tip, checked: id === this.tier, custom: id === "custom", type: id === "type" };
    });
    // R-13: a Draft that is not cheaper than Good (or a Best that is not dearer) says so instead of implying a saving
    const notes = tierPriceNotes(tierCost);
    const tierPriceNote = [
      notes.draft ? F(`AIIMG.GenUi.PriceNote.draft.${notes.draft}`, { provider: r.providerLabel }) : "",
      notes.best ? F(`AIIMG.GenUi.PriceNote.best.${notes.best}`, { provider: r.providerLabel }) : ""
    ].filter(Boolean).join(" ");
    // Timing: Teraz / Taniej, później (off with the reason when the model has no Batch API).
    const batchTip = r.canBatch ? "" : F(r.noBatchReason === "model" ? "AIIMG.GenUi.BatchOff.model" : "AIIMG.GenUi.BatchOff.provider", { model: r.modelLabel, provider: r.providerLabel });
    const modes = [
      { id: "fast", label: L("AIIMG.GenUi.Mode.fast"), price: upTo(fastI.cost), checked: mode === "fast", disabled: !!this.busy, tip: L("AIIMG.GenUi.ModeTip.fast") },
      { id: "batch", label: L("AIIMG.GenUi.Mode.batch"), price: batchI ? upTo(batchI.cost) : L("AIIMG.GenUi.ModeOff"), checked: mode === "batch", disabled: !r.canBatch || !!this.busy, tip: batchTip || L("AIIMG.GenUi.ModeTip.batch") }
    ];
    const rb = runButton(mode, this.count);
    const sizeText = `${effCfg.width}×${effCfg.height}`;
    return {
      refTypeLine: ri.typeLine,
      refTiles: ri.tiles,
      breakdown,
      tokensLine,
      description: this.description,
      descOrigin: this.descOrigin ? L(`AIIMG.GenUi.DescFrom.${this.descOrigin}`) : "",
      descId: `${this.id}-description`,
      prompt,
      promptChars: prompt.length,
      promptEmpty: !prompt.trim(),
      promptOpen: this.promptOpen,
      moreOpen: this.moreOpen,
      moreSummary: [this.#choiceText(effCfg), sizeText, plural("AIIMG.GenUi.Versions", this.count)].join(" · "),
      tiers,
      modes,
      batchOffNote: this.mode === "batch" && mode === "fast" ? batchTip : "",
      tierSourceNote: this.tier === "custom" && Object.keys(this.custom ?? {}).length ? L("AIIMG.GenUi.CustomNote") : "",
      tierPriceNote,
      fellBackNote: this.fellBack ? F("AIIMG.GenUi.FellBack", { tier: L(`AIIMG.GenUi.Tier.${this.fellBack}`), provider: PROVIDERS[this.#fellBackProvider()]?.label ?? "" }) : "",
      modelGroups: this.#modelGroups(effCfg),
      ...this.#qualityField(effCfg),
      sizeOptions: this.#sizeOptions(effCfg),
      run: { icon: rb.icon, label: L(rb.labelKey), outcome: F(rb.outcomeKey, { n: this.count }), price: upTo(runI.cost + chainUsd) },
      pipe,
      isGM: !!game.user?.isGM,
      estLine: runI.cost > 0 ? `${upTo(runI.cost)}${sourceTag(runI.source, runI.n) ? ` (${sourceTag(runI.source, runI.n)})` : ""}` : "?",
      cfg: effCfg,
      configured: r.configured,
      hasKey: r.hasKey,
      busy: !!this.busy,
      busyFast: this.busy === "fast",
      cancelling: !!this.#runCtl?.signal.aborted,
      // UX F3: Portret / Token / Oba for actors
      targets: targetChoices(this.doc.documentName).length > 1
        ? targetChoices(this.doc.documentName).map((id) => ({ id, label: L(`AIIMG.Target.${id}`), checked: id === this.target }))
        : null,
      targetNote: this.#targetNote(r),
      canHistory: hasHistory(this.doc) || hasHistory(this.token),
      wallet,
      error: this.error,
      extraRefs: ri.extra,
      count: this.count,
      maxVersions: MAX_VERSIONS,
      outputSummary: outputSummary(effCfg),
      canTransparent,
      transparent: canTransparent && this.transparent,
      maxMb: MAX_EXTRA_REF_BYTES / 1048576,
      canSaveRef: game.user.isGM && !!resolveTypeKey(this.doc) && this.extraRefs.length > 0,
      saveRef: this.saveRef,
      current: this.#currentContext(cur, ri.subject),
      sheet: this.#sheetContext(ri.sheet)
    };
  }

  /**
   * The "Potem" row (D1): one switch per step of the type's pipeline for this run only, each off with its reason when
   * it cannot run (model not downloaded, Talking Heads off...), and the price line: the image + the paid steps, the rest
   * free. `chain` = the paid steps' USD the main button approves (Teraz only: a batch pick asks for paid steps later).
   */
  async #pipeContext(typeKey, cfg, mode) {
    const row = this.#pipeRowFor(typeKey);
    if (!row) return null;
    let plan;
    // phase 3: the cutout of a picture painted on a key colour / with its own transparency (chroma / alpha, free)
    const prep = this.#genPrep(typeKey, cfg);
    try { plan = await planFor(typeKey, row, { onChange: () => { if (this.rendered && !this.busy) this.render(); }, size: { w: cfg.width, h: cfg.height }, overrides: { prep: prep.prep } }); }
    catch (e) { console.warn(`${MODULE_ID} | pipeline plan`, e); return null; }
    this.#pipePlan = plan;
    const L = (k) => game.i18n.localize(k);
    const F = (k, d) => game.i18n.format(k, d);
    const chain = chainPrice(plan);
    // phase 2: a type without a background texture does not show the step here (the Potok tab says why, with a link)
    // phase 3: a keyed picture's "clear" background step (the figure alone becomes the portrait) is part of its cutout
    const steps = plan.filter((p) => !(p.id === "background" && (p.reason === "noTexture" || (prep.prep && p.mode === "clear")))).map((p) => ({
      id: p.id, label: L(`AIIMG.Pipe.Step.${p.id}`), checked: p.on, on: p.on,
      // a step that cannot run is shown off with the reason; ticking it does nothing until the reason is gone
      disabled: !!this.busy || (!!p.reason && p.reason !== "off"),
      why: p.reason && p.reason !== "off" ? L(`AIIMG.Pipe.Why.${p.reason}`) : p.paid ? F("AIIMG.Pipe.PaidTip", { price: fmtMoney(p.price) })
        : p.id === "cutout" && prep.prep === "key" ? F("AIIMG.Pipe.KeyTip", { key: L(`AIIMG.Key.${prep.key}`) })
        : p.id === "cutout" && prep.prep === "alpha" ? L("AIIMG.Pipe.AlphaTip") : L("AIIMG.Pipe.Free")
    }));
    const any = plan.some((p) => p.on);
    let note = "";
    if (any && mode === "batch") note = L(chain.total > 0 ? "AIIMG.Pipe.BatchPaidNote" : "AIIMG.Pipe.BatchNote");
    else if (chain.total > 0) note = F("AIIMG.Pipe.PriceSplit", { parts: chain.parts.map((x) => `${L(`AIIMG.Pipe.Step.${x.id}`).toLowerCase()} ${fmtMoney(x.price)}`).join(" + ") });
    else if (any) note = L("AIIMG.Pipe.AllFree");
    return { steps, note, chain: chain.total };
  }

  /** @type {object[]|null} the last pipeline plan (the run starts from it) */
  #pipePlan = null;

  /** The "current image" row: the checkbox, a thumbnail of what would be sent, and where it comes from (or why not). */
  #currentContext(cur, measured) {
    const L = (k) => game.i18n.localize(k);
    if (!cur.src) return { src: "", checked: false, disabled: true, note: L(`AIIMG.Gen.Current.Why.${cur.problem || "none"}`) };
    let from = L(`AIIMG.Gen.Current.From.${cur.slot}`);
    // phase 2 (D7): a composite / its original goes as the figure without the background, on a key colour
    const fig = this.#figureRef(cur.src);
    if (fig) from = `${from} · ${L("AIIMG.Gen.Current.Figure")}`;
    return { src: fig?.src ?? cur.src, checked: this.useCurrent, disabled: !!this.busy, note: measured?.text ? `${from} · ${measured.text}` : from };
  }

  /** D7: {src, flatten} of the figure that stands in for this current image (its composite or original), or null. */
  #figureRef(src) {
    if (this.doc?.documentName !== "Actor" || !src) return null;
    const g = (k) => this.doc.getFlag(MODULE_ID, k);
    return figureReference(g("figure"), g("composite"), src);
  }

  /** The "character sheet" row (actors with a sheet only): checkbox, thumbnail, size line. */
  #sheetContext(measured) {
    const path = this.#sheet();
    if (!path) return null;
    const from = game.i18n.localize("AIIMG.Gen.Sheet.From");
    return { src: foundry.utils.getRoute?.(path) ?? path, checked: this.useSheet, disabled: !!this.busy, note: measured?.text ? `${from} · ${measured.text}` : from };
  }

  /** "Więcej opcji" model list: every provider's models, the run's one selected; a provider without a key says so. */
  #modelGroups(cfg) {
    return Object.entries(PROVIDERS).map(([id, p]) => ({
      label: getKey(id) ? p.label : `${p.label} (${game.i18n.localize("AIIMG.GenUi.NoKey")})`,
      models: listModels(id).map((m) => ({ value: `${id}|${m.id}`, label: m.label, selected: id === cfg.provider && m.id === cfg.model }))
    }));
  }

  /** The quality select of "Więcej opcji": OpenAI quality, Gemini image size, nothing for OpenRouter. */
  #qualityField(cfg) {
    const caps = modelCaps(cfg.provider, cfg.model);
    if (cfg.provider === "openai") {
      const list = (caps?.qualities ?? []).filter((q) => q !== "auto");
      return {
        qualityLabel: game.i18n.localize("AIIMG.Config.Quality"),
        qualityOptions: list.map((q) => ({ id: q, label: game.i18n.localize(`AIIMG.Quality.${q}`), selected: q === cfg.quality }))
      };
    }
    if (cfg.provider === "gemini" && caps?.sizes?.length > 1) {
      return {
        qualityLabel: game.i18n.localize("AIIMG.Config.ImageSize"),
        qualityOptions: caps.sizes.map((s) => ({ id: s, label: s, selected: s === cfg.imageSize }))
      };
    }
    return { qualityOptions: null };
  }

  /** Size presets of the run's model, the current size always among them. */
  #sizeOptions(cfg) {
    const list = sizePresetsFor(cfg.provider, cfg.model).map((p) => ({ width: p.width, height: p.height }));
    if (!list.some((p) => p.width === cfg.width && p.height === cfg.height)) list.unshift({ width: cfg.width, height: cfg.height });
    return list.map(({ width, height }) => {
      const g = gcd(width, height);
      return { id: `${width}x${height}`, label: `${width}×${height} · ${width / g}:${height / g}`, selected: width === cfg.width && height === cfg.height };
    });
  }

  /** One line under the target choice: what gets replaced and which settings the run uses. */
  #targetNote(r) {
    if (this.doc.documentName !== "Actor") return "";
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
    if (this.#descEdited) saveDesc(this.doc.uuid, this.description); // F15: typed, so kept for next time
    // F9: closing does not stop a run; its outcome arrives as a notification.
    if (this.busy) {
      this.#detached = true;
      ui.notifications.info(game.i18n.format("AIIMG.Gen.KeepsRunning", { name: esc(this.doc.name) }));
    }
    document.removeEventListener("paste", this.#paste);
    for (const r of this.extraRefs) URL.revokeObjectURL(r.url);
    resetEnhance(this.#enhance);
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    const el = this.element;
    el.querySelector("textarea[name=description]")
      ?.addEventListener("input", (ev) => {
        this.description = ev.target.value;
        this.#descEdited = true;
        if (this.descOrigin) { this.descOrigin = ""; el.querySelector(".aiimg-desc-origin")?.remove(); }
        this.#refreshPrompt();
        this.#refreshBlockers();
      });
    // R-15: Ctrl/Cmd+Enter in the description runs the main button (the paid Claude enhance keeps its own button)
    el.querySelector("textarea[name=description]")?.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" || !(ev.ctrlKey || ev.metaKey) || ev.shiftKey || ev.altKey) return;
      ev.preventDefault();
      const btn = el.querySelector("button[data-action=run]");
      if (btn && !btn.disabled && !this.busy) btn.click();
    });
    mountEnhance(this.#enhance, {
      shortcut: false,
      textarea: el.querySelector("textarea[name=description]"),
      slot: el.querySelector("[data-role=enhance]"),
      statusEl: el.querySelector("[data-role=enhanceStatus]"),
      disabled: !!this.busy,
      // Ta sama etykieta typu co w szufladzie testu („Superhero”), nie wewnętrzny klucz („invincible.Actor.superhero”).
      getContext: () => {
        const key = resolveTypeKey(this.doc);
        const label = key ? detectImageTypes().find((t) => t.key === key)?.label : null;
        return { name: this.doc.name, type: label || this.doc.documentName };
      }
    });
    el.querySelector("details.aiimg-prompt")?.addEventListener("toggle", (ev) => {
      this.promptOpen = ev.target.open;
      savePrefs({ promptOpen: this.promptOpen });
      this.setPosition({ height: "auto" });
    });
    el.querySelector("details.aiimg-more")?.addEventListener("toggle", (ev) => {
      if (ev.target !== ev.currentTarget) return; // the prompt <details> inside fires its own toggle
      this.moreOpen = ev.target.open;
      savePrefs({ moreOpen: this.moreOpen });
      this.setPosition({ height: "auto" }); // grown past the screen edge: Foundry moves the window back up
    });
    // UX phase 2: a tier sets model + quality (the "Więcej opcji" choice is dropped); timing as chosen
    el.querySelectorAll("input[name=tier]").forEach((inp) => inp.addEventListener("change", (ev) => {
      if (!ev.target.checked || ev.target.value === "custom") return;
      this.tier = ev.target.value; // "type" = the type's own settings, read live (R-6)
      this.custom = {};
      this.fellBack = "";
      this.render();
    }));
    el.querySelectorAll("input[name=mode]").forEach((inp) => inp.addEventListener("change", (ev) => {
      if (!ev.target.checked) return;
      this.mode = ev.target.value === "batch" ? "batch" : "fast";
      this.modeForced = false;
      this.render();
    }));
    // "Więcej opcji": a model or quality chosen here overrides the tier (it then shows "Własne")
    el.querySelector("select[name=model]")?.addEventListener("change", (ev) => {
      const [provider, model] = ev.target.value.split("|");
      const cur = this.#currentCfg();
      // same provider: keep the quality (OpenAI) or image size (Gemini) the run had; another provider: its model's defaults
      const keep = provider !== cur.provider ? {} : provider === "gemini" ? { imageSize: cur.imageSize, thinkingLevel: cur.thinkingLevel } : { quality: cur.quality };
      this.#setCustom({ provider, model, ...keep });
    });
    el.querySelector("select[name=quality]")?.addEventListener("change", (ev) => {
      const cur = this.#currentCfg();
      this.#setCustom({ provider: cur.provider, model: cur.model, ...(cur.provider === "gemini" ? { imageSize: ev.target.value, thinkingLevel: cur.thinkingLevel } : { quality: ev.target.value }) });
    });
    el.querySelector("select[name=size]")?.addEventListener("change", (ev) => {
      const [width, height] = ev.target.value.split("x").map(Number);
      this.size = width > 0 && height > 0 ? { width, height } : null;
      this.render();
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
      this.#setTarget(ev.target.value);
      this.render(); // tier, price, size, prompt and the summary follow the target's settings
    }));
    el.querySelector("input[name=transparent]")?.addEventListener("change", (ev) => { this.transparent = ev.target.checked; this.render(); });
    el.querySelector("input[name=saveRef]")?.addEventListener("change", (ev) => { this.saveRef = ev.target.checked; });
    el.querySelector("input[name=useCurrent]")?.addEventListener("change", (ev) => { this.useCurrent = ev.target.checked; this.render(); });
    el.querySelector("input[name=useSheet]")?.addEventListener("change", (ev) => { this.useSheet = ev.target.checked; this.render(); });
    // the "Potem" row: this run only (the type's Potok tab keeps its own switches)
    el.querySelectorAll("input[data-pipe]").forEach((inp) => inp.addEventListener("change", (ev) => {
      if (this.#pipeRow && PIPE_STEPS.includes(ev.target.dataset.pipe)) this.#pipeRow[ev.target.dataset.pipe] = ev.target.checked;
      this.render();
    }));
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
    if (!g) return [];
    const prompt = this.#currentPrompt();
    // F15: a template that adds the name itself ("{name}, {description}") runs without a typed description
    const description = this.description.trim() || (templateUsesName(g.template) ? prompt : "");
    const list = runBlockers({ hasKey: g.hasKey, description, prompt, refsTotal: g.refsTotal, maxRefs: g.maxRefs });
    return g.limit ? [...list, { id: "limit", action: "openLimits", info: g.limit }] : list;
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
    const all = this.#blockers();
    const btn = el.querySelector("button[data-action=run]");
    const wrap = btn?.closest("[data-role=btnwrap]");
    if (btn && wrap) {
      btn.disabled = all.length > 0;
      if (all.length) wrap.dataset.tooltip = all.map((b) => this.#blockText(b)).join(" ");
      else delete wrap.dataset.tooltip;
    }
    // One reason line per cause, each with at most one action button.
    const box = el.querySelector("[data-role=block]");
    if (!box) return;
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
        if (b.info?.which) act.dataset.which = b.info.which; // R-2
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
    const cfg = this.#currentCfg();
    return buildPrompt(this.doc, this.description, cfg, subjectOf(cfg, this.extraRefs.length, this.#subjectOn(), this.#sheetOn()));
  }

  /** The config this run uses right now (tier or custom model, size, transparent). */
  #currentCfg() {
    return effectiveConfig(this.#typeKey(), this.#overrides());
  }

  /** R-1: provider of the remembered tier that could not run (for the note under the tiers). */
  #fellBackProvider() {
    if (!this.fellBack) return "";
    const key = this.#typeKey();
    if (this.fellBack === "custom") return typePrefs(key).custom?.provider ?? "";
    return this.#tierChoices(key)[this.fellBack]?.provider ?? "";
  }

  /** "Więcej opcji" changed model or quality: the run uses that, the tier shows "Ręczne". */
  #setCustom(choice) {
    this.tier = "custom";
    this.custom = choiceOverrides(choice);
    return this.render();
  }

  /** A new target = maybe another image type: its own remembered tier and timing (the description and versions stay). */
  #setTarget(target) {
    if (target === this.target) return;
    this.target = target;
    this.#startChoices({ keepCount: true });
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
    if (this.#blockers().length) return this.#refreshBlockers();
    cancelEnhance(this.#enhance); // generujemy z tym, co jest w polu; trwające ulepszanie przerywamy (cofnięcie zostaje)
    this.error = null;
    const refs = this.extraRefs.map((r) => r.blob);
    const extraRefPurposes = this.extraRefs.map((r) => r.purpose || "");
    const refsFiles = this.saveRef ? [...refs] : [];
    const count = this.count;
    const typeKey = this.#typeKey();
    const targets = this.#targets();
    const overrides = this.#overrides();
    const cur = this.#current();
    const subjectSrc = this.#subjectOn(cur) ? cur.src : "";
    const sheetSrc = this.#sheetOn() ? this.#sheet() : "";
    // UX phase 2: what was chosen is what this type starts with next time; the description is kept for this document
    // D2: a forced "Teraz" (first portrait) leaves the remembered timing as it was
    saveTypePrefs(typeKey, { tier: this.tier, mode: this.modeForced ? (typePrefs(typeKey).mode ?? "batch") : this.mode, count, custom: this.tier === "custom" ? this.custom : {}, currentRef: this.useCurrent, sheetRef: this.useSheet });
    savePrefs({ count });
    saveDesc(this.doc.uuid, this.description);
    this.#descEdited = false;
    const name = esc(this.doc.name);
    // the pipeline of this run, with the paid amounts the main button approved (Teraz: its price included them)
    const pipeline = this.#pipeRow && this.#pipePlan?.some((p) => p.on)
      ? { row: { ...this.#pipeRow }, approved: mode === "fast" ? approvalOf(this.#pipePlan) : {}, typeKey } : null;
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
      // the current image is read once, at the click: "Again" in the picker sends the same picture even after "Use"
      let subjectRef = null;
      // D7: the figure without its background, flattened on a key colour, instead of the composite / original
      if (subjectSrc && this.#figureRef(subjectSrc)) {
        try { subjectRef = (await (await import("./background/background-flow.mjs")).figureReferenceBlob(this.doc, subjectSrc))?.blob ?? null; }
        catch (e) { console.warn(`${MODULE_ID} | figure reference`, e); subjectRef = null; }
      }
      if (subjectSrc && !subjectRef) {
        try { [subjectRef] = await loadRefs([subjectSrc], signal); }
        catch (e) {
          if (e?.name === "AbortError") throw e;
          throw Object.assign(new Error(game.i18n.format("AIIMG.Gen.Current.LoadFailed", { error: e?.message ?? String(e) })), { code: "current-ref" });
        }
      }
      // the character sheet: read once at the click too
      let sheetRef = null;
      if (sheetSrc) {
        try { [sheetRef] = await loadRefs([sheetSrc], signal); }
        catch (e) {
          if (e?.name === "AbortError") throw e;
          throw Object.assign(new Error(game.i18n.format("AIIMG.Gen.Sheet.LoadFailed", { error: e?.message ?? String(e) })), { code: "sheet-ref" });
        }
      }
      if (mode === "fast") {
        // Owner decision B: nothing is applied unseen. One version opens as a preview next to the current image
        // (Use / Discard / Again); more versions open the picker. "Use" keeps the old image in the history.
        const description = this.description;
        const res = await generateCandidates(this.doc, description, { count, extraRefs: refs, extraRefPurposes, subjectRef, sheetRef, overrides, signal, typeKey, targets });
        if (res.failed.length) {
          const d = describeError({ message: res.failed[0].error });
          ui.notifications.warn(game.i18n.format("AIIMG.Gen.SomeFailed", { failed: res.failed.length, total: count, error: esc(reasonSentence(d.title)) }));
        }
        // R-4/R-7: "Again" / "Generate N more" sends `count` again; its label is that count at the limit estimate the
        // run reserves (the dialog's own price), asked fresh each time, not the first run's successful versions.
        const runCfg = effectiveConfig(typeKey, overrides);
        PickApp.open({
          document: this.doc, candidates: res.candidates, meta: res.meta, source: "memory", targets, pipeline,
          regenerate: () => generateCandidates(this.doc, description, { count, extraRefs: refs, extraRefPurposes, subjectRef, sheetRef, overrides, typeKey, targets }),
          regenerateInfo: () => ({ count, cost: estimateTotalInfo(this.doc, { count, extraRefs: refs.length + (subjectRef ? 1 : 0) + (sheetRef ? 1 : 0), mode: "fast", cfg: runCfg, typeKey }).cost })
        });
      } else {
        await runBatch(this.doc, this.description, { count, extraRefs: refs, extraRefPurposes, subjectRef, sheetRef, overrides, typeKey, targets });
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
    const key = own && readiness(this.doc, own).derivedToken ? portraitKeyOf(own) : own;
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

  /** The one main button: the timing chosen, unless this model has no Batch API (then Teraz, as the button says). */
  static #onRun() { return this.#run(this.#effMode(this.#currentCfg())); }
  /** F13: open the settings on THIS document's type. */
  static #onOpenConfig() { ImageConfigApp.open({ typeKey: this.#typeKey() }); }
  /** The "Potem" row's settings: the type's Potok tab. */
  static #onOpenPipeConfig() { ImageConfigApp.open({ typeKey: this.#typeKey(), tab: "pipeline" }); }

  /** UX phase 1: the last versions of this document's images (portrait, token), any one restorable. */
  static async #onOpenHistory() {
    const { HistoryApp } = await import("./history-app.mjs");
    HistoryApp.open(this.doc, { token: this.token });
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
    return this.#doAction(act, this.error?.limitWhich);
  }

  static #onBlockAction(event, target) { return this.#doAction(target.dataset.do, target.dataset.which); }

  /** `which` (R-2): the limit that blocked, so the hub opens on that field ("Dodatkowe limity" open for a non-main one). */
  async #doAction(act, which) {
    if (act === "openKeys") {
      const { openKeys } = await import("./keys-app.mjs");
      return openKeys();
    }
    if (act === "openLimits") return openLimitSettings(which || undefined);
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

/**
 * p2fix R-8 / R-6: open generate windows re-check their price, blockers and tiers when the module's limits, keys, tiers
 * or image types change (hub Save, type editor Save, another GM). A window in the middle of a run is left alone; the
 * description keeps its focus and caret.
 */
export function refreshGenerateDialogs() {
  for (const app of foundry.applications.instances.values()) {
    if (app instanceof GenerateDialog && app.rendered && !app.busy) app.refresh();
  }
}

GenerateDialog.prototype.refresh = async function refresh() {
  const ta = this.element?.querySelector("textarea[name=description]");
  const focused = !!ta && ta.ownerDocument.activeElement === ta;
  const sel = focused ? [ta.selectionStart, ta.selectionEnd] : null;
  await this.render();
  if (!focused) return;
  const next = this.element?.querySelector("textarea[name=description]");
  next?.focus();
  if (sel) try { next.setSelectionRange(sel[0], sel[1]); } catch { /* not a text field */ }
};

const refreshSoon = foundry.utils.debounce(refreshGenerateDialogs, 60);
const ownSetting = (key) => typeof key === "string" && key.startsWith(`${MODULE_ID}.`);
Hooks.on("updateSetting", (setting) => { if (ownSetting(setting?.key)) refreshSoon(); });
Hooks.on("createSetting", (setting) => { if (ownSetting(setting?.key)) refreshSoon(); });
Hooks.on("clientSettingChanged", (key) => { if (ownSetting(key)) refreshSoon(); });
// bughunt r3: the booked spend lives in per-page shares on the GM users (limits.mjs recordCost)
Hooks.on("updateUser", (user, changes) => { if (user?.isGM && foundry.utils.hasProperty(changes ?? {}, `flags.${MODULE_ID}`)) refreshSoon(); });
