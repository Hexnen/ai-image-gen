// 2026-11-29 portrait menu: the pure parts (no Foundry globals, node-testable). One AI icon on the sheet portrait opens a
// small menu with every image action of the document: generate image, (upscale, when its entry registers), generate depth,
// show parallax, history. The DOM side lives in portrait-menu.mjs.

/** Built-in entries, in menu order. `order` leaves gaps so registered entries slot in between. */
export const BUILTIN = Object.freeze([
  { id: "generate", order: 10, icon: "fa-solid fa-wand-magic-sparkles", label: "AIIMG.PortraitMenu.Generate" },
  { id: "charref", order: 15, icon: "fa-solid fa-id-card", label: "AIIMG.PortraitMenu.CharRef" },
  { id: "cutout", order: 18, icon: "fa-solid fa-scissors", label: "AIIMG.PortraitMenu.Cutout" },
  { id: "upscale", order: 20, icon: "fa-solid fa-up-right-and-down-left-from-center", label: "AIIMG.PortraitMenu.Upscale" },
  { id: "depth", order: 30, icon: "fa-solid fa-layer-group", label: "AIIMG.PortraitMenu.Depth" },
  { id: "parallax", order: 40, icon: "fa-solid fa-cube", label: "AIIMG.Parallax.Button" },
  { id: "history", order: 50, icon: "fa-solid fa-clock-rotate-left", label: "AIIMG.History.Button" }
]);

/**
 * Which built-in entries a document gets (same rules as the separate buttons and header entries had before):
 *   generate  canGenerate (GM, a configured type, saved, editable)
 *   upscale   upscale/upscale-entry.mjs upscaleEnabled (GM, the type's Upscale button on) + a real image (not svg / video)
 *   depth     GM + a real image file + (an Actor, as the old header entry, or depth switched on for the type, as the old button)
 *   parallax  GM + a depth map exists for the image (async lookup; `hasDepthMap` undefined = not known yet = hidden)
 *   history   GM + the document has image history
 *   charref   GM + `charRef` (an actor with an image type: its character reference sheet, dev/charref-notes.md)
 *   cutout    GM + `cutout` (a real picture, not a video, and the type's tab Wycinanie switch on: cutout/cutout-flow.mjs)
 * `extra` = registered entries already filtered by their own visible(doc): [{id, order, icon, label, disabled?}];
 * `disabled` = an i18n key of why the entry cannot run now (shown greyed out with that tooltip), "" / absent = it can.
 * @returns {{id, order, icon, label}[]} sorted by order (stable)
 */
export function menuEntries({ isGM = false, canGenerate = false, upscale = false, realImage = false, isActor = false, depthOn = false, hasDepthMap, hasHistory = false, charRef = false, cutout = false, extra = [] } = {}) {
  const on = {
    generate: !!canGenerate,
    upscale: !!isGM && !!upscale,
    depth: !!isGM && !!realImage && (!!isActor || !!depthOn),
    parallax: !!isGM && hasDepthMap === true,
    history: !!isGM && !!hasHistory,
    charref: !!isGM && !!charRef,
    cutout: !!isGM && !!cutout
  };
  const list = BUILTIN.filter((e) => on[e.id]).map((e) => ({ ...e }));
  for (const x of extra ?? []) {
    if (!x?.id || list.some((e) => e.id === x.id)) continue;
    list.push({ id: String(x.id), order: Number.isFinite(x.order) ? x.order : 100, icon: x.icon ?? "fa-solid fa-image", label: x.label ?? x.id, ...(typeof x.disabled === "string" && x.disabled ? { disabled: x.disabled } : {}) });
  }
  return list.map((e, i) => ({ e, i })).sort((a, b) => (a.e.order - b.e.order) || (a.i - b.i)).map((x) => x.e);
}

/**
 * Layout position of `el` inside `op` (its positioned ancestor), from offsetLeft/offsetTop: layout pixels, NOT transformed.
 * getBoundingClientRect is transformed: while a sheet opens (Foundry scales the window in) or sits in a scaled UI, the
 * measured corner moves frame by frame, and core's `button { transition: .5s }` then animated each new left/top: the icon
 * flew in from far away. Layout offsets give the final place at once.
 * @returns {{x, y}|null} null when op is not on el's offsetParent chain (caller falls back)
 */
export function layoutOffset(el, op) {
  let x = 0, y = 0, n = el;
  for (let guard = 0; n && n !== op && guard < 64; guard++) {
    x += n.offsetLeft || 0;
    y += n.offsetTop || 0;
    const p = n.offsetParent;
    if (!p) return null;
    if (p !== op) { x += (p.clientLeft || 0) - (p.scrollLeft || 0); y += (p.clientTop || 0) - (p.scrollTop || 0); }
    n = p;
  }
  return n === op ? { x, y } : null;
}

/**
 * Fixed position of the menu under (or, without room, over) the trigger, kept inside the viewport.
 * @param {{left, top, right, bottom}} t trigger rect   @param {{width, height}} m menu size   @param {{width, height}} vp viewport
 * @returns {{left, top, up}}
 */
export function menuPosition(t, m, vp, gap = 4, margin = 6) {
  const left = Math.max(margin, Math.min(t.right - m.width, vp.width - m.width - margin));
  const below = t.bottom + gap;
  const up = below + m.height > vp.height - margin && t.top - gap - m.height >= margin;
  const top = up ? t.top - gap - m.height : Math.max(margin, Math.min(below, vp.height - m.height - margin));
  return { left: Math.round(left), top: Math.round(top), up };
}

/** Keyboard step inside the menu: ArrowDown/Up wrap, Home/End jump. @returns next index or -1 (not a move key) */
export function stepIndex(key, i, n) {
  if (!n) return -1;
  if (key === "ArrowDown") return (i + 1 + n) % n;
  if (key === "ArrowUp") return (i - 1 + n) % n;
  if (key === "Home") return 0;
  if (key === "End") return n - 1;
  return -1;
}
