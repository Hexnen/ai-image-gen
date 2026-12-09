// F4 + F25 + I-2: every batch outcome is announced (done, failed, cancelled, retry available, expiring, ready to pick).
// - Live, while the GM is here: ONE short toast per wave of changes (not one permanent toast per batch).
// - "Gdy cię nie było…": ONE digest toast at load and when the tab comes back after a while, replacing the previous one.
// - A count badge on the toolbar (category button + Pracownia tool): action states until resolved, other outcomes until
//   Pracownia (or the old Batches window) has been opened (seen). Seen states live in this browser only (localStorage).
import { MODULE_ID } from "./constants.mjs";
import { listBatches, getBatch } from "./batch/record.mjs";
import { attentionList, countStates, markSeen, diffOutcomes, outcomeOf, subjectOf, STATE_ORDER } from "./batch/outcome.mjs";
import { subject, itemHelpers, recordReason, clickableToast, tloc, tfmt } from "./batch-ui.mjs";
import { canUndoBatch, undoBatch, bindActions } from "./history.mjs";
import { clipText, fitSubject, toastSlice } from "./batch/toast-text.mjs";
import { statusWithReason } from "./reason-text.mjs";
import { recoveredSaveTries } from "./batch/save-errors.mjs";
import { escapeHTML as esc } from "./ui-kit/util.mjs";

const AWAY_MS = 5 * 60_000;           // a tab hidden at least this long gets a digest on return
const REEVALUATE_MS = 10 * 60_000;    // "expiring" depends on the clock, not only on record changes
const LIVE_DEBOUNCE_MS = 1500;

let started = false;
let last = {};                // batchId -> state already announced in this session
let digestNote = null;        // the one digest toast on screen
let liveQueue = new Map();    // batchId -> {rec, state}
let liveTimer = null;
let hiddenAt = 0;
let awayQueue = new Map();    // changes that happened while the tab was hidden

// ---------- seen (per browser, per world and user) ----------
const seenKey = () => `${MODULE_ID}.batchSeen.${game.world?.id ?? ""}.${game.user?.id ?? ""}`;
function readSeen() {
  try { return JSON.parse(localStorage.getItem(seenKey()) ?? "{}") ?? {}; } catch { return {}; }
}
function writeSeen(v) {
  try { localStorage.setItem(seenKey(), JSON.stringify(v)); } catch { /* storage blocked: badge just stays */ }
}

/**
 * The GM looked at the work list: informational outcomes count as seen; the digest goes away.
 * R-04: Pracownia passes `ids` (the batches it actually showed the GM, after a real look: opening it, or using it), so
 * only those are marked and the toasts stay; the old Batches window marks everything, as before.
 * @param {{ids?:Set<string>|string[]}} [o]
 */
export function markBatchesSeen({ ids } = {}) {
  const all = listBatches();
  const seen = readSeen();
  if (ids) {
    const only = new Set(ids);
    const next = {};
    for (const rec of all) if (seen[rec.id]) next[rec.id] = seen[rec.id];   // keep, and drop ids no longer listed
    Object.assign(next, markSeen(all.filter((r) => only.has(r.id)), {}));
    writeSeen(next);
    paintBadge();
    return;
  }
  writeSeen(markSeen(all, seen));
  if (digestNote) { try { ui.notifications.remove(digestNote); } catch { /* gone */ } digestNote = null; }
  clearLive();
  paintBadge();
}

export function attention() {
  return attentionList(listBatches(), readSeen());
}

// ---------- texts ----------
const stateLabel = (state, n) => tfmt(`AIIMG.Notify.State.${state}`, { n }, `${n} ${state}`);

/** "2 gotowe, 1 do wyboru, 1 błąd" */
function countsText(counts) {
  return STATE_ORDER.filter((s) => counts[s]).map((s) => stateLabel(s, counts[s])).join(", ");
}

/** One line for one record: "Miny · Mina: Uśmiech ×2: błąd. Dostawca odrzucił opis." */
function lineFor(rec, state, h) {
  // bugfix H-11: a partly failed partia names what failed, not the pictures that came
  const failed = new Set(state === "partial" ? (rec.failed ?? []).map((f) => f?.id) : []);
  const shown = failed.size ? { ...rec, items: (rec.items ?? []).filter((i) => failed.has(i.id)) } : rec;
  // notify-fix: two names when they fit, else one with "+N", never a line that runs across the screen
  const what = fitSubject((k) => subjectOf(shown, h, k) || subject(shown, h));
  const o = outcomeOf(rec);
  let tail = "";
  // error-text: a failure reason is a sentence of its own after the state word ("błąd. Dostawca odrzucił klucz API."),
  // never "(…)" around it; the toast has no "Szczegóły", so the generic reason points at Pracownia instead
  let why = "";
  if (state === "error" || state === "partial" || state === "cancelled") why = recordReason(rec, { toast: true }).text;
  if (state === "retry") tail = tfmt("AIIMG.Notify.RetryTail", { n: o.retryable }, "");
  // UX phase 1: a 1-version result that was NOT applied because the image changed since it was sent
  if (state === "pick" && rec.parked) tail = tloc("AIIMG.Notify.ParkedTail", "the image changed since it was sent; not replaced");
  // 2026-12-09: a result saved only after failed attempts says so (the reason is in the batches window)
  const tries = (state === "done" || state === "partial") && !tail ? recoveredSaveTries(rec) : 0;
  if (tries) tail = tfmt("AIIMG.Notify.SaveTriesTail", { n: tries }, `saved after ${tries} failed save attempt(s)`);
  if (state === "expiring" && o.deadline) {
    tail = tfmt(o.deadline.kind === "gemini" ? "AIIMG.Notify.ExpiresGemini" : "AIIMG.Notify.ExpiresLocal",
      { time: new Date(o.deadline.at).toLocaleString(game.i18n?.lang || undefined) }, "");
  }
  const st = tloc(`AIIMG.Notify.One.${state}`, state);
  // UX phase 1 (owner decision A): an auto-applied result offers "Cofnij" while the document still shows it
  const undo = undoable(rec, state) ? ` <button type="button" class="aiimg-toast-btn" data-aiimg-undo="${esc(rec.id)}">${esc(tloc("AIIMG.History.Undo", "Undo"))}</button>` : "";
  const status = why ? statusWithReason(st, why, { dedupe: state !== "partial", max: 90, clip: clipText }) : st;
  return `<b>${esc(what)}</b>: ${esc(status)}${tail ? ` (${esc(clipText(tail, 90))})` : ""}${undo}`;
}

function undoable(rec, state) {
  if (state !== "done" && state !== "partial") return false;
  try { return canUndoBatch(rec); } catch { return false; }
}

/** Bind the "Cofnij" buttons of a batch toast (only the button acts; the rest of the toast still opens the list). */
function bindUndo(note, list) {
  const el = note?.element;
  if (!el) return;
  const recs = new Map(list.map((x) => [x.rec.id, x.rec]));
  el.querySelectorAll("[data-aiimg-undo]").forEach((b, i) => {
    b.dataset.aiimgAct = String(i);
  });
  const actions = [...el.querySelectorAll("[data-aiimg-undo]")].map((b) => ({ run: () => undoBatch(recs.get(b.dataset.aiimgUndo)) }));
  bindActions(el, actions, note);
}

const TYPE = { error: "error", retry: "warning", expiring: "warning", partial: "warning", cancelled: "info", pick: "info", done: "success" };
const typeFor = (list) => {
  const states = new Set(list.map((x) => x.state));
  if (states.has("error")) return "error";
  if (states.has("retry") || states.has("expiring") || states.has("partial")) return "warning";
  return TYPE[list[0]?.state] ?? "info";
};

/** UX phase 3: the Pracownia view that fits what a toast/digest talks about. */
const VIEW_OF_STATE = { pick: "pick", retry: "errors", error: "errors", partial: "errors", expiring: "running", cancelled: "history", done: "history" };
export function viewFor(list) {
  const states = new Set(list.map((x) => x.state));
  for (const s of ["pick", "retry", "error", "partial", "expiring"]) if (states.has(s)) return VIEW_OF_STATE[s];
  return list.length ? VIEW_OF_STATE[list[0].state] ?? null : null;
}

async function openFor(list) {
  // exactly one batch that waits for a pick: straight to the pick window; anything else: Pracownia (UX phase 3).
  // Bugfix H-15: only while it still waits (picked elsewhere since: Pracownia's Historia shows the outcome)
  if (list.length === 1 && list[0].state === "pick" && getBatch(list[0].rec.id)?.status === "awaiting-pick") {
    const { openPickForBatch } = await import("./pick-app.mjs");
    return openPickForBatch(list[0].rec.id);
  }
  const { PracowniaApp } = await import("./workshop/pracownia-app.mjs");
  return PracowniaApp.open({ view: viewFor(list), focus: list.length === 1 ? list[0].rec.id : null });
}

let digestList = [];          // what the digest toast shows (bugfix H-15: a pick made elsewhere leaves it)

/**
 * Bugfix H-15: a partia that no longer waits for a pick (picked or discarded in Pracownia / the pick window) leaves the
 * toasts that offered it: the live toast and the digest are shown again without it, or removed when it was all they held.
 */
function forget(id) {
  if (liveShown.has(id)) {
    liveShown.delete(id);
    dropNote(liveNote);
    const list = [...liveShown.values()].sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state));
    liveNote = list.length ? showToast(list, { permanent: list.some((x) => x.state !== "done" && x.state !== "cancelled") }) : null;
  }
  if (digestNote && digestList.some((x) => x.rec.id === id)) {
    const rest = digestList.filter((x) => x.rec.id !== id);
    showDigest(rest);
  }
}

function showToast(list, { title = "", permanent = false } = {}) {
  if (!list.length) return null;
  const h = itemHelpers();
  // notify-fix: a few lines, then "i N więcej" (the counts line above still covers everything)
  const { shown, more } = toastSlice(list);
  const lines = shown.map(({ rec, state }) => lineFor(rec, state, h));
  if (more) lines.push(esc(tfmt("AIIMG.Notify.More", { n: more }, `+${more}`)));
  const head = title ? `<b>${esc(title)}</b> ` : "";
  const html = `${head}${list.length > 1 ? `${esc(countsText(countStates(list).counts))}<br>` : title ? "<br>" : ""}${lines.join("<br>")}`;
  const action = list.length === 1 && list[0].state === "pick" ? tloc("AIIMG.Notify.OpenPick", "Pick a version") : tloc("AIIMG.Notify.OpenPracownia", "Open the workshop");
  const note = clickableToast(typeFor(list), html, () => openFor(list), { permanent: permanent || list.some((x) => undoable(x.rec, x.state)), action: esc(action) });
  bindUndo(note, list);
  return note;
}

/** "Gdy cię nie było…": everything that needs attention now (or just the given list), as ONE toast. */
export function showDigest(list = attention()) {
  if (digestNote) { try { ui.notifications.remove(digestNote); } catch { /* gone */ } digestNote = null; }
  digestList = list;
  if (!list.length) return null;
  digestNote = showToast(list, { title: tloc("AIIMG.Notify.WhileAway", "While you were away:"), permanent: true });
  return digestNote;
}

// ---------- live ----------
// The ONE live toast: a new wave replaces it and keeps what it still showed (never a stack of toasts). It stays on
// screen while it holds something the GM has to act on or a failure; "done" / "cancelled" fade like any toast.
let liveNote = null;
let liveShown = new Map();
const dropNote = (n) => { if (n) { try { ui.notifications.remove(n); } catch { /* gone */ } } };
function clearLive() { dropNote(liveNote); liveNote = null; liveShown = new Map(); }

function flushLive() {
  liveTimer = null;
  const keep = liveNote && ui.notifications.has?.(liveNote) ? liveShown : new Map();
  for (const [id, c] of liveQueue) keep.set(id, c);
  liveQueue = new Map();
  dropNote(liveNote);
  const list = [...keep.values()].sort((a, b) => STATE_ORDER.indexOf(a.state) - STATE_ORDER.indexOf(b.state));
  const sticky = list.some((x) => x.state !== "done" && x.state !== "cancelled");
  liveShown = keep;
  liveNote = showToast(list, { permanent: sticky });
}

/**
 * R-04: is a work-list window really in front of the GM? Rendered is not enough: a minimized window, a hidden tab or a
 * browser window without focus is not "looking". Pracownia is the window a GM leaves open all session.
 */
const viewing = (app) => !!app?.rendered && !app.minimized && !document.hidden && (document.hasFocus?.() ?? true);
const oldBatchesOpen = () => viewing(foundry.applications.instances.get(`${MODULE_ID}-batches`));
/** Pracownia's view showing this outcome right now (then the change appears in front of the GM: no toast needed). */
const pracowniaShows = (state) => {
  const app = foundry.applications.instances.get(`${MODULE_ID}-pracownia`);
  return viewing(app) && !!app.view && VIEW_OF_STATE[state] === app.view;
};

function evaluate() {
  const old = last;
  const d = diffOutcomes(listBatches(), old);
  last = d.last;
  const open = oldBatchesOpen();
  for (const c of d.changed) {
    if (old[c.rec.id] === "pick" && c.state !== "pick") forget(c.rec.id);   // bugfix H-15: its "pick a version" toast goes
    if (old[c.rec.id] === "pick" && c.state === "done") continue;   // the GM's own pick (or discard): nothing to tell
    if (open || pracowniaShows(c.state)) continue;                  // the GM is looking at it right now
    if (document.hidden) awayQueue.set(c.rec.id, c);
    else liveQueue.set(c.rec.id, c);
  }
  // only the old Batches window marks outcomes seen by itself; Pracownia does it on a real look (it is left open)
  if (open && d.changed.length) markBatchesSeen();
  if (liveQueue.size && !liveTimer) liveTimer = setTimeout(flushLive, LIVE_DEBOUNCE_MS);
  paintBadge();
}

function onVisibility() {
  if (document.hidden) { hiddenAt = Date.now(); return; }
  const away = hiddenAt ? Date.now() - hiddenAt : 0;
  hiddenAt = 0;
  const queued = [...awayQueue.values()];
  awayQueue = new Map();
  if (!queued.length && away < AWAY_MS) return;
  // the digest covers what changed meanwhile plus what still waits for the GM
  const now = attention();
  const ids = new Set(now.map((x) => x.rec.id));
  const merged = [...now, ...queued.filter((x) => !ids.has(x.rec.id))];
  if (merged.length) showDigest(merged);
}

// ---------- badge ----------
export function paintBadge() {
  const n = (() => { try { return attention().length; } catch { return 0; } })();
  const root = ui.controls?.element;
  if (!root) return;
  const title = n ? tfmt("AIIMG.Notify.Badge", { n }, `${n}`) : "";
  for (const sel of [`button[data-control="${MODULE_ID}"]`, `button[data-tool="${MODULE_ID}-pracownia"]`]) {
    const btn = root.querySelector(sel);
    if (!btn) continue;
    btn.classList.add("aiimg-badge-host");
    let b = btn.querySelector(".aiimg-badge");
    if (!n) { b?.remove(); btn.removeAttribute("data-aiimg-count"); continue; }
    if (!b) { b = document.createElement("span"); b.className = "aiimg-badge"; btn.append(b); }
    b.textContent = n > 99 ? "99+" : String(n);
    b.setAttribute("aria-label", title);
    btn.dataset.aiimgCount = String(n);
  }
}

/** GM only, once at ready: seed the session state, show the load digest, then follow every change. */
export function startBatchNotify() {
  if (started || !game.user?.isGM) return;
  started = true;
  last = diffOutcomes(listBatches(), {}).last;   // existing outcomes are covered by the digest, not by live toasts
  showDigest();
  Hooks.on("aiImageGen.batchUpdate", () => evaluate());
  Hooks.on("renderSceneControls", () => paintBadge());
  document.addEventListener("visibilitychange", onVisibility);
  setInterval(evaluate, REEVALUATE_MS);
  paintBadge();
}
