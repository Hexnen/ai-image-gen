// UX phase 2 (F21, F5, decision 3 + 4): one "Moinens AI Gen" window for everything that is set once.
//   Start         API keys with the free check, and the first steps
//   Budżet        ONE main limit (monthly) with what was spent so far; the other limits under "Dodatkowe limity"
//   Typy obrazów  every image type with its model, opening the type editor (config-app.mjs) on it
//   Zaawansowane  quality tiers of the generate dialog (tiers.mjs), Talking Heads' own per-run cap, and every other
//                 world setting that used to sit in Foundry's list (settings.mjs moves them here; values untouched)
// One form, one Save. Sections switch without a re-render, so edits in one section survive a look at another.
import { MODULE_ID, PROVIDER_IDS } from "./constants.mjs";
import { HUB_SETTINGS } from "./settings.mjs";
import { keyFieldsContext, revealKey, checkKeyInto, saveKeysFromForm } from "./keys-app.mjs";
import { moneyMeterHTML } from "./ui-kit/index.mjs";
import { liveWallet, liveLimits } from "./ui-kit/live.mjs";
import { fmtMoney } from "./gen-rules.mjs";
import { detectImageTypes } from "./image-types.mjs";
import { getConfig, isConfigured, fitConfig, DEFAULT_CONFIG } from "./config-store.mjs";
import * as providers from "./providers/index.mjs";
import { vaultKey, vaultKeyHereOnly, reloadVault } from "./key-vault.mjs";
import {
  TIER_KINDS, TIER_PROVIDERS, TIERS, TIER_SETTING, tierChoice, normalizeTierOverrides, tierQualityField, tierPriceOrder
} from "./tiers.mjs";
import { estimateInfo } from "./generate-flow.mjs";
import {
  HUB_TABS, MAIN_LIMIT, EXTRA_LIMITS, groupHubSettings, cleanTab, limitTarget, tierOverridesFromForm, startSteps,
  cleanLimitInput, syncedLimitText, tierEditsOnto
} from "./hub-model.mjs";
import { stableStringify } from "./config-ui-model.mjs";
import { fitHeight } from "./fit-window.mjs";
import { fmt as F, loc as L } from "./ui-kit/util.mjs";
import { settingGet, watchSettings } from "./sync/settings.mjs";
import { worldOp } from "./sync/world-store.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const APP_ID = `${MODULE_ID}-hub`;
const TH_ID = "moinens-talking-heads";
const TH_PREFS = "genPrefs";
const TH_CAP_DEFAULT = 1; // TH workshop.mjs DEFAULT_PREFS.cap
const TAB_ICONS = { start: "fa-solid fa-flag-checkered", budget: "fa-solid fa-coins", types: "fa-solid fa-images", advanced: "fa-solid fa-sliders" };

const settingId = (key) => `${MODULE_ID}.${key}`;
const settingOf = (key) => game.settings.settings.get(settingId(key));
const safeGet = (ns, key) => settingGet(key, undefined, ns);

/** Talking Heads keeps its per-run cap in its own client setting (per browser); null when TH is not here. */
function thPrefs() {
  if (!game.modules.get(TH_ID)?.active || !game.settings.settings.has(`${TH_ID}.${TH_PREFS}`)) return null;
  const raw = safeGet(TH_ID, TH_PREFS);
  return raw && typeof raw === "object" ? raw : {};
}

export class HubApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: APP_ID,
    tag: "form",
    classes: ["aiimg-hub"],
    window: { title: "AIIMG.Hub.Title", icon: "fa-solid fa-wand-magic-sparkles", resizable: true },
    position: { width: 820, height: 680 },
    form: { handler: HubApp.#onSubmit, closeOnSubmit: false },
    actions: {
      hubTab: HubApp.#onTab,
      hubJump: HubApp.#onJump,
      reveal: function (event, target) { revealKey(this.element, target); },
      check: function (event, target) { return checkKeyInto(this.element, target); },
      openType: HubApp.#onOpenType,
      openTypes: HubApp.#onOpenType,
      openLog: () => import("./log-app.mjs").then((m) => m.LogApp.open()),
      // moinen-assets (downloads audit, step 2): the "Zasoby" window of the shared loader (ToonOut today)
      openAssets: () => import("./shared/assets/index.mjs").then((m) => m.openAssetsWindow()),
      openBatches: () => import("./batch-app.mjs").then((m) => m.BatchesApp.open()),
      // UX phase 3 fix: the hub's Budżet links lead to Pracownia (the old windows stay one click away from there)
      openPracownia: (event, target) => import("./workshop/pracownia-app.mjs").then((m) => m.PracowniaApp.open({ view: target?.dataset?.view || null })),
      resetTiers: HubApp.#onResetTiers
    }
  };

  static PARTS = {
    body: {
      template: `modules/${MODULE_ID}/templates/hub.hbs`,
      templates: [`modules/${MODULE_ID}/templates/key-rows.hbs`],
      scrollable: [".aiimg-hub-main"]
    }
  };

  /** Section shown; field to focus and whether "Dodatkowe limity" is open after the next render. */
  tab = "start";
  #focus = null;
  extraOpen = false;
  tiersOpen = false;
  /** Provider panel shown in the tier table (null = the provider most saved types use). */
  tierProvider = null;
  /** R-9: the form as it was after the last render (unsaved-changes guard on close). */
  #baseline = null;
  /** bugfix L-2: input name -> the limit value the field showed when it was last filled by the hub. */
  #shownLimits = new Map();
  /** bughunt r4: the form fields as rendered (flat FormDataExtended object): Save writes only fields that differ from it. */
  #shownForm = null;
  #asking = null;

  /**
   * Open (or focus) the hub. GM only (everything here is GM-only); returns null for anyone else.
   * @param {{tab?: string, focus?: string, extra?: boolean}} [o]  section, a field name to focus, "Dodatkowe limity" open
   */
  static open({ tab, focus, extra } = {}) {
    if (!game.user?.isGM) return null;
    const app = foundry.applications.instances.get(APP_ID) ?? new HubApp();
    if (tab) app.tab = cleanTab(tab);
    if (extra) app.extraOpen = true;
    app.#focus = focus ?? null;
    // already open with unsaved edits (R-9): go to the section and field without a re-render, so nothing typed is lost
    if (app.rendered && app.isDirty()) {
      app.#showTab(app.tab, false);
      if (extra) { const d = app.element.querySelector("details.aiimg-hub-extra"); if (d) d.open = true; }
      app.bringToFront?.();
      app.#focusField();
      return app;
    }
    // fresh copy of the key store first (another GM may have saved), then render
    reloadVault().catch(() => {}).finally(() => app.render({ force: true }));
    return app;
  }

  /** Budget section; a refusal of a non-main limit opens "Dodatkowe limity" on that field. */
  static openLimits(which) {
    const t = limitTarget(which);
    return HubApp.open({ tab: t.tab, focus: settingId(t.field), extra: t.extra });
  }

  _canRender(options) {
    if (!game.user?.isGM) return false;
    return super._canRender?.(options);
  }

  async _prepareContext(options) {
    const ctx = await super._prepareContext(options);
    const types = detectImageTypes();
    const configured = types.filter((t) => isConfigured(t.key)).length;
    const keyCtx = keyFieldsContext(this.id);
    const keysSet = PROVIDER_IDS.filter((p) => !!String(vaultKey(p) ?? "").trim());
    const monthlyCap = Number(safeGet(MODULE_ID, `limit.${MAIN_LIMIT}`)) || 0;
    return Object.assign(ctx, keyCtx, {
      tabs: HUB_TABS.map((id) => ({ id, icon: TAB_ICONS[id], label: L(`AIIMG.Hub.Tab.${id}`), active: id === this.tab })),
      active: Object.fromEntries(HUB_TABS.map((id) => [id, id === this.tab])),
      steps: startSteps({ keys: keysSet.length, monthlyCap, configured }).map((s) => ({
        ...s,
        label: L(`AIIMG.Hub.Step.${s.id}`),
        text: s.id === "keys" ? (s.done ? F("AIIMG.Hub.Step.keysDone", { list: keysSet.map((p) => {
          const name = providers.PROVIDERS[p]?.label ?? p;
          return vaultKeyHereOnly(p) ? F("AIIMG.Hub.Step.keyHereOnly", { name }) : name;   // bugfix H-18
        }).join(", ") }) : L("AIIMG.Hub.Step.keysTodo"))
          : s.id === "budget" ? (s.done ? F("AIIMG.Hub.Step.budgetDone", { cap: fmtMoney(monthlyCap) }) : L("AIIMG.Hub.Step.budgetTodo"))
          : s.id === "types" ? F("AIIMG.Hub.Step.typesText", { n: configured, total: types.length })
          : L("AIIMG.Hub.Step.generateText"),
        info: s.id === "generate",
        tab: s.id === "generate" ? null : s.id === "keys" ? null : s.id
      })),
      budget: this.#budgetContext(monthlyCap),
      typeGroups: this.#typesContext(types),
      tiers: this.#tiersContext(),
      th: this.#thContext(),
      groups: this.#settingsContext(),
      rootId: this.id,
      extraOpen: this.extraOpen,
      tiersOpen: this.tiersOpen
    });
  }

  /** A moved world setting as a {{formGroup}} context (label/hint localized like Foundry's own settings window). */
  #field(key) {
    const s = settingOf(key);
    if (!s || !(s.type instanceof foundry.data.fields.DataField)) return null;
    s.type.label ||= s.name ?? key;
    s.type.hint ||= s.hint ?? "";
    // the raw JSON table of estimates is easier to read in a text area
    const textarea = key === "est.outputTokens";
    return { key, field: s.type, value: safeGet(MODULE_ID, key), textarea, id: `${this.id}-${key.replace(/\W/g, "-")}`, name: settingId(key),
      label: L(s.name ?? key), hint: s.hint ? L(s.hint) : "" };
  }

  #budgetContext(monthlyCap) {
    return {
      main: this.#field(`limit.${MAIN_LIMIT}`),
      cap: monthlyCap,
      meter: HubApp.#meterHTML(monthlyCap),
      extras: EXTRA_LIMITS.map((k) => this.#field(`limit.${k}`)).filter(Boolean)
    };
  }

  /**
   * UX phase 3 (I-6): the kit's money meter for the main limit `cap` (the saved one, or the one being typed): spent this
   * month, committed in running jobs (committedCost, what the limit check counts), what is left; today below it.
   */
  static #meterHTML(cap) {
    const w = liveWallet(0, { limits: { ...liveLimits(), [MAIN_LIMIT]: cap } });
    return moneyMeterHTML(w, { money: HubApp.#moneyFor(), showDay: true, className: "is-hub" });
  }

  /**
   * A money formatter for the budget figures shown together (R-14): always cents, so "$50.00" never reads
   * as fifty thousand in Polish; a non-zero spend under half a cent shows as "<$0.01", not "$0.00".
   * Exact per-run costs stay in the call log and the generate window.
   */
  static #moneyFor(_values) {
    return (x) => (Number(x) > 0 && Number(x) < 0.005 ? `<${fmtMoney(0.01, 2)}` : fmtMoney(x, 2));
  }

  #typesContext(types) {
    const groups = new Map();
    for (const t of types) {
      let cfg = null;
      try { cfg = getConfig(t.key); } catch { /* broken save: shown without a summary */ }
      const model = cfg ? providers.listModels(cfg.provider).find((m) => m.id === cfg.model)?.label ?? cfg.model : "";
      const label = t.group === "Actor" || t.group === "Item" || t.group === "Macro" ? L(`DOCUMENT.${t.group}`) : t.group;
      if (!groups.has(label)) groups.set(label, []);
      groups.get(label).push({
        key: t.key, label: t.label, configured: isConfigured(t.key),
        summary: cfg ? [providers.PROVIDERS[cfg.provider]?.label, model, cfg.provider === "openai" ? L(`AIIMG.Quality.${cfg.quality}`) : cfg.imageSize, `${cfg.width}×${cfg.height}`].filter(Boolean).join(" · ") : ""
      });
    }
    return [...groups].map(([label, items]) => ({ label, items }));
  }

  /**
   * R-1: price of one 1024² image (no references) for a provider / model / quality word, with the estimate the generate
   * dialog and the limits use (estimateInfo().limit), so the table and the dialog agree.
   */
  static #cellPrice(provider, model, q) {
    const qf = tierQualityField(provider).field;
    const cfg = fitConfig({ ...DEFAULT_CONFIG, provider, model, refs: [], width: 1024, height: 1024,
      ...(qf === "quality" && q ? { quality: q } : {}), ...(qf === "imageSize" && q ? { imageSize: q } : {}) });
    try { return estimateInfo(cfg, 0, "sync").limit; } catch { return 0; }
  }

  /** The label of a quality word (OpenAI) or an image size (Gemini). */
  static #qLabel(q) { return game.i18n.has(`AIIMG.Quality.${q}`) ? L(`AIIMG.Quality.${q}`) : q; }

  /**
   * R-1/R-5/R-13: the tier table, one panel per provider (a tier never changes the provider): each provider's own models
   * and quality words, the price of every cell, a warning when the provider has no key yet and when a row's Draft is
   * not cheaper (or Best not dearer) than Good. Rows only for the kinds the generate window runs.
   */
  #tiersContext() {
    const overrides = normalizeTierOverrides(safeGet(MODULE_ID, TIER_SETTING));
    const modelLabel = (p, id) => providers.listModels(p).find((m) => m.id === id)?.label ?? id;
    const prices = {};
    const usedBy = Object.fromEntries(TIER_PROVIDERS.map((p) => [p, 0]));
    for (const t of detectImageTypes()) {
      try { if (isConfigured(t.key)) usedBy[getConfig(t.key).provider] = (usedBy[getConfig(t.key).provider] ?? 0) + 1; } catch { /* broken save */ }
    }
    const shown = this.tierProvider && TIER_PROVIDERS.includes(this.tierProvider) ? this.tierProvider
      : [...TIER_PROVIDERS].sort((a, b) => (usedBy[b] ?? 0) - (usedBy[a] ?? 0))[0];
    let changed = 0;
    const panels = TIER_PROVIDERS.map((p) => {
      const qf = tierQualityField(p);
      const models = providers.listModels(p);
      // every model × quality word of this provider, for the live price under each cell (no re-render on change)
      prices[p] = {};
      for (const m of models) {
        prices[p][m.id] = { "": HubApp.#cellPrice(p, m.id, "") };
        for (const q of qf.options) prices[p][m.id][q] = HubApp.#cellPrice(p, m.id, q);
      }
      const rows = TIER_KINDS.map((kind) => {
        const cells = TIERS.map((tier) => {
          const ov = overrides[p]?.[kind]?.[tier] ?? {};
          const d = tierChoice(kind, tier, { base: { provider: p }, overrides: {} });
          const dq = qf.field ? d[qf.field] ?? "" : "";
          const eff = tierChoice(kind, tier, { base: { provider: p }, overrides });
          const effQ = qf.field ? eff[qf.field] ?? "" : "";
          const price = prices[p][eff.model]?.[effQ] ?? prices[p][eff.model]?.[""] ?? 0;
          const isChanged = !!(ov.model || ov.quality || ov.imageSize);
          if (isChanged) changed++;
          const dModel = tier === "good" ? L("AIIMG.Tiers.TypeModel") : modelLabel(p, d.model);
          const dQLabel = dq ? HubApp.#qLabel(dq) : L("AIIMG.Tiers.TypeQuality");
          // bugfix L-1: the closed select says only "Default" (a full "Default: <model>" was cut off in a ~170 px cell);
          // the line under the selects names what the cell really uses, in full, and wraps
          const whatModel = ov.model ? modelLabel(p, ov.model) : dModel;
          const whatQ = qf.field ? (ov.quality ?? ov.imageSize ? HubApp.#qLabel(ov.quality ?? ov.imageSize) : dQLabel) : "";
          return {
            tier, kind, price,
            name: `tier.${p}.${kind}.${tier}`,
            changed: isChanged,
            // "good" keeps the type's model: its price is shown for the provider's first model (said in the tooltip)
            defaultModelId: d.model, defaultQ: dq, typeModel: tier === "good",
            defaultShort: L("AIIMG.Tiers.DefaultShort"),
            defaultModel: F("AIIMG.Tiers.Default", { v: dModel }),
            defaultQuality: qf.field ? F("AIIMG.Tiers.Default", { v: dQLabel }) : "",
            defaultModelLabel: dModel, defaultQLabel: qf.field ? dQLabel : "",
            what: [whatModel, whatQ].filter(Boolean).join(" · "),
            models: models.map((m) => ({ value: m.id, label: m.label ?? m.id, selected: m.id === ov.model })),
            qField: qf.field,
            qualities: qf.options.map((q) => ({ id: q, label: HubApp.#qLabel(q), selected: q === (ov.quality ?? ov.imageSize) })),
            priceText: price > 0 ? F("AIIMG.Gen.UpTo", { usd: fmtMoney(price) }) : "?",
            priceTip: tier === "good" && !ov.model ? F("AIIMG.Tiers.GoodPriceTip", { model: modelLabel(p, d.model) }) : L("AIIMG.Tiers.PriceTip")
          };
        });
        const order = tierPriceOrder(Object.fromEntries(cells.map((c) => [c.tier, c.price])));
        return { kind, label: L(`AIIMG.Tiers.Kind.${kind}`), cells, warn: HubApp.#orderWarning(order) };
      });
      const hasKey = !!String(vaultKey(p) ?? "").trim();
      return {
        id: p, label: providers.PROVIDERS[p]?.label ?? p, active: p === shown, hasKey,
        noKey: hasKey ? "" : F("AIIMG.Tiers.NoKey", { provider: providers.PROVIDERS[p]?.label ?? p }),
        used: F("AIIMG.Tiers.UsedBy", { n: usedBy[p] ?? 0 }),
        qHead: qf.field === "imageSize" ? L("AIIMG.Config.ImageSize") : qf.field ? L("AIIMG.Config.Quality") : "",
        rows
      };
    });
    return {
      heads: TIERS.map((t) => L(`AIIMG.Tiers.Tier.${t}`)),
      panels,
      changed,
      prices: JSON.stringify(prices)
    };
  }

  /** The warning under a tier row whose prices are out of order (R-1) or equal (R-13); "" when fine. */
  static #orderWarning(order) {
    const parts = [];
    if (order.draftNotCheaper) parts.push(L(order.same.draft ? "AIIMG.Tiers.DraftSame" : "AIIMG.Tiers.DraftDearer"));
    if (order.bestNotDearer) parts.push(L(order.same.best ? "AIIMG.Tiers.BestSame" : "AIIMG.Tiers.BestCheaper"));
    return parts.join(" ");
  }

  #thContext() {
    const p = thPrefs();
    if (!p) return null;
    const cap = Number.isFinite(Number(p.cap)) ? Math.max(0, Number(p.cap)) : TH_CAP_DEFAULT;
    this.thCapShown = cap;
    return { cap, id: `${this.id}-thcap`, on: cap > 0 };
  }

  #settingsContext() {
    return groupHubSettings(HUB_SETTINGS).map((g) => ({
      id: g.id,
      label: L(`AIIMG.Hub.Group.${g.id}`),
      hint: game.i18n.has(`AIIMG.Hub.GroupHint.${g.id}`) ? L(`AIIMG.Hub.GroupHint.${g.id}`) : "",
      fields: g.keys.map((k) => this.#field(k)).filter(Boolean)
    }));
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    const el = this.element;
    // layout pass: opening a fold grows the window first (scrolling only once the screen is full)
    el.querySelector("details.aiimg-hub-extra")?.addEventListener("toggle", (ev) => { this.extraOpen = ev.target.open; this.#fit(true); });
    el.querySelector("details.aiimg-hub-tiers")?.addEventListener("toggle", (ev) => { this.tiersOpen = ev.target.open; this.#fit(true); });
    this.#fit(false, options.isFirstRender);
    // the meter follows the main limit while it is typed (no re-render); empty = no limit, as Save treats it (R-9)
    el.querySelector(`[name="${settingId(`limit.${MAIN_LIMIT}`)}"]`)?.addEventListener("input", (ev) => {
      const c = cleanLimitInput(ev.target.value);
      this.#updateMeter(c.ok ? c.value : NaN);
    });
    this.#wireTierTable(el);
    // bugfix L-2: each limit field's value as rendered, to tell a field the GM has not touched from one being typed in
    this.#shownLimits = new Map([...el.querySelectorAll(`input[name^="${settingId("limit.")}"]`)].map((i) => [i.name, i.value]));
    // R-9: what the form holds now, to tell unsaved edits on close
    this.#baseline = this.#formSignature();
    this.#shownForm = this.#formObject();
    this.#focusField();
  }

  /** Focus the field asked for by open({focus}) (R-2: the limit that blocked), once. */
  #focusField() {
    if (!this.#focus) return;
    const f = this.element?.querySelector(`[name="${CSS.escape(this.#focus)}"]`);
    this.#focus = null;
    // after Foundry's own post-render focus (it would take the focus back to the window)
    if (!f) return;
    setTimeout(() => { f.scrollIntoView?.({ block: "center" }); f.focus(); }, 60);
    // bugfix H-10: opened from a DialogV2 button, the closing dialog puts the focus back on the page body after that;
    // take it again then, but only while nothing else has it (never from a field the GM moved to)
    for (const ms of [250, 500, 900]) {
      setTimeout(() => {
        const a = document.activeElement;
        if (f.isConnected && a !== f && (!a || a === document.body)) f.focus();
      }, ms);
    }
  }

  #updateMeter(cap) {
    const el = this.element;
    const line = el.querySelector("[data-role=budgetLine]");
    const meter = el.querySelector("[data-role=budgetMeter]");
    const invalid = Number.isNaN(cap); // R-9: not a number: say so instead of pretending there is no limit
    if (line) { line.hidden = !invalid; line.textContent = invalid ? L("AIIMG.Hub.LimitInvalid") : ""; }
    if (!meter) return;
    meter.hidden = invalid;
    if (!invalid) meter.innerHTML = HubApp.#meterHTML(cap);
  }

  /** R-1: switch provider panels of the tier table and keep each cell's price and each row's warning live. */
  #wireTierTable(el) {
    const table = el.querySelector("[data-role=tierPanels]");
    if (!table) return;
    let prices = {};
    try { prices = JSON.parse(table.dataset.prices || "{}"); } catch { /* no live prices */ }
    el.querySelectorAll("input[name=tierView]").forEach((r) => r.addEventListener("change", (ev) => {
      if (!ev.target.checked) return;
      this.tierProvider = ev.target.value;
      for (const p of el.querySelectorAll(".aiimg-hub-tierpanel")) p.hidden = p.dataset.provider !== this.tierProvider;
    }));
    const cellPrice = (cell) => {
      const p = cell.dataset.provider;
      const model = cell.querySelector("select[data-part=model]")?.value || cell.dataset.defaultModel;
      const q = cell.querySelector("select[data-part=q]")?.value || cell.dataset.defaultQ || "";
      return prices[p]?.[model]?.[q] ?? prices[p]?.[model]?.[""] ?? 0;
    };
    const refreshRow = (row) => {
      const out = {};
      for (const cell of row.querySelectorAll("[data-tier]")) {
        const v = cellPrice(cell);
        out[cell.dataset.tier] = v;
        const s = cell.querySelector("[data-role=price]");
        if (s) s.textContent = v > 0 ? F("AIIMG.Gen.UpTo", { usd: fmtMoney(v) }) : "?";
        const sel = cell.querySelectorAll("select");
        cell.classList.toggle("changed", [...sel].some((x) => !!x.value));
        // bugfix L-1: the full name of what the cell uses (the closed select only says "Default")
        const what = cell.querySelector("[data-role=what]");
        if (what) {
          const picked = (part, fallback) => {
            const x = cell.querySelector(`select[data-part=${part}]`);
            return x?.value ? x.selectedOptions[0]?.textContent?.trim() ?? x.value : fallback;
          };
          const q = cell.querySelector("select[data-part=q]") ? picked("q", cell.dataset.defaultQLabel ?? "") : "";
          what.textContent = [picked("model", cell.dataset.defaultModelLabel ?? ""), q].filter(Boolean).join(" · ");
        }
      }
      const w = row.querySelector("[data-role=tierWarn]");
      if (w) { w.textContent = HubApp.#orderWarning(tierPriceOrder(out)); w.hidden = !w.textContent; }
    };
    el.querySelectorAll(".aiimg-hub-tierrow[data-kind]").forEach((row) => {
      row.querySelectorAll("select").forEach((s) => s.addEventListener("change", () => refreshRow(row)));
    });
  }

  /** R-9: the form's values as one string (the provider-panel switch is a view choice, not a setting). */
  #formSignature() {
    const data = this.#formObject();
    if (!data) return null;
    delete data.tierView;
    return stableStringify(data);
  }

  /** The form's fields now (flat names), or null. */
  #formObject() {
    const form = this.element;
    if (!(form instanceof HTMLFormElement)) return null;
    try { return new foundry.applications.ux.FormDataExtended(form).object; } catch { return null; }
  }

  /**
   * R-3: the Talking Heads workshop changed its cap while the hub is open: an untouched cap field shows the new value
   * (so a later hub Save cannot write the old one back); a field the GM has edited is left as typed.
   */
  syncThCap(stored) {
    const cap = Number(stored?.cap);
    const input = this.element?.querySelector?.("input[name=thCap]");
    if (!input || !Number.isFinite(cap)) return;
    const untouched = Number(input.value) === this.thCapShown;
    this.thCapShown = cap;
    if (!untouched) return;
    const wasDirty = this.isDirty();
    input.value = String(cap);
    if (!wasDirty) this.#baseline = this.#formSignature();
  }

  /**
   * bugfix L-2: a limit (or the spend) changed elsewhere while the hub is open (another window, another GM, a macro).
   * An untouched limit field shows the new value, so a later Save cannot write the old one back; a field the GM is
   * typing in is left as typed. The meter follows the main limit field and the new spend either way.
   * @param {string} key  the setting key without the module prefix ("limit.monthly", "usage")
   */
  syncLimit(key) {
    const el = this.element;
    if (!this.rendered || !el) return;
    const mainName = settingId(`limit.${MAIN_LIMIT}`);
    if (key.startsWith("limit.")) {
      const name = settingId(key);
      const input = el.querySelector(`input[name="${CSS.escape(name)}"]`);
      const next = safeGet(MODULE_ID, key);
      const text = input && next !== undefined ? syncedLimitText({ typed: input.value, shown: this.#shownLimits.get(name), next }) : null;
      if (text !== null) {
        const wasDirty = this.isDirty();
        input.value = text;
        this.#shownLimits.set(name, text);
        if (!wasDirty) this.#baseline = this.#formSignature();
      }
    }
    if (key.startsWith("limit.") || key === "usage") {
      const main = el.querySelector(`input[name="${CSS.escape(mainName)}"]`);
      const c = main ? cleanLimitInput(main.value) : { ok: true, value: Number(safeGet(MODULE_ID, `limit.${MAIN_LIMIT}`)) || 0 };
      this.#updateMeter(c.ok ? c.value : NaN);
    }
  }

  /** R-9: unsaved edits in any section? */
  isDirty() {
    if (!this.rendered || this.#baseline === null) return false;
    const now = this.#formSignature();
    return now !== null && now !== this.#baseline;
  }

  /** R-9: closing with unsaved edits asks first (Zapisz / Odrzuć / Anuluj), like the type editor. */
  async close(options = {}) {
    if (this.rendered && !options.discard && this.isDirty()) {
      this.#asking ??= foundry.applications.api.DialogV2.wait({
        window: { title: L("AIIMG.Config.UnsavedTitle"), icon: "fa-solid fa-floppy-disk" },
        content: `<p>${L("AIIMG.Hub.UnsavedBody")}</p>`,
        buttons: [
          { action: "save", label: L("AIIMG.Config.Save"), icon: "fa-solid fa-floppy-disk", default: true },
          { action: "discard", label: L("AIIMG.Config.Discard"), icon: "fa-solid fa-trash-can" },
          { action: "cancel", label: L("AIIMG.Config.Cancel"), icon: "fa-solid fa-xmark" }
        ],
        rejectClose: false
      }).finally(() => { this.#asking = null; });
      const choice = await this.#asking;
      if (choice === "save") {
        await this.submit();
        if (this.saveFailed) return this; // the save refused something: stay open with the message
      } else if (choice !== "discard") return this;
    }
    return super.close(options);
  }

  /** Switch section without a re-render (unsaved edits elsewhere stay in the form). Arrow keys move along the tabs. */
  static #onTab(event, target) {
    this.#showTab(target.dataset.tab, true);
  }

  /** Layout pass: a section link under "Zaawansowane" scrolls that section to the top (the tiers fold opens). */
  static #onJump(event, target) {
    if (this.tab !== "advanced") this.#showTab("advanced", false);
    const sec = this.element.querySelector(`#${CSS.escape(target.dataset.target)}`);
    if (!sec) return;
    if (sec.tagName === "DETAILS") sec.open = true;
    const main = this.element.querySelector(".aiimg-hub-main");
    if (main) main.scrollTo({ top: main.scrollTop + sec.getBoundingClientRect().top - main.getBoundingClientRect().top - 8 });
    sec.querySelector("summary, input, select, textarea, button")?.focus({ preventScroll: true });
  }

  #showTab(id, focus) {
    this.tab = cleanTab(id);
    const el = this.element;
    for (const b of el.querySelectorAll("[role=tab][data-tab]")) {
      const on = b.dataset.tab === this.tab;
      b.setAttribute("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      b.classList.toggle("active", on);
      if (on && focus) b.focus();
    }
    for (const p of el.querySelectorAll(".aiimg-hub-panel")) p.hidden = p.dataset.tab !== this.tab;
    el.querySelector(".aiimg-hub-main")?.scrollTo?.({ top: 0 });
    this.#fit(false);
  }

  /** Layout pass: the window takes the height of the section shown (Budżet is short, Zaawansowane long), up to the
   *  screen; after the GM resizes it by hand their size stays. */
  #fit(growOnly, force = false) { fitHeight(this, { scrollers: [".aiimg-hub-main"], min: 340, growOnly, force }); }

  _attachFrameListeners() {
    super._attachFrameListeners?.();
    this.element.addEventListener("keydown", (ev) => {
      const tab = ev.target.closest?.("[role=tab][data-tab]");
      if (!tab) return;
      const tabs = [...this.element.querySelectorAll("[role=tab][data-tab]")];
      const i = tabs.indexOf(tab), n = tabs.length;
      const j = { ArrowDown: (i + 1) % n, ArrowUp: (i - 1 + n) % n, ArrowRight: (i + 1) % n, ArrowLeft: (i - 1 + n) % n, Home: 0, End: n - 1 }[ev.key];
      if (j === undefined) return;
      ev.preventDefault();
      this.#showTab(tabs[j].dataset.tab, true);
    });
  }

  static #onOpenType(event, target) {
    const key = target.dataset.key;
    import("./config-app.mjs").then((m) => m.ImageConfigApp.open(key ? { typeKey: key } : {}));
  }

  /** Back to the default tiers (asks first: it drops every override). */
  static async #onResetTiers() {
    const ok = await foundry.applications.api.DialogV2.confirm({
      window: { title: L("AIIMG.Tiers.ResetTitle"), icon: "fa-solid fa-rotate-left" },
      content: `<p>${L("AIIMG.Tiers.ResetBody")}</p>`,
      rejectClose: false
    });
    if (!ok) return;
    // cleanup AIG-4: the tier overrides are written by the one writer page (sync/world-store.mjs)
    await worldOp(TIER_SETTING, "clear", {}, { local: () => game.settings.set(MODULE_ID, TIER_SETTING, {}) });
    this.tiersOpen = true;
    this.render();
  }

  static async #onSubmit(event, form, formData) {
    if (!game.user?.isGM) return;
    const data = formData.object;
    const errors = [];
    let changed = 0;
    // 1. keys (only the providers whose value changed); a refused key keeps the rest going and is reported at the end
    try { if (await saveKeysFromForm(form, data)) changed++; } catch (e) { errors.push(e.message); }
    // 2. moved world settings and limits, written only when the value differs
    for (const [name, value] of Object.entries(data)) {
      if (!name.startsWith(`${MODULE_ID}.`)) continue;
      const key = name.slice(MODULE_ID.length + 1);
      const s = settingOf(key);
      if (!s || s.scope === "client" || !s.type) continue;
      // bughunt r4: a non-limit field left as rendered is not written, so a value changed elsewhere since the render
      // (another GM / tab, Configure Settings) is not put back; limits follow the store live instead (L-2, syncLimit)
      const shown = this.#shownForm;
      if (!key.startsWith("limit.") && shown && name in shown && stableStringify(shown[name]) === stableStringify(value)) continue;
      const before = safeGet(MODULE_ID, key);
      let next = value;
      if (key.startsWith("limit.")) {
        // R-9: empty = no limit (0), as the line under the field says; not a number = refused by name, nothing saved
        const c = cleanLimitInput(value);
        if (!c.ok) { errors.push(`${L(s.name ?? key)}: ${L("AIIMG.Hub.LimitInvalid")}`); continue; }
        next = c.value;
      }
      else try { next = s.type.clean(value); } catch { /* set() validates */ }
      if (stableStringify(before) === stableStringify(next)) continue;
      try { await game.settings.set(MODULE_ID, key, next); changed++; if (shown) shown[name] = value; }
      catch (e) { errors.push(`${L(s.name ?? key)}: ${e.message}`); }
    }
    // 3. tier overrides
    if (Object.keys(data).some((k) => k.startsWith("tier."))) {
      const before = normalizeTierOverrides(safeGet(MODULE_ID, TIER_SETTING));
      // bughunt r4: only the tier fields changed here go over the stored overrides (not the whole, maybe stale, table)
      const next = normalizeTierOverrides(this.#shownForm ? tierEditsOnto(before, this.#shownForm, data) : tierOverridesFromForm(data));
      if (stableStringify(next) !== stableStringify(before)) {
        // cleanup AIG-4: the same edits applied by the one writer page to the overrides stored THEN (sync/world-store.mjs): another
        // GM's tier save that landed after this page's copy is kept (before: this page's whole table won)
        const tierOnly = (o) => Object.fromEntries(Object.entries(o ?? {}).filter(([k]) => k.startsWith("tier.")));
        const local = () => game.settings.set(MODULE_ID, TIER_SETTING, next);
        if (this.#shownForm) await worldOp(TIER_SETTING, "edits", { shown: tierOnly(this.#shownForm), now: tierOnly(data) }, { local });
        else await worldOp(TIER_SETTING, "replace", { value: next }, { local });
        changed++;
        if (this.#shownForm) for (const [k, v] of Object.entries(data)) if (k.startsWith("tier.")) this.#shownForm[k] = v;
      }
    }
    // 4. Talking Heads' per-run cap (its own client setting; the rest of its prefs stay as they are)
    const th = thPrefs();
    if (th && "thCap" in data) {
      const cap = Math.max(0, Number(data.thCap) || 0);
      const before = Number.isFinite(Number(th.cap)) ? Number(th.cap) : TH_CAP_DEFAULT;
      // R-3: only a cap edited HERE is written; an untouched field never puts back a value the workshop changed since
      if (cap !== before && cap !== this.thCapShown) {
        try { await game.settings.set(TH_ID, TH_PREFS, { ...th, cap }); changed++; }
        catch (e) { errors.push(e.message); }
      }
    }
    if (errors.length) ui.notifications.error(errors.join(" · "));
    else ui.notifications.info(L(changed ? "AIIMG.Hub.Saved" : "AIIMG.Hub.NothingChanged"));
    this.saveFailed = errors.length > 0;
    // R-8: open generate windows show the new limits, keys and tiers at once
    if (changed) import("./generate-dialog.mjs").then((m) => m.refreshGenerateDialogs?.()).catch(() => {});
    // a refused field keeps what was typed (no re-render), so it can be corrected
    if (!this.saveFailed) await this.render();
  }
}

export const openHub = (o) => HubApp.open(o);

// R-3: Talking Heads' prefs changed (its workshop saved them): an open hub follows the cap (this browser's change only)
watchSettings((k) => k === `${TH_ID}.${TH_PREFS}`, (k, { value }) => {
  const app = foundry.applications.instances.get(APP_ID);
  if (app?.rendered) app.syncThCap(value);
}, { world: false });

// bugfix L-2: a limit or the spend changed (this browser or another): an open hub follows it without a re-render
const isLimitKey = (k) => {
  if (!k.startsWith(`${MODULE_ID}.`)) return false;
  const key = k.slice(MODULE_ID.length + 1);
  return key.startsWith("limit.") || key === "usage";
};
watchSettings(isLimitKey, (k) => {
  const app = foundry.applications.instances.get(APP_ID);
  if (app?.rendered) app.syncLimit(k.slice(MODULE_ID.length + 1));
}, { client: false });
// bughunt r3: the spend is booked in per-page shares on the GM users (limits.mjs recordCost), not only in the setting
Hooks.on("updateUser", (user, changes) => {
  if (!user?.isGM || !foundry.utils.hasProperty(changes ?? {}, `flags.${MODULE_ID}`)) return;
  const app = foundry.applications.instances.get(APP_ID);
  if (app?.rendered) app.syncLimit("usage");
});

// API (GM): other modules and macros open the hub with game.modules.get("moinens-ai-gen").api.openHub({tab})
Hooks.on("aiImageGen.ready", (api) => {
  if (!game.user?.isGM || !api) return;
  api.openHub ??= (o) => HubApp.open(o);
  api.openLimits ??= (which) => HubApp.openLimits(which);
});
