// UX phase 3 (I-13) gen kit: status pill. One icon + colour per state, a word next to it (never colour alone).
import { esc, tr, toElement } from "./util.mjs";

/**
 * The states. icon = Font Awesome class, glyph = text fallback (plain-text contexts), tone = colour token.
 *   ok       done / applied            ✓
 *   missing  not made yet              ○
 *   running  in progress / in a batch  ⏳
 *   pick     ready, waits for a pick   ★
 *   warn     needs attention           ⚠
 *   error    failed                    ✗
 *   none     off / not applicable      –
 */
export const STATUS = Object.freeze({
  ok: { icon: "fa-solid fa-circle-check", glyph: "✓", tone: "ok", en: "Done" },
  missing: { icon: "fa-regular fa-circle", glyph: "○", tone: "muted", en: "Missing" },
  running: { icon: "fa-solid fa-hourglass-half", glyph: "⏳", tone: "info", en: "In progress" },
  pick: { icon: "fa-solid fa-hand-pointer", glyph: "★", tone: "accent", en: "To pick" },
  warn: { icon: "fa-solid fa-triangle-exclamation", glyph: "⚠", tone: "warn", en: "Check" },
  error: { icon: "fa-solid fa-circle-xmark", glyph: "✗", tone: "error", en: "Failed" },
  none: { icon: "fa-solid fa-minus", glyph: "–", tone: "muted", en: "Off" }
});

/** Other words callers use for the same states (batch/record, TH art.mjs, call log). */
const ALIAS = {
  done: "ok", applied: "ok", ready: "ok", have: "ok", success: "ok",
  empty: "missing", todo: "missing", absent: "missing",
  pending: "running", queued: "running", submitting: "running", cancelling: "running", batch: "running", busy: "running", inflight: "running",
  choose: "pick", waiting: "pick", "to-pick": "pick", review: "pick",
  partial: "warn", stale: "warn", attention: "warn", blocked: "warn",
  failed: "error", fail: "error", err: "error",
  off: "none", cancelled: "none", skipped: "none", na: "none"
};

/** Any state word -> one of the STATUS keys ("none" when unknown). */
export function statusOf(state) {
  const s = String(state ?? "").trim().toLowerCase();
  if (STATUS[s]) return s;
  return ALIAS[s] ?? "none";
}

/**
 * @param {string} state  a STATUS key or an alias
 * @param {{label?:string, title?:string, iconOnly?:boolean, className?:string}} [o]
 *   label: the word shown (default: the state's own word); iconOnly: only the icon, the word goes to the tooltip
 *   and to aria-label (for tight tiles)
 * @returns {string} HTML
 */
export function statusPillHTML(state, o = {}) {
  const k = statusOf(state);
  const def = STATUS[k];
  const label = o.label ?? tr(`AIIMG.Kit.Status.${k}`, null, def.en);
  const title = o.title ?? (o.iconOnly ? label : "");
  const cls = `aiimg-kit-pill${o.iconOnly ? " is-icon" : ""}${o.className ? ` ${esc(o.className)}` : ""}`;
  const tip = title ? ` data-tooltip="${esc(title)}"` : "";
  const aria = o.iconOnly ? ` role="img" aria-label="${esc(label)}"` : "";
  const text = o.iconOnly ? "" : `<span class="aiimg-kit-pill-text">${esc(label)}</span>`;
  return `<span class="${cls}" data-state="${k}" data-tone="${def.tone}"${tip}${aria}><i class="${def.icon}" aria-hidden="true"></i>${text}</span>`;
}

/** Same, as an element. */
export const statusPill = (state, o) => toElement(statusPillHTML(state, o));
