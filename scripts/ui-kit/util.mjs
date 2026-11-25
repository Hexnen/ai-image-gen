// UX phase 3 (I-13) gen kit: tiny shared helpers. Pure (no Foundry needed); `game.i18n` is used when it exists, else
// the English fallback given by the caller, so node tests and old clients both get readable text.

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Escape text for HTML (text and attribute values). */
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);

const i18n = () => globalThis.game?.i18n ?? null;
const fill = (text, data = {}) => String(text).replace(/\{(\w+)\}/g, (m, k) => (k in data ? String(data[k]) : m));

/** Localize `key` with `data`; the fallback (English, with the same {placeholders}) when the key is unknown. */
export function tr(key, data, fallback = key) {
  const g = i18n();
  try {
    if (g?.has?.(key)) return data ? g.format(key, data) : g.localize(key);
  } catch { /* i18n not ready */ }
  return fill(fallback, data);
}

/**
 * Plural form: `${base}.one|few|many|other` for n in the client language (Polish needs few/many), `{n}` filled.
 * `fallbacks` = English forms {one, other}.
 */
export function plural(base, n, fallbacks = {}) {
  const g = i18n();
  let form = "other";
  try { form = new Intl.PluralRules(g?.lang || "en").select(n); } catch { /* unknown locale */ }
  for (const f of [form, "other"]) {
    const k = `${base}.${f}`;
    try { if (g?.has?.(k)) return g.format(k, { n }); } catch { /* i18n not ready */ }
  }
  const en = new Intl.PluralRules("en").select(n);
  return fill(fallbacks[en] ?? fallbacks.other ?? String(n), { n });
}

/** HTML string -> its first element (browser only). */
export function toElement(html) {
  const t = document.createElement("template");
  t.innerHTML = String(html).trim();
  return t.content.firstElementChild;
}

/** `data-*` attributes from a plain object ({batchId: "x"} -> ` data-batch-id="x"`), values escaped. */
export function dataAttrs(data = {}) {
  return Object.entries(data ?? {})
    .filter(([, v]) => v !== undefined && v !== null && v !== false)
    .map(([k, v]) => ` data-${String(k).replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`).replace(/[^a-z0-9-]/g, "")}="${esc(v)}"`)
    .join("");
}

/** Clamp to [0, 100] with one decimal (bar widths). */
export const pct = (v) => Math.round(Math.max(0, Math.min(100, Number(v) || 0)) * 10) / 10;
