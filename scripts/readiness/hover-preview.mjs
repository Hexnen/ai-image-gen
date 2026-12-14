// Enlarged preview of a thumbnail under the pointer, for the "Gotowość" table and a character's tree. One element on
// <body> (the window clips and scrolls its own content), never takes the pointer, gone on leave, click, scroll, key,
// re-render and close. Pictures and videos. The thumbnail's own click stays what it was.
import { esc } from "../ui-kit/util.mjs";
import { isVideoPath } from "../upscale/upscale-core.mjs";

/** What can be previewed inside a window of this board. */
export const PREVIEWABLE = ".aiimg-tn-thumb:not(.is-empty), .aiimg-rd-face, .aiimg-tree-who img, img.aiimg-tn-mini";

const EDGE = 8, GAP = 10, MAX = 520, DELAY = 120;

/**
 * Where the preview goes: beside the thumbnail on the roomier side (never over it), centred on it, inside the screen.
 * anchor = DOMRect-like, natural = the picture's size, view = {w, h}, chrome = height of the caption and padding.
 */
export function placePreview(anchor, natural, view, { chrome = 30, pad = 12 } = {}) {
  const right = view.w - anchor.right - GAP - EDGE;
  const left = anchor.left - GAP - EDGE;
  const onRight = right >= left;
  const maxW = Math.max(40, Math.min(MAX, (onRight ? right : left) - pad));
  const maxH = Math.max(40, Math.min(MAX, view.h - 2 * EDGE - chrome));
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

/** Wire one window root; returns {hide, dispose}. */
export function createHoverPreview(root) {
  const doc = root.ownerDocument, win = doc.defaultView;
  let box = null, anchor = null, timer = null, seq = 0;

  const hide = () => {
    seq++;
    clearTimeout(timer);
    anchor = null;
    const video = box?.querySelector("video");
    if (video) { video.pause(); video.removeAttribute("src"); video.load(); }
    box?.remove();
    box = null;
  };

  const show = (node) => {
    const mine = seq;
    const { src, title } = pictureOf(node);
    if (!src) return;
    const video = isVideoPath(src);
    const media = doc.createElement(video ? "video" : "img");
    const ready = () => {
      if (mine !== seq || !node.isConnected) return;
      const natural = { w: media.videoWidth || media.naturalWidth, h: media.videoHeight || media.naturalHeight };
      const at = placePreview(node.getBoundingClientRect(), natural, { w: win.innerWidth, h: win.innerHeight });
      box = doc.createElement("div");
      box.className = "aiimg-rd-zoom";
      box.setAttribute("aria-hidden", "true");
      box.innerHTML = title ? `<p>${esc(title)}</p>` : "";
      media.style.width = `${at.w}px`;
      media.style.height = `${at.h}px`;
      box.prepend(media);
      box.style.left = `${at.x}px`;
      box.style.top = `${at.y}px`;
      doc.body.append(box);
      if (video) media.play().catch(() => {});
    };
    if (video) { media.muted = true; media.loop = true; media.playsInline = true; media.preload = "auto"; media.addEventListener("loadeddata", ready, { once: true }); }
    else { media.alt = ""; media.addEventListener("load", ready, { once: true }); }
    media.src = src;
  };

  const over = (ev) => {
    if (ev.pointerType === "touch" || ev.buttons) return;
    const node = ev.target.closest?.(PREVIEWABLE);
    if (!node || node === anchor || !root.contains(node)) return;
    hide();
    anchor = node;
    const mine = seq;
    timer = setTimeout(() => { if (mine === seq && node.isConnected) show(node); }, DELAY);
  };
  const out = (ev) => { if (anchor && !anchor.contains(ev.relatedTarget)) hide(); };

  root.addEventListener("pointerover", over);
  root.addEventListener("pointerout", out);
  const global = ["pointerdown", "wheel", "scroll", "keydown"];
  for (const type of global) doc.addEventListener(type, hide, { capture: true, passive: true });
  win.addEventListener("blur", hide);
  win.addEventListener("resize", hide);

  return {
    hide,
    dispose() {
      hide();
      root.removeEventListener("pointerover", over);
      root.removeEventListener("pointerout", out);
      for (const type of global) doc.removeEventListener(type, hide, { capture: true });
      win.removeEventListener("blur", hide);
      win.removeEventListener("resize", hide);
    }
  };
}
