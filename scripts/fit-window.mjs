// Layout pass (2026-11-26): size a fixed-height window to its content when it opens.
// The fixed heights (640-760 px) left a large empty band under short content (an empty Pracownia, the Budżet tab) and
// still scrolled when the content was long and the screen had room. fitHeight() measures the natural height of the
// window's scrolling region(s) and resizes the window once: as tall as the content needs, never taller than the screen,
// never shorter than `min`. After that the GM's own resizing wins (it is only called on the first render, or when the
// caller asks again, e.g. a hub tab switch that would otherwise leave an empty band).
//
// Pure DOM; no Foundry import, so node tests can import the module. `app` is any ApplicationV2.

/**
 * Natural height of a scrolling element: what it would take to show all of its content without a scrollbar.
 * Measured synchronously by letting the element size itself for a moment (no paint happens in between).
 * @param {HTMLElement} el
 */
export function naturalHeight(el) {
  if (!el) return 0;
  const s = el.style;
  const keep = { flex: s.flex, height: s.height, maxHeight: s.maxHeight, minHeight: s.minHeight, overflow: s.overflow, alignSelf: s.alignSelf, width: s.width, boxSizing: s.boxSizing };
  const width = el.getBoundingClientRect().width;   // kept: the text must wrap as it does now
  // align-self: a region in a row (side nav + main) is stretched to the row's height; let it take its own height
  s.flex = "0 0 auto"; s.height = "auto"; s.maxHeight = "none"; s.minHeight = "0"; s.overflow = "visible"; s.alignSelf = "flex-start";
  if (width) { s.boxSizing = "border-box"; s.width = `${width}px`; }
  const h = el.getBoundingClientRect().height;
  Object.assign(s, keep);
  return Math.ceil(h);
}

/**
 * Resize the window so its scrolling region fits the content.
 * @param {object} app                         an ApplicationV2 (rendered)
 * @param {object} o
 * @param {string[]} o.scrollers                selectors of the regions that scroll (the tallest need wins)
 * @param {string} [o.panels]                   selector of switchable panels ([hidden] when not shown): the window
 *                                              is sized for the tallest one, so switching never leaves an empty band
 * @param {number} [o.min=260]                  smallest window height
 * @param {number} [o.max]                      largest window height (default: the screen minus a margin)
 * @param {number} [o.margin=16]                gap kept to the bottom (and top) of the screen
 * @param {boolean} [o.growOnly=false]          only make the window taller (live re-renders: never pull the bottom
 *                                              edge away from under the mouse)
 * @param {boolean} [o.force=false]             fit even after the GM resized the window by hand (pass it on a
 *                                              first render: the window opens at its default size again)
 */
export function fitHeight(app, opts = {}) {
  // ApplicationV2 applies options.position (on a first render: the default size) AFTER _onRender, so the fit waits
  // for the next frame, which still comes before that frame is painted.
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(() => fitNow(app, opts));
  else fitNow(app, opts);
}

/** fitHeight without the frame wait (tests, callers outside a render). Same options. */
export function fitNow(app, { scrollers = [], panels = null, min = 260, max = Infinity, margin = 16, growOnly = false, force = false } = {}) {
  const root = app?.element;
  if (!root || app.minimized || !root.isConnected) return;
  // the GM resized the window since our last fit: their size wins
  const last = FITTED.get(app);
  if (!force && last != null && Math.abs((Number(app.position?.height) || 0) - last) > 3) return;
  const regions = scrollers.map((sel) => root.querySelector(sel)).filter(Boolean);
  if (!regions.length) return;
  const need = () => Math.max(...regions.map((r) => naturalHeight(r) - r.clientHeight));
  let delta;
  const list = panels ? [...root.querySelectorAll(panels)] : [];
  if (list.length > 1) {
    const hidden = list.map((p) => p.hidden);
    delta = -Infinity;
    for (const p of list) {
      list.forEach((q) => { q.hidden = q !== p; });
      delta = Math.max(delta, need());
    }
    list.forEach((q, i) => { q.hidden = hidden[i]; });
  } else delta = need();
  const pos = app.position ?? {};
  const cur = root.getBoundingClientRect().height;
  if (!Number.isFinite(delta) || Math.abs(delta) < 4 || (growOnly && delta < 0)) { FITTED.set(app, Number(pos.height) || cur); return; }
  const screenMax = Math.max(min, window.innerHeight - 2 * margin);
  const height = Math.round(Math.min(max, screenMax, Math.max(min, cur + delta)));
  if (Math.abs(height - cur) < 4 || (growOnly && height < cur)) { FITTED.set(app, Number(app.position?.height) || cur); return; }
  // keep the window on screen: move it up when the new height would cross the bottom edge
  const top = Math.max(margin, Math.min(Number(pos.top) || 0, window.innerHeight - height - margin));
  app.setPosition({ height, top });
  FITTED.set(app, Number(app.position?.height) || height);
}

/** Height last set by fitHeight per window (to tell our resize from the GM's). */
const FITTED = new WeakMap();
