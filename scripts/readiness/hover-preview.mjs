// Enlarged preview of a thumbnail under the pointer, for the "Gotowość" table, a character's tree, Pracownia and the lists of
// the Scenes tab's tiles (those also on keyboard focus). One element on <body> (the window clips and scrolls its own content),
// never takes the pointer, gone on leave, click, scroll, key, re-render and close. Pictures and videos. The thumbnail's own
// click stays what it was.
import { esc } from "../ui-kit/util.mjs";
import { isVideoPath } from "../upscale/upscale-core.mjs";

/** What can be previewed inside a window of this board. */
export const PREVIEWABLE = ".aiimg-tn-thumb:not(.is-empty), .aiimg-rd-face, .aiimg-tree-who img, img.aiimg-tn-mini";

const EDGE = 8, GAP = 10, MAX = 520, DELAY = 120;

/**
 * Where the preview goes: beside the thumbnail on the roomier side (never over it), centred on it, inside the screen.
 * anchor = DOMRect-like, natural = the picture's size, view = {w, h}, chrome = height of the caption and padding, max = the
 * picture's longest allowed side.
 */
export function placePreview(anchor, natural, view, { chrome = 30, pad = 12, max = MAX } = {}) {
  const right = view.w - anchor.right - GAP - EDGE;
  const left = anchor.left - GAP - EDGE;
  const onRight = right >= left;
  const maxW = Math.max(40, Math.min(max, (onRight ? right : left) - pad));
  const maxH = Math.max(40, Math.min(max, view.h - 2 * EDGE - chrome));
  const nw = natural.w > 0 ? natural.w : maxW, nh = natural.h > 0 ? natural.h : maxH;
  const k = Math.min(1, maxW / nw, maxH / nh);
  const w = Math.round(nw * k), h = Math.round(nh * k);
  const boxW = w + pad, boxH = h + chrome;
  const x = onRight ? anchor.right + GAP : anchor.left - GAP - boxW;
  const y = (anchor.top + anchor.bottom) / 2 - boxH / 2;
  const clamp = (v, max) => Math.round(Math.max(EDGE, Math.min(v, max)));
  return { x: clamp(x, view.w - EDGE - boxW), y: clamp(y, view.h - EDGE - boxH), w, h };
}

/** {src, title} of a hovered thumbnail. */
function pictureOf(node) {
  const media = node.matches("img, video") ? node : node.querySelector("img, video");
  const src = node.dataset.src || media?.getAttribute("src") || "";
  const title = node.dataset.title || node.closest("tr[data-name]")?.dataset.name || node.closest(".aiimg-tree-who")?.querySelector("h2")?.textContent || node.closest(".aiimg-tn-row")?.querySelector(".aiimg-tn-title")?.textContent || "";
  return { src, title };
}

/**
 * Wire one window root; returns {hide, rerendered, quiet, dispose}. Options:
 *  - selector: what can be previewed; the picture is its data-src (else its img / video), the caption data-title, data-hint;
 *  - around(node): the rectangle the preview goes beside (default: the thumbnail itself);
 *  - focus: keyboard focus (:focus-visible) shows it too;
 *  - keyOf(node): names a thumbnail over re-renders. With it, a preview taken away by a click or a re-render stays away until
 *    the pointer leaves that thumbnail (the redrawn one under a resting pointer would bring it straight back);
 *  - max: the picture's longest side.
 */
export function createHoverPreview(root, { selector = PREVIEWABLE, around = null, focus = false, keyOf = null, max = MAX } = {}) {
  const doc = root.ownerDocument, win = doc.defaultView;
  let box = null, anchor = null, timer = null, seq = 0, muted = null, silent = false;

  const hide = () => {
    seq++;
    clearTimeout(timer);
    anchor = null;
    const video = box?.querySelector("video");
    if (video) { video.pause(); video.removeAttribute("src"); video.load(); }
    box?.remove();
    box = null;
  };
  const mute = (node) => { if (keyOf && node) muted = keyOf(node); };

  const show = (node) => {
    const mine = seq;
    const { src, title } = pictureOf(node);
    if (!src) return;
    const hint = node.dataset.hint ?? "";
    const video = isVideoPath(src);
    const media = doc.createElement(video ? "video" : "img");
    const ready = () => {
      if (mine !== seq || !node.isConnected) return;
      const natural = { w: media.videoWidth || media.naturalWidth, h: media.videoHeight || media.naturalHeight };
      const view = { w: win.innerWidth, h: win.innerHeight };
      const at = placePreview(around ? around(node) : node.getBoundingClientRect(), natural, view, { max, chrome: hint ? 48 : 30 });
      box = doc.createElement("div");
      box.className = "aiimg-rd-zoom";
      box.setAttribute("aria-hidden", "true");
      box.innerHTML = (title ? `<p>${esc(title)}</p>` : "") + (hint ? `<p class="aiimg-rd-zoom-hint">${esc(hint)}</p>` : "");
      media.style.width = `${at.w}px`;
      media.style.height = `${at.h}px`;
      box.prepend(media);
      box.style.left = `${at.x}px`;
      box.style.top = `${at.y}px`;
      doc.body.append(box);
      // the caption's real height (a long hint wraps): never past the bottom edge
      box.style.top = `${Math.max(EDGE, Math.min(at.y, view.h - EDGE - box.offsetHeight))}px`;
      if (video) media.play().catch(() => {});
    };
    if (video) { media.muted = true; media.loop = true; media.playsInline = true; media.preload = "auto"; media.addEventListener("loadeddata", ready, { once: true }); }
    else { media.alt = ""; media.addEventListener("load", ready, { once: true }); }
    media.src = src;
  };

  const thumbOf = (target) => {
    const node = target?.closest?.(selector);
    return node && root.contains(node) ? node : null;
  };
  const wait = (node) => {
    hide();
    anchor = node;
    const mine = seq;
    timer = setTimeout(() => { if (mine === seq && node.isConnected) show(node); }, DELAY);
  };
  const over = (ev) => {
    if (ev.pointerType === "touch" || ev.buttons) return;
    const node = thumbOf(ev.target);
    if (!node || node === anchor || (muted !== null && keyOf(node) === muted)) return;
    muted = null;
    wait(node);
  };
  const out = (ev) => {
    if (muted !== null && !thumbOf(ev.relatedTarget)) muted = null;
    if (anchor && !anchor.contains(ev.relatedTarget)) hide();
  };
  const focusIn = (ev) => {
    const node = thumbOf(ev.target);
    if (!silent && node && ev.target.matches(":focus-visible")) wait(node);
  };
  const focusOut = (ev) => { if (anchor === ev.target) hide(); };
  const dismiss = (ev) => {
    // focusing a thumbnail scrolls it into view: that scroll must not take away the preview the focus just asked for
    if (ev.type === "scroll" && !box && anchor && anchor === doc.activeElement) return;
    if (ev.type === "pointerdown") mute(thumbOf(ev.target) ?? anchor);
    hide();
  };

  const own = { pointerover: over, pointerout: out, ...(focus ? { focusin: focusIn, focusout: focusOut } : {}) };
  for (const [type, fn] of Object.entries(own)) root.addEventListener(type, fn);
  const global = ["pointerdown", "wheel", "scroll", "keydown"];
  for (const type of global) doc.addEventListener(type, dismiss, { capture: true, passive: true });
  win.addEventListener("blur", hide);
  win.addEventListener("resize", hide);

  return {
    hide,
    /** `scope` is being redrawn: take the preview away when its thumbnail is there, or is gone already. */
    rerendered(scope) {
      if (!anchor || (anchor.isConnected && !scope.contains(anchor))) return;
      mute(anchor);
      hide();
    },
    /** Run `fn` (putting the focus back after a re-render) without that focus showing a preview. */
    quiet(fn) {
      silent = true;
      try { fn(); } finally { silent = false; }
    },
    dispose() {
      hide();
      for (const [type, fn] of Object.entries(own)) root.removeEventListener(type, fn);
      for (const type of global) doc.removeEventListener(type, dismiss, { capture: true });
      win.removeEventListener("blur", hide);
      win.removeEventListener("resize", hide);
    }
  };
}
