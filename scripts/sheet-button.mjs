// Ikonka „generuj AI" przy obrazku arkusza Actor/Item i w konfiguracji makra.
import { MODULE_ID } from "./constants.mjs";
import { resolveTypeKey } from "./image-types.mjs";
import { GenerateDialog } from "./generate-dialog.mjs";
import { assertCanApply } from "./generate-flow.mjs";
import { depthButtonFor, registerDepth } from "./depth/entry.mjs";
import { parallaxButtonFor, registerParallax } from "./parallax/entry.mjs";
import { registerPortraitParallax } from "./parallax/portrait.mjs";
import { registerTokenParallax } from "./parallax/token-parallax.mjs";
import { hasHistory } from "./history.mjs";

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
  if (!doc || !canGenerate(doc)) return;
  const root = rootOf(html, app);
  if (!root) return;
  const anchor = findAnchor(root);
  const host = anchor?.parentElement;
  // One button per image holder; other modules may insert siblings next to the image, so look in the parent.
  if (!anchor || !host || host.querySelector(":scope > .aiimg-btn")) return;

  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "aiimg-btn";
  btn.dataset.tooltip = game.i18n.localize("AIIMG.Sheet.Generate");
  btn.setAttribute("aria-label", btn.dataset.tooltip);
  btn.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i>';
  btn.addEventListener("click", (ev) => {
    // Rodzic obrazka bywa [data-action]; nie pozwól, by delegat aplikacji odpalił jego akcję.
    ev.preventDefault();
    ev.stopPropagation();
    GenerateDialog.open(doc);
  });
  anchor.after(btn);
  // W6-I: "Dodaj głębię" next to the wand when the type has depth switched on (Depth tab) and the image is a real file
  const depthBtn = depthButtonFor(doc);
  if (depthBtn) btn.after(depthBtn);
  // UX phase 1: "Historia" (the last versions of the portrait/token, restorable) once the document has any
  const histBtn = hasHistory(doc) ? historyButton(doc) : null;
  if (histBtn) (depthBtn ?? btn).after(histBtn);
  // W6-L: "Pokaż paralaksę" when `<name>_depth.png` exists next to the image (async check, cached)
  let plxBtn = null;
  parallaxButtonFor(doc).then((b) => {
    if (!b || !btn.isConnected || host.querySelector(":scope > .aiimg-parallax-btn")) return;
    plxBtn = b;
    (histBtn?.isConnected ? histBtn : depthBtn?.isConnected ? depthBtn : btn).after(b);
    settle();
  }).catch(() => {});

  // Bottom-right corner of the image, measured against the button's offset parent. The image can move
  // without changing its own size (flex header, window resize, tab switch), so everything around it is watched.
  const place = () => {
    if (!btn.isConnected) return;
    const op = btn.offsetParent;
    if (!op || !anchor.offsetWidth) return;
    const a = anchor.getBoundingClientRect();
    const o = op.getBoundingClientRect();
    btn.style.left = `${a.right - o.left + op.scrollLeft - op.clientLeft - btn.offsetWidth - 2}px`;
    btn.style.top = `${a.bottom - o.top + op.scrollTop - op.clientTop - btn.offsetHeight - 2}px`;
    // the small buttons line up to the left of the wand: depth, history, parallax
    let prev = btn;
    for (const b of [depthBtn, histBtn, plxBtn]) {
      if (!b?.isConnected) continue;
      b.style.left = `${parseFloat(prev.style.left) - b.offsetWidth - 3}px`;
      b.style.top = btn.style.top;
      prev = b;
    }
  };
  // One placement loop at a time: each trigger only extends its end. (A new 700 ms rAF chain per trigger meant a window
  // resize, where the ResizeObserver fires every frame, ran dozens of chains at once, each forcing a layout per frame.)
  let settleUntil = 0, settleRaf = 0;
  const settle = () => {
    settleUntil = performance.now() + 700;
    if (settleRaf) return;
    const tick = () => {
      settleRaf = 0;
      place();
      if (btn.isConnected && performance.now() < settleUntil) settleRaf = requestAnimationFrame(tick);
    };
    settleRaf = requestAnimationFrame(tick);
  };
  place();
  // The AppV2 root element survives re-renders (only the parts are replaced), so watchers and listeners of the previous
  // render's button are dropped first: otherwise each sheet re-render adds another set on the same root for its life.
  watchers.get(root)?.();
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
  watchers.set(root, () => { ac.abort(); for (const o of obs) o.disconnect(); if (settleRaf) cancelAnimationFrame(settleRaf); settleRaf = 0; watchers.delete(root); });
}

/** UX phase 1: small "Historia" button next to the wand (same look as the depth button). */
function historyButton(doc) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "aiimg-btn aiimg-history-sheet-btn";
  b.dataset.tooltip = game.i18n.localize("AIIMG.History.Button");
  b.setAttribute("aria-label", b.dataset.tooltip);
  b.innerHTML = '<i class="fa-solid fa-clock-rotate-left"></i>';
  b.addEventListener("click", async (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    const { HistoryApp } = await import("./history-app.mjs");
    HistoryApp.open(doc);
  });
  return b;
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

/**
 * UX phase 2 (F17, N2): the entry point in the sheet's title bar, on every system: a visible icon button next to the
 * header menu, plus the same entry in the menu (ApplicationV2), or a header button on legacy v1 sheets. GM only, and only
 * where the image could be applied (canGenerate), like the portrait button.
 */
const HEADER_ACTION = "aiimgGenerate";
// A picture, not a wand: on some systems the title bar already has other wands (Pixel VFX powers), F16.
const HEADER_ICON = "fa-solid fa-image";
const isSheetV2 = (app) => {
  const S = foundry.applications?.api?.DocumentSheetV2;
  return S ? app instanceof S : !!app?.document;
};

function headerControls(app, controls) {
  if (!Array.isArray(controls) || !isSheetV2(app)) return;
  const doc = documentOf(app);
  if (!doc || !canGenerate(doc) || controls.some((c) => c.action === HEADER_ACTION)) return;
  controls.push({ action: HEADER_ACTION, icon: HEADER_ICON, label: "AIIMG.Sheet.Generate", onClick: () => GenerateDialog.open(doc) });
}

function headerButton(app, element) {
  if (!isSheetV2(app)) return;
  const root = rootOf(element, app);
  const header = root?.querySelector(":scope > .window-header") ?? root?.querySelector(".window-header");
  if (!header) return;
  header.querySelector(".aiimg-header-gen")?.remove(); // the frame survives re-renders; one button, current state
  const doc = documentOf(app);
  if (!doc || !canGenerate(doc)) return;
  const label = game.i18n.localize("AIIMG.Sheet.Generate");
  const b = document.createElement("button");
  b.type = "button";
  b.className = `header-control icon ${HEADER_ICON} aiimg-header-gen`;
  b.dataset.tooltip = label;
  b.setAttribute("aria-label", label);
  b.addEventListener("pointerdown", (ev) => ev.stopPropagation()); // the header is the window's drag handle
  b.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); GenerateDialog.open(doc); });
  const anchor = header.querySelector('[data-action="toggleControls"]') ?? header.querySelector('[data-action="close"]');
  if (anchor) anchor.before(b); else header.append(b);
}

/** Legacy v1 sheets (Application v1 header buttons are visible, with a label). */
function headerButtonsV1(app, buttons) {
  if (!Array.isArray(buttons) || buttons.some((x) => x.class === "aiimg-header-gen")) return;
  const doc = documentOf(app);
  if (!doc || !canGenerate(doc)) return;
  buttons.unshift({ label: "AIIMG.GenUi.HeaderShort", class: "aiimg-header-gen", icon: HEADER_ICON, onclick: () => GenerateDialog.open(doc) });
}

/** root element -> cleanup of the watchers of the button placed in it by the last inject. */
const watchers = new WeakMap();

export function registerSheetButtons() {
  // ApplicationV2 (arkusze v13/v14, MacroConfig) oraz stare arkusze v1 (np. stonetop).
  Hooks.on("renderApplicationV2", (app, element) => inject(app, element));
  Hooks.on("renderDocumentSheet", (app, html) => inject(app, html));
  // UX phase 2: the title-bar entry (visible icon + header menu; v1 sheets: a header button)
  Hooks.on("getHeaderControlsApplicationV2", headerControls);
  Hooks.on("renderApplicationV2", headerButton);
  Hooks.on("getDocumentSheetHeaderButtons", headerButtonsV1);
  registerDepth(); // W6-I: api.depth + nothing else at init (the depth code loads on first use)
  registerParallax(); // W6-L: api.parallax (the window loads on first use)
  registerPortraitParallax(); // W6-N: depth parallax on actor sheet portraits + "Generate depth" header control (GM)
  registerTokenParallax(); // W6-O: depth parallax on canvas tokens + token HUD "Generate depth" (GM)
  Hooks.on("renderTokenHUD", tokenHudButton); // UX F3: token image flow from the map
  console.log(`${MODULE_ID} | sheet buttons registered`);
}
