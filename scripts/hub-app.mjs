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
import { getUsage, committedCost } from "./limits.mjs";
import { fmtMoney } from "./gen-rules.mjs";
import { detectImageTypes } from "./image-types.mjs";
import { getConfig, isConfigured } from "./config-store.mjs";
import * as providers from "./providers/index.mjs";
import { vaultKey, reloadVault } from "./key-vault.mjs";
import { KINDS, TIERS, TIER_SETTING, tierChoice, normalizeTierOverrides, PROVIDER_TIERS } from "./tiers.mjs";
import {
  HUB_TABS, MAIN_LIMIT, EXTRA_LIMITS, groupHubSettings, cleanTab, budgetView, limitTarget, tierOverridesFromForm, startSteps
} from "./hub-model.mjs";
import { stableStringify } from "./config-ui-model.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const APP_ID = `${MODULE_ID}-hub`;
const TH_ID = "moinens-talking-heads";
const TH_PREFS = "genPrefs";
const TH_CAP_DEFAULT = 1; // TH workshop.mjs DEFAULT_PREFS.cap
const TIER_QUALITIES = ["low", "medium", "high", "xhigh", "max"];
const TAB_ICONS = { start: "fa-solid fa-flag-checkered", budget: "fa-solid fa-coins", types: "fa-solid fa-images", advanced: "fa-solid fa-sliders" };

const L = (k) => game.i18n.localize(k);
const F = (k, d) => game.i18n.format(k, d);
const settingId = (key) => `${MODULE_ID}.${key}`;
const settingOf = (key) => game.settings.settings.get(settingId(key));
const safeGet = (ns, key) => { try { return game.settings.get(ns, key); } catch { return undefined; } };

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
      reveal: function (event, target) { revealKey(this.element, target); },
      check: function (event, target) { return checkKeyInto(this.element, target); },
      openType: HubApp.#onOpenType,
      openTypes: HubApp.#onOpenType,
      openLog: () => import("./log-app.mjs").then((m) => m.LogApp.open()),
      openBatches: () => import("./batch-app.mjs").then((m) => m.BatchesApp.open()),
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
        text: s.id === "keys" ? (s.done ? F("AIIMG.Hub.Step.keysDone", { list: keysSet.map((p) => providers.PROVIDERS[p]?.label ?? p).join(", ") }) : L("AIIMG.Hub.Step.keysTodo"))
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
    const usage = getUsage();
    const v = budgetView({ spent: usage.month, committed: committedCost(), cap: monthlyCap });
    return {
      main: this.#field(`limit.${MAIN_LIMIT}`),
      cap: monthlyCap,
      view: v,
      today: fmtMoney(usage.day),
      month: fmtMoney(usage.month),
      committed: v.committed > 0 ? fmtMoney(v.committed) : "",
      remaining: v.remaining == null ? "" : fmtMoney(v.remaining),
      capText: v.cap ? fmtMoney(v.cap) : "",
      line: v.cap
        ? F("AIIMG.Hub.Budget.Line", { spent: fmtMoney(v.spent), cap: fmtMoney(v.cap), remaining: fmtMoney(v.remaining) })
        : F("AIIMG.Hub.Budget.LineNoCap", { spent: fmtMoney(v.spent) }),
      extras: EXTRA_LIMITS.map((k) => this.#field(`limit.${k}`)).filter(Boolean)
    };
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

  /** Every model of every provider, for the tier override selects. */
  #modelOptions() {
    return PROVIDER_IDS.map((p) => ({
      label: providers.PROVIDERS[p]?.label ?? p,
      models: providers.listModels(p).map((m) => ({ value: `${p}|${m.id}`, label: m.label ?? m.id }))
    }));
  }

  #tiersContext() {
    const overrides = normalizeTierOverrides(safeGet(MODULE_ID, TIER_SETTING));
    const optionGroups = this.#modelOptions();
    const modelLabel = (p, id) => providers.listModels(p).find((m) => m.id === id)?.label ?? id;
    const quality = (q) => (game.i18n.has(`AIIMG.Quality.${q}`) ? L(`AIIMG.Quality.${q}`) : q);
    const rows = KINDS.map((kind) => ({
      kind,
      label: L(`AIIMG.Tiers.Kind.${kind}`),
      cells: TIERS.map((tier) => {
        const ov = overrides[kind]?.[tier] ?? {};
        // what the default is (for an OpenAI type; other providers use their own cheapest / best, said in the hint)
        const d = tierChoice(kind, tier, { base: { provider: "openai" }, overrides: {} });
        const dModel = tier === "good" ? L("AIIMG.Tiers.TypeModel") : modelLabel(d.provider, d.model);
        const dQuality = tier === "good" && kind === "depth" ? L("AIIMG.Tiers.TypeQuality") : quality(d.quality);
        const sel = ov.model ? `${ov.provider}|${ov.model}` : "";
        return {
          tier, kind,
          name: `tier.${kind}.${tier}`,
          changed: !!(ov.model || ov.quality),
          defaultModel: L("AIIMG.Tiers.DefaultModel"),
          defaultQuality: L("AIIMG.Tiers.DefaultQuality"),
          defaultTip: F("AIIMG.Tiers.Default", { v: `${dModel} · ${dQuality}` }),
          groups: optionGroups.map((g) => ({ label: g.label, models: g.models.map((m) => ({ ...m, selected: m.value === sel })) })),
          qualities: TIER_QUALITIES.map((q) => ({ id: q, label: quality(q), selected: q === ov.quality }))
        };
      })
    }));
    return {
      heads: TIERS.map((t) => L(`AIIMG.Tiers.Tier.${t}`)),
      // what "default" means per tier (OpenAI type), under the column heads: the selects stay short
      headDefaults: TIERS.map((t) => {
        const d = tierChoice("portrait", t, { base: { provider: "openai" }, overrides: {} });
        return `${t === "good" ? L("AIIMG.Tiers.TypeModel") : modelLabel(d.provider, d.model)} · ${quality(d.quality)}`;
      }),
      rows,
      changed: rows.reduce((n, r) => n + r.cells.filter((c) => c.changed).length, 0),
      providerHint: F("AIIMG.Tiers.ProviderHint", {
        gemini: `${modelLabel("gemini", PROVIDER_TIERS.gemini.draft.model)} / ${modelLabel("gemini", PROVIDER_TIERS.gemini.best.model)}`,
        openrouter: `${modelLabel("openrouter", PROVIDER_TIERS.openrouter.draft.model)} / ${modelLabel("openrouter", PROVIDER_TIERS.openrouter.best.model)}`
      })
    };
  }

  #thContext() {
    const p = thPrefs();
    if (!p) return null;
    const cap = Number.isFinite(Number(p.cap)) ? Math.max(0, Number(p.cap)) : TH_CAP_DEFAULT;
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
    el.querySelector("details.aiimg-hub-extra")?.addEventListener("toggle", (ev) => { this.extraOpen = ev.target.open; });
    el.querySelector("details.aiimg-hub-tiers")?.addEventListener("toggle", (ev) => { this.tiersOpen = ev.target.open; });
    // the meter follows the main limit while it is typed (no re-render)
    el.querySelector(`[name="${settingId(`limit.${MAIN_LIMIT}`)}"]`)?.addEventListener("input", (ev) => this.#updateMeter(Number(ev.target.value)));
    if (this.#focus) {
      const f = el.querySelector(`[name="${CSS.escape(this.#focus)}"]`);
      this.#focus = null;
      // after Foundry's own post-render focus (it would take the focus back to the window)
      if (f) setTimeout(() => { f.scrollIntoView?.({ block: "center" }); f.focus(); }, 60);
    }
  }

  #updateMeter(cap) {
    const el = this.element;
    const usage = getUsage();
    const v = budgetView({ spent: usage.month, committed: committedCost(), cap });
    const meter = el.querySelector("[data-role=budgetMeter]");
    const line = el.querySelector("[data-role=budgetLine]");
    if (meter) { meter.hidden = !v.cap; meter.value = v.pct; meter.dataset.state = v.state; }
    if (line) line.textContent = v.cap
      ? F("AIIMG.Hub.Budget.Line", { spent: fmtMoney(v.spent), cap: fmtMoney(v.cap), remaining: fmtMoney(v.remaining) })
      : F("AIIMG.Hub.Budget.LineNoCap", { spent: fmtMoney(v.spent) });
  }

  /** Switch section without a re-render (unsaved edits elsewhere stay in the form). Arrow keys move along the tabs. */
  static #onTab(event, target) {
    this.#showTab(target.dataset.tab, true);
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
  }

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
    await game.settings.set(MODULE_ID, TIER_SETTING, {});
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
      const before = safeGet(MODULE_ID, key);
      let next = value;
      try { next = s.type.clean(value); } catch { /* set() validates */ }
      if (stableStringify(before) === stableStringify(next)) continue;
      try { await game.settings.set(MODULE_ID, key, next); changed++; }
      catch (e) { errors.push(`${L(s.name ?? key)}: ${e.message}`); }
    }
    // 3. tier overrides
    if (Object.keys(data).some((k) => k.startsWith("tier."))) {
      const next = normalizeTierOverrides(tierOverridesFromForm(data));
      const before = normalizeTierOverrides(safeGet(MODULE_ID, TIER_SETTING));
      if (stableStringify(next) !== stableStringify(before)) { await game.settings.set(MODULE_ID, TIER_SETTING, next); changed++; }
    }
    // 4. Talking Heads' per-run cap (its own client setting; the rest of its prefs stay as they are)
    const th = thPrefs();
    if (th && "thCap" in data) {
      const cap = Math.max(0, Number(data.thCap) || 0);
      const before = Number.isFinite(Number(th.cap)) ? Number(th.cap) : TH_CAP_DEFAULT;
      if (cap !== before) {
        try { await game.settings.set(TH_ID, TH_PREFS, { ...th, cap }); changed++; }
        catch (e) { errors.push(e.message); }
      }
    }
    if (errors.length) ui.notifications.error(errors.join(" · "));
    else ui.notifications.info(L(changed ? "AIIMG.Hub.Saved" : "AIIMG.Hub.NothingChanged"));
    this.render();
  }
}

export const openHub = (o) => HubApp.open(o);

// API (GM): other modules and macros open the hub with game.modules.get("moinens-ai-gen").api.openHub({tab})
Hooks.on("aiImageGen.ready", (api) => {
  if (!game.user?.isGM || !api) return;
  api.openHub ??= (o) => HubApp.open(o);
  api.openLimits ??= (which) => HubApp.openLimits(which);
});
