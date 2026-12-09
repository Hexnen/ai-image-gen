// UX phase 0 (F7, N7, N10): pure helpers of the image-type window ("typy obrazów") and its test drawer ("Próba").
// No Foundry globals: tested in node by dev/test-config-ui.mjs.

/**
 * Fill {description} / {name} / {type} of a prompt template. N10: an EMPTY value also takes its separator with it, so
 * "styl X: {description}, bez Y" with no description gives "styl X, bez Y" (not "styl X: , bez Y"). When every value
 * is filled the result is exactly the old plain replacement.
 */
export function fillPromptTemplate(template, vars = {}) {
  const HOLE = "\u0000";
  let out = String(template ?? "").replace(/\{(description|name|type)\}/g, (_, k) => {
    const v = String(vars[k] ?? "");
    return v.trim() ? v : HOLE;
  });
  if (!out.includes(HOLE)) return out;
  out = out
    // a hole followed by punctuation or the line end takes the separator before it: "a: ␀, b" -> "a, b"
    .replace(/[ \t]*[:;,–—-]?[ \t]*\u0000[ \t]*(?=[,;.!?)\u0000]|$)/gm, "")
    // a hole at the start of a line or after "(" takes the separator after it: "␀, b" -> "b"
    .replace(/(^|\()[ \t]*\u0000[ \t]*[:;,–—-]?[ \t]*/gm, "$1")
    // anything left: only the hole and the spaces around it
    .replace(/[ \t]*\u0000[ \t]*/g, " ");
  return out.replace(/[ \t]*\([ \t]*\)/g, "").replace(/^[ \t]*[,;:][ \t]*/gm, "").replace(/[ \t]{2,}/g, " ").trim();
}

/** Draft fields that only steer the editor and are never saved: ignored when deciding whether a type has unsaved edits. */
export const TRANSIENT_DRAFT_KEYS = Object.freeze(["custom", "retiredModel"]);

/** JSON with object keys sorted, so two drafts with the same content give the same text whatever the key order. */
export function stableStringify(value) {
  if (value === undefined) return "null";
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(",")}}`;
}

/** Comparable text of a draft (transient editor fields left out). Equal signatures = nothing to save. */
export function draftSignature(draft) {
  if (!draft || typeof draft !== "object") return "null";
  const copy = { ...draft };
  for (const k of TRANSIENT_DRAFT_KEYS) delete copy[k];
  return stableStringify(copy);
}

/**
 * bughunt r4: what Save writes when the stored type may have changed since the draft was opened (another GM saved
 * it, the Generate dialog added references, a patch ran). `origin` = the draft as it was opened, `draft` = now,
 * `stored` = the type as stored now. A top-level field the GM did not change takes the stored value; a changed one
 * keeps the GM's value. References: untouched = the stored list; edited = the GM's list plus the ones added
 * elsewhere since. No origin (or no stored value) = the draft as it is.
 */
export function rebaseDraft(origin, draft, stored) {
  if (!origin || !stored || typeof stored !== "object" || !draft || typeof draft !== "object") return draft;
  const out = { ...draft };
  for (const k of new Set([...Object.keys(draft), ...Object.keys(stored)])) {
    if (TRANSIENT_DRAFT_KEYS.includes(k) || k === "refs") continue;
    if (stableStringify(draft[k]) === stableStringify(origin[k]) && k in stored) out[k] = stored[k];
  }
  const was = Array.isArray(origin.refs) ? origin.refs : [];
  const now = Array.isArray(draft.refs) ? draft.refs : [];
  const there = Array.isArray(stored.refs) ? stored.refs : [];
  out.refs = stableStringify(now) === stableStringify(was)
    ? [...there]
    : [...new Set([...now, ...there.filter((r) => !was.includes(r))])];
  return out;
}

/**
 * N7: size a reference is really sent at. The purpose picks the size, the limit is a ceiling for every reference of
 * the type, so the smaller one wins. { px, capped } — capped = the limit cut the purpose's size.
 */
export function refSendEdge(purposePx, maxEdge) {
  const p = Number(purposePx) || 0;
  const m = Number(maxEdge) || 0;
  if (!m || m >= p) return { px: p, capped: false };
  return { px: m, capped: true };
}

/**
 * N10: where the docked test drawer goes. Prefer the window's right edge, then its left edge (never over the
 * scene controls: everything left of `safeLeft` is off limits), then a narrower panel on the roomier side; when no
 * side has room for even the narrow panel, the drawer overlays the window's own right edge (inside the window).
 * @param {{left:number,right:number,width:number}} win window rectangle (viewport px)
 * @returns {{left:number,width:number,panelW:number,flip:boolean,overlay:boolean}}
 */
export function dockDrawer({ win, viewportW, open, safeLeft = 0, tab = 32, panel = 430, minPanel = 280, overlap = 40 }) {
  const roomR = viewportW - win.right;
  const roomL = win.left - safeLeft;
  let flip = false, overlay = false, panelW = open ? panel : 0;
  if (open) {
    if (roomR >= tab + panel) flip = false;
    else if (roomL >= tab + panel) flip = true;
    else if (Math.max(roomL, roomR) - tab + overlap >= minPanel) {
      // a narrower panel on the roomier side; it may cover up to `overlap` px of the window's own edge
      flip = roomL > roomR;
      panelW = Math.max(minPanel, Math.min(panel, Math.max(roomL, roomR) - tab));
    } else {
      overlay = true;
      panelW = Math.max(0, Math.min(panel, (win.right - Math.max(win.left, safeLeft)) - tab));
    }
  } else if (roomR < tab) {
    if (roomL >= tab) flip = true;
    else overlay = true;
  }
  const width = tab + panelW;
  let left = overlay ? win.right - width : flip ? win.left - width : win.right;
  left = Math.max(safeLeft, Math.min(left, viewportW - width));
  return { left, width, panelW, flip, overlay };
}

// ---- UX phase 2 (F26): "Kopiuj z typu…", "Zastosuj do grupy…" and starter templates --------------------------------

/** What can be copied between types, by part (field names of config-store's saved shape). Order = display order. */
export const CONFIG_PARTS = Object.freeze({
  model: Object.freeze(["provider", "model", "quality", "imageSize", "thinkingLevel", "transparent"]),
  size: Object.freeze(["width", "height"]),
  prompt: Object.freeze(["promptTemplate"]),
  refs: Object.freeze(["refs", "refPurpose", "refMaxEdge", "refPurposes"]),
  mode: Object.freeze(["defaultMode", "defaultCount"]),
  output: Object.freeze(["outMaxEdge", "outFormat", "outQuality", "outQualityAuto"]),
  depth: Object.freeze(["depth"])
});
export const PART_IDS = Object.freeze(Object.keys(CONFIG_PARTS));
/** Parts ticked by default: a shared house style is the model, the prompt template and the references. */
export const DEFAULT_PARTS = Object.freeze(["model", "prompt", "refs"]);

const cleanParts = (parts) => PART_IDS.filter((p) => (parts ?? []).includes(p));
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));

/** `target` with the fields of the chosen parts taken from `source` (new object; nothing else changes). */
export function applyParts(target = {}, source = {}, parts = DEFAULT_PARTS) {
  const out = { ...target };
  for (const p of cleanParts(parts)) for (const f of CONFIG_PARTS[p]) if (source[f] !== undefined) out[f] = clone(source[f]);
  // a copied size is a chosen size, not a preset the editor should re-derive
  if (cleanParts(parts).includes("size")) out.custom = false;
  return out;
}

/** What would change: [{part, field, before, after}] for the chosen parts, only fields whose value differs. */
export function diffParts(before = {}, after = {}, parts = DEFAULT_PARTS) {
  const out = [];
  for (const p of cleanParts(parts)) {
    for (const f of CONFIG_PARTS[p]) {
      if (after[f] === undefined) continue;
      if (stableStringify(before[f]) !== stableStringify(after[f])) out.push({ part: p, field: f, before: before[f], after: after[f] });
    }
  }
  return out;
}

/**
 * Sibling types for "Zastosuj do grupy": same group, same kind (a portrait goes to portraits, an actor token to actor
 * tokens), the type itself left out. `types` = detectImageTypes() entries ({key, group, token?}).
 */
export function siblingTypes(types = [], key) {
  const self = types.find((t) => t.key === key);
  if (!self) return [];
  return types.filter((t) => t.key !== key && t.group === self.group && !!t.token === !!self.token);
}

/**
 * Starter templates for a fresh type (F26). Prompts are in English (image models follow English best); labels are
 * localized by id (AIIMG.Starter.<id>). `fields` are config-store fields; transparency is dropped by fitConfig on
 * models without it.
 */
export const STARTERS = Object.freeze([
  Object.freeze({ id: "portrait", kinds: ["portrait"], fields: Object.freeze({
    promptTemplate: "Character portrait of {name}, {description}. Head and upper body, face clearly visible, expressive, consistent soft lighting, painted illustration, plain muted background, no text.",
    width: 1024, height: 1536, outMaxEdge: 1024, transparent: false }) }),
  Object.freeze({ id: "token", kinds: ["token", "portrait"], fields: Object.freeze({
    promptTemplate: "Top-down map token of {name}, {description}. Head and shoulders centred in a square frame, strong silhouette, readable at small size, plain simple background, no text.",
    width: 1024, height: 1024, outMaxEdge: 512, transparent: false }) }),
  Object.freeze({ id: "item", kinds: ["item"], fields: Object.freeze({
    promptTemplate: "Game inventory icon of {name}: {description}. A single object, centred, clean readable silhouette, soft rim light, no background, no text.",
    width: 1024, height: 1024, outMaxEdge: 256, outFormat: "webp", transparent: true }) }),
  Object.freeze({ id: "macro", kinds: ["macro"], fields: Object.freeze({
    promptTemplate: "Flat symbolic icon for \"{name}\": {description}. One bold symbol, high contrast, simple shapes, centred, no text.",
    width: 1024, height: 1024, outMaxEdge: 128, outFormat: "webp", transparent: true }) })
]);

/** Starters, the ones made for this kind first (kind from tiers.mjs kindOfTypeKey). */
export function startersFor(kind) {
  const mine = STARTERS.filter((s) => s.kinds.includes(kind));
  return [...mine, ...STARTERS.filter((s) => !mine.includes(s))].map((s) => ({ ...s, recommended: mine.includes(s) }));
}

/** A draft with a starter applied (prompt, size, output, transparency); provider, model, refs and depth stay. */
export function applyStarter(draft = {}, id) {
  const s = STARTERS.find((x) => x.id === id);
  if (!s) return { ...draft };
  return { ...draft, ...clone(s.fields), custom: false };
}

/**
 * Two short excerpts of a changed text that show WHERE it differs: when the start is the same, both excerpts begin
 * a little before the first different character ("…ckground, no text." → "…ckground, no text. Edited."). `max` = length.
 */
export function diffSnippets(before, after, max = 48) {
  const a = String(before ?? "").replace(/\s+/g, " ").trim();
  const b = String(after ?? "").replace(/\s+/g, " ").trim();
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  const from = p > max - 12 ? p - 12 : 0;
  const cut = (s) => {
    const part = s.slice(from, from + max);
    return `${from > 0 ? "…" : ""}${part}${from + max < s.length ? "…" : ""}`;
  };
  return [cut(a), cut(b)];
}
