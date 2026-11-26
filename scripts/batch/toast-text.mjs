// Size rules of the batch toasts (live wave + "Gdy cię nie było…" digest). Pure: no Foundry imports, testable in Node.
// notify-fix 2026-11-26: a toast is a short note, never a wall: at most TOAST_MAX_LINES records, then "i N więcej";
// each record's subject is clipped on a word boundary so one long list of names cannot widen or lengthen the toast.

export const TOAST_MAX_LINES = 3;
export const TOAST_SUBJECT_CHARS = 60;

/** "Mina: Uśmiech, Szara Wampirzyca · Mina: Śmiech, +6" -> clipped to `max` characters on a word boundary, with "…". */
export function clipText(text, max = TOAST_SUBJECT_CHARS) {
  const s = String(text ?? "").replace(/\s+/g, " ").trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  const base = space >= max * 0.6 ? cut.slice(0, space) : cut;
  return `${base.replace(/[\s,·:;-]+$/u, "")}…`;
}

/**
 * A record's subject that fits a toast line: `build(k)` names the first k groups ("A, B, +6"); two groups when they fit,
 * else one ("A, +7"), else that one clipped with its "+N" kept ("Bardzo długa…, +7").
 * @param {(k:number) => string} build
 */
export function fitSubject(build, max = TOAST_SUBJECT_CHARS) {
  for (const k of [2, 1]) {
    const s = String(build(k) ?? "");
    if (s.length <= max) return s;
  }
  const s = String(build(1) ?? "");
  const more = /, \+\d+$/.exec(s);
  if (more) return `${clipText(s.slice(0, more.index), Math.max(8, max - more[0].length))}${more[0]}`;
  return clipText(s, max);
}

/** Which records a toast lists: the first `max` (the list is already in display order) and how many are left out. */
export function toastSlice(list, max = TOAST_MAX_LINES) {
  const all = Array.isArray(list) ? list : [];
  // never "and 1 more": one more line costs the same as the "more" line
  const n = all.length <= max + 1 ? all.length : max;
  return { shown: all.slice(0, n), more: all.length - n };
}
