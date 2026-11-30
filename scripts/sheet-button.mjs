// Ikonka AI na portrecie arkusza Actor/Item i w konfiguracji makra: otwiera menu wszystkich akcji obrazu (portrait-menu.mjs).
import { MODULE_ID } from "./constants.mjs";
import { resolveTypeKey } from "./image-types.mjs";
import { GenerateDialog } from "./generate-dialog.mjs";
import { assertCanApply } from "./generate-flow.mjs";
import { registerDepth } from "./depth/entry.mjs";
import { registerParallax } from "./parallax/entry.mjs";
import { registerPortraitParallax } from "./parallax/portrait.mjs";
import { registerTokenParallax } from "./parallax/token-parallax.mjs";
import { depthIndex } from "./depth/depth-index.mjs";
import { anyEntrySync, entriesFor, createMenuButton, portraitMenuApi } from "./portrait-menu.mjs";
import { layoutOffset } from "./portrait-menu-core.mjs";
import { registerUpscaleHud } from "./upscale/upscale-entry.mjs";

/** Selektory obrazka profilu — od najbardziej do najmniej pewnych. */
const DEFAULT_SELECTORS = [
  'img[data-edit="img"]',
  '[data-action="editImage"]',
  "img.profile-img",
  ".profile-img img",
  "img.document-image"
];

/**
 * Wyjątki per system: selektory próbowane PRZED domyślnymi.
 * Systemy z lokalnymi arkuszami (invincible, mythicbastionland, stonetop) używają
 * `img[data-edit="img"]`, więc działają z listą domyślną; wpisz tu własny selektor, gdy nie.
 */
export const SYSTEM_SELECTORS = {
  invincible: ["img.profile-img[data-edit='img']"]
};

const SUPPORTED = new Set(["Actor", "Item", "Macro"]);

function documentOf(app) {
  const d = app.document ?? app.object ?? app.actor ?? app.item ?? app.macro;
  return d && SUPPORTED.has(d.documentName) ? d : null;
}

function rootOf(html, app) {
  const el = html instanceof HTMLElement ? html : html?.[0] ?? app.element;
  return el instanceof HTMLElement ? el : el?.[0] ?? null;
}

function findAnchor(root) {
  const lists = [...(SYSTEM_SELECTORS[game.system.id] ?? []), ...DEFAULT_SELECTORS];
  for (const sel of lists) {
    const el = root.querySelector(sel);
    if (!el) continue;
    return el.tagName === "IMG" ? el : el.querySelector("img") ?? el;
  }
  return null;
}

export function canGenerate(doc) {
  if (!game.user.isGM || !resolveTypeKey(doc) || !doc.id) return false;
  // Unsaved, not editable or in a locked compendium (embedded included): the image could not be applied after paying.
  try { assertCanApply(doc); } catch { return false; }
  return true;
}

function inject(app, html) {
  const doc = documentOf(app);
  if (!doc || !doc.id) return;
  const root = rootOf(html, app);
  if (!root) return;
  const anchor = findAnchor(root);
  const host = anchor?.parentElement;
  // One button per image holder; other modules may insert siblings next to the image, so look in the parent. (Two render
  // hooks can fire for one render: the button and its watchers of the first stay.)
  if (host?.querySelector(":scope > .aiimg-portrait-btn")) return;
  // The AppV2 root element survives re-renders (only the parts are replaced), so watchers and listeners of the previous
  // render's button are dropped first: otherwise each sheet re-render adds another set on the same root for its life.
  watchers.get(root)?.();
  if (!anchor || !host) { headerFallback(root, doc); return; }
  root.querySelector(".window-header .aiimg-header-menu")?.remove();
  const sync = anyEntrySync(doc, canGenerate);
  // GM only, like every action in the menu; without a sync entry the icon waits for the depth-map lookup (parallax only)
  if (!sync && !(game.user.isGM && doc.img)) return;

  const btn = createMenuButton(doc, canGenerate, "portrait");
  if (!sync) btn.hidden = true;
  anchor.after(btn);
  if (!sync) entriesFor(doc, canGenerate).then((l) => { if (l.length && btn.isConnected) { btn.hidden = false; settle(); } else btn.remove(); }).catch(() => btn.remove());
  else if (game.user.isGM && doc.img) depthIndex.lookup(doc.img).catch(() => {}); // warm the parallax answer for the menu

  // Bottom-right corner of the image, in LAYOUT pixels of the button's offset parent (offsetLeft/Top chain, not
  // getBoundingClientRect: that one is transformed while the window scales in, and core's `button { transition: .5s }`
  // animated every corrected left/top, so the icon flew in from far away). The button stays hidden until placed.
  const place = () => {
    if (!btn.isConnected || btn.hidden) return;
    const op = btn.offsetParent;
    if (!op || !anchor.offsetWidth) return;
    let at = layoutOffset(anchor, op);
    if (!at) { // anchor outside the chain (rare): measured, corrected for the window's scale
      const a = anchor.getBoundingClientRect(), o = op.getBoundingClientRect();
      const k = (op.offsetWidth ? o.width / op.offsetWidth : 1) || 1;
      at = { x: (a.left - o.left) / k + op.scrollLeft - op.clientLeft, y: (a.top - o.top) / k + op.scrollTop - op.clientTop };
    }
    btn.style.left = `${Math.round(at.x + anchor.offsetWidth - btn.offsetWidth - 4)}px`;
    btn.style.top = `${Math.round(at.y + anchor.offsetHeight - btn.offsetHeight - 4)}px`;
    btn.dataset.placed = "";
  };
  // One placement loop at a time: each trigger only extends its end. (A new 700 ms rAF chain per trigger meant a window
  // resize, where the ResizeObserver fires every frame, ran dozens of chains at once, each forcing a layout per frame.)
  const win = root.ownerDocument?.defaultView ?? globalThis;
  let settleUntil = 0, settleRaf = 0;
  const settle = () => {
    settleUntil = performance.now() + 700;
    if (settleRaf) return;
    const tick = () => {
      settleRaf = 0;
      place();
      if (btn.isConnected && performance.now() < settleUntil) settleRaf = win.requestAnimationFrame(tick);
    };
    settleRaf = win.requestAnimationFrame(tick);
  };
  place();
  const ac = new AbortController();
  const obs = [];
  anchor.addEventListener("load", settle, { signal: ac.signal });
  if (typeof ResizeObserver === "function") {
    const ro = new ResizeObserver(settle);
    for (const el of new Set([anchor, host, btn.offsetParent, root].filter(Boolean))) ro.observe(el);
    obs.push(ro);
  }
  if (typeof IntersectionObserver === "function") { const io = new IntersectionObserver(settle); io.observe(anchor); obs.push(io); }
  root.addEventListener("transitionend", settle, { signal: ac.signal });
  root.addEventListener("animationend", settle, { signal: ac.signal });
  // Shown only while the pointer is over the portrait (or the icon), tested by position: overlays drawn over the picture
  // (parallax canvas, restyled frames) must not hide it. Keyboard focus shows it through CSS; touch screens always show it.
  const hover = (on) => btn.classList.toggle("is-hover", on);
  root.addEventListener("pointermove", (ev) => {
    if (ev.pointerType === "touch") return;
    if (ev.target === btn || btn.contains(ev.target)) { hover(true); return; }
    const r = anchor.getBoundingClientRect();
    hover(ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom);
  }, { signal: ac.signal, passive: true });
  root.addEventListener("pointerleave", () => hover(false), { signal: ac.signal, passive: true });
  watchers.set(root, () => { ac.abort(); for (const o of obs) o.disconnect(); if (settleRaf) win.cancelAnimationFrame(settleRaf); settleRaf = 0; watchers.delete(root); });
}

/** No portrait found on this sheet: the same icon in the title bar (the only way to reach the actions there). */
function headerFallback(root, doc) {
  const header = root.querySelector(":scope > .window-header") ?? root.querySelector(".window-header");
  if (!header) return;
  header.querySelector(".aiimg-header-menu")?.remove(); // the frame survives re-renders; one button, current state
  if (!anyEntrySync(doc, canGenerate)) return;
  const b = createMenuButton(doc, canGenerate, "header");
  const anchor = header.querySelector('[data-action="toggleControls"]') ?? header.querySelector('[data-action="close"]') ?? header.querySelector("a.header-button.close, a.close");
  if (anchor) anchor.before(b); else header.append(b);
}

/**
 * UX F3: "Generuj obraz AI" in the token HUD (GM): the generate dialog for the token's actor with the target "Token"
 * (prototype token + this placed token). An unlinked token generates for its base actor (the prototype lives there).
 */
function tokenHudButton(hud, html) {
  if (!game.user.isGM) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  const tok = hud?.document ?? hud?.object?.document;
  const actor = tok?.baseActor ?? (tok?.actorId ? game.actors?.get(tok.actorId) : null) ?? tok?.actor;
  if (!root || !tok || !actor || !canGenerate(actor)) return;
  try { if (tok.canUserModify && !tok.canUserModify(game.user, "update")) return; } catch { return; }
  const col = root.querySelector(".col.right") ?? root.querySelector(".col.left");
  if (!col || col.querySelector(".aiimg-token-gen")) return;
  const b = document.createElement("button");
  b.type = "button";
  b.className = "control-icon aiimg-token-gen";
  const label = game.i18n.localize("AIIMG.Target.HudButton");
  b.dataset.tooltip = label;
  b.setAttribute("aria-label", label);
  b.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles" inert></i>';
  b.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); GenerateDialog.open(actor, { token: tok }); });
  const depth = col.querySelector(".aiimg-token-depth");
  if (depth) depth.before(b); else col.append(b);
}

/** root element -> cleanup of the watchers of the button placed in it by the last inject. */
const watchers = new WeakMap();

export function registerSheetButtons() {
  // ApplicationV2 (arkusze v13/v14, MacroConfig) oraz stare arkusze v1 (np. stonetop).
  Hooks.on("renderApplicationV2", (app, element) => inject(app, element));
  Hooks.on("renderDocumentSheet", (app, html) => inject(app, html));
  // B5 / decision 17 (2026-11-30): the AI picture entry is also in the sheet's three-dot header menu (the portrait icon
  // shows only on hover and on one tab of some sheets): it opens the generate dialog of the sheet's document
  Hooks.on("getHeaderControlsApplicationV2", (app, controls) => {
    const doc = documentOf(app);
    if (!doc || !Array.isArray(controls) || controls.some((c) => c?.action === "aiimgGenerate") || !canGenerate(doc)) return;
    controls.push({
      action: "aiimgGenerate", icon: "fa-solid fa-image", label: "AIIMG.Header.Generate", ownership: "OWNER",
      onClick: () => GenerateDialog.open(doc)
    });
  });
  // 2026-11-29: the old title-bar entries (visible picture icon, v1 header button) are gone: everything is in the portrait
  // menu (a title-bar icon only on sheets without a found portrait, see inject). B5 (2026-11-30, decision 17) brought
  // back the one "Generate image" entry in the three-dot menu above.
  Hooks.on("aiImageGen.ready", (api) => { if (api) api.portraitMenu = portraitMenuApi; });
  registerDepth(); // W6-I: api.depth + nothing else at init (the depth code loads on first use)
  registerParallax(); // W6-L: api.parallax (the window loads on first use)
  registerPortraitParallax(); // W6-N: depth parallax on actor sheet portraits + "Generate depth" header control (GM)
  registerTokenParallax(); // W6-O: depth parallax on canvas tokens + token HUD "Generate depth" (GM)
  Hooks.on("renderTokenHUD", tokenHudButton); // UX F3: token image flow from the map
  registerUpscaleHud(); // Upscale: token / tile HUD button (GM)
  console.log(`${MODULE_ID} | sheet buttons registered`);
}
