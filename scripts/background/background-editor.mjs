// 2026-11-30 phase 2: the background editor (templates/background-editor.hbs): context for the template and the live
// wiring (preview canvas redrawn on every input, drag = offset, wheel / +/- = scale, arrow keys = offset, FilePicker).
// Used by the type tab "Tło" (config-app.mjs) and the actor window "Złóż ponownie z tłem" (background-app.mjs). The
// inputs are ordinary form fields named `<prefix>.<key>`; a drag sets them and fires "input" so the owners' dirty
// marks and form reads see the change.
import { MODULE_ID } from "../constants.mjs";
import { normalizeBackground, FITS, BG_RANGES, dragOffset, wheelScale } from "./background-core.mjs";
import { drawBackground } from "./background-flow.mjs";
import { loc as L } from "../ui-kit/util.mjs";

const PARTIAL = `modules/${MODULE_ID}/templates/background-editor.hbs`;
let partialReady = null;

/** Register the editor as the Handlebars partial "aiimg-bg-editor" (once). */
export function ensureBgPartial() {
  partialReady ??= foundry.applications.handlebars.getTemplate(PARTIAL).then((t) => { Handlebars.registerPartial("aiimg-bg-editor", t); });
  return partialReady;
}

/** Readout of a slider value. */
export function fmtBg(fmt, v) {
  const n = Number(v) || 0;
  if (fmt === "x") return `×${n.toFixed(2)}`;
  if (fmt === "off") return `${n > 0 ? "+" : n < 0 ? "−" : ""}${Math.abs(Math.round(n * 100))}%`;
  if (fmt === "pct") return `${Math.round(n * 100)}%`;
  if (fmt === "far") return n <= 0 ? L("AIIMG.Bg.Farthest") : `${Math.round(n * 100)}%`;
  return String(n);
}

/** Template context of the editor. `w`×`h` = the portrait frame the preview has the proportions of. */
export function editorContext(raw, { prefix = "background", idp = "aiimg-bg", w = 1024, h = 1536, canEdit = true, figure = "" } = {}) {
  const bg = normalizeBackground(raw);
  const R = BG_RANGES;
  const slider = (key, fmt, range, label, hint = "") => ({ id: `${idp}-${key}`, name: `${prefix}.${key}`, value: bg[key], min: range.min, max: range.max, step: range.step, fmt, text: fmtBg(fmt, bg[key]), label: L(label), hint: hint ? L(hint) : "" });
  return {
    prefix, idp, w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)), ar: (Math.max(1, w) / Math.max(1, h)).toFixed(4), canEdit, figure, src: bg.src,
    fits: FITS.map((id) => ({ id, label: L(`AIIMG.Bg.FitOpt.${id}`), hint: L(`AIIMG.Bg.FitOpt.${id}Hint`), checked: bg.fit === id })),
    frame: [
      slider("scale", "x", R.scale, "AIIMG.Bg.Scale"),
      slider("x", "off", R.offset, "AIIMG.Bg.OffsetX"),
      slider("y", "off", R.offset, "AIIMG.Bg.OffsetY"),
      slider("dim", "pct", R.dim, "AIIMG.Bg.Dim")
    ],
    depth: slider("depth", "far", R.depth, "AIIMG.Bg.Distance", "AIIMG.Bg.DistanceHint")
  };
}

/** Read the editor's fields into background settings. */
export function readEditor(root) {
  const box = root?.matches?.("[data-bg-editor]") ? root : root?.querySelector?.("[data-bg-editor]");
  if (!box) return null;
  const p = box.dataset.prefix;
  const val = (k) => box.querySelector(`[name="${p}.${k}"]`)?.value;
  return normalizeBackground({ src: val("src"), fit: box.querySelector(`[name="${p}.fit"]:checked`)?.value, scale: val("scale"), x: val("x"), y: val("y"), dim: val("dim"), depth: val("depth") });
}

const route = (p) => (/^(https?:|data:|blob:)/.test(p) ? p : foundry.utils.getRoute(p));
const images = new Map();
/** A decoded <img> of a path (cached per page; a failed load is not cached). */
function loadImage(src) {
  if (!src) return Promise.resolve(null);
  if (!images.has(src)) {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.src = route(src);
    const p = img.decode().then(() => img).catch((e) => { images.delete(src); throw e; });
    images.set(src, p);
  }
  return images.get(src);
}

/**
 * Wire one editor. `onChange(bg)` after every change (live). Returns {redraw, destroy}.
 * A drag on the preview moves the texture, the wheel scales it, arrow keys move it by 1 % (Shift: 5 %), +/- scale.
 */
export function mountBgEditor(root, { onChange = null } = {}) {
  const box = root?.matches?.("[data-bg-editor]") ? root : root?.querySelector?.("[data-bg-editor]");
  if (!box) return null;
  const p = box.dataset.prefix;
  const W = Number(box.dataset.w) || 1024, H = Number(box.dataset.h) || 1536;
  const canvas = box.querySelector("canvas[data-bg-preview]");
  const stage = box.querySelector(".aiimg-bg-stage");
  const err = box.querySelector("[data-bg-error]");
  const field = (k) => box.querySelector(`[name="${p}.${k}"]`);
  const editable = !field("src")?.disabled;
  let tex = null, texSrc = null, fig = null, frame = 0, alive = true;

  const fire = (el) => el?.dispatchEvent(new Event("input", { bubbles: true }));
  const setVal = (k, v) => {
    const el = field(k);
    if (!el || String(el.value) === String(v)) return;
    el.value = v;
    fire(el);
  };
  const readouts = () => box.querySelectorAll("input[type=range][data-bg-fmt]").forEach((r) => {
    const out = box.querySelector(`output[for="${r.id}"]`);
    if (out) out.textContent = fmtBg(r.dataset.bgFmt, r.value);
  });

  async function ensureTexture(src) {
    if (src === texSrc) return;
    texSrc = src; tex = null;
    if (err) { err.hidden = true; err.textContent = ""; }
    if (!src) return;
    try { const t = await loadImage(src); if (texSrc === src) tex = t; }
    catch { if (texSrc === src && err) { err.textContent = game.i18n.format("AIIMG.Bg.Err.texture", { src }); err.hidden = false; } }
  }

  function draw() {
    frame = 0;
    if (!alive || !canvas) return;
    const bg = readEditor(box);
    const cw = Math.max(1, Math.round(canvas.clientWidth * (window.devicePixelRatio || 1)));
    const ch = Math.max(1, Math.round(cw * H / W));
    if (canvas.width !== cw || canvas.height !== ch) { canvas.width = cw; canvas.height = ch; }
    const g = canvas.getContext("2d");
    g.setTransform(cw / W, 0, 0, ch / H, 0, 0);
    drawBackground(g, bg.src ? tex : null, bg, W, H);
    if (bg.src && bg.dim > 0) { g.fillStyle = `rgba(0,0,0,${bg.dim})`; g.fillRect(0, 0, W, H); }
    if (fig) g.drawImage(fig, 0, 0, W, H);
    g.setTransform(1, 0, 0, 1, 0, 0);
    stage?.classList.toggle("is-empty", !bg.src);
    box.querySelector("[data-bg-clear]")?.toggleAttribute("hidden", !bg.src);
  }
  const redraw = () => { if (!frame) frame = requestAnimationFrame(draw); };

  async function changed() {
    readouts();
    const bg = readEditor(box);
    await ensureTexture(bg.src);
    redraw();
    onChange?.(bg);
  }

  box.addEventListener("input", (ev) => { if (ev.target.name?.startsWith(`${p}.`)) changed(); });
  box.addEventListener("change", (ev) => { if (ev.target.name?.startsWith(`${p}.`)) changed(); });

  box.querySelector("[data-bg-pick]")?.addEventListener("click", () => {
    const FP = foundry.applications.apps.FilePicker.implementation;
    new FP({ type: "image", current: field("src")?.value || "", callback: (path) => { setVal("src", path); field("src")?.dispatchEvent(new Event("change", { bubbles: true })); } }).render(true);
  });
  box.querySelector("[data-bg-clear]")?.addEventListener("click", () => { setVal("src", ""); field("src")?.focus(); });
  box.querySelector("[data-bg-center]")?.addEventListener("click", () => { setVal("x", 0); setVal("y", 0); setVal("scale", 1); });

  if (canvas && editable) {
    let drag = null;
    canvas.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0 || !readEditor(box).src) return;
      canvas.setPointerCapture(ev.pointerId);
      drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, start: readEditor(box) };
      canvas.classList.add("is-dragging");
    });
    canvas.addEventListener("pointermove", (ev) => {
      if (!drag || ev.pointerId !== drag.id) return;
      const o = dragOffset(drag.start, ev.clientX - drag.x, ev.clientY - drag.y, canvas.clientWidth, canvas.clientWidth * H / W);
      setVal("x", o.x); setVal("y", o.y);
    });
    const end = (ev) => { if (drag && ev.pointerId === drag.id) { drag = null; canvas.classList.remove("is-dragging"); } };
    canvas.addEventListener("pointerup", end);
    canvas.addEventListener("pointercancel", end);
    canvas.addEventListener("wheel", (ev) => {
      if (!readEditor(box).src) return;
      ev.preventDefault();
      setVal("scale", wheelScale(readEditor(box), ev.deltaY));
    }, { passive: false });
    canvas.addEventListener("keydown", (ev) => {
      const bg = readEditor(box);
      if (!bg.src) return;
      const st = ev.shiftKey ? 0.05 : 0.01;
      const move = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, -st], ArrowDown: [0, st] }[ev.key];
      if (move) { ev.preventDefault(); const o = dragOffset(bg, move[0], move[1], 1, 1); setVal("x", o.x); setVal("y", o.y); return; }
      if (ev.key === "+" || ev.key === "=") { ev.preventDefault(); setVal("scale", wheelScale(bg, -1)); }
      else if (ev.key === "-") { ev.preventDefault(); setVal("scale", wheelScale(bg, 1)); }
    });
  }

  const ro = new ResizeObserver(() => redraw());
  if (canvas) ro.observe(canvas);
  if (box.dataset.figure) loadImage(box.dataset.figure).then((i) => { fig = i; redraw(); }).catch(() => {});
  ensureTexture(readEditor(box).src).then(redraw);
  return { redraw, destroy: () => { alive = false; ro.disconnect(); } };
}
