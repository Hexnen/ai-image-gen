// UX phase 3 (I-1, I-14): "Pracownia" — one window for ALL generation work of ai-gen and the modules that use it.
// Rows come from jobs-model.mjs (batch records, Now runs in flight, the call log, registered sources such as Talking
// Heads), grouped by what they are for (actor, item, AI Tile…), with four views over one list: Do wyboru / W toku /
// Błędy / Historia. One primary action per row; the old Batches and Log windows stay one click away (and on the API).
import { MODULE_ID } from "../constants.mjs";
import { listBatches, getBatch, checkBatches, pollState, retryBatchSave, retryableItems } from "../batch/index.mjs";
import { itemHelpers, openerFor, reasonFor } from "../batch-ui.mjs";
import { markBatchesSeen, attention } from "../batch-notify.mjs";
import { canUndoBatch, undoBatch, openHistoryFor, hasHistory, historyOf, itemTargets } from "../history.mjs";
import { createHoverPreview } from "../readiness/hover-preview.mjs";
import { fileOfStem } from "./result-pictures.mjs";
import { outcomeOf } from "../batch/outcome.mjs";
import { openPickForBatch } from "../pick-app.mjs";
import { readLog } from "../call-log.mjs";
import { detectImageTypes } from "../image-types.mjs";
import { fmtMoney, moneyDecimals } from "../gen-rules.mjs";
import { safeMessage } from "../redact.mjs";
import { reasonSentence } from "../reason-text.mjs";
import { statusPillHTML } from "../ui-kit/index.mjs";
import { moneyMeterHTML } from "../ui-kit/meter.mjs";
import { liveWallet } from "../ui-kit/live.mjs";
import { batchRows, nowRows, logRows, sourceRows, foldPlanFailures, groupRows, viewCounts, defaultView, historySummary, historyFrom, historyFromDate, VIEWS, HISTORY_DAYS } from "./jobs-model.mjs";
import { listNowJobs, jobSources, jobSource, ownedCallers, cancelNowJob } from "./registry.mjs";
import { shortDuration } from "../batch/outcome.mjs";
import { retryTarget } from "../history-core.mjs";
import { fitHeight } from "../fit-window.mjs";
import { clock, tx } from "../ui-kit/util.mjs";
import { scope } from "../sync/scope.mjs";

const { ApplicationV2, HandlebarsApplicationMixin } = foundry.applications.api;
const P = "AIIMG.Pracownia";
/** How many of a row's result pictures are shown; the rest is "+N". */
const SHOTS = 3;
/** A stored picture path as a browser address. */
const urlOf = (p) => (/^https?:/i.test(p) ? p : foundry.utils.getRoute(p));
/** Polish-safe plural: `${key}.one|few|many|other` with {n}. */
const plural = (key, n, en) => {
  let form = "other";
  try { form = new Intl.PluralRules(game.i18n.lang || "en").select(n); } catch { /* unknown */ }
  for (const f of [form, "other"]) if (game.i18n.has(`${key}.${f}`)) return game.i18n.format(`${key}.${f}`, { n });
  return (n === 1 ? en.one : en.other).replace("{n}", n);
};
const when = (t) => {
  const d = new Date(t);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return clock(t);
  const y = new Date(today); y.setDate(today.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return tx(`${P}.Yesterday`, "yesterday {time}", { time: clock(t) });
  return d.toLocaleString(game.i18n?.lang || [], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};
const secs = (ms) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** Row state -> kit pill state + our own word. */
const PILL = { pick: "pick", approve: "pick", waiting: "running", running: "running", processing: "running", expiring: "warn", retry: "warn", error: "error", partial: "warn", refused: "error", cancelled: "none", blocked: "none", done: "ok" };
const KIND_ICON = { actor: "fa-solid fa-user", item: "fa-solid fa-suitcase", tile: "fa-solid fa-vector-square", scene: "fa-solid fa-map", token: "fa-solid fa-circle-user",
  macro: "fa-solid fa-code", journal: "fa-solid fa-book-open", table: "fa-solid fa-table-list", other: "fa-solid fa-image", "": "fa-solid fa-puzzle-piece" };
const ACT_ICON = { pick: "fa-solid fa-hand-pointer", check: "fa-solid fa-arrows-rotate", retrySave: "fa-solid fa-floppy-disk", retry: "fa-solid fa-rotate-right",
  undo: "fa-solid fa-rotate-left", history: "fa-solid fa-clock-rotate-left", open: "fa-solid fa-up-right-from-square", source: "fa-solid fa-up-right-from-square", log: "fa-solid fa-clipboard-list",
  cancel: "fa-solid fa-xmark", limits: "fa-solid fa-sliders" };
const ACT_EN = { pick: "Pick", check: "Check now", retrySave: "Save again", retry: "Try again", undo: "Undo", history: "History", open: "Open", source: "Open", log: "Show in the log",
  cancel: "Cancel", limits: "Limits" };
const STATE_EN = { pick: "To pick", approve: "To approve", waiting: "Waiting", running: "In progress", processing: "Processing", expiring: "Expiring", retry: "Not saved", error: "Failed", partial: "Partly failed", refused: "Refused", cancelled: "Cancelled", blocked: "Stopped by a limit", done: "Done" };
/** R-01/R-12: the accent (primary) button is only for what the GM has to do: pick, save again, or make a failure again. */
const PRIMARY = new Set(["pick", "retry", "retrySave"]);

const docOf = (uuid) => { try { return uuid ? foundry.utils.fromUuidSync(uuid) : null; } catch { return null; } };
/** The open generate dialog running a Teraz run for this document (R-12: "Otwórz" brings it back). */
const runWindowOf = (uuid) => {
  if (!uuid) return null;
  for (const app of foundry.applications.instances.values()) {
    if (app?.rendered && app.doc?.uuid === uuid && app.busy === "fast" && app.options?.classes?.includes?.("aiimg-generate")) return app;
  }
  return null;
};
/** Identity of a control across re-renders (R-06): its row, its action and what it acts on. */
const focusKeyOf = (el) => {
  if (!el) return null;
  return JSON.stringify([el.closest?.("[data-row]")?.dataset.row ?? "", el.closest?.("[data-group]")?.dataset.group ?? "", el.tagName,
    el.dataset?.action ?? "", el.dataset?.act ?? "", el.dataset?.view ?? "", el.getAttribute?.("name") ?? ""]);
};
/** Thumbnail of a target: its image (actor, item, token), a scene's thumbnail. */
const imgOf = (uuid) => {
  const d = docOf(uuid);
  return d?.img ?? d?.texture?.src ?? d?.thumb ?? "";
};

export class PracowniaApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-pracownia`,
    classes: ["aiimg-pracownia"],
    tag: "div",
    window: { title: "AIIMG.Pracownia.Title", icon: "fa-solid fa-swatchbook", resizable: true },
    position: { width: 820, height: 640 },
    actions: {
      view: PracowniaApp.#onView,
      row: PracowniaApp.#onRow,
      more: PracowniaApp.#onMore,
      zoomShot: (event, target) => new foundry.applications.apps.ImagePopout({ src: target.dataset.src, window: { title: target.dataset.title } }).render({ force: true }),
      openDoc: async (event, target) => { const d = await fromUuid(target.dataset.uuid).catch(() => null); d?.sheet?.render(true); },
      checkAll: PracowniaApp.#onCheckAll,
      openBatches: () => import("../batch-app.mjs").then((m) => m.BatchesApp.open()),
      // UX phase 4 (I-3): the cast's readiness board, one click from the work list
      readiness: () => import("../readiness/board-app.mjs").then((m) => m.ReadinessApp.open()),
      // the log opens on Pracownia's history days, so its "spent" is the same money (R-02/R-11)
      openLog: () => import("../log-app.mjs").then((m) => m.LogApp.open({ from: historyFromDate() })),
      openLimits: () => import("../hub-app.mjs").then((m) => (m.HubApp.openLimits ? m.HubApp.openLimits("monthly") : m.HubApp.open({ tab: "budget" })))
    }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/pracownia.hbs`, scrollable: [".aiimg-prac-list"] }
  };

  /**
   * A re-render (a record change, a poll, the minute tick) must not take anything from the GM (R-06): the search caret,
   * the "Szczegóły" boxes that are open, and keyboard focus all survive it.
   */
  #qFocus = null;
  #openDetails = new Set();
  #focusKey = null;
  _preRender(context, options) {
    this.#preview?.hide();
    const el = this.element;
    const q = el?.querySelector?.('input[name="q"]');
    this.#qFocus = q && document.activeElement === q ? { start: q.selectionStart, end: q.selectionEnd } : null;
    if (el) {
      this.#openDetails = new Set([...el.querySelectorAll("details[open]")].map((d) => d.closest("[data-row]")?.dataset.row).filter(Boolean));
      const a = document.activeElement;
      this.#focusKey = a && a !== q && el.contains(a) ? { key: focusKeyOf(a), row: a.closest("[data-row]")?.dataset.row ?? "" } : null;
    }
    return super._preRender?.(context, options);
  }

  static #instance;

  /** @param {{view?:"pick"|"running"|"errors"|"history", focus?:string}} [o] focus: a batch id to scroll to */
  static open({ view = null, focus = null } = {}) {
    if (!game.user.isGM) { ui.notifications.warn(tx(`${P}.GMOnly`, "Only a GM can open the workshop.")); return null; }
    this.#instance ??= new this();
    if (view && VIEWS.includes(view)) this.#instance.view = view;
    else if (!this.#instance.rendered) this.#instance.view = null;   // pick the view that needs the GM
    this.#instance.focusId = focus;
    this.#instance.#folders.clear();
    this.#instance.#fitNext = true;
    this.#instance.lookPending = true;   // R-04: opening the window is a real look (marked after it is drawn)
    if (this.#instance.minimized) this.#instance.maximize?.();
    this.#instance.render({ force: true });
    return this.#instance;
  }

  static get instance() { return this.#instance ?? null; }

  view = null;
  focusId = null;
  query = "";
  lookPending = false;
  #rows = [];
  #checking = false;
  #timer = null;
  #tick = null;
  #hooks = scope();   // C6: this window's hooks, dropped together on close
  #preview = null;    // the enlarged picture under the pointer (readiness/hover-preview.mjs)
  #folders = new Map();   // dir -> Promise of its files (older batch results, found by name)

  /**
   * R-10: the title carries the SAME number as the toolbar badge (batch outcomes that wait for the GM or that they have
   * not seen yet), so the two never disagree; the view chips count every row of their view.
   */
  get title() {
    let n = 0;
    try { n = attention().length; } catch { n = 0; }
    const base = game.i18n.localize("AIIMG.Pracownia.Title");
    return n ? `${base} (${n})` : base;
  }

  #paintTitle() {
    const t = this.element?.querySelector(".window-title");
    if (t) t.textContent = this.title;
  }

  /**
   * R-04: what the GM has really seen. Called on a real look only (opening the window, using it: a click, a key, focus
   * moving into it), never by an automatic re-render, and never while it is minimized or the tab is hidden. Failures
   * count as seen only when their row is on screen (the current view); finished and cancelled work needs nothing
   * from the GM, so any real look covers it.
   */
  #markLooked() {
    if (!this.rendered || this.minimized || document.hidden) return;
    const ids = new Set([...this.element.querySelectorAll("[data-row][data-batch]")].map((el) => el.dataset.batch));
    try {
      for (const rec of listBatches()) {
        const s = outcomeOf(rec).state;
        if (s === "done" || s === "cancelled") ids.add(rec.id);
      }
    } catch { /* records unreadable: only what is on screen */ }
    markBatchesSeen({ ids });
    this.#paintTitle();
  }
  #lookTimer = null;
  #looked = () => {
    clearTimeout(this.#lookTimer);
    this.#lookTimer = setTimeout(() => this.#markLooked(), 150);
  };

  #later = () => {
    if (this.state < ApplicationV2.RENDER_STATES.RENDERING) return;
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => this.render(), 200);
  };

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    this.#preview = createHoverPreview(this.element);
    for (const h of ["aiImageGen.batchUpdate", "aiImageGen.logUpdate", "moinensAiGen.jobsUpdate", "moinens-talking-heads.genProgress"]) {
      this.#hooks.on(h, this.#later);
    }
    // elapsed times of running work tick in place (no re-render); the whole list refreshes once a minute
    let n = 0;
    this.#tick = setInterval(() => {
      if (!this.rendered) return;
      for (const el of this.element.querySelectorAll("[data-since]")) el.textContent = secs(Date.now() - Number(el.dataset.since));
      if (++n % 60 === 0) this.render();
    }, 1000);
    this.element.addEventListener("input", (ev) => {
      if (ev.target?.name !== "q") return;
      this.query = ev.target.value;
      clearTimeout(this.#timer);
      this.#timer = setTimeout(() => this.render(), 200);
    });
    // R-04: using the window is looking at it
    for (const ev of ["pointerdown", "keydown", "focusin", "wheel"]) this.element.addEventListener(ev, this.#looked, { passive: true });
  }

  /** Layout pass: fit the window to the list when it opens and when the GM picks a view; live updates only grow it. */
  #fitNext = true;

  _onRender(context, options) {
    super._onRender?.(context, options);
    // a picture that is gone, or was emptied after use (a 1x1 file: "Keep the raw model file" off), is no preview
    for (const img of this.element.querySelectorAll(".aiimg-prac-shot img")) {
      const drop = () => img.closest(".aiimg-prac-shot")?.remove();
      const check = () => { if (img.naturalWidth <= 1) drop(); };
      if (img.complete && img.src) check();
      else { img.addEventListener("load", check, { once: true }); img.addEventListener("error", drop, { once: true }); }
    }
    fitHeight(this, { scrollers: [".aiimg-prac-list"], min: 300, growOnly: !this.#fitNext, force: options.isFirstRender });
    this.#fitNext = false;
    const q = this.element.querySelector('input[name="q"]');
    if (q && this.#qFocus) { q.focus(); try { q.setSelectionRange(this.#qFocus.start, this.#qFocus.end); } catch { /* type */ } }
    // R-06: open "Szczegóły" stay open, the focused control keeps focus (or its row's first control, if it changed)
    for (const id of this.#openDetails) {
      const d = this.element.querySelector(`[data-row="${CSS.escape(id)}"] details`);
      if (d) d.open = true;
    }
    if (this.#focusKey) {
      const key = this.#focusKey;
      this.#focusKey = null;
      const all = [...this.element.querySelectorAll("button, a[href], input, select, summary, [tabindex]")];
      const hit = all.find((x) => focusKeyOf(x) === key.key)
        ?? (key.row ? this.element.querySelector(`[data-row="${CSS.escape(key.row)}"] button`) : null);
      hit?.focus({ preventScroll: true });
    }
    if (this.lookPending) { this.lookPending = false; this.#markLooked(); }
    if (this.focusId) {
      const row = this.element.querySelector(`[data-batch="${CSS.escape(this.focusId)}"]`);
      row?.scrollIntoView?.({ block: "nearest" });
      row?.classList.add("aiimg-focus");
      this.focusId = null;
    }
    // the window title carries the badge's count of things waiting for the GM
    this.#paintTitle();
  }

  _onClose(options) {
    super._onClose?.(options);
    this.#hooks.dispose();
    this.#preview?.dispose();
    this.#preview = null;
    clearInterval(this.#tick);
    clearTimeout(this.#timer);
    clearTimeout(this.#lookTimer);
  }

  /** Every row from every source (also used by api.jobs.list). */
  static async collectRows() {
    const h = itemHelpers();
    const now = Date.now();
    const owned = ownedCallers();
    let types = null;
    const typeLabel = (k) => {
      try { types ??= detectImageTypes(); } catch { types = []; }
      const t = types.find((x) => x.key === k);
      return t ? (game.i18n.has(t.label) ? game.i18n.localize(t.label) : t.label) : String(k ?? "").split(".").slice(1).join(" · ");
    };
    let seen = {};
    try { seen = JSON.parse(localStorage.getItem(`${MODULE_ID}.batchSeen.${game.world?.id ?? ""}.${game.user?.id ?? ""}`) ?? "{}") ?? {}; } catch { seen = {}; }
    const records = listBatches();
    const from = historyFrom(now);
    const rows = [
      // R-01: undo is asked per target (the row's own items), never for the whole record
      ...batchRows(records, { ...h, imgOf, canUndo: (rec, itemIds) => { try { return canUndoBatch(rec, { itemIds }); } catch { return false; } },
        seen, historyFrom: from, retryableIds: (rec) => retryableItems(rec).map((i) => i.id ?? i) }, now),
      ...nowRows(listNowJobs().map((j) => ({ ...j, typeLabel: typeLabel(j.typeKey), img: j.img || imgOf(j.uuid) })), { ownedCallers: owned })
    ];
    let log = [];
    try { log = await readLog({ from: new Date(from) }); } catch { log = null; }
    rows.push(...logRows(log ?? [], { now, from, listedBatchIds: new Set(records.map((r) => r.id)), typeLabel, imgOf, nameOf: h.nameOf, ownedCallers: owned }));
    // the history summary's money comes from the same log entries (the call log's own spend rule)
    Object.defineProperty(rows, "logEntries", { value: log, enumerable: false });
    const settled = [];
    for (const src of jobSources()) {
      let raw = [];
      try { raw = src.list() ?? []; } catch (e) { console.warn(`${MODULE_ID} | job source ${src.id}`, e); }
      rows.push(...sourceRows(src.id, raw));
      try { if (src.settled) settled.push(...(src.settled() ?? [])); } catch (e) { console.warn(`${MODULE_ID} | job source ${src.id} settled`, e); }
    }
    return foldPlanFailures(rows, settled);   // p4fix R-08: a plan's failure and the owner's row for it are one row
  }

  async _prepareContext() {
    const rows = this.#rows = await PracowniaApp.collectRows();
    const counts = viewCounts(rows);
    const view = this.view ?? defaultView(counts);
    this.view = view;
    const groups = groupRows(rows, view, { query: this.query });
    const now = Date.now();
    const dec = moneyDecimals(rows.map((r) => r.cost ?? 0));
    const shots = await this.#shotsOf(groups.flatMap((g) => g.rows));
    const hasShots = shots.size > 0;
    const kindLabel = (kind, caller) => {
      if (!kind) return caller ? game.modules.get(caller)?.title ?? caller : tx(`${P}.Kind.other`, "Other");
      return tx(`${P}.Kind.${kind}`, kind);
    };
    const callerTitle = (c) => (c && c !== MODULE_ID ? game.modules.get(c)?.title ?? c : "");
    const viewGroups = groups.map((g) => ({
      key: g.key,
      name: g.name || (g.uuid ? tx(`${P}.Gone`, "(deleted)") : kindLabel("", g.caller)),
      img: g.img,
      icon: KIND_ICON[g.kind] ?? KIND_ICON.other,
      kind: kindLabel(g.kind, g.caller),
      canOpen: !!g.uuid && !!docOf(g.uuid),
      uuid: g.uuid,
      cost: g.cost && g.rows.length > 1 ? fmtMoney(g.cost, dec) : "",   // one row: its own cost says it
      costEst: g.costEstimated,
      rows: g.rows.map((r) => ({ ...this.#rowContext(r, { now, dec, callerTitle }), hasShots, ...PracowniaApp.#shotContext(shots.get(r.id), [g.name, r.what].filter(Boolean).join(" · ")) }))
    }));
    const wallet = (() => { try { return moneyMeterHTML(liveWallet(0), { compact: true, limitAction: "openLimits" }); } catch (e) { console.warn(`${MODULE_ID} | wallet`, e); return ""; } })();
    const hist = historySummary(rows, { entries: rows.logEntries ?? undefined, from: historyFrom(now), now });
    const last = pollState.lastCheckAt, next = pollState.nextCheckAt;
    const anyBatch = rows.some((r) => r.source === "batch" && r.view === "running");
    return {
      views: VIEWS.map((v) => ({ id: v, label: tx(`${P}.View.${v}`, v), count: v === "history" ? 0 : counts[v], active: v === view,
        tone: v === "errors" && counts.errors ? "error" : v === "pick" && counts.pick ? "accent" : "" })),
      view,
      groups: viewGroups,
      empty: !viewGroups.length,
      emptyText: this.query ? tx(`${P}.EmptyQuery`, "Nothing matches the search.") : tx(`${P}.Empty.${view}`, "Nothing here."),
      query: this.query,
      wallet,
      checking: this.#checking,
      anyBatch,
      pollLine: anyBatch && last ? tx(`${P}.Checked`, "checked {last}{next}", { last: clock(last), next: next > now ? tx(`${P}.NextCheck`, " · next ~{time}", { time: clock(next) }) : "" }) : "",
      history: tx(`${P}.HistorySummary`, "{runs} in {days} days · {cost}", { runs: plural(`${P}.Runs`, hist.runs, { one: "{n} run", other: "{n} runs" }), days: HISTORY_DAYS, cost: fmtMoney(hist.cost, moneyDecimals([hist.cost])) }),
      historyTip: tx(`${P}.HistoryTip`, "Spent on images from {from}: the call log's total for the same days, without builder (text) calls. Estimates, limit blocks and cancelled work are not spend. The meter at the top is the limits' own counter (today / this month, added at each purchase), so it can differ from this sum by a few cents.", { from: new Date(historyFrom(now)).toLocaleDateString(game.i18n?.lang || [], { day: "numeric", month: "long" }) })
    };
  }

  /**
   * Row id -> the result pictures of the rows on screen. What the record / log knows (ref.paths); for work made before
   * results were recorded: a document's history entries of that batch, or the file under a module item's `saveTo`.
   */
  async #shotsOf(rows) {
    const out = new Map();
    let records = null;
    for (const r of rows) {
      let paths = r.ref.paths ?? [];
      if (!paths.length && r.source === "batch") {
        records ??= new Map(listBatches().map((x) => [x.id, x]));
        try { paths = await this.#olderShots(records.get(r.ref.batchId), r.ref.itemIds ?? []); }
        catch (e) { console.warn(`${MODULE_ID} | Pracownia: looking for a result picture`, e); paths = []; }
      }
      if (paths.length) out.set(r.id, paths);
    }
    return out;
  }

  async #olderShots(rec, itemIds) {
    if (rec?.status !== "done" || rec.discarded) return [];
    const ids = new Set(itemIds);
    const failed = new Set((rec.failed ?? []).map((f) => f?.id));
    const out = new Set();
    for (const item of rec.items ?? []) {
      if (!ids.has(item.id) || failed.has(item.id) || item.meta?.tile) continue;
      if (!item.meta?.apply) {
        for (const t of itemTargets(item.target)) {
          const d = docOf(t.uuid);
          if (d) for (const e of historyOf(d, t.slot)) if (e.ref === rec.id && e.next) out.add(e.next);
        }
        continue;
      }
      const to = item.meta.saveTo;
      if (!to?.dir || !to.name) continue;
      let files = this.#folders.get(to.dir);
      if (!files) {
        files = Promise.resolve().then(() => foundry.applications.apps.FilePicker.implementation.browse("data", to.dir)).then((x) => x?.files ?? [], () => []);
        this.#folders.set(to.dir, files);
      }
      const hit = fileOfStem(await files, to.name);
      if (hit) out.add(hit);
    }
    return [...out];
  }

  static #shotContext(paths, title) {
    if (!paths?.length) return { shots: [], moreShots: "" };
    return {
      shots: paths.slice(0, SHOTS).map((p, i) => {
        const what = paths.length > 1 ? `${title} #${i + 1}` : title;
        return { src: urlOf(p), title: what, label: tx(`${P}.Shot`, "Enlarge the result: {what}", { what }) };
      }),
      moreShots: paths.length > SHOTS ? `+${paths.length - SHOTS}` : ""
    };
  }

  #rowContext(r, { now, dec, callerTitle }) {
    const t = r.timing ?? {};
    const mode = t.mode === "batch" ? tx(`${P}.Mode.batch`, "batch") : tx(`${P}.Mode.now`, "now");
    const parts = [];
    let since = 0;
    if (r.view === "running" && t.mode === "now") {
      since = Number(t.startedAt) || r.at;
    } else if (r.view === "running" && t.mode === "batch") {
      if (t.submittedAt) parts.push(tx(`${P}.Sent`, "sent {time}", { time: when(t.submittedAt) }));
      if (t.overdue) parts.push(tx(`${P}.Overdue`, "later than usual (usually within 24 h)"));
      else if (t.expectedBy) parts.push(tx(`${P}.ExpectedBy`, "usually ready by {time}", { time: when(t.expectedBy) }));
      if (r.state === "expiring" && t.deadline?.at) parts.push(tx(`${P}.Deadline`, "dropped at {time}", { time: when(t.deadline.at) }));
    } else if (r.at) {
      parts.push(when(r.at));
      if (t.tookMs) parts.push(tx(`${P}.Took`, "after {took}", { took: shortDuration(t.tookMs) }));
      else if (t.durationMs >= 1000) parts.push(tx(`${P}.Took`, "after {took}", { took: secs(t.durationMs) }));
    }
    const caller = callerTitle(r.caller);
    const reason = r.detail ? (r.source === "batch" || r.source === "log" ? reasonFor(r.detail) : { text: r.detail, raw: "" }) : { text: "", raw: "" };
    const label = tx(`${P}.State.${r.state}`, STATE_EN[r.state] ?? r.state);
    const acts = this.#actionsOf(r);
    // R-02/R-03: the cost cell says what was spent; running work shows its estimate; nothing charged says so
    let cost = "", costTip = "", costNone = false;
    if (r.charge === "spent" && r.spent) {
      cost = `${r.costEstimated ? "~" : ""}${fmtMoney(r.spent, dec)}`;
      costTip = r.costEstimated ? tx(`${P}.CostPriced`, "Spent; the provider gave no exact figure, so this is its price") : tx(`${P}.CostReal`, "Real cost");
    } else if (r.charge === "estimate" && r.cost) {
      cost = `~${fmtMoney(r.cost, dec)}`;
      costTip = tx(`${P}.CostEst`, "Estimate (booked when the result arrives)");
    } else if (r.charge === "none") {
      cost = tx(`${P}.NoCharge`, "no charge");
      costNone = true;
      costTip = r.ref.held > 0
        ? tx(`${P}.NoChargeHeld`, "Not counted as spend. The provider may still bill a request it had already started, so the limits keep ~{v} for it.", { v: fmtMoney(r.ref.held, moneyDecimals([r.ref.held])) })
        : tx(`${P}.NoChargeTip`, "Nothing was charged for this.");
    }
    return {
      id: r.id,
      batch: r.ref.batchId ?? "",
      pill: statusPillHTML(PILL[r.state] ?? "none", { label }),
      what: [r.what || tx(`${P}.Image`, "Image"), r.count > 1 ? plural(`${P}.Versions`, r.count, { one: "{n} version", other: "{n} versions" }) : ""].filter(Boolean).join(" · "),
      meta: [mode, caller, ...parts].filter(Boolean).join(" · "),
      since: since || 0,
      sinceText: since ? secs(now - since) : "",
      cost,
      costTip,
      costNone,
      reason: reason.text,
      reasonRaw: reason.raw && reason.raw !== reason.text ? reason.raw : "",
      tone: r.view,
      acts,
      more: r.source === "batch"
    };
  }

  /** The row's buttons: its one action, plus "Otwórz" next to "Anuluj" on a running Teraz row (back to its window). */
  #actionsOf(r) {
    const out = [];
    const one = (a) => {
      if (!a) return null;
      // "Historia" only where there is a history; otherwise open the document
      if (a === "history") {
        const d = docOf(r.group.uuid);
        if (!d) return null;
        if (!hasHistory(d)) a = "open";
      }
      if ((a === "open" || a === "retry") && r.source !== "batch" && r.source !== "now" && !docOf(r.group.uuid)) return null;
      if (a === "open" && r.source === "now" && !docOf(r.group.uuid) && !runWindowOf(r.ref.uuid)) return null;
      const label = a === "source" ? r.ref.actionLabel || tx(`${P}.Act.open`, "Open") : tx(`${P}.Act.${a}`, ACT_EN[a] ?? a);
      // the accent is for what the GM has to do, in the views that ask for it (never "Cofnij" on a finished row)
      return { code: a, label, icon: ACT_ICON[a] ?? "", primary: (PRIMARY.has(a) || (a === "source" && !!r.ref.primary)) && r.view !== "history", busy: a === "check" && this.#checking };
    };
    const first = one(r.act);
    if (first) out.push(first);
    // p4fix R-08: a plan failure that folded the owner's row keeps its free "Save again" (secondary: the plan's own
    // decision comes first, and it offers the same free save as its default)
    if (r.ref.alt?.act === "retrySave" && r.ref.alt.batchId) out.push({ code: "altSave", label: tx(`${P}.Act.retrySave`, ACT_EN.retrySave), icon: ACT_ICON.retrySave, primary: false, busy: false });
    if (r.act === "cancel" && r.ref.uuid) { const o = one("open"); if (o) out.push(o); }
    return out;
  }

  // ---------------------------------------------------------------------------------------------- actions

  static #onView(event, target) {
    this.view = target.dataset.view;
    this.#fitNext = true;
    this.lookPending = true;   // R-04: choosing a view is a look at what it shows (marked once it is drawn)
    this.render();
  }

  static async #onCheckAll() { return this.#check(); }

  async #check() {
    if (this.#checking) return;
    this.#checking = true;
    this.render();
    try { await checkBatches({ force: true }); }
    catch (e) { ui.notifications.error(safeMessage(e.message)); }
    this.#checking = false;
    this.render();
  }

  static async #onMore(event, target) {
    const { BatchesApp } = await import("../batch-app.mjs");
    BatchesApp.open({ focus: target.dataset.batch || null });
  }

  static async #onRow(event, target) {
    const row = this.#rows.find((r) => r.id === target.closest("[data-row]")?.dataset.row);
    if (!row) return;
    const code = target.dataset.act;
    try {
      await this.#run(row, code);
    } catch (e) {
      console.error(`${MODULE_ID} | Pracownia ${code}`, e);
      ui.notifications.error(safeMessage(e?.message ?? String(e)));
    }
  }

  async #run(row, code) {
    const rec = row.ref.batchId ? getBatch(row.ref.batchId) : null;
    const doc = row.group.uuid ? await fromUuid(row.group.uuid).catch(() => null) : null;
    switch (code) {
      case "pick": return openPickForBatch(row.ref.batchId);
      case "check": return this.#check();
      case "retrySave": {
        const r = await retryBatchSave(row.ref.batchId);
        if (r.saved.length) ui.notifications.info(tx("AIIMG.Batches.RetrySaved", "Saved {n} recovered image(s).", { n: r.saved.length }));
        if (r.failed.length) ui.notifications.warn(tx("AIIMG.Batches.RetryFailed", "{n} image(s) still not saved. {error}", { n: r.failed.length, error: reasonSentence(safeMessage(r.failed[0].error)) }));
        return this.render();
      }
      case "undo": {
        // R-01/R-05: only this row's target (its items of the batch); undoBatch reports once
        if (!rec) return null;
        await undoBatch(rec, { itemIds: row.ref.itemIds });
        return this.render();
      }
      case "cancel": {
        // R-12: stop a Teraz run in flight (its window shows the same cancellation as its own button)
        if (!cancelNowJob(row.ref.nowId)) ui.notifications.warn(tx(`${P}.CancelGone`, "This run has already finished."));
        return this.render();
      }
      case "limits": {
        const m = await import("../hub-app.mjs");
        return m.HubApp.openLimits ? m.HubApp.openLimits("monthly") : m.HubApp.open({ tab: "budget" });
      }
      case "history": return doc ? openHistoryFor(doc.uuid) : null;
      case "open": {
        const w = row.source === "now" ? runWindowOf(row.ref.uuid) : null;
        if (w) { if (w.minimized) await w.maximize?.(); return w.bringToFront?.(); }
        return doc?.sheet?.render(true);
      }
      case "log": { const { LogApp } = await import("../log-app.mjs"); return LogApp.open({ from: historyFromDate() }); }
      case "source": {
        const src = jobSource(row.ref.sourceId);
        return src?.act?.(row.ref.rowId);
      }
      case "retry": return this.#retry(row, rec, doc);
      case "altSave": return this.#run({ ...row, ref: { ...row.ref, batchId: row.ref.alt?.batchId } }, "retrySave");
      default: return null;
    }
  }

  /** "Ponów": make it again through the place that can (the generate dialog shows the price first; nothing is paid here). */
  async #retry(row, rec, doc) {
    const item = rec?.items?.find((i) => i.id === row.ref.itemId);
    // another module's item (Talking Heads) or an AI Tile: its own place
    if (item?.meta?.tile) {
      const m = await import("../tile/tile-app.mjs");
      return m.startAiTile();
    }
    if (item?.meta?.apply) {
      const op = openerFor(rec, item);
      return op?.run();
    }
    if (!doc) { ui.notifications.warn(tx("AIIMG.Pick.DocMissing", "The target document no longer exists.")); return null; }
    // bugfix H-01: the failed run's own slot (a token retry must never overwrite the portrait) and its placed token
    const rt = retryTarget({ item, typeKey: row.ref.typeKey ?? item?.meta?.typeKey, target: row.ref.target, tokenUuid: row.ref.tokenUuid });
    const token = rt.tokenUuid ? await fromUuid(rt.tokenUuid).catch(() => null) : null;
    const { GenerateDialog } = await import("../generate-dialog.mjs");
    return GenerateDialog.open(doc, { target: rt.target, token });
  }
}
