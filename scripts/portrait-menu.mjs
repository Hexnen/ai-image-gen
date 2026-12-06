// 2026-11-29 portrait menu: ONE AI entry point on document sheets. The icon on the portrait (shown on hover / keyboard focus,
// always on touch screens) opens a small menu: Generate image, Cut out background, [Upscale when its entry registers], Generate depth, Show
// parallax, History. It replaces the separate wand / depth / history / parallax buttons, the visible title-bar picture and
// the "Generate image" / "Generate depth (portrait)" entries of the header's three-dot menu. A sheet whose portrait is not
// found gets the same icon in its title bar instead (the only way to reach the actions there).
// Other parts of the module (or other modules) add entries with registerPortraitAction / api.portraitMenu.register.
import { MODULE_ID } from "./constants.mjs";
import { resolveTypeKey } from "./image-types.mjs";
import { getConfig } from "./config-store.mjs";
import { depthOnFor } from "./depth-settings.mjs";
import { hasHistory } from "./history.mjs";
import { depthIndex } from "./depth/depth-index.mjs";
import { upscaleEnabled } from "./upscale/upscale-entry.mjs";
import { isVideoPath } from "./upscale/upscale-core.mjs";
import { menuEntries, menuPosition, stepIndex } from "./portrait-menu-core.mjs";
import { loc as L } from "./ui-kit/util.mjs";

const realImage = (img) => !!img && !/^icons\/svg\//.test(img) && !/\.svg$/i.test(img);
const isVideo = (img) => isVideoPath(img);

/** Registered entries: id -> {id, order, icon, label, visible(doc), disabled?(doc), run(doc)}. */
const extras = new Map();

/**
 * Add an entry to the portrait menu (`{ id, order, icon, label, visible: (doc) => …, run: (doc) => … }`). Optional
 * `disabled: (doc) => i18nKey|""` greys the entry out with that reason as its tooltip (cheap, synchronous).
 * order: generate 10, upscale 20, depth 30, parallax 40, history 50. `visible` must be cheap and synchronous; GM rules are the entry's own.
 * @returns {() => void} unregister
 */
export function registerPortraitAction(entry) {
  if (!entry?.id || typeof entry.run !== "function") throw new Error(`${MODULE_ID} | portrait menu entry needs id and run()`);
  extras.set(String(entry.id), entry);
  return () => { if (extras.get(String(entry.id)) === entry) extras.delete(String(entry.id)); };
}

function depthTypeKey(doc) {
  return resolveTypeKey(doc) ?? `${game.system.id}.${doc.documentName}.${doc.type ?? "base"}`;
}

const safe = (fn) => { try { return !!fn(); } catch { return false; } };

/** Synchronous facts about a document (the parallax lookup is the only async one; `peek` = cached answer). */
function facts(doc, canGenerate) {
  const isGM = !!game.user?.isGM;
  const img = doc?.img;
  let depthOn = false;
  if (isGM) { const key = resolveTypeKey(doc); try { depthOn = !!key && depthOnFor(getConfig(key), { actor: doc?.documentName === "Actor" }); } catch { depthOn = false; } }
  const peek = isGM && realImage(img) ? depthIndex.peek(img) : null;
  return {
    isGM, canGenerate: canGenerate(doc), upscale: isGM && realImage(img) && !isVideo(img) && safe(() => upscaleEnabled(doc, "img")), realImage: realImage(img), isActor: doc?.documentName === "Actor", depthOn,
    hasDepthMap: peek === undefined ? undefined : !!peek, hasHistory: isGM && hasHistory(doc),
    charRef: isGM && doc?.documentName === "Actor" && !!doc?.uuid && !!resolveTypeKey(doc),
    cutout: isGM && realImage(img) && !isVideo(img) && safe(() => { const k = resolveTypeKey(doc); return !!k && getConfig(k).cutout?.enabled !== false; }),
    extra: [...extras.values()].filter((x) => { try { return !!x.visible?.(doc) || (x.visible === undefined && isGM); } catch { return false; } })
      .map((x) => { let d = ""; try { d = typeof x.disabled === "function" ? String(x.disabled(doc) ?? "") : ""; } catch { d = ""; } return { ...x, disabled: d }; })
  };
}

/** Entries the document gets now (the depth map awaited when `wait`). */
export async function entriesFor(doc, canGenerate, { wait = true } = {}) {
  const f = facts(doc, canGenerate);
  if (f.hasDepthMap === undefined && f.isGM && f.realImage) {
    if (wait) { try { f.hasDepthMap = !!(await depthIndex.lookup(doc.img)); } catch { f.hasDepthMap = false; } }
  }
  return menuEntries(f);
}

/** Cheap check: would the icon have anything to offer? (parallax-only documents resolve through `lookup` afterwards) */
export function anyEntrySync(doc, canGenerate) {
  return menuEntries(facts(doc, canGenerate)).length > 0;
}

async function run(id, doc) {
  switch (id) {
    case "generate": { const { GenerateDialog } = await import("./generate-dialog.mjs"); return GenerateDialog.open(doc); }
    case "upscale": { const m = await import("./upscale/upscale-app.mjs"); return m.UpscaleApp.open({ doc, field: "img" }); }
    case "depth": { const m = await import("./depth/depth-app.mjs"); return m.DepthApp.open({ path: doc.img, typeKey: depthTypeKey(doc) }); }
    case "parallax": {
      const info = await depthIndex.lookup(doc.img);
      if (!info) return null;
      const { openParallax, typeParallax } = await import("./parallax/entry.mjs");
      return openParallax({ image: doc.img, depths: [{ name: info.depth.split("/").pop(), path: info.depth, format: info.format }], parallax: typeParallax(resolveTypeKey(doc)) });
    }
    case "history": { const { HistoryApp } = await import("./history-app.mjs"); return HistoryApp.open(doc); }
    case "cutout": { const { CutoutApp } = await import("./cutout/cutout-app.mjs"); return CutoutApp.open(doc); }
    case "charref": { const { CharRefApp } = await import("./charref/charref-app.mjs"); return CharRefApp.open(doc); }
    default: return extras.get(id)?.run(doc);
  }
}

// ------------------------------------------------------------------ the icon

/**
 * The AI icon button (portrait corner or title bar). Click / Enter / Space opens the menu.
 * @param {"portrait"|"header"} where
 */
export function createMenuButton(doc, canGenerate, where = "portrait") {
  const b = document.createElement("button");
  b.type = "button";
  b.className = where === "header" ? "header-control icon fa-solid fa-wand-magic-sparkles aiimg-header-menu" : "aiimg-btn aiimg-portrait-btn";
  const label = L("AIIMG.PortraitMenu.Button");
  b.dataset.tooltip = label;
  b.setAttribute("aria-label", label);
  b.setAttribute("aria-haspopup", "menu");
  b.setAttribute("aria-expanded", "false");
  if (where !== "header") b.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles" inert></i>';
  // the title bar is the window's drag handle; the portrait's parent may be an [data-action] (image editor)
  b.addEventListener("pointerdown", (ev) => ev.stopPropagation());
  b.addEventListener("click", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (current?.trigger === b) { closeMenu(); return; }
    openMenu(doc, b, canGenerate, { focus: ev.detail === 0 ? "first" : "menu" }).catch((e) => console.error(`${MODULE_ID} | portrait menu`, e));
  });
  return b;
}

// ------------------------------------------------------------------ the menu

let current = null;   // { menu, trigger, ac }

export function closeMenu({ restoreFocus = false } = {}) {
  const c = current;
  if (!c) return;
  current = null;
  c.ac.abort();
  try { c.menu.hidePopover?.(); } catch { /* not shown */ }
  c.menu.remove();
  c.trigger.setAttribute("aria-expanded", "false");
  c.trigger.classList.remove("is-open");
  if (restoreFocus && c.trigger.isConnected) c.trigger.focus({ preventScroll: true });
}

/** Open the menu for `doc` under `trigger`. focus: "first" (keyboard) or "menu" (pointer: the menu itself, no ring). */
export async function openMenu(doc, trigger, canGenerate, { focus = "first" } = {}) {
  closeMenu();
  const entries = await entriesFor(doc, canGenerate);
  if (!trigger.isConnected || !entries.length) return null;
  const d = trigger.ownerDocument;
  const win = d.defaultView ?? globalThis;
  const menu = d.createElement("div");
  menu.className = "aiimg-pmenu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", L("AIIMG.PortraitMenu.Button"));
  menu.tabIndex = -1;
  const themed = trigger.closest(".themed") ?? d.body;
  const theme = themed?.className?.match?.(/(?:^|\s)theme-(light|dark)\b/)?.[1];
  if (theme) menu.classList.add(`aiimg-pmenu--${theme}`);
  for (const e of entries) {
    const it = d.createElement("button");
    it.type = "button";
    it.className = "aiimg-pmenu-item";
    it.setAttribute("role", "menuitem");
    it.tabIndex = -1;
    it.dataset.id = e.id;
    if (e.disabled) {
      // greyed out but still focusable (keyboard users hear why); the reason is its tooltip
      it.setAttribute("aria-disabled", "true");
      it.classList.add("is-disabled");
      it.dataset.tooltip = L(e.disabled);
      it.setAttribute("aria-description", L(e.disabled));
    }
    const i = d.createElement("i");
    i.className = `${e.icon} fa-fw`;
    i.setAttribute("aria-hidden", "true");
    const s = d.createElement("span");
    s.textContent = L(e.label);
    it.append(i, s);
    menu.append(it);
  }
  const ac = new AbortController();
  const sig = { signal: ac.signal };
  current = { menu, trigger, ac };
  trigger.setAttribute("aria-expanded", "true");
  trigger.classList.add("is-open");
  try { game.tooltip?.deactivate?.(); } catch { /* no tooltip manager */ } // the icon's tooltip would cover the first entry

  // top layer (escapes the sheet's overflow and z-index), fixed at the icon
  if (typeof menu.showPopover === "function") menu.setAttribute("popover", "manual");
  d.body.append(menu);
  menu.showPopover?.();
  const t = trigger.getBoundingClientRect();
  const m = menu.getBoundingClientRect();
  const p = menuPosition(t, { width: m.width, height: m.height }, { width: d.documentElement.clientWidth, height: d.documentElement.clientHeight });
  menu.style.left = `${p.left}px`;
  menu.style.top = `${p.top}px`;
  menu.classList.toggle("is-up", p.up);

  const items = () => [...menu.querySelectorAll(".aiimg-pmenu-item")];
  menu.addEventListener("click", (ev) => {
    const it = ev.target.closest?.(".aiimg-pmenu-item");
    if (!it) return;
    ev.preventDefault();
    ev.stopPropagation();
    if (it.getAttribute("aria-disabled") === "true") return;
    closeMenu();
    Promise.resolve(run(it.dataset.id, doc)).catch((e) => { console.error(`${MODULE_ID} | portrait menu ${it.dataset.id}`, e); ui.notifications?.error?.(String(e?.message ?? e)); });
  }, sig);
  menu.addEventListener("keydown", (ev) => {
    const list = items();
    const i = list.indexOf(d.activeElement);
    const n = stepIndex(ev.key, i < 0 ? (ev.key === "ArrowUp" ? 0 : -1) : i, list.length);
    if (n >= 0) { ev.preventDefault(); list[n].focus(); return; }
    if (ev.key === "Escape") { ev.preventDefault(); ev.stopPropagation(); closeMenu({ restoreFocus: true }); return; }
    if (ev.key === "Tab") closeMenu({ restoreFocus: true });
  }, sig);
  // pointer hover moves the focus with it, so keyboard and mouse share one highlighted entry
  menu.addEventListener("pointermove", (ev) => { const it = ev.target.closest?.(".aiimg-pmenu-item"); if (it && d.activeElement !== it) it.focus({ preventScroll: true }); }, sig);
  // outside press, window blur / resize, the sheet scrolling or closing: close
  d.addEventListener("pointerdown", (ev) => { if (!menu.contains(ev.target) && ev.target !== trigger && !trigger.contains(ev.target)) closeMenu(); }, { ...sig, capture: true });
  win.addEventListener("resize", () => closeMenu(), sig);
  win.addEventListener("blur", () => closeMenu(), sig);
  d.addEventListener("scroll", (ev) => { if (!menu.contains(ev.target)) closeMenu(); }, { ...sig, capture: true });
  // the sheet re-rendered / closed under an open menu
  const watch = () => { if (current?.menu !== menu) return; if (!trigger.isConnected) { closeMenu(); return; } win.setTimeout(watch, 250); };
  win.setTimeout(watch, 250);

  if (focus === "first") items()[0]?.focus({ preventScroll: true });
  else menu.focus({ preventScroll: true });
  return menu;
}

/** api.portraitMenu (set on aiImageGen.ready). */
export const portraitMenuApi = {
  register: registerPortraitAction,
  close: () => closeMenu(),
  /** the open menu's entry ids (checks) */
  get open() { return current ? [...current.menu.querySelectorAll(".aiimg-pmenu-item")].map((x) => x.dataset.id) : null; }
};
