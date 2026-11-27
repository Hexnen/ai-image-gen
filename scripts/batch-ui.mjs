// Shared UI helpers for batch records: names/kinds of items, the document to open, readable failure reasons and
// clickable toasts. Used by the batches window (batch-app.mjs) and the batch notifications (batch-notify.mjs).
import { MODULE_ID, expireToast } from "./constants.mjs";
import { detectImageTypes } from "./image-types.mjs";
import { batchUi } from "./batch/external.mjs";
import { describeItem, groupItems, subjectOf, reasonOf } from "./batch/outcome.mjs";

const TH_ID = "moinens-talking-heads";
const has = (k) => game.i18n.has(k);
const loc = (k, fallback) => (has(k) ? game.i18n.localize(k) : fallback);
const fmt = (k, data, fallback) => (has(k) ? game.i18n.format(k, data) : fallback);

/** Name/kind resolvers for describeItem (live document names; a module's own describe() wins). */
export function itemHelpers() {
  let types = null;
  const nameOf = (uuid) => {
    try { return foundry.utils.fromUuidSync?.(uuid)?.name ?? globalThis.fromUuidSync?.(uuid)?.name ?? ""; } catch { return ""; }
  };
  const kindLabel = (kind, key, item) => {
    const custom = item?.meta?.apply ? batchUi(item.meta.apply)?.describe : null;
    if (custom) { try { const d = custom({ id: item.id, meta: item.meta }); if (d?.kind) return String(d.kind); } catch { /* fall back */ } }
    const base = loc(`AIIMG.Batches.Kind.${kind}`, kind);
    if (!key) return base;
    const keyLabel = item?.meta?.caller === TH_ID && has(`MTH.Expr.${key}`) ? game.i18n.localize(`MTH.Expr.${key}`) : key;
    return `${base}: ${keyLabel}`;
  };
  const typeLabel = (typeKey) => {
    try { types ??= detectImageTypes(); } catch { types = []; }
    return types.find((t) => t.key === typeKey)?.label ?? String(typeKey).split(".").slice(1).join(" · ");
  };
  return { nameOf, kindLabel, typeLabel };
}

export const describe = (item, h = itemHelpers()) => describeItem(item, h);
export const groups = (rec, h = itemHelpers()) => groupItems(rec?.items ?? [], h);
export const subject = (rec, h = itemHelpers()) => subjectOf(rec, h) || loc("AIIMG.Batches.NoName", "batch");

/** The module that asked for the items of this record (its title), or "". */
export function callerTitle(rec) {
  const c = rec?.items?.find((i) => i.meta?.caller)?.meta?.caller ?? "";
  if (!c || c === MODULE_ID) return "";
  return game.modules.get(c)?.title ?? c;
}

/**
 * What "open" does for an item: the module's registered opener, Talking Heads' workshop (its public api), or the
 * document sheet. @returns {{label:string, run:() => Promise<void>}|null}
 */
export function openerFor(rec, item) {
  if (!item) return null;
  const ui = item.meta?.apply ? batchUi(item.meta.apply) : null;
  if (ui?.open) {
    return { label: ui.openLabel || loc("AIIMG.Batches.OpenModule", "Open"),
      run: async () => ui.open({ batch: { id: rec.id, provider: rec.provider, model: rec.model, status: rec.status }, item: { id: item.id, meta: item.meta } }) };
  }
  const p = item.meta?.payload;
  const uuid = p?.actorUuid ?? item.target?.uuid ?? "";
  const th = item.meta?.caller === TH_ID ? game.modules.get(TH_ID) : null;
  if (th?.active && typeof th.api?.openWorkshop === "function" && p?.actorUuid) {
    return { label: loc("AIIMG.Batches.OpenWorkshop", "Open the workshop"),
      run: async () => { const a = await fromUuid(p.actorUuid); if (a) th.api.openWorkshop(a); else ui_docMissing(); } };
  }
  if (!uuid) return null;
  return { label: loc("AIIMG.Batches.OpenDoc", "Open"),
    run: async () => { const d = await fromUuid(uuid); if (d?.sheet) d.sheet.render(true); else ui_docMissing(); } };
}
function ui_docMissing() { ui.notifications.warn(loc("AIIMG.Pick.DocMissing", "The target document no longer exists.")); }

/** Known batch failure texts (English, from the engine and the providers) -> one readable sentence. */
const REASONS = [
  [/No result after \d+ h; abandoned locally/i, "LocalExpired"],
  [/Abandoned locally/i, "Abandoned"],
  [/Submission interrupted/i, "Interrupted"],
  [/not found at OpenAI|operation not found at Gemini/i, "NotFound"],
  [/results expired|^expired$|EXPIRED/i, "Expired"],
  [/moderation|SAFETY|PROHIBITED|blocked/i, "Moderation"],
  [/gave up after|retry available|Upload failed|kept at the provider/i, "SaveFailed"],
  [/No handler ".*" is registered/i, "NoHandler"],
  [/Document not found/i, "DocGone"],
  [/No result in the batch output|No image in the batch response/i, "NoResult"],
  [/^cancel+ed\.?$|CANCELLED/i, "Cancelled"],
  [/401|403|invalid api key|incorrect api key|API key not valid/i, "Auth"],
  [/quota|429|rate limit|billing/i, "Quota"]
];

/**
 * @param {string} raw
 * @param {{toast?:boolean}} [o]  toast: the text goes where there is no "Szczegóły" (a toast), so the generic reason
 *   points at Pracownia instead (error-text)
 * @returns {{text:string, raw:string}} readable reason + the raw provider text (for "Szczegóły")
 */
export function reasonFor(raw, { toast = false } = {}) {
  const r = String(raw ?? "").trim();
  if (!r) return { text: "", raw: "" };
  // bugfix H-12: the module that ordered the picture explained the failure in its own words
  const own = /^\[module(?::[\w-]{1,40})?\]\s*([\s\S]+)$/.exec(r);
  if (own) return { text: own[1].trim(), raw: r };
  for (const [re, key] of REASONS) {
    if (re.test(r)) return { text: loc(`AIIMG.Batches.Reason.${key}`, r), raw: r };
  }
  return { text: toast ? loc("AIIMG.Batches.Reason.OtherToast", "The provider did not complete it; its message is in the Studio.")
    : loc("AIIMG.Batches.Reason.Other", "The provider did not complete it; its message is under Details."), raw: r };
}
export const recordReason = (rec, o) => reasonFor(reasonOf(rec), o);

/**
 * A toast that opens something on click and LOOKS clickable (link-styled action text, pointer cursor).
 * The element is built up front when Foundry has not rendered it yet (queued behind 5 visible toasts), the same way
 * Notifications#render does, so the click handler is never lost. `html` must already be escaped.
 */
export function clickableToast(type, html, onClick, { permanent = false, action = "" } = {}) {
  const msg = action ? `${html} <span class="aiimg-toast-action">${action}</span>` : html;
  const n = ui.notifications.notify(msg, type, { permanent, console: false });
  try {
    if (n && !n.element) {
      const li = document.createElement("li");
      li.classList.add("notification", n.type ?? type);
      if (n.permanent) li.classList.add("permanent");
      li.dataset.id = String(n.id);
      li.innerHTML = `<p>${n.message}</p> <span class="pct"></span>`;
      n.element = li;
    }
    n?.element?.classList?.add("aiimg-toast", "aiimg-toast-clickable");   // notify-fix: aiimg-toast caps width, wraps
    n?.element?.setAttribute?.("role", "button");
    n?.element?.addEventListener?.("click", () => { try { onClick?.(); } catch (e) { console.error(`${MODULE_ID} |`, e); } });
  } catch { /* best effort */ }
  return expireToast(n);   // bugfix H-15
}

export { fmt as tfmt, loc as tloc };
