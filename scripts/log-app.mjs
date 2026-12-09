import { MODULE_ID } from "./constants.mjs";
import { fmtBytes } from "./optimize.mjs";
import { PROVIDERS } from "./providers/index.mjs";
import { readLog, clearLog, toCSV, toJSON, FREE_KINDS, LOCAL_PROVIDER, isFreeEntry } from "./call-log.mjs";
import { getUsage, pendingBatchCost } from "./limits.mjs";
import { getLimit } from "./settings.mjs";
import { getBatch } from "./batch/record.mjs";
import { isStalePending } from "./batch/settle.mjs";
import { budgetChips, pluralForm, spentOf, matchesCharge } from "./log-logic.mjs";
import { fitHeight } from "./fit-window.mjs";
import { scope } from "./sync/scope.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;

const MAX_ROWS = 500;
const KINDS = ["fast", "test", "batch-submit", "batch-result", "limit-blocked", "build", "build-prewarm", ...FREE_KINDS];   // build*: AI builder harness (harness.mjs); FREE_KINDS: free local runs (2026-12-06)
const CHARGES = ["paid", "free"];   // 2026-12-06: the "Cost" filter (log-logic matchesCharge)
const STATUSES = ["ok", "error", "blocked", "pending", "cancelled"];

const liveName = (uuid) => { if (!uuid) return ""; try { return fromUuidSync(uuid)?.name ?? ""; } catch { return ""; } };
/** The provider column: the browser engine says "this browser" (free), a paid provider its own label. */
const providerLabel = (v) => (v === LOCAL_PROVIDER ? loc("AIIMG.Log.LocalProvider") : PROVIDERS[v]?.label ?? v ?? "");
const loc = (key) => (game.i18n.has(key) ? game.i18n.localize(key) : key.split(".").pop());
const money = (n, estimated = false) => (n == null ? "" : `${estimated ? "~" : ""}$${Number(n).toFixed(Number(n) >= 1 ? 2 : 4)}`);
const dur = (ms) => (ms == null ? "" : ms < 1000 ? `${Math.round(ms)} ms` : ms < 120000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60000)} min`);

/** Log wywołań: tabela, filtry, sumy, eksport CSV/JSON. */
export class LogApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-log`,
    classes: ["aiimg-log"],
    tag: "div",
    window: { title: "AIIMG.Log.Title", icon: "fa-solid fa-clipboard-list", resizable: true },
    position: { width: 1040, height: 620 },
    actions: {
      toggle: LogApp.#onToggle,
      copyPrompt: LogApp.#onCopy,
      exportCsv: LogApp.#onExportCsv,
      exportJson: LogApp.#onExportJson,
      clear: LogApp.#onClear,
      refresh: LogApp.#onRefresh,
      resetFilters: LogApp.#onResetFilters,
      preset: LogApp.#onPreset
    }
  };

  static PARTS = {
    filters: { template: `modules/${MODULE_ID}/templates/log-filters.hbs` },
    table: { template: `modules/${MODULE_ID}/templates/log.hbs`, scrollable: [".aiimg-log-scroll"] }
  };

  static #instance;

  /** @param {{from?:string, to?:string}} [o]  UX phase 3 fix: open on a date range (YYYY-MM-DD), e.g. Pracownia's history window */
  static open({ from, to } = {}) {
    this.#instance ??= new this();
    if (from !== undefined || to !== undefined) Object.assign(this.#instance.#f, { from: from ?? "", to: to ?? "" });
    this.#instance.render({ force: true });
    return this.#instance;
  }

  #f = { provider: "", model: "", status: "", kind: "", charge: "", from: "", to: "", q: "" };
  #all = [];
  #timer = null;
  #hooks = scope();   // C6: this window's hooks, dropped together on close
  /** Expanded row ids; kept here (not in the DOM) so a live update does not collapse what you are reading. */
  #open = new Set();

  #hook = () => {
    if (this.state < ApplicationV2.RENDER_STATES.RENDERING) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.render({ parts: ["table"] }), 150);
  };

  /** Layout pass: fit the window to the table on open (up to the screen); later renders (filters, new rows) only grow it. */
  #fitted = false;
  _onRender(context, options) {
    super._onRender?.(context, options);
    fitHeight(this, { scrollers: [".aiimg-log-scroll"], min: 320, growOnly: this.#fitted, force: options.isFirstRender });
    this.#fitted = true;
  }

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    this.#hooks.on("aiImageGen.logUpdate", this.#hook);
    // The window element is rebuilt on every open, so the listeners belong to the first render of each open.
    const onChange = (ev) => {
      const el = ev.target.closest("[data-f]");
      if (!el || !this.element.contains(el)) return;
      this.#f[el.dataset.f] = el.value;
      if (el.dataset.f === "q") {
        clearTimeout(this.#timer);
        this.#timer = setTimeout(() => this.render({ parts: ["table"] }), 200);
      } else this.render({ parts: ["table"] });
    };
    this.element.addEventListener("input", (ev) => { if (ev.target.dataset?.f === "q") onChange(ev); });
    this.element.addEventListener("change", (ev) => { if (ev.target.dataset?.f !== "q") onChange(ev); });
    this.element.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      const row = ev.target.closest?.("tr.aiimg-log-row");
      if (!row || ev.target !== row) return;
      ev.preventDefault();
      ev.stopPropagation();
      this.#toggleRow(row.dataset.id);
    });
  }

  _onClose(options) {
    super._onClose?.(options);
    this.#fitted = false;
    this.#hooks.dispose();
    clearTimeout(this.#timer);
  }

  #filtered() {
    const f = this.#f;
    const from = f.from ? new Date(`${f.from}T00:00:00`).getTime() : -Infinity;
    const to = f.to ? new Date(`${f.to}T23:59:59.999`).getTime() : Infinity;
    const q = f.q.trim().toLowerCase();
    return this.#all.filter((e) => {
      if (f.provider && e.provider !== f.provider) return false;
      if (f.model && e.model !== f.model) return false;
      if (f.status && e.status !== f.status) return false;
      if (f.kind && e.kind !== f.kind) return false;
      if (!matchesCharge(e, f.charge)) return false;
      const t = Date.parse(e.ts);
      if (t < from || t > to) return false;
      if (q && !`${e.prompt ?? ""}\n${e.description ?? ""}\n${e.docName ?? ""}\n${e.error ?? ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }

  async _preparePartContext(partId, context) {
    context = await super._preparePartContext?.(partId, context) ?? context;
    this.#all = await readLog(); // z pamięci (cache call-log), tanie
    const f = this.#f;
    if (partId === "filters") {
      const uniq = (k) => [...new Set(this.#all.map((e) => e[k]).filter(Boolean))].sort();
      const opts = (vals, cur, label = (v) => v) => [{ value: "", label: loc("AIIMG.Log.All"), selected: !cur },
        ...vals.map((v) => ({ value: v, label: label(v), selected: v === cur }))];
      context.f = f;
      context.providers = opts(uniq("provider"), f.provider, providerLabel);
      context.models = opts(uniq("model"), f.model);
      context.statuses = opts(STATUSES, f.status, (v) => loc(`AIIMG.Log.Status.${v}`));
      context.kinds = opts(KINDS, f.kind, (v) => loc(`AIIMG.Log.Kind.${v}`));
      context.charges = opts(CHARGES, f.charge, (v) => loc(`AIIMG.Log.Charge.${v}`));
    } else if (partId === "table") {
      const rows = this.#filtered();
      const fast = rows.filter((e) => e.kind === "fast" && e.status === "ok" && e.durationMs != null);
      // N5: a submit row counts as queued only while its batch is really in flight (old rows of finished/removed
      // batches that still say "pending" are shown as "untracked" and left out)
      const stale = new Set(rows.filter((e) => isStalePending(e, getBatch)).map((e) => e.id));
      context.summary = {
        count: rows.length,
        // 2026-12-06: free local runs are listed too; the count says how many of the rows they are (never in "spent")
        free: rows.filter(isFreeEntry).length,
        countWord: game.i18n.localize(`AIIMG.Log.CallsN.${pluralForm(rows.length, game.i18n.lang, (f) => game.i18n.has(`AIIMG.Log.CallsN.${f}`))}`),
        // R-02/R-03 fix: one spend rule with Pracownia (log-logic spentOf)
        spent: money(rows.reduce((s, e) => s + spentOf(e), 0)),
        queued: money(rows.filter((e) => e.kind === "batch-submit" && e.status === "pending" && !stale.has(e.id)).reduce((s, e) => s + (e.cost ?? 0), 0), true),
        avg: fast.length ? dur(fast.reduce((s, e) => s + e.durationMs, 0) / fast.length) : "—"
      };
      // F20: spent today / this month against the limits (the booked counters the limits check, + batches in flight)
      try {
        const u = getUsage();
        context.budget = budgetChips({ day: u.day, month: u.month, committed: pendingBatchCost(),
          dailyLimit: Number(getLimit("daily")) || 0, monthlyLimit: Number(getLimit("monthly")) || 0 })
          .map((c) => ({ ...c, label: loc(`AIIMG.Log.Budget.${c.key}`), text: c.limit ? `${money(c.spent)} / ${money(c.limit)}` : `${money(c.spent)} · ${loc("AIIMG.Log.Budget.NoLimit")}`,
            tip: game.i18n.format("AIIMG.Log.Budget.Tip", { committed: money(c.committed), left: c.limit ? money(Math.max(0, c.left)) : "∞" }) }));
      } catch { context.budget = []; }
      context.capped = rows.length > MAX_ROWS ? game.i18n.format("AIIMG.Log.Capped", { n: MAX_ROWS, total: rows.length }) : "";
      context.empty = rows.length === 0;
      context.rows = rows.slice(0, MAX_ROWS).map((e) => ({
        id: e.id,
        open: this.#open.has(e.id),
        time: new Date(e.ts).toLocaleString(game.i18n.lang || undefined),
        kind: e.kind, kindLabel: loc(`AIIMG.Log.Kind.${e.kind}`),
        status: stale.has(e.id) ? "untracked" : e.status,
        statusLabel: stale.has(e.id) ? loc("AIIMG.Log.Status.untracked") : loc(`AIIMG.Log.Status.${e.status}`),
        provider: providerLabel(e.provider),
        free: isFreeEntry(e),
        model: e.model ?? "",
        duration: dur(e.durationMs),
        // a free local run says "free" instead of $0.0000 (paid rows keep their figure)
        cost: isFreeEntry(e) ? loc("AIIMG.Log.Free") : money(e.cost, e.costKind === "estimated"),
        // TH #6: the live actor/document name (batch items of other modules are named like "smile.p0a8de_raw")
        doc: liveName(e.docUuid) || (e.docName ?? ""),
        prompt: e.prompt ?? "",
        short: (e.prompt ?? e.error ?? "").replace(/\s+/g, " ").slice(0, 110),
        // decision 27: the prompt lives only in the browser of the GM who made the call (never in the log file)
        elsewhere: !e.prompt && e.localOnly ? game.i18n.format("AIIMG.Log.PromptElsewhere", { user: e.user || "?" }) : "",
        error: e.error ?? "",
        details: [
          [isFreeEntry(e) ? "AIIMG.Log.LocalRun" : "AIIMG.Log.Route", e.route], ["AIIMG.Log.Size", e.size], ["AIIMG.Config.Quality", e.quality],
          ["AIIMG.Log.ImageSize", e.imageSize], ["AIIMG.Log.Thinking", e.thinkingLevel],
          ["AIIMG.Log.Refs", e.refsCount], ["AIIMG.Log.Tokens", e.tokens ? `${e.tokens.in} → ${e.tokens.out}` : ""],
          ["AIIMG.Log.RefTokens", e.tokens?.img != null || e.estTokens?.refs != null ? game.i18n.format("AIIMG.Log.RealVsEst", { real: e.tokens?.img ?? "?", est: e.estTokens?.refs ?? "?" }) : ""],
          ["AIIMG.Log.OutTokens", e.estTokens?.out != null ? game.i18n.format("AIIMG.Log.RealVsEst", { real: e.tokens?.out ?? "?", est: e.estTokens.out }) : ""],
          // Gemini thinking: billed, outside "out" (call-log tokensFrom)
          ["AIIMG.Log.ThoughtTokens", e.tokens?.thoughts ?? ""],
          // 2026-12-09: the image part of the output (call-log tokensFrom imgOut)
          ["AIIMG.Log.ImageOutTokens", e.tokens?.imgOut ?? ""],
          // a batch result: the wait between its arrival and its save (retried saves), apart from the provider's time
          ["AIIMG.Log.IngestWait", e.ingestMs != null ? `${dur(e.ingestMs)}${e.saveTries ? ` · ${game.i18n.format("AIIMG.Log.SaveTries", { n: e.saveTries })}` : ""}` : ""],
          ["AIIMG.Log.Optimized", e.bytesBefore != null ? `${fmtBytes(e.bytesBefore)} → ${fmtBytes(e.bytesAfter)} (${e.optimizedVia ?? "?"}${e.savedFormat ? `, ${String(e.savedFormat).toUpperCase()}` : ""})` : ""],
          // 2026-12-09: a module's handler re-saved the batch's raw file (scene map): the raw file's own size
          ["AIIMG.Log.RawBytes", e.rawBytes != null ? fmtBytes(e.rawBytes) : ""],
          ["AIIMG.Log.Transparent", e.transparent ? "✓" : ""],
          ["AIIMG.Log.Description", e.description && e.description !== e.prompt ? e.description : ""], ["AIIMG.Log.Type", e.typeKey], ["AIIMG.Log.Batch", e.batchId],
          ["AIIMG.Log.Uuid", e.docUuid], ["AIIMG.Log.Caller", e.caller], ["AIIMG.Log.User", e.user]
        ].filter(([, v]) => v !== undefined && v !== "").map(([k, v]) => ({ label: loc(k), value: String(v) }))
      }));
    }
    return context;
  }

  static #onToggle(event, target) {
    if (event.target.closest("button")) return;
    this.#toggleRow(target.dataset.id);
  }

  #toggleRow(id) {
    const row = this.element.querySelector(`tr.aiimg-log-row[data-id="${CSS.escape(id)}"]`);
    const detail = this.element.querySelector(`tr.aiimg-log-detail[data-for="${CSS.escape(id)}"]`);
    if (!row || !detail) return;
    const open = !this.#open.has(id);
    if (open) this.#open.add(id); else this.#open.delete(id);
    detail.hidden = !open;
    row.classList.toggle("open", open);
    row.setAttribute("aria-expanded", String(open));
  }

  static async #onCopy(event, target) {
    event.stopPropagation();
    const row = this.#all.find((e) => e.id === target.dataset.id);
    const text = row?.prompt ?? "";
    if (!text) return;
    try { await game.clipboard.copyPlainText(text); }
    catch { await navigator.clipboard.writeText(text); }
    ui.notifications.info(game.i18n.localize("AIIMG.Log.Copied"));
  }

  static #stamp() { return new Date().toISOString().slice(0, 10); }

  static #onExportCsv() {
    foundry.utils.saveDataToFile(toCSV(this.#filtered()), "text/csv", `moinens-ai-gen-log-${LogApp.#stamp()}.csv`);
  }

  static #onExportJson() {
    foundry.utils.saveDataToFile(toJSON(this.#filtered()), "application/json", `moinens-ai-gen-log-${LogApp.#stamp()}.json`);
  }

  static async #onClear() {
    const ok = await DialogV2.confirm({
      window: { title: game.i18n.localize("AIIMG.Log.Clear") },
      content: `<p>${game.i18n.localize("AIIMG.Log.ClearConfirm")}</p>`,
      yes: { default: false }
    });
    if (!ok) return;
    await clearLog();
    this.#all = [];
    this.render({ parts: ["filters", "table"] });
  }

  static async #onRefresh() {
    this.#all = await readLog();
    this.render({ parts: ["filters", "table"] });
  }

  /** F20: date presets (today / this month) for the money question. */
  static #onPreset(event, target) {
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, "0");
    const today = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
    if (target.dataset.preset === "today") Object.assign(this.#f, { from: today, to: today });
    else if (target.dataset.preset === "month") Object.assign(this.#f, { from: `${today.slice(0, 7)}-01`, to: today });
    else Object.assign(this.#f, { from: "", to: "" });
    this.render({ parts: ["filters", "table"] });
  }

  static #onResetFilters() {
    this.#f = { provider: "", model: "", status: "", kind: "", charge: "", from: "", to: "", q: "" };
    this.render({ parts: ["filters", "table"] });
  }
}
