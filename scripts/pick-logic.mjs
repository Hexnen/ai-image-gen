// Pick window rules that do not need Foundry (F10). Testable in Node.
import { fmtMoney } from "./gen-rules.mjs";

/** p2fix R-7/R-14: the same money format as the generate dialog ("$0.006", "$0.21", "$1.40"); `decimals` forces a count. */
export const money = (v, decimals) => fmtMoney(v, decimals);

/** Cost already paid for the candidates (unknown costs count as 0). */
export const paidOf = (cands) => (cands ?? []).reduce((sum, c) => sum + (Number(c?.cost) > 0 ? Number(c.cost) : 0), 0);

/**
 * What "Generate more" will make and cost: the caller's numbers when given, else as many as the first run at the
 * average known cost per version (0 = unknown, the button then shows only the count).
 * p2fix R-4/R-7: `info` may be a function, asked each time (the caller's count = what regenerate() really sends, and its
 * cost = the estimate the limit check reserves for that request, which can move as the log learns).
 * @returns {{count:number, cost:number}}
 */
export function regenEstimate(first = [], info = null) {
  if (typeof info === "function") {
    try { info = info(); } catch { info = null; }
  }
  const list = first ?? [];
  const count = Number(info?.count) > 0 ? Math.round(Number(info.count)) : list.length;
  if (Number(info?.cost) > 0) return { count, cost: Number(info.cost) };
  const known = list.filter((c) => Number(c?.cost) > 0);
  const avg = known.length ? paidOf(known) / known.length : 0;
  return { count, cost: Math.round(avg * count * 1e6) / 1e6 };
}

/**
 * Buttons of the "close without picking" prompt. F10: the default (Enter) keeps the window open; discarding paid
 * images is never the default; a handoff (another module asked for one image) has no "save all".
 */
export function closeButtons({ handoff = false, label = (k) => k } = {}) {
  return [
    { action: "cancel", label: label("AIIMG.Pick.KeepChoosing"), icon: "fa-solid fa-arrow-left", default: true },
    ...(handoff ? [] : [{ action: "save", label: label("AIIMG.Pick.SaveAll"), icon: "fa-solid fa-floppy-disk" }]),
    { action: "discard", label: label("AIIMG.Pick.DiscardAll"), icon: "fa-solid fa-trash" }
  ];
}

/**
 * UX phase 1 (owner decision B): a Teraz run with one version opens as a PREVIEW (the fresh version next to the
 * current image, Use / Discard / Again). Batch results ("disk") and other modules' requests (handoff) keep the picker.
 */
export function isPreview({ source = "memory", handoff = false, count = 0 } = {}) {
  return source === "memory" && !handoff && count === 1;
}

/**
 * The note under "Discard?" (lang key). Disk batch: the files stay in the candidates folder. Memory: the versions were
 * never saved, EXCEPT a plan's Now preview whose versions were all saved to the type's folder at once (p4fix R-20:
 * `savedPath` on each; p4fix2): then the files stay there. A version made later with "Again" has no savedPath.
 */
export function discardNoteKey({ source = "memory", cands = [] } = {}) {
  if (source === "disk") return "AIIMG.Pick.DiscardDiskNote";
  const list = cands ?? [];
  const one = list.length === 1;
  if (list.length && list.every((c) => typeof c?.savedPath === "string" && c.savedPath)) return one ? "AIIMG.Pick.DiscardSavedNoteOne" : "AIIMG.Pick.DiscardSavedNote";
  return one ? "AIIMG.Pick.DiscardMemoryNoteOne" : "AIIMG.Pick.DiscardMemoryNote";
}

/**
 * What closing the window with X (no pick) does (p4fix3). "none": nothing to ask (disk batch, decided, empty).
 * "saved": a plan's Now preview whose versions are all on disk already (same rule as discardNoteKey): nothing is lost,
 * so no "Unsaved versions" prompt; the window closes and `notice` says the files stay in the type's folder.
 * "ask": in-memory versions that would be lost: the Save / Discard prompt.
 * @returns {{mode:"none"|"saved"|"ask", notice?:string}}
 */
export function closePromptOf({ source = "memory", handoff = false, decided = false, cands = [] } = {}) {
  const list = cands ?? [];
  if (source !== "memory" || decided || !list.length) return { mode: "none" };
  const key = discardNoteKey({ source, cands: list });
  if (!handoff && (key === "AIIMG.Pick.DiscardSavedNote" || key === "AIIMG.Pick.DiscardSavedNoteOne")) {
    return { mode: "saved", notice: list.length === 1 ? "AIIMG.Pick.ClosedSavedOne" : "AIIMG.Pick.DiscardedKept" };
  }
  return { mode: "ask" };
}

/**
 * F30: "current image" cards of the pick window, one per slot in target order (a placed token and the prototype token
 * share the "token" slot: the first one is shown). `valueOf(target)` = the path the target shows now ("" = none).
 * @returns {{slot:string, path:string}[]}
 */
export function currentCards(targets, valueOf) {
  const out = [];
  for (const t of targets ?? []) {
    if (!t?.slot || out.some((c) => c.slot === t.slot)) continue;
    out.push({ slot: t.slot, path: String(valueOf?.(t) ?? "") });
  }
  return out;
}

/**
 * 2026-12-14: the pick window's context of a module's item (registerBatchUi `context`), cleaned: texts and the pictures
 * that exist. One card per path (the same source and current map = one card, with the first label).
 * @returns {{subject:string, candidate:string, use:string, parked:string, note:string, pictures:{slot:string, label:string, path:string}[]}|null}
 */
export function pickContextOf(raw) {
  if (!raw || typeof raw !== "object") return null;
  const text = (v) => (typeof v === "string" ? v.trim() : "");
  const seen = new Set();
  const pictures = [];
  for (const p of Array.isArray(raw.pictures) ? raw.pictures : []) {
    const path = text(p?.path);
    if (!path || seen.has(path)) continue;
    seen.add(path);
    pictures.push({ slot: `ctx${pictures.length}`, label: text(p.label), path });
  }
  return { subject: text(raw.subject), candidate: text(raw.candidate), use: text(raw.use), parked: text(raw.parked), note: text(raw.note), pictures };
}
