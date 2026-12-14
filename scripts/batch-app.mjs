import { MODULE_ID } from "./constants.mjs";
import { PROVIDERS } from "./providers/index.mjs";
import { openPickForBatch } from "./pick-app.mjs";
import { listBatches, getBatch, removeBatch, isActive, checkBatches, cancelBatch, abandonBatch, retryBatchSave, retryableItems, pollState } from "./batch/index.mjs";
import { outcomeOf, timingOf, shortDuration } from "./batch/outcome.mjs";
import { isHeld } from "./batch/now-hold.mjs";
import { itemHelpers, groups, callerTitle, openerFor, recordReason, reasonFor } from "./batch-ui.mjs";
import { markBatchesSeen } from "./batch-notify.mjs";
import { safeMessage } from "./redact.mjs";
import { reasonSentence, reasonWithNote } from "./reason-text.mjs";
import { fitHeight } from "./fit-window.mjs";
import { clock, escapeHTML as esc, tx, rerender } from "./ui-kit/util.mjs";
import { scope } from "./sync/scope.mjs";
import { fmtUsd } from "./image-cost.mjs";
import { saveErrorList } from "./batch/save-errors.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
const when = (t) => {
  const d = new Date(t);
  return d.toDateString() === new Date().toDateString() ? clock(t) : d.toLocaleString(game.i18n?.lang || [], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
};

/** Batches: what each one is for (actor/document, kind), where it stands and when, and what can be done about it. */
export class BatchesApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    id: `${MODULE_ID}-batches`,
    classes: ["aiimg-batches"],
    tag: "div",
    window: { title: "AIIMG.Batches.Title", icon: "fa-solid fa-layer-group", resizable: true },
    position: { width: 760, height: 520 },
    actions: {
      refresh: BatchesApp.#onRefresh,
      cancel: BatchesApp.#onCancel,
      remove: BatchesApp.#onRemove,
      abandon: BatchesApp.#onAbandon,
      pick: BatchesApp.#onPick,
      retrySave: BatchesApp.#onRetrySave,
      openItem: BatchesApp.#onOpenItem
    }
  };

  static PARTS = {
    body: { template: `modules/${MODULE_ID}/templates/batches.hbs`, scrollable: [".aiimg-batch-list"] }
  };

  static #instance;

  /** @param {{focus?:string|null}} [o] batch id to scroll to and highlight (from a notification) */
  static open({ focus = null } = {}) {
    if (!game.user.isGM) { ui.notifications.warn(game.i18n.localize("AIIMG.Batches.GMOnly")); return null; }
    this.#instance ??= new this();
    this.#instance.focusId = focus;
    this.#instance.render({ force: true });
    return this.#instance;
  }

  focusId = null;
  #checking = false;

  // also during a render in flight (queued): a record change that lands mid-render must not leave the list stale
  #hook = (rec) => { if (this.state >= ApplicationV2.RENDER_STATES.RENDERING) this.render(); };
  #hooks = scope();   // C6: this window's hooks, dropped together on close
  #tick = null;
  #fitted = false;

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    this.#hooks.on("aiImageGen.batchUpdate", this.#hook);
    // "wysłano 3 h temu" / "sprawdzono 14:02" stay current while the window is open
    this.#tick = setInterval(() => rerender(this), 60_000);
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    if (!this.minimized && !document.hidden) markBatchesSeen();   // R-04: a minimized window is not a look
    // layout pass: fit the list on open (up to the screen); live updates only grow the window
    fitHeight(this, { scrollers: [".aiimg-batch-list"], min: 260, growOnly: this.#fitted, force: options.isFirstRender });
    this.#fitted = true;
    if (this.focusId) {
      const row = this.element.querySelector(`[data-batch="${CSS.escape(this.focusId)}"]`);
      row?.scrollIntoView?.({ block: "nearest" });
      row?.classList.add("aiimg-focus");
      this.focusId = null;
    }
  }

  _onClose(options) {
    super._onClose?.(options);
    this.#fitted = false;
    this.#hooks.dispose();
    clearInterval(this.#tick);
  }

  async _prepareContext() {
    const now = Date.now();
    const h = itemHelpers();
    const batches = listBatches().filter((rec) => !isHeld(rec)).map((rec) => {
      const cost = rec.cost ?? rec.ingest?.cost;
      const o = outcomeOf(rec, now);
      const tm = timingOf(rec, now);
      const retryable = retryableItems(rec).length;
      const items = groups(rec, h).map((g) => {
        const item = rec.items?.find((i) => i.id === g.ids[0]);
        const op = openerFor(rec, item);
        return { name: g.name, kind: g.kind, count: g.count > 1 ? g.count : 0, itemId: g.ids[0], openLabel: op?.label ?? "", canOpen: !!op };
      });
      // timing line: submitted x ago + usual turnaround / deadline; finished: when and how long it took
      const timing = [];
      if (tm.submittedAt) timing.push(tx("AIIMG.Batches.SubmittedAgo", "submitted {ago} ago ({time})", { ago: shortDuration(tm.ageMs), time: when(tm.submittedAt) }));
      if (isActive(rec) || rec.status === "submitting") {
        if (tm.expectedBy) timing.push(tm.overdue
          ? tx("AIIMG.Batches.Overdue", "later than usual (usually within 24 h)")
          : tx("AIIMG.Batches.ExpectedBy", "usually ready by {time}", { time: when(tm.expectedBy) }));
      } else if (tm.finishedAt) {
        timing.push(tx("AIIMG.Batches.FinishedAt", "finished {time} (after {took})", { time: when(tm.finishedAt), took: shortDuration(tm.tookMs) }));
      }
      const deadline = o.deadline && (isActive(rec) || rec.status === "submitting")
        ? tx(o.deadline.kind === "gemini" ? "AIIMG.Batches.DeadlineGemini" : "AIIMG.Batches.DeadlineLocal",
          o.deadline.kind === "gemini" ? "Gemini drops it at {time}" : "closed locally at {time} if no result", { time: when(o.deadline.at) })
        : "";
      const reason = recordReason(rec);
      const itemReasons = (rec.failed ?? []).filter((f) => f?.error).slice(0, 5).map((f) => {
        const item = rec.items?.find((i) => i.id === f.id);
        const d = item ? groups({ items: [item] }, h)[0] : null;
        return { who: d ? [d.name, d.kind].filter(Boolean).join(" · ") : f.id, text: reasonFor(f.error).text, raw: String(f.error) };
      });
      // 2026-12-09: failed save attempts, also of results saved later (before: only a console.warn on the ingesting page)
      const saveTries = saveErrorList(rec).slice(0, 3).map((e) => {
        const item = rec.items?.find((i) => i.id === e.id);
        const d = item ? groups({ items: [item] }, h)[0] : null;
        return tx(`AIIMG.Batches.SaveTries.${e.state}`, "{name}: saving failed {n}× (last at {time}: {error})", {
          name: d ? d.name : e.id, n: e.n, time: e.at ? when(e.at) : "?", error: reasonFor(e.error).text || e.error
        });
      });
      return {
        id: rec.id,
        items,
        caller: callerTitle(rec),
        provider: PROVIDERS[rec.provider]?.label ?? rec.provider,
        model: rec.model,
        status: rec.status,
        state: o.state ?? "",
        statusLabel: game.i18n.has(`AIIMG.Batches.Status.${rec.status}`)
          ? game.i18n.localize(`AIIMG.Batches.Status.${rec.status}`) : rec.status,
        expiring: o.state === "expiring",
        timing: timing.join(" · "),
        deadline,
        count: rec.items?.length ?? 0,
        // a running batch shows its expected price (estimatedDisplay, the price its window showed); older records: the reserved limit
        cost: cost != null ? fmtUsd(Number(cost) || 0) : `~${fmtUsd(Number(rec.estimatedDisplay ?? rec.estimatedCost) || 0)}`,
        costReal: cost != null,
        reason: reason.text,
        // error-text: "Dostawca odrzucił klucz API. Nieudane: 2." (was "… API. (Nieudane: 2)")
        reasonLine: reasonWithNote(reason.text, rec.failed?.length ? game.i18n.format("AIIMG.Batches.Failed", { n: rec.failed.length }) : ""),
        reasonRaw: reason.raw && reason.raw !== reason.text ? reason.raw : "",
        failedCount: rec.failed?.length ?? 0,
        failedNote: rec.failed?.length ? game.i18n.format("AIIMG.Batches.Failed", { n: rec.failed.length }) : "",
        itemReasons: rec.error ? [] : itemReasons,
        // W6-K: paid results whose save failed: truthful state + the real reason + a Retry save button
        retryable,
        retryNote: [retryable ? tx("AIIMG.Batches.RetryAvailable", "{n} paid image(s) not saved: retry available", { n: retryable }) : "", ...saveTries].filter(Boolean).join(" · "),
        retrying: !!(rec.retrying && rec.retrying.until > now),
        active: isActive(rec),
        abandonable: isActive(rec) || rec.status === "submitting",
        cancelling: rec.status === "cancelling",
        awaitingPick: rec.status === "awaiting-pick" && !!rec.candidates?.length,
        removable: !isActive(rec) && rec.status !== "submitting"
      };
    });
    const last = pollState.lastCheckAt, next = pollState.nextCheckAt;
    const pollLine = last
      ? tx("AIIMG.Batches.Checked", "checked {last}{next}", { last: clock(last), next: next > now ? tx("AIIMG.Batches.NextCheck", " · next ~{time}", { time: clock(next) }) : "" })
      : "";
    return { batches, empty: batches.length === 0, pollLine, checking: this.#checking, anyActive: batches.some((b) => b.active) };
  }

  static async #onRefresh() {
    if (this.#checking) return;
    const before = new Map(listBatches().map((r) => [r.id, r.status]));
    this.#checking = true;
    this.render();
    try { await checkBatches({ force: true }); }
    catch (e) { ui.notifications.error(safeMessage(e.message)); }
    this.#checking = false;
    const changed = listBatches().filter((r) => before.get(r.id) !== r.status).length;
    const active = listBatches().filter(isActive).length;
    ui.notifications.info(changed
      ? tx("AIIMG.Batches.CheckedChanged", "Checked: {n} batch(es) changed.", { n: changed })
      : active ? tx("AIIMG.Batches.CheckedSame", "Checked: no change yet ({n} still waiting at the provider).", { n: active })
        : tx("AIIMG.Batches.CheckedNone", "Checked: nothing is waiting at a provider."));
    this.render();
  }

  static async #onRetrySave(event, target) {
    try {
      const r = await retryBatchSave(target.dataset.id);
      if (r.saved.length) ui.notifications.info(tx("AIIMG.Batches.RetrySaved", "Saved {n} recovered image(s).", { n: r.saved.length }));
      if (r.failed.length) ui.notifications.warn(tx("AIIMG.Batches.RetryFailed", "{n} image(s) still not saved. {error}", { n: r.failed.length, error: reasonSentence(safeMessage(r.failed[0].error)) }));
    } catch (e) { ui.notifications.error(safeMessage(e.message)); }
    this.render();
  }

  static async #onCancel(event, target) {
    try {
      const ok = await DialogV2.confirm({
        window: { title: tx("AIIMG.Batches.CancelTitle", "Cancel at the provider"), icon: "fa-solid fa-ban" },
        content: `<p>${esc(tx("AIIMG.Batches.CancelBody", "Ask the provider to stop this batch? Images it has already made are still collected and billed; the rest is not made."))}</p>`,
        yes: { default: false },
        rejectClose: false
      });
      if (!ok) return;
      await cancelBatch(target.dataset.id);
    }
    catch (e) { ui.notifications.error(safeMessage(e.message)); }
    this.render();
  }

  static async #onPick(event, target) {
    try { await openPickForBatch(target.dataset.id); }
    catch (e) { ui.notifications.error(safeMessage(e.message)); }
  }

  static async #onOpenItem(event, target) {
    const rec = getBatch(target.dataset.id);
    const item = rec?.items?.find((i) => i.id === target.dataset.item);
    const op = openerFor(rec, item);
    if (!op) return;
    try { await op.run(); } catch (e) { ui.notifications.error(safeMessage(e.message)); }
  }

  static async #onAbandon(event, target) {
    try {
      const ok = await DialogV2.confirm({
        window: { title: game.i18n.localize("AIIMG.Batches.AbandonTitle"), icon: "fa-solid fa-link-slash" },
        content: `<p>${game.i18n.localize("AIIMG.Batches.AbandonBody")}</p>`,
        yes: { default: false },
        rejectClose: false
      });
      if (ok) await abandonBatch(target.dataset.id);
    } catch (e) { ui.notifications.error(safeMessage(e.message)); }
    this.render();
  }

  static async #onRemove(event, target) {
    try {
      // paid results still reachable only through this record (pick window, retry save): ask before dropping it
      const rec = getBatch(target.dataset.id);
      if (rec && ((rec.status === "awaiting-pick" && rec.candidates?.length) || retryableItems(rec).length)) {
        const ok = await DialogV2.confirm({
          window: { title: tx("AIIMG.Batches.RemoveTitle", "Remove batch"), icon: "fa-solid fa-trash" },
          content: `<p>${esc(tx("AIIMG.Batches.RemoveBody", "This batch has paid images you have not picked or saved yet. Remove it from the list? The pick and retry buttons for it will be gone."))}</p>`,
          yes: { default: false },
          rejectClose: false
        });
        if (!ok) return;
      }
      await removeBatch(target.dataset.id);
    }
    catch (e) { ui.notifications.error(safeMessage(e.message)); }
    this.render();
  }
}
