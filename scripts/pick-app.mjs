import { MODULE_ID, DATA_ROOT } from "./constants.mjs";
import { commitCandidate, defaultTargets } from "./generate-flow.mjs";
import { applyTargets, notifyApplied, itemTargets, fieldValue, candidateUsers, frameOf } from "./history.mjs";
import { getBatch, patchBatch, claimPick, releasePick } from "./batch/record.mjs";
import { keepPicked, candidateDir, applyPickedExternal } from "./batch/apply.mjs";
import { settleHeld, releaseHeld, finishPickRecord, isHeld } from "./batch/now-hold.mjs";
import { keepRawFiles } from "./save-image.mjs";
import { updateCall } from "./call-log.mjs";
import { batchUi } from "./batch/external.mjs";
import { inFolder } from "./history-core.mjs";
import { safeMessage } from "./redact.mjs";
import { getConfig } from "./config-store.mjs";
import { optimizeForSave, optimizeEnabled, outputOptsFor, fmtBytes } from "./optimize.mjs";
import { regenEstimate, paidOf, money, closeButtons, isPreview, currentCards, discardNoteKey, closePromptOf, pickContextOf } from "./pick-logic.mjs";
import { moneyDecimals } from "./gen-rules.mjs";
import { limitStatus, limitMessage, openLimitSettings } from "./limits.mjs";
import { fmtSafe as t } from "./ui-kit/util.mjs";
import { scope } from "./sync/scope.mjs";

const { ApplicationV2, HandlebarsApplicationMixin, DialogV2 } = foundry.applications.api;
/** p2fix R-11: "1 version" / "3 wersje" / "5 wersji": the key's .one/.few/.many/.other form for n in the client language. */
const tn = (base, n, d = {}) => {
  let form = "other";
  try { form = new Intl.PluralRules(game.i18n.lang).select(n); } catch { /* unknown locale */ }
  const key = game.i18n.has(`${base}.${form}`) ? `${base}.${form}` : `${base}.other`;
  return t(key, { ...d, n });
};

/**
 * Wybór jednej z kilku wersji obrazu.
 *  - source "memory" (Fast): kandydaci to Blob-i w pamięci; na dysk trafia tylko wybrany
 *    (i, na życzenie, pozostałe). Brak plików-sierot.
 *  - source "disk" (Batch): kandydaci są już w Data/ai-image-gen/_candidates/<batchId>/.
 *    Foundry nie pozwala modułowi kasować plików, więc niewybrane zostają w tym folderze.
 */
export class PickApp extends HandlebarsApplicationMixin(ApplicationV2) {
  static DEFAULT_OPTIONS = {
    classes: ["aiimg-pick"],
    tag: "div",
    window: { title: "AIIMG.Pick.Title", icon: "fa-solid fa-images", resizable: true },
    position: { width: 760, height: "auto" },
    actions: {
      use: PickApp.#onUse,
      zoom: PickApp.#onZoom,
      discardAll: PickApp.#onDiscard,
      regenerate: PickApp.#onRegenerate,
      openLimits: PickApp.#onOpenLimits
    }
  };

  static PARTS = { body: { template: `modules/${MODULE_ID}/templates/pick.hbs` } };

  /**
   * @param {object} p
   * @param {foundry.abstract.Document} p.document
   * @param {{id?:string, blob?:Blob, path?:string, cost?:number}[]} p.candidates
   * @param {object} [p.meta]            meta zapisu (system/docType/name) dla source "memory"
   * @param {"memory"|"disk"} [p.source]
   * @param {string} [p.batchId]         rekord batcha (source "disk")
   * @param {() => Promise<{candidates:object[]}>} [p.regenerate]  dogenerowanie kolejnych wersji (Fast)
   * @param {{count?:number, cost?:number}} [p.regenerateInfo]  F10: how many versions "Generate more" makes and their
   *   estimated cost (shown on the button and in its confirmation); default: as many as the first run, at its cost
   * @param {{uuid:string, field:string, slot:string}[]} [p.targets]  UX phase 1: where "Use" writes (portrait and/or
   *   token); default the document's own image. The current image of each slot is shown first (F30).
   * @param {string} [p.parked]  why a batch result waits here instead of applying by itself ("changed")
   * @param {boolean} [p.keepChosen]  handoff: the caller applies the chosen version itself and then settles its hold
   */
  static open({ document, candidates, meta, source = "memory", batchId, regenerate, regenerateInfo, commit, onPicked, onCancel, outOpts, title, targets, parked, pipeline, contextOf, keepChosen }) {
    const id = `${MODULE_ID}-pick-${batchId ?? foundry.utils.randomID()}`;
    const existing = foundry.applications.instances.get(id);
    if (existing) { existing.bringToFront?.(); return existing; }
    const app = new this({ id, document, candidates, meta, source, batchId, regenerate, regenerateInfo, commit, onPicked, onCancel, outOpts, title, targets, parked, pipeline, contextOf, keepChosen });
    // a window that cannot be drawn must not hide the paid versions: they are listed in Pracownia
    Promise.resolve(app.render({ force: true })).catch((e) => {
      console.error(`${MODULE_ID} | pick window`, e);
      releaseHeld(candidates);
    });
    return app;
  }

  #decided = false;
  /** Handoff mode: the caller was already told the outcome (picked or cancelled): never answer twice. */
  #resolved = false;
  #busy = false;
  #keep = false;
  #nextIndex = 0;
  #error = "";
  #closed = false;
  #hooks = scope();   // C6: this window's hooks, dropped together on close
  #focused = false;
  /** The version "Use" was clicked on (kept with `picked`: whose file that is). */
  #pickedId;
  /** The context of the last render (`contextOf`), for the zoom of its pictures. */
  #ctx = null;

  constructor({ document, candidates, meta, source, batchId, regenerate, regenerateInfo, commit, onPicked, onCancel, outOpts, title, targets, parked, pipeline, contextOf, keepChosen, ...options }) {
    super(options);
    this.keepChosen = !!keepChosen;
    /** 2026-12-14: a module's item (no target document): () => its context (pick-logic pickContextOf), asked at each render. */
    this.contextOf = contextOf ?? null;
    /** 2026-11-30: the character pipeline of this run ({row, approved, typeKey}) or null (a batch pick: the type's own switches). */
    this.pipeline = pipeline ?? null;
    this.parked = parked ?? "";
    this.outOpts = outOpts ?? null; // saved-file settings of the caller (handoff mode); measured and used at commit
    this.customTitle = title ?? "";
    // "Handoff" mode (module API): no document; the caller saves the chosen blob (commit) and learns the result.
    this.commitFn = commit ?? null;
    this.onPicked = onPicked ?? null;
    this.onCancel = onCancel ?? null;
    this.doc = document;
    this.meta = meta;
    this.source = source;
    this.batchId = batchId;
    this.regenerate = regenerate;
    this.targets = !commit && document ? (targets?.length ? targets : defaultTargets(document)) : [];
    this.cands = [];
    this.#add(candidates);
    // F10: what one more round costs (the first run's count and cost unless the caller knows better)
    this.firstCands = [...(candidates ?? [])];
    this.regenerateInfo = regenerateInfo ?? null;
  }

  /** p2fix R-4/R-7: asked fresh at each render and at the confirmation, from the caller's own count and limit estimate. */
  get regen() { return regenEstimate(this.firstCands, this.regenerateInfo); }

  /** Cost already paid for the versions on screen (0 = unknown). */
  get paid() { return paidOf(this.cands); }

  #add(list) {
    // closed while a regeneration was running: no object URLs nobody can release; the paid versions are listed in Pracownia
    if (this.#closed) return void releaseHeld(list);
    for (const c of list) {
      const index = ++this.#nextIndex;
      const src = c.blob ? URL.createObjectURL(c.blob) : foundry.utils.getRoute(c.path);
      this.cands.push({ ...c, index, uid: `c${index}`, src });
    }
  }

  /** Owner decision B: one fresh Teraz version next to the current image, with Use / Discard / Again. */
  get preview() {
    return isPreview({ source: this.source, handoff: !!this.commitFn, count: this.cands.length });
  }

  get title() {
    if (this.customTitle) return this.customTitle;
    const name = this.doc?.name ?? this.meta?.name ?? "";
    return t(this.preview ? "AIIMG.Pick.PreviewTitleFor" : "AIIMG.Pick.TitleFor", { name });
  }

  /** F30: the image(s) the choice would replace, one card per slot (portrait / token), not selectable. */
  #currentCards() {
    if (this.#ctx) return this.#ctx.pictures.map((c) => ({ ...c, src: foundry.utils.getRoute(c.path) }));
    const docs = new Map();
    const valueOf = (tg) => {
      const d = docs.get(tg.uuid) ?? foundry.utils.fromUuidSync?.(tg.uuid) ?? null;
      if (d) docs.set(tg.uuid, d);
      return d ? fieldValue(d, tg.field) : "";
    };
    return currentCards(this.targets, valueOf).map((c) => ({
      ...c, src: c.path ? foundry.utils.getRoute(c.path) : "", label: t(`AIIMG.Pick.Current.${c.slot}`)
    }));
  }

  async _prepareContext() {
    const preview = this.preview;
    // R-14: the version cards and the buttons share one number of decimals
    const dec = moneyDecimals([...this.cands.map((c) => c.cost), this.regen.cost, this.paid]);
    if (this.contextOf) {
      try { this.#ctx = pickContextOf(await this.contextOf()); }
      catch (e) { console.warn(`${MODULE_ID} | pick: the item's context`, e); this.#ctx = null; }
    }
    const ctx = this.#ctx;
    return {
      wide: preview || !!ctx?.pictures.length,
      subject: ctx?.subject ?? "",
      candidateTag: ctx?.candidate ?? "",
      note: ctx?.note ?? "",
      preview,
      current: this.#currentCards(),
      parkedNote: this.parked ? ctx?.parked || t("AIIMG.Pick.ParkedNote") : "",
      hint: ctx?.use || t(this.commitFn ? "AIIMG.Pick.HintHandoff" : preview ? "AIIMG.Pick.HintPreview" : "AIIMG.Pick.Hint"),
      discardLabel: t(preview ? "AIIMG.Pick.Discard" : "AIIMG.Pick.DiscardAll"),
      cands: this.cands.map((c) => ({
        uid: c.uid, index: c.index, src: c.src,
        cost: c.cost != null && c.cost > 0 ? money(c.cost, dec) : "",
        size: PickApp.#sizeText(c)
      })),
      memory: this.source === "memory",
      handoff: !!this.commitFn, // another module asked for the image: no document is involved
      canRegenerate: this.source === "memory" && !!this.regenerate,
      regenLabel: preview ? PickApp.#againLabel(this.regen, dec) : PickApp.#regenLabel(this.regen, dec),
      // bugfix H-08: "Again" / "Generate more" is checked against the limits up front, like the dialog's button
      regenLimit: this.#regenLimitText(),
      keep: this.#keep,
      busy: this.#busy,
      error: this.#error,
      folder: this.#folder(),
      // the note is about the candidates folder: not said of versions that lie elsewhere (a parked module item)
      diskNote: this.source !== "memory" && this.#inCandidates() && !(this.#heldDisk() && !keepRawFiles())
    };
  }

  /** A window on a "Now" picture that waited on disk (now-hold.mjs). */
  #heldDisk() { return this.source !== "memory" && !!this.batchId && !!getBatch(this.batchId)?.nowHold; }

  /** The partia's candidates folder ("" outside a partia). */
  #folder() { return this.batchId ? candidateDir(this.batchId) : ""; }

  /** The versions on screen lie in the candidates folder (versions without a partia: as before). */
  #inCandidates() { const dir = this.#folder(); return !dir || this.cands.some((c) => !c.path || inFolder(c.path, dir)); }

  static #againLabel({ cost }, dec) {
    return cost > 0 ? t("AIIMG.Pick.AgainCost", { cost: money(cost, dec) }) : t("AIIMG.Pick.Again");
  }

  static #regenLabel({ count, cost }, dec) {
    return cost > 0 ? t("AIIMG.Pick.RegenerateCost", { n: count, cost: money(cost, dec) }) : t("AIIMG.Pick.RegenerateN", { n: count });
  }

  /** Rozmiar pliku: oryginał, a po zmierzeniu optymalizacji „przed → po” (tak zapisze się wybrany obraz). */
  static #sizeText(c) {
    if (!c.blob) return "";
    if (c.opt?.changed) return `${fmtBytes(c.opt.bytesBefore)} → ${fmtBytes(c.opt.bytesAfter)}`;
    return fmtBytes(c.blob.size);
  }

  /** Zmierz optymalizację kandydatów w tle (wynik jest użyty przy zapisie, bez ponownego kodowania). */
  async #measure() {
    if (this.source !== "memory" || !optimizeEnabled()) return;
    const opts = this.outOpts ?? outputOptsFor(this.meta, getConfig);
    for (const c of this.cands) {
      if (this.#closed) return;
      if (c.opt || c.measuring || !c.blob) continue;
      c.measuring = true;
      // bughunt r3: alpha follows the candidate (a one-off "transparent" run), not only the saved config, like
      // commitCandidate does; otherwise a JPEG with a black background was measured here and then saved as it is
      const o = c.transparent || this.meta?.transparent ? { ...opts, alpha: true } : opts;
      try { c.opt = await optimizeForSave(c.blob, o); } finally { c.measuring = false; }
      const el = this.element?.querySelector(`[data-role=size][data-uid="${c.uid}"]`);
      if (el) el.textContent = PickApp.#sizeText(c);
    }
  }

  _onFirstRender(context, options) {
    super._onFirstRender?.(context, options);
    // the "current" cards follow edits made elsewhere (another apply, an undo, the GM's own change)
    if (this.contextOf) {
      const re = () => { if (!this.#busy) this.render(); };
      for (const h of ["updateScene", "updateLevel", "updateActor", "updateItem"]) this.#hooks.on(h, re);
    }
    if (this.targets.length) {
      const uuids = new Set(this.targets.map((x) => x.uuid));
      const re = (doc) => { if (uuids.has(doc?.uuid) && !this.#busy) this.render(); };
      for (const h of ["updateActor", "updateItem", "updateMacro", "updateToken"]) this.#hooks.on(h, re);
    }
  }

  _onRender(context, options) {
    super._onRender?.(context, options);
    this.#measure();
    // F2: with one version, Enter = "Use" (the default button); discarding is never the default
    if (!this.#focused && this.cands.length === 1 && !this.#busy) {
      this.#focused = true;
      this.element.querySelector("button[data-action=use]")?.focus();
    }
    this.element.querySelector("input[name=keep]")
      ?.addEventListener("change", (ev) => { this.#keep = ev.target.checked; });
  }

  _onClose(options) {
    super._onClose?.(options);
    this.#hooks.dispose();
    this.#closed = true;
    if (!this.#decided) releaseHeld(this.cands);
    for (const c of this.cands) if (c.blob) URL.revokeObjectURL(c.src);
  }

  /** Zamknięcie bez wyboru: dla kandydatów w pamięci pytamy o zapis/odrzucenie. */
  async close(options = {}) {
    if (this.#busy && !options.force) {
      ui.notifications.warn(t("AIIMG.Pick.BusyClose"));
      return this;
    }
    const prompt = options.force ? { mode: "none" }
      : closePromptOf({ source: this.source, handoff: !!this.commitFn, decided: this.#decided, cands: this.cands });
    if (prompt.mode === "saved") {
      // p4fix3: a plan's preview whose versions are all on disk already: nothing is unsaved, so no prompt
      this.#decided = true;
      ui.notifications.info(t(prompt.notice));
    } else if (prompt.mode === "ask") {
      // Handoff (another module asked for ONE image): saving "all" makes no sense, only discard or keep choosing.
      const handoff = !!this.commitFn;
      // F10: Enter / the default button keeps the window open (paid images); discarding is never the default
      const buttons = closeButtons({ handoff, label: t });
      const choice = await DialogV2.wait({
        window: { title: t("AIIMG.Pick.CloseTitle"), icon: "fa-solid fa-floppy-disk" },
        content: `<p>${t(handoff ? "AIIMG.Pick.CloseBodyHandoff" : "AIIMG.Pick.CloseBody", { n: this.cands.length })}</p>`,
        buttons,
        rejectClose: false
      });
      if (!choice || choice === "cancel") return this;
      if (choice === "save") {
        try { await this.#saveCandidates(this.cands, { apply: false }); }
        catch (e) { ui.notifications.error(safeMessage(e.message), { console: false }); return this; }
      }
      this.#decided = true;
    }
    if (prompt.mode !== "none") settleHeld(this.cands);   // saved, or deliberately discarded
    // Only now (after the user confirmed discarding) the caller that asked for the image hears "cancelled".
    if (this.commitFn && !this.#resolved) { this.#resolved = true; this.onCancel?.(); }
    return super.close(options);
  }

  /** Disk batch: another window (or GM) may have decided already; do not apply twice. Bughunt r3: the pick is CLAIMED
      (record.mjs claimPick) before the copy / apply, so two clients choosing at the same moment cannot both apply. */
  async #stillAwaiting() {
    if (!this.batchId) return true;
    if (getBatch(this.batchId)?.status === "awaiting-pick" && await claimPick(this.batchId)) return true;
    ui.notifications.warn(t("AIIMG.Pick.AlreadyDecided"));
    this.#decided = true;
    await this.close({ force: true });
    return false;
  }

  async #saveCandidates(list, { apply }) {
    const paths = [];
    for (const c of list) paths.push(this.commitFn ? await this.commitFn(c) : await commitCandidate(this.doc, c, this.meta, { apply }));
    return paths;
  }

  async #finishBatch(patch) {
    if (!this.batchId) return;
    // bughunt r4: versions added to the partia after this window opened ("Ponów zapis" recovered one) are not in this
    // window's list: keep them as `recovered` (saved files) instead of dropping them with the candidates
    const fresh = getBatch(this.batchId);
    const mine = new Set(this.cands.map((c) => c.path).filter(Boolean));
    const unseen = (fresh?.candidates ?? []).filter((c) => c?.path && !mine.has(c.path));
    const extra = unseen.length ? { recovered: [...(fresh.recovered ?? []), ...unseen.map((c) => ({ id: c.id, path: c.path }))] } : {};
    const whose = patch.picked && this.#pickedId ? { pickedId: this.#pickedId } : {};
    await finishPickRecord(this.batchId, { candidates: undefined, pickClaim: undefined, ...extra, ...whose, ...patch });
  }

  static async #onUse(event, target) {
    if (this.#busy) return;
    const chosen = this.cands.find((c) => c.uid === target.dataset.uid);
    if (!chosen) return;
    this.#busy = true;
    this.#pickedId = chosen.id;
    this.#error = "";
    await this.render();
    try {
      if (this.commitFn) {
        // 2026-12-09: another module's partia waiting for a pick (source "disk"): claimed first, closed after its handler
        const disk = this.source !== "memory";
        if (disk && !(await this.#stillAwaiting())) return;
        const path = await this.commitFn(chosen);
        const others = this.#keep && !disk ? await this.#saveCandidates(this.cands.filter((c) => c !== chosen), { apply: false }) : [];
        if (disk) await this.#finishBatch({ status: "done", picked: path, parked: undefined });
        // the caller applies the chosen one itself and settles it then; the others are decided now
        settleHeld(this.cands.filter((c) => !this.keepChosen || c !== chosen), { used: [path] });
        this.#decided = true;
        this.#resolved = true;
        this.onPicked?.({ path, others, candidate: chosen });
        return this.close({ force: true });
      }
      let applied;
      if (this.source === "memory") {
        await commitCandidate(this.doc, chosen, this.meta, { apply: true, targets: this.targets, source: this.preview ? "fast" : "pick" });
        applied = chosen.applied;
        if (this.#keep) await this.#saveCandidates(this.cands.filter((c) => c !== chosen), { apply: false });
        settleHeld(this.cands);
      } else {
        if (!(await this.#stillAwaiting())) return;
        // bugfix H-04: the picked version is copied out of the candidates folder (the GM may delete that folder) into the
        // image type's folder; only if the copy fails is the candidate itself used (and the GM told to keep the folder)
        let path = chosen.path;
        // a held "Now" picture is the provider's own bytes: saved with the run's output settings, as "Use" would have
        const how = this.meta?.held ? { optimize: { ...outputOptsFor(this.meta, getConfig), ...(chosen.transparent || this.meta.transparent ? { alpha: true } : {}) } } : {};
        if (inFolder(path, `${DATA_ROOT}/_candidates`)) try { path = await keepPicked(chosen.path, { ...(this.meta ?? {}), ...how }); }
        catch (e) {
          console.warn(`${MODULE_ID} | pick: copying the chosen version out of the candidates folder failed`, e);
          ui.notifications.warn(t("AIIMG.Pick.KeepFailed", { folder: this.#folder() }));
        }
        // UX phase 1: the old image goes to history; the notification offers "Cofnij"
        applied = await applyTargets(this.targets, path, { source: "pick", ref: this.batchId, ...frameOf(this.meta) });
        if (chosen.logId) await updateCall(chosen.logId, { resultPath: path }).catch(() => {});
        await this.#finishBatch({ status: "done", picked: path, parked: undefined });
      }
      this.#decided = true;
      notifyApplied(applied, { name: this.doc.name });
      // 2026-11-30: the portrait landed: the pipeline starts and this window becomes its step list (same place)
      if (await this.#startPipeline()) return;
      return this.close({ force: true });
    } catch (e) {
      console.error(`${MODULE_ID} |`, e);
      if (this.batchId && this.source !== "memory") releasePick(this.batchId).catch(() => {});   // choose again (here or elsewhere)
      this.#error = safeMessage(e?.message ?? String(e)); // F31
      this.#busy = false;
      return this.render();
    }
  }

  /** Start the character pipeline after "Use" (portrait targets only). @returns {Promise<boolean>} the step list opened */
  async #startPipeline() {
    if (!this.targets.some((t) => t.slot === "portrait") || this.doc?.documentName !== "Actor") return false;
    try {
      const { startPipeline, pipelineSettings } = await import("./pipeline/pipeline-run.mjs");
      const typeKey = this.pipeline?.typeKey ?? this.meta?.typeKey;
      // a batch pick (no row from the dialog) follows the type's switches; its paid steps wait for a click
      if (!this.pipeline && !pipelineSettings(typeKey).auto) return false;
      // phase 3: a picture painted on a key colour (meta.keyBg) is cut by chroma, one with its own transparency by its alpha
      const prep = this.meta?.keyBg ? { kind: "key", key: this.meta.keyBg } : this.meta?.transparent ? { kind: "alpha" } : null;
      const run = await startPipeline({ doc: this.doc, typeKey, row: this.pipeline?.row ?? null, approved: this.pipeline?.approved ?? {}, source: this.pipeline ? "use" : "pick", prep });
      if (!run) return false;
      const { PipelineApp } = await import("./pipeline/pipeline-app.mjs");
      PipelineApp.open(run.id, { position: this.position });
      await this.close({ force: true });
      return true;
    } catch (e) {
      console.error(`${MODULE_ID} | pipeline start`, e);
      return false;
    }
  }

  static #onZoom(event, target) {
    const Popout = foundry.applications.apps.ImagePopout;
    if (target.dataset.current) {
      const cur = this.#currentCards().find((x) => x.slot === target.dataset.current);
      if (cur?.src) new Popout({ src: cur.src, window: { title: `${this.doc?.name ?? ""}: ${cur.label}` } }).render({ force: true });
      return;
    }
    const c = this.cands.find((x) => x.uid === target.dataset.uid);
    if (!c) return;
    new Popout({ src: c.src, window: { title: `${this.doc?.name ?? ""} #${c.index}` } }).render({ force: true });
  }

  static async #onDiscard() {
    if (this.#busy) return;
    // F10: paid images: say how many and what they cost, and make "keep choosing" the default
    const paid = this.paid;
    const ok = await DialogV2.confirm({
      window: { title: tn("AIIMG.Pick.DiscardTitle", this.cands.length), icon: "fa-solid fa-trash" },
      content: `<p>${tn(paid > 0 ? "AIIMG.Pick.DiscardBodyCost" : "AIIMG.Pick.DiscardBody", this.cands.length, { cost: money(paid) })}</p>`
        + `<p class="notes">${t(this.#heldDisk() && !keepRawFiles() ? "AIIMG.Hold.DiscardNote" : discardNoteKey({ source: this.source, cands: this.cands }))}</p>`,
      yes: { label: t(this.cands.length === 1 ? "AIIMG.Pick.Discard" : "AIIMG.Pick.DiscardAll"), icon: "fa-solid fa-trash", default: false },
      no: { label: t("AIIMG.Pick.KeepChoosing"), icon: "fa-solid fa-arrow-left", default: true },
      rejectClose: false
    });
    if (ok !== true) return;
    if (this.source === "disk") {
      const emptied = this.#heldDisk() && !keepRawFiles();
      if (!(await this.#stillAwaiting())) return;
      await this.#finishBatch({ status: "done", picked: null, discarded: true });
      // a plan's kept versions (no batch record): they stay in the image type's folder (p4fix R-20)
      // a parked module item's file is under its own folder, not the candidates one: name where it really is
      if (this.batchId && !emptied) discardedDiskNote(this.#inCandidates() ? this.#folder() : String(this.cands[0].path).split("/").slice(0, -1).join("/"));
      else if (!emptied) ui.notifications.info(t("AIIMG.Pick.DiscardedKept"));
    }
    this.#decided = true;
    settleHeld(this.cands);
    return this.close({ force: true }); // close() tells the handoff caller "cancelled" (once)
  }

  /** Bugfix H-08: the limit that would stop "Again" / "Generate more" now ("" = it fits, or nothing to make). */
  #regenLimitText() {
    if (this.source !== "memory" || !this.regenerate) { this.#regenBlock = null; return ""; }
    const { count, cost } = this.regen;
    try { this.#regenBlock = cost > 0 ? limitStatus(cost, { count: Math.max(1, count) }) : null; } catch { this.#regenBlock = null; }
    return this.#regenBlock ? limitMessage(this.#regenBlock) : "";
  }

  /** @type {object|null} the limit check of the last render (which limit to focus) */
  #regenBlock = null;

  static #onOpenLimits() { openLimitSettings(this.#regenBlock?.which ?? "monthly"); }

  static async #onRegenerate() {
    if (this.#busy || !this.regenerate) return;
    // bugfix H-08: a run the limits would stop is not offered (no confirm for something that cannot be sent)
    if (this.#regenLimitText()) return this.render();
    // F10/F12: a paid action gets the same confirmation as the other paid runs (count + estimate, "No" by default).
    // Lock BEFORE the dialog opens so a second click cannot stack another confirmation (and another paid call).
    this.#busy = true;
    const { count, cost } = this.regen;
    let ok = false;
    try {
      ok = await DialogV2.confirm({
        window: { title: t("AIIMG.Pick.RegenTitle"), icon: "fa-solid fa-rotate" },
        content: `<p>${tn(cost > 0 ? "AIIMG.Pick.RegenBodyCost" : "AIIMG.Pick.RegenBody", count, { cost: money(cost) })}</p>`,
        yes: { default: false },
        no: { default: true },
        rejectClose: false
      });
    } finally {
      if (ok !== true) this.#busy = false;
    }
    if (ok !== true) return;
    this.#error = "";
    await this.render();
    try {
      const res = await this.regenerate();
      this.#add(res.candidates);
    } catch (e) {
      // a limit reached meanwhile (another run, another GM) shows as the limit line with "Otwórz limity", not as an error
      if (!e?.aiimgLimit) this.#error = safeMessage(e?.message ?? String(e)); // F31
    }
    this.#busy = false;
    return this.render();
  }
}

/**
 * A module's item whose handler says nothing more (registerBatchUi without `context`): what it is for, the picture it was
 * made from (payload.src) or the actor's picture now, and where "Use this" sends the version.
 */
async function genericPickContext(item, d, name) {
  const what = [d?.kind, name].filter(Boolean).join(": ");
  const p = item.meta?.payload ?? {};
  const actor = p.actorUuid ? await fromUuid(p.actorUuid).catch(() => null) : null;
  return {
    subject: what,
    use: what ? t("AIIMG.Pick.ModuleUse", { what }) : "",
    pictures: [
      ...(typeof p.src === "string" && p.src ? [{ label: t("AIIMG.Pick.MadeFrom"), path: p.src }] : []),
      ...(actor?.img ? [{ label: t("AIIMG.Pick.ActorNow", { name: actor.name }), path: actor.img }] : [])
    ]
  };
}

/** Otwórz okno wyboru dla rekordu batcha w stanie "awaiting-pick". */
export async function openPickForBatch(batchId) {
  const rec = getBatch(batchId);
  if (!rec?.candidates?.length) {
    ui.notifications.warn(t("AIIMG.Pick.NothingToPick"));
    return null;
  }
  if (isHeld(rec)) {
    ui.notifications.warn(t("AIIMG.Hold.StillOpen"));
    return null;
  }
  const first = rec.items?.[0];
  // W7-A AI Tile: variants are previewed on the map and pasted as a Tile (own window)
  if (first?.meta?.tile) {
    const { openTileBatchPick } = await import("./tile/tile-app.mjs");
    return openTileBatchPick(rec);
  }
  // 2026-12-09: another module's items (api.submitImageBatch, e.g. the sketch painting): its handler applies the chosen one
  if (first?.meta?.apply) {
    // the item the waiting version belongs to (a partia of depth + normals lists the normals item first)
    const item = rec.items.find((i) => i.id === rec.candidates[0].id) ?? first;
    const ui = batchUi(item.meta.apply);
    let d = null;
    try { d = ui?.describe?.({ id: item.id, meta: item.meta }) ?? null; } catch { /* its own describe failed */ }
    const name = d?.name || item.meta?.name || "";
    let made = "";   // the file the handler made of the picked version (Pracownia shows that one)
    return PickApp.open({
      document: null, source: "disk", batchId, parked: rec.parked, meta: { name, typeKey: item.meta?.typeKey },
      title: d?.kind ? `${d.kind}: ${name}` : undefined,
      candidates: rec.candidates.map((c) => ({ id: c.id, path: c.path, cost: c.cost })),
      commit: (c) => applyPickedExternal(getBatch(batchId) ?? rec, c, (p) => { made = p; }),
      onPicked: () => { if (made) patchBatch(batchId, { picked: made }, { onlyStatus: "done" }).catch((e) => console.warn(`${MODULE_ID} | pick: noting the made file`, e)); },
      contextOf: () => (ui?.context ? ui.context({ id: item.id, meta: item.meta }) : genericPickContext(item, d, name))
    });
  }
  const doc = await fromUuid(first?.target?.uuid);
  if (!doc) {
    ui.notifications.error(t("AIIMG.Pick.DocMissing"));
    return null;
  }
  return PickApp.open({
    document: doc, source: "disk", batchId, targets: itemTargets(first.target), parked: rec.parked,
    // bugfix H-04: where the picked version is copied (the image type's folder, as a 1-version partia saves)
    meta: { system: first.meta?.system, docType: first.meta?.docType, name: first.meta?.name, typeKey: first.meta?.typeKey,
      ...frameOf(first.meta), ...(rec.nowHold ? { held: true, output: first.meta?.output, keyBg: first.meta?.keyBg, transparent: first.meta?.transparent } : {}) },
    // a held run's character pipeline: its paid steps wait for a click again (the approval was for that session)
    pipeline: rec.pipeline ? { ...rec.pipeline, approved: {} } : undefined,
    candidates: rec.candidates.map((c) => ({ id: c.id, path: c.path, cost: c.cost, logId: rec.items.find((i) => i.id === c.id)?.meta?.logId }))
  });
}

/**
 * Bugfix H-04: after a partia's versions are discarded: the folder may be deleted, unless documents still show an image
 * from it (a version picked before this fix was used straight from the candidates folder): then say which, and keep it.
 */
export function discardedDiskNote(folder) {
  const users = candidateUsers(folder);
  if (!users.length) return ui.notifications.info(t("AIIMG.Pick.DiscardedDisk", { folder }));
  const names = users.slice(0, 5).join(", ") + (users.length > 5 ? ", …" : "");
  return ui.notifications.warn(t("AIIMG.Pick.DiscardedDiskInUse", { folder, n: users.length, names }), { permanent: true });
}
