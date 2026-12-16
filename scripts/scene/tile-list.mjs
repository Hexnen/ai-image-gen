// 2026-12-15 (owner: "Tak, przebuduj"): the inside of the lists a Scenes tile opens (scene-tile.mjs: Warianty, Teatr, Splash),
// one drawing for all three: a grid of thumbnails, three in a row, the name under each, that scrolls by itself; a picture's
// variants open below its row from the count on its thumbnail; a picture's own small buttons sit on the thumbnail; the ways to
// add one stay under the grid. The large preview of a thumbnail is scene-tile.mjs's (readiness/hover-preview.mjs).
// Keyboard: Tab walks everything, the arrows move between the thumbnails (and the add buttons), Enter / Space act, Escape closes
// an open variant group before the list.
import { esc } from "../ui-kit/util.mjs";

const icon = (cls) => `<i class="${cls}" inert></i>`;
const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** Where the arrows can go: every thumbnail and add button that is shown. */
const STOPS = ".aiimg-tile-thumb, .aiimg-tile-new";

/**
 * The index of the stop an arrow goes to from `rects[from]`, or `from` at an edge. Left / right walk the reading order; up /
 * down take the nearest row that way and there the nearest column.
 */
export function arrowTarget(rects, from, [dx, dy]) {
  const points = rects.map((r, i) => ({ i, x: (r.left + r.right) / 2, y: (r.top + r.bottom) / 2, half: (r.bottom - r.top) / 2 }));
  const here = points[from];
  const sameRow = (a, b) => Math.abs(a.y - b.y) <= Math.min(a.half, b.half);
  if (dx) {
    const order = [...points].sort((a, b) => (sameRow(a, b) ? a.x - b.x : a.y - b.y));
    return order[order.findIndex((p) => p.i === from) + dx]?.i ?? from;
  }
  const beyond = points.filter((p) => !sameRow(p, here) && (p.y - here.y) * dy > 0);
  if (!beyond.length) return from;
  const nearest = beyond.reduce((a, b) => ((b.y - here.y) * dy < (a.y - here.y) * dy ? b : a));
  return beyond.filter((p) => sameRow(p, nearest)).sort((a, b) => Math.abs(a.x - here.x) - Math.abs(b.x - here.x))[0].i;
}

/**
 * Draw a list into `box`. `list` = {none (text when the source has nothing of its own, else ""), items, adds: [{id, label, run}]}.
 * An item: {id, path (the file, for the large preview), thumb, name, note, on, onText, current (the level's picture, not on
 * show), again (a click on the one that is on acts too), blocked (text), tip, onTip (of the one that is on), pick,
 * tools: [{id, icon, label, run}], variants: {label, count, items} (the group opened by the count)}.
 * `menu` (optional): the right click on an item, [{label, icon, visible(id), run(id)}].
 * `ctx` = {prefix (the controls' roles), control (scene-tile's button maker), expanded (Set of open groups, kept by the
 * caller), groupKey(id), scroll: {get(), set(top)}}.
 */
export function drawList(box, { none, items, adds, menu }, ctx) {
  const { prefix, control, scroll } = ctx;
  const el = (cls, parent) => {
    const d = document.createElement("div");
    d.className = cls;
    parent.append(d);
    return d;
  };
  const small = (id, cls, html, label, run) => {
    const b = control(`${prefix}-${id}`, cls, html, label, run);
    b.dataset.tooltipDirection = "UP";
    return b;
  };

  const cell = (grid, item) => {
    const wrap = el(`aiimg-tile-cell${item.on ? " on" : ""}${item.current ? " current" : ""}`, grid);
    // the one that is on says so under its name, behind the eye (without its own words for that: its note)
    const state = item.on ? `<small class="aiimg-tile-state">${icon("fa-solid fa-eye")} ${esc(item.onText || item.note || "")}</small>` : "";
    const note = item.note && !(item.on && !item.onText) ? `<small>${esc(item.note)}</small>` : "";
    const thumb = control(`${prefix}-${item.id}`, "aiimg-tile-thumb",
      `<span class="aiimg-tile-pic"><img src="${esc(item.thumb)}" alt="" loading="lazy" decoding="async" draggable="false">${item.blocked ? icon("fa-solid fa-lock") : ""}</span>` +
      `<span class="aiimg-tile-name">${esc(item.name)}</span>${note}${state}`, "",
      () => ((item.on && !item.again) || item.blocked ? null : item.pick()));
    // the preview's caption says what a click does: a tooltip here would lie over the other thumbnails
    const hint = item.blocked || (item.on ? item.onTip : item.tip) || "";
    Object.assign(thumb.dataset, { src: item.path, title: item.note ? `${item.name}: ${item.note}` : item.name, hint });
    if (hint) thumb.setAttribute("aria-description", hint);
    if (item.on) thumb.setAttribute("aria-current", "true");
    if (item.blocked) thumb.setAttribute("aria-disabled", "true");
    wrap.append(thumb);
    wrap.dataset.item = item.id;
    if (!item.tools?.length && !item.variants?.items.length) return;
    // over the picture: the frame takes no pointer, only the buttons on it
    const over = el("aiimg-tile-over", wrap);
    if (item.tools?.length) el("aiimg-tile-tools", over).append(...item.tools.map((t) => small(`${item.id}-${t.id}`, "aiimg-tile-tool", icon(t.icon), t.label, t.run)));
    if (item.variants?.items.length) group(grid, over, item);
  };

  const group = (grid, over, item) => {
    const key = ctx.groupKey(item.id);
    const { label, count, items: variants } = item.variants;
    const sub = el("aiimg-tile-sub", grid);
    sub.setAttribute("role", "group");
    sub.setAttribute("aria-label", label);
    for (const v of variants) cell(sub, v);
    const set = (open) => {
      if (open) ctx.expanded.add(key); else ctx.expanded.delete(key);
      sub.hidden = !open;
      more.setAttribute("aria-expanded", String(open));
      more.querySelector("i").className = `fa-solid fa-chevron-${open ? "up" : "down"}`;
    };
    const more = small(`${item.id}-variants`, "aiimg-tile-more", `<b>${count}</b>${icon("fa-solid fa-chevron-down")}`, label, () => set(sub.hidden));
    over.append(more);
    set(ctx.expanded.has(key));
    for (const from of [more, sub]) {
      from.addEventListener("keydown", (ev) => {
        // like the list's own Escape (scene-tile.mjs): only for a control focused by the keyboard
        if (ev.key !== "Escape" || sub.hidden || ev.target.dataset.keyboardFocus !== "true") return;
        ev.preventDefault();
        ev.stopPropagation();
        more.focus();
        set(false);
      });
    }
  };

  if (none) {
    const p = document.createElement("p");
    p.className = "aiimg-tile-none";
    p.textContent = none;
    box.append(p);
  }
  let grid = null;
  if (items.length) {
    grid = el("aiimg-tile-grid", box);
    for (const item of items) cell(grid, item);
    grid.addEventListener("scroll", () => scroll.set(grid.scrollTop), { passive: true });
  }
  el("aiimg-tile-adds", box).append(...(adds ?? []).map((a) =>
    control(`${prefix}-${a.id}`, "aiimg-tile-new", `${icon("fa-solid fa-plus")}<span>${esc(a.label)}</span>`, "", a.run)));
  box.addEventListener("keydown", (ev) => {
    const way = ARROWS[ev.key];
    if (!way || ev.altKey || ev.ctrlKey || ev.metaKey || ev.target.dataset.keyboardFocus !== "true") return;
    ev.preventDefault();
    ev.stopPropagation();   // the canvas keeps still
    const stops = [...box.querySelectorAll(STOPS)].filter((n) => n.offsetParent);
    // from a small button on a thumbnail the arrows start at that thumbnail
    const from = stops.indexOf(ev.target.closest(".aiimg-tile-cell")?.querySelector(":scope > .aiimg-tile-thumb") ?? ev.target);
    if (from < 0) return;
    const to = stops[arrowTarget(stops.map((n) => n.getBoundingClientRect()), from, way)];
    if (to !== ev.target) to.focus();
  });
  if (grid) grid.scrollTop = scroll.get();
  // a menu of the pictures' own (deeper than the sidebar's, so core's menu of the entry stays away)
  if (menu?.length) new foundry.applications.ux.ContextMenu.implementation(box, ".aiimg-tile-cell", menu.map((e) => ({
    label: e.label, icon: `<i class="${e.icon}"></i>`,
    ...(e.visible ? { visible: (cell) => e.visible(cell.dataset.item) } : {}),
    onClick: (ev, cell) => e.run(cell.dataset.item)
  })), { jQuery: false, fixed: true });
}
