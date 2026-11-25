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
