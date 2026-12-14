// UX phase 4 (I-3, I-11): the board's ROWS and the "Opis z karty" text. Pure (node tests: dev/test-readiness.mjs).

/**
 * Tokens (or actors) -> one row per BASE actor. Unlinked tokens of one actor collapse into one row ("Policjant ×4"):
 * the assets live on the base actor (portrait, prototype token, Talking Heads' set), so four copies are one job.
 * @param {{actorId:string, actorLink?:boolean, tokenId?:string}[]} items  tokens; an actor alone = {actorId}
 * @returns {{actorId:string, tokens:number, unlinked:number}[]} first-seen order
 */
export function collapseRows(items = []) {
  const rows = new Map();
  for (const it of items) {
    const id = String(it?.actorId ?? "");
    if (!id) continue;
    const r = rows.get(id) ?? { actorId: id, tokens: 0, unlinked: 0 };
    if (it.tokenId) { r.tokens++; if (!it.actorLink) r.unlinked++; }
    rows.set(id, r);
  }
  return [...rows.values()];
}

/** A name or a search text folded for matching: lower case, no accents (Polish ł too). */
export const foldText = (s) => String(s ?? "").toLocaleLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\u0142/g, "l").trim();

/** Does the name match the search (every word of it, in any order)? An empty search matches everything. */
export function matchesName(name, query) {
  const n = foldText(name);
  return foldText(query).split(/\s+/).every((w) => n.includes(w));
}

/** Rows sorted for the board: by name, case- and accent-insensitive in the client language. */
export function sortRows(rows, lang = "en") {
  let coll;
  try { coll = new Intl.Collator(lang, { sensitivity: "base" }); } catch { coll = new Intl.Collator("en", { sensitivity: "base" }); }
  return [...rows].sort((a, b) => coll.compare(String(a.name ?? ""), String(b.name ?? "")));
}

/** Where a sheet keeps prose about the character, most specific first (system data paths). */
export const SHEET_TEXT_PATHS = Object.freeze([
  "appearance", "details.appearance", "description.appearance", "look",
  "biography", "details.biography.value", "details.biography", "biography.value", "bio",
  "description.value", "description", "details.description", "notes"
]);

/**
 * Per actor type, where the prose about the LOOK is (part 2 leftover): a challenge's biography holds its rules (counts,
 * time limits, what the heroes must do), never what it looks like, so a challenge uses only a look field or its subtitle
 * (none = no "Opis z karty" button).
 */
export const SHEET_PATHS_BY_TYPE = Object.freeze({ challenge: Object.freeze(["appearance", "subtitle"]) });

const getPath = (o, p) => p.split(".").reduce((c, k) => (c && typeof c === "object" ? c[k] : undefined), o);

/** HTML -> plain text (tags, entities and runs of space removed). */
export function plainText(html) {
  return String(html ?? "")
    .replace(/<(br|\/p|\/div|\/li|\/h\d)\s*\/?>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'")
    .replace(/@\w+\[[^\]]*\](\{[^}]*\})?/g, (m) => m.match(/\{([^}]*)\}/)?.[1] ?? "")   // Foundry enrichers: keep the label
    .replace(/\s+/g, " ").trim();
}

/**
 * I-11 "Opis z karty": a description made from the sheet's own prose (appearance / biography / description), at most
 * `max` characters, cut at a sentence or word end. {text, path} ("" when the sheet has nothing usable).
 */
export function sheetDescription(system, { max = 600, type = "", paths = SHEET_PATHS_BY_TYPE[type] ?? SHEET_TEXT_PATHS } = {}) {
  for (const p of paths) {
    const v = getPath(system, p);
    const t = typeof v === "string" ? plainText(v) : "";
    if (t.length < 12) continue;
    if (t.length <= max) return { text: t, path: p };
    const cut = t.slice(0, max);
    const dot = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
    const end = dot > max * 0.5 ? dot + 1 : Math.max(cut.lastIndexOf(" "), max * 0.8);
    return { text: `${cut.slice(0, end).trim()}…`, path: p };
  }
  return { text: "", path: "" };
}
