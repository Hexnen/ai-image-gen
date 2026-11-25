// Pick window rules that do not need Foundry (F10). Testable in Node.

/** "$0.210", "$1.40" */
export const money = (v) => `$${Number(v || 0).toFixed(Number(v) >= 1 ? 2 : 3)}`;

/** Cost already paid for the candidates (unknown costs count as 0). */
export const paidOf = (cands) => (cands ?? []).reduce((sum, c) => sum + (Number(c?.cost) > 0 ? Number(c.cost) : 0), 0);

/**
 * What "Generate more" will make and cost: the caller's numbers when given, else as many as the first run at the
 * average known cost per version (0 = unknown, the button then shows only the count).
 * @returns {{count:number, cost:number}}
 */
export function regenEstimate(first = [], info = null) {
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
