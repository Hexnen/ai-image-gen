// UX phase 3 (I-13) gen kit: tiny shared helpers. Pure (no Foundry needed); `game.i18n` is used when it exists, else
// the English fallback given by the caller, so node tests and old clients both get readable text.

const ESC = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
/** Escape text for HTML (text and attribute values). */
export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ESC[c]);
/**
 * 2026-12-09 compact form windows ("Generuj scenę", the sketch paint window; styles/module.css .aiimg-hint-tip): a row's hint as
 * a (?) after its label, the text in the tooltip (and for screen readers), instead of a hint paragraph under the row. `cls` =
 * an extra class (a hint the window changes later). "" for no text.
 */
export const hintTip = (text, cls = "") => (text ? ` <i class="fa-regular fa-circle-question aiimg-hint-tip${cls ? ` ${cls}` : ""}" role="img" tabindex="0" data-tooltip="${esc(text)}" aria-label="${esc(text)}"></i>` : "");

/**
 * D200: re-render a window after async work finished (a prepare, a probe, an action). Never guard it with
 * `app.rendered`: that is false while ANY render builds (a first render reads its context, then loads its template;
 * a re-render likewise), so a result landing in that gap was dropped and the window stayed stale (the Upscale window
 * kept "Reading the image…" until something else rendered it). ApplicationV2.render() queues behind the render in
 * flight (one semaphore with close) and, without `force`, does nothing for a window not opened yet, failed or closed,
 * so a plain call is both the correct and the safe one.
 */
export const rerender = (app) => app?.render?.();

/**
 * Keep the focused field across a re-render that replaces `content`: call before replacing, then call the returned
 * function. Matched by data-focus; a text field keeps its caret, selection and scroll.
 */
export function keepFocus(content) {
  const f = content.ownerDocument.activeElement;
  const key = content.contains(f) ? (f.dataset.focus ?? null) : null;
  if (!key) return () => {};
  const at = typeof f.selectionStart === "number" ? { start: f.selectionStart, end: f.selectionEnd, dir: f.selectionDirection, top: f.scrollTop } : null;
  return () => {
    const el = [...content.querySelectorAll("[data-focus]")].find((x) => x.dataset.focus === key);
    if (!el) return;
    el.focus({ preventScroll: true });
    if (at && typeof el.setSelectionRange === "function") {
      el.setSelectionRange(at.start, at.end, at.dir);
      el.scrollTop = at.top;
    }
  };
}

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

// ---- cleanup AIG-9/AIG-10 (2026-11-30): one copy of the small helpers the windows used to define locally, same code as
// before (Foundry-bound ones read `game` / `foundry` only when called, so this file still loads in node tests).
/** `game.i18n.localize(k)`. */
export const loc = (k) => game.i18n.localize(k);
/** `game.i18n.format(k, d)`. */
export const fmt = (k, d) => game.i18n.format(k, d);
/** `game.i18n.format(k, d ?? {})`. */
export const fmtSafe = (k, d) => game.i18n.format(k, d ?? {});
/** format with data, localize without. */
export const locf = (k, d) => (d ? game.i18n.format(k, d) : game.i18n.localize(k));
/** Foundry's HTML escape (nullish -> ""); `esc` above is the pure one used by the gen kit. */
export const escapeHTML = (s) => foundry.utils.escapeHTML(String(s ?? ""));
/** W6-K: text with an English fallback (the lang keys may not be loaded yet on a server started before they existed). */
export const tx = (key, fallback, data = {}) => {
  if (game.i18n.has(key)) return game.i18n.format(key, data);
  return fallback.replace(/\{(\w+)\}/g, (_, k) => String(data[k] ?? ""));
};
/** Hour:minute in the client language. */
export const clock = (t) => new Date(t).toLocaleTimeString(game.i18n?.lang || [], { hour: "2-digit", minute: "2-digit" });
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** JSON deep copy (plain data only). */
export const clone = (o) => JSON.parse(JSON.stringify(o));
/**
 * 2026-12-09 (live UI check: the depth run window's Cancel ran the depth): Foundry's DialogV2 resolves a button to its callback's
 * value OR, when that is null / undefined, to the button's `action` (dialog.mjs _onSubmit: `callback() ?? button.action`). So a
 * Cancel button whose callback returns null still answers "cancel", a truthy string. A window whose "go" button returns the
 * form's values as an object reads its answer through this: the object, else null (Cancel, the X, any plain action string).
 */
export const dialogObject = (r) => (r && typeof r === "object" ? r : null);
