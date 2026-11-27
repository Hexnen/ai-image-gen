// error-text (2026-11-27): how a failure reason sits inside another message. Pure: no Foundry imports, testable in Node.
// A reason is a whole sentence of its own ("Dostawca odrzucił klucz API."), so it is never wrapped in brackets or glued
// after a colon that already ends a label: it follows the message as the next sentence. That keeps nested brackets
// ("błąd (… (zobacz Szczegóły).)"), doubled punctuation (".)." / ": 2: ") and repeated words ("błąd. … błąd") out of
// every composed text, in English and Polish alike.

const END = /[.!?…]$/u;

/** Trim, collapse spaces, drop trailing ".", ",", ";", ":" and dashes; drop one pair of brackets around the whole text. */
export function tidyReason(text) {
  let s = String(text ?? "").replace(/\s+/g, " ").trim();
  for (let i = 0; i < 2; i++) {
    const wrapped = /^\((.*)\)$/u.exec(s);
    if (wrapped && !/[()]/u.test(wrapped[1])) s = wrapped[1].trim();
    s = s.replace(/(?:\s*[.,;:]|\s+[-–—])+$/u, "").trim();
  }
  return s;
}

// a first word that is code ("messages.0.content:", "gpt-image-2", "x_id") keeps its case
const upperFirst = (s) => (!s || /^[^\s]*[._/\d]/u.test(s.split(" ")[0]) ? s : s.charAt(0).toLocaleUpperCase() + s.slice(1));

/** The reason as one sentence: capital first letter, one closing mark ("." unless it already ends in ! ? …). */
export function reasonSentence(text) {
  const raw = String(text ?? "").replace(/\s+/g, " ").trim();
  const keepMark = /[!?…]$/u.test(raw) ? raw.slice(-1) : "";
  const s = upperFirst(tidyReason(raw));
  if (!s) return "";
  return END.test(s) ? s : `${s}${keepMark || "."}`;
}

/**
 * "Nie udało się: Portret." + "Brak klucza API" -> "Nie udało się: Portret. Brak klucza API."
 * The head keeps its own wording; its trailing ":" / "." is dropped before the full stop that joins the two.
 * No reason: the head alone, unchanged.
 */
export function joinReason(head, reason) {
  const r = reasonSentence(reason);
  const h = String(head ?? "").replace(/\s+/g, " ").trim();
  if (!r) return h;
  const base = h.replace(/(?:\s*[.,;:]|\s+[-–—])+$/u, "").trim();
  if (!base) return r;
  return /[!?…]$/u.test(base) ? `${base} ${r}` : `${base}. ${r}`;
}

/** Letters only, lower case, for comparing words across languages ("Błąd," -> "błąd"). */
const words = (s) => String(s ?? "").toLocaleLowerCase().split(/[^\p{L}]+/u).filter(Boolean);

/**
 * Does the reason already say the state word? ("błąd" in "Dostawca zwrócił błąd", "anulowany" ~ "Anulowano",
 * "failed" in "Upload failed"). A shared start of at least 4 letters (whole word when shorter) counts.
 */
export function saysState(state, reason) {
  const st = words(state);
  if (!st.length) return false;
  const rw = words(reason);
  return st.some((w) => {
    const stem = w.length <= 4 ? w : w.slice(0, Math.max(4, Math.min(6, w.length - 2)));
    return rw.some((x) => (w.length <= 4 ? x === w : x.startsWith(stem)));
  });
}

/**
 * A status word with its reason, for one line of a list or toast: "błąd. Dostawca odrzucił klucz API."
 * `dedupe`: when the reason already says the state ("anulowany" + "Anulowano u dostawcy"), the reason stands alone.
 * The status word keeps its case (it follows "Name: "); the reason becomes a sentence.
 * @param {string} state
 * @param {string} reason
 * @param {{dedupe?:boolean, max?:number, clip?:(s:string,max:number)=>string}} [o]
 */
export function statusWithReason(state, reason, { dedupe = false, max = 0, clip = null } = {}) {
  let r = tidyReason(reason);
  if (!r) return String(state ?? "").trim();
  if (max && clip) r = clip(r, max);
  if (dedupe && saysState(state, r)) return reasonSentence(r);
  return joinReason(state, r);
}

/** "Nieudane: 2" + "Dostawca odrzucił klucz API." -> "Dostawca odrzucił klucz API. Nieudane: 2." (count after the why). */
export function reasonWithNote(reason, note) {
  const r = reasonSentence(reason);
  const n = reasonSentence(note);
  return [r, n].filter(Boolean).join(" ");
}
