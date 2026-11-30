// W7-A AI Tile: rysowanie prostokąta na płótnie sceny (nakładka PIXI w układzie sceny + pasek HUD w DOM).
// Decyzja właściciela 2026-11-19: na razie tylko prostokąt. LPM przechwytywany w fazie capture na `window` (przed PIXI na
// <canvas id="board">), PPM i kółko zostają dla Foundry (przesuwanie, zoom). Wynik: Promise<{points, shape, strokes} | null>.
// Właściciel 2026-11-27: drugi tryb „Szkic”: LPM rysuje niebieskie kreski w prostokącie (wskazówka dla modelu, np. „jako
// tako drzwi”). Kreski w px sceny, przycięte do prostokąta, przesuwane razem z nim; poza prostokątem nie zostają.
import { MODULE_ID } from "../constants.mjs";
import {
  rectPoints, bboxOf, validShape, pointInPolygon, normalizeStrokes, strokeTouchesRect, translateStrokes,
  GUIDE_COLOR, GUIDE_BRUSHES, GUIDE_MAX_STROKES, GUIDE_MAX_POINTS
} from "./tile-core.mjs";
import { loc as L } from "../ui-kit/util.mjs";

const COLOR = 0xff8a00;
const SKETCH = Number.parseInt(GUIDE_COLOR.slice(1), 16);
const HANDLE_PX = 7;      // promień uchwytu w px ekranu

let active = null;

export const isDrawing = () => !!active;

/** Zakończ trwające rysowanie (np. zmiana sceny). */
export function cancelDrawing() { active?.finish(null); }

/** Współrzędne sceny z punktu ekranu. */
export function sceneFromClient(x, y) {
  if (typeof canvas.canvasCoordinatesFromClient === "function") return canvas.canvasCoordinatesFromClient({ x, y });
  const r = canvas.app.view.getBoundingClientRect();
  return canvas.stage.worldTransform.applyInverse(new PIXI.Point(x - r.left, y - r.top));
}

const zoom = () => canvas.stage.scale.x || 1;

class DrawTool {
  constructor({ points = null, strokes = [], mode = "rect", brush = "m", onBrush = null } = {}) {
    this.shape = "rect";
    this.points = points?.length ? rectPoints(...corners(points)) : [];
    this.closed = this.points.length === 4;
    this.strokes = normalizeStrokes(strokes);
    this.brush = Object.hasOwn(GUIDE_BRUSHES, brush) ? brush : "m";
    this.onBrush = onBrush;
    this.mode = mode === "sketch" && this.closed ? "sketch" : "rect";
    this.drag = null;   // {kind: "corner"|"move"|"box", ...}
    this.promise = new Promise((res) => { this.resolve = res; });
    this.view = canvas.app.view;
    this.gfx = new PIXI.Graphics();
    this.gfx.eventMode = "none";
    this.layer = canvas.controls ?? canvas.interface ?? canvas.stage;
    this.layer.addChild(this.gfx);
    // szkic: osobna grafika z maską = prostokąt (kreski widać tylko w nim, tak jak na wysyłanym obrazie)
    this.sketch = new PIXI.Graphics();
    this.sketch.eventMode = "none";
    this.clipMask = new PIXI.Graphics();
    this.sketch.mask = this.clipMask;
    this.layer.addChild(this.clipMask, this.sketch);
    this.on = { down: (e) => this.#down(e), move: (e) => this.#move(e), up: (e) => this.#up(e), key: (e) => this.#key(e) };
    window.addEventListener("pointerdown", this.on.down, { capture: true });
    window.addEventListener("pointermove", this.on.move, { capture: true });
    window.addEventListener("pointerup", this.on.up, { capture: true });
    window.addEventListener("keydown", this.on.key, { capture: true });
    this.panHook = Hooks.on("canvasPan", () => this.redraw());
    this.tearHook = Hooks.on("canvasTearDown", () => this.finish(null));
    this.view.style.cursor = "crosshair";
    this.#hud();
    this.redraw();
  }

  // ---------- HUD ----------
  #hud() {
    const el = document.createElement("div");
    el.id = `${MODULE_ID}-tile-hud`;
    el.className = "aiimg-tile-hud";
    const brushes = Object.keys(GUIDE_BRUSHES).map((k) => `<button type="button" class="aiimg-tile-hud-size" data-action="brush" data-brush="${k}"
        aria-pressed="false" aria-label="${L(`AIIMG.Tile.Brush.${k}`)}" data-tooltip="${L(`AIIMG.Tile.Brush.${k}`)}"><span style="--dot:${Math.round(Math.min(14, 3 + GUIDE_BRUSHES[k] / 2))}px"></span></button>`).join("");
    el.innerHTML = `
      <span class="aiimg-tile-hud-title"><i class="fa-solid fa-vector-square"></i> ${L("AIIMG.Tile.Title")}</span>
      <span class="aiimg-tile-hud-modes" role="group" aria-label="${L("AIIMG.Tile.ToolLabel")}">
        <button type="button" data-action="mode" data-mode="rect" aria-pressed="true"><i class="fa-regular fa-square"></i> ${L("AIIMG.Tile.ToolRect")}</button>
        <button type="button" data-action="mode" data-mode="sketch" aria-pressed="false"><i class="fa-solid fa-pen"></i> ${L("AIIMG.Tile.ToolSketch")}</button>
      </span>
      <span class="aiimg-tile-hud-sketch" data-role="sketchTools" hidden>
        <span class="aiimg-tile-hud-sizes" role="group" aria-label="${L("AIIMG.Tile.BrushLabel")}">${brushes}</span>
        <button type="button" class="aiimg-tile-hud-icon" data-action="undoStroke" data-tooltip="${L("AIIMG.Tile.UndoStroke")}" aria-label="${L("AIIMG.Tile.UndoStroke")}"><i class="fa-solid fa-rotate-left"></i></button>
        <button type="button" class="aiimg-tile-hud-icon" data-action="clearSketch" data-tooltip="${L("AIIMG.Tile.ClearSketch")}" aria-label="${L("AIIMG.Tile.ClearSketch")}"><i class="fa-solid fa-eraser"></i></button>
      </span>
      <span class="aiimg-tile-hud-hint" data-role="hint"></span>
      <button type="button" data-action="cancel"><i class="fa-solid fa-xmark"></i> ${L("AIIMG.Tile.Cancel")}</button>
      <button type="button" data-action="confirm" class="primary"><i class="fa-solid fa-check"></i> ${L("AIIMG.Tile.Next")}</button>`;
    el.addEventListener("click", (ev) => {
      const btn = ev.target.closest("button[data-action]");
      const a = btn?.dataset.action;
      if (a === "cancel") this.finish(null);
      else if (a === "confirm") this.confirm();
      else if (a === "mode") this.setMode(btn.dataset.mode);
      else if (a === "brush") this.setBrush(btn.dataset.brush);
      else if (a === "undoStroke") this.undoStroke();
      else if (a === "clearSketch") this.clearSketch();
    });
    document.body.append(el);
    this.hud = el;
    this.#syncHud();
  }

  #syncHud() {
    if (!this.hud) return;
    const h = this.hud, sk = this.mode === "sketch";
    h.querySelector("[data-role=hint]").textContent = L(sk ? "AIIMG.Tile.HintSketch" : this.closed ? "AIIMG.Tile.HintEdit" : "AIIMG.Tile.Hint.rect");
    h.querySelector("[data-action=confirm]").disabled = !(this.closed && validShape(this.points).ok);
    for (const b of h.querySelectorAll("[data-action=mode]")) b.setAttribute("aria-pressed", String(b.dataset.mode === this.mode));
    h.querySelector("[data-mode=sketch]").disabled = !this.closed;   // szkic dopiero w gotowym prostokącie (podpowiedź Hint.rect)
    h.querySelector("[data-role=sketchTools]").hidden = !sk;
    for (const b of h.querySelectorAll("[data-action=brush]")) b.setAttribute("aria-pressed", String(b.dataset.brush === this.brush));
    h.querySelector("[data-action=undoStroke]").disabled = !this.strokes.length;
    h.querySelector("[data-action=clearSketch]").disabled = !this.strokes.length;
    h.classList.toggle("sketching", sk);
  }

  /** "rect" | "sketch" (szkic dopiero przy gotowym prostokącie). */
  setMode(mode) {
    this.mode = mode === "sketch" && this.closed ? "sketch" : "rect";
    this.#syncHud();
    this.redraw();
  }

  setBrush(k) {
    if (!Object.hasOwn(GUIDE_BRUSHES, k)) return;
    this.brush = k;
    this.onBrush?.(k);
    this.#syncHud();
  }

  undoStroke() { this.strokes.pop(); this.#syncHud(); this.redraw(); }

  clearSketch() { this.strokes = []; this.#syncHud(); this.redraw(); }

  /** Ustaw prostokąt programowo (testy, API): dwa narożniki w px sceny. */
  setRect(a, b) {
    this.points = rectPoints(a, b);
    this.closed = validShape(this.points).ok;
    this.#syncHud();
    this.redraw();
  }

  confirm() {
    if (!this.closed || !validShape(this.points).ok) { ui.notifications.warn(L("AIIMG.Tile.ErrShape")); return; }
    const b = bboxOf(this.points);
    this.finish({ points: this.points.map((p) => ({ x: p.x, y: p.y })), shape: this.shape, strokes: normalizeStrokes(this.strokes.filter((s) => strokeTouchesRect(s, b))) });
  }

  finish(result) {
    if (this.done) return;
    this.done = true;
    window.removeEventListener("pointerdown", this.on.down, { capture: true });
    window.removeEventListener("pointermove", this.on.move, { capture: true });
    window.removeEventListener("pointerup", this.on.up, { capture: true });
    window.removeEventListener("keydown", this.on.key, { capture: true });
    Hooks.off("canvasPan", this.panHook);
    Hooks.off("canvasTearDown", this.tearHook);
    this.view.style.cursor = "";
    this.hud?.remove();
    this.gfx.destroy();
    this.sketch.destroy();
    this.clipMask.destroy();
    active = null;
    this.resolve(result);
  }

  // ---------- zdarzenia ----------
  #pt(e) { const p = sceneFromClient(e.clientX, e.clientY); return { x: p.x, y: p.y }; }

  #cornerAt(p) {
    if (!this.closed) return -1;
    const r = (HANDLE_PX + 3) / zoom();
    return this.points.findIndex((q) => Math.hypot(q.x - p.x, q.y - p.y) <= r);
  }

  #down(e) {
    if (e.button !== 0 || e.target !== this.view) return;   // PPM / środkowy: przesuwanie Foundry
    e.preventDefault();
    e.stopImmediatePropagation();
    // work on the map takes the focus off a HUD button (preventDefault keeps it there): otherwise the next Enter would
    // press that button again (e.g. "Undo the last stroke") instead of going on (live check 2026-11-27)
    if (this.hud?.contains(document.activeElement)) document.activeElement.blur();
    const p = this.#pt(e);
    if (this.mode === "sketch") {
      if (this.strokes.length >= GUIDE_MAX_STROKES) { ui.notifications.warn(L("AIIMG.Tile.SketchFull")); return; }
      const s = { w: GUIDE_BRUSHES[this.brush] / zoom(), pts: [[p.x, p.y]] };
      this.strokes.push(s);
      this.drag = { kind: "stroke", s };
      this.redraw();
      return;
    }
    if (this.closed) {
      const c = this.#cornerAt(p);
      if (c >= 0) { this.drag = { kind: "box", a: { ...this.points[(c + 2) % 4] }, b: p }; return; }   // przeciwległy narożnik stoi
      if (pointInPolygon(p, this.points)) { this.drag = { kind: "move", last: p }; return; }
    }
    this.points = []; this.closed = false;
    this.drag = { kind: "box", a: p, b: p };
    this.#syncHud();
    this.redraw();
  }

  #move(e) {
    const d = this.drag;
    if (!d) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const p = this.#pt(e);
    if (d.kind === "stroke") {
      const last = d.s.pts.at(-1);
      // nowy punkt co ~1,5 px ekranu (gładka linia bez tysięcy punktów)
      if (Math.hypot(p.x - last[0], p.y - last[1]) * zoom() < 1.5 || d.s.pts.length >= GUIDE_MAX_POINTS) return;
      d.s.pts.push([p.x, p.y]);
      this.redraw();
      return;
    }
    if (d.kind === "move") {
      const dx = Math.round(p.x - d.last.x), dy = Math.round(p.y - d.last.y);
      if (!dx && !dy) return;
      this.points = this.points.map((q) => ({ x: q.x + dx, y: q.y + dy }));
      this.strokes = translateStrokes(this.strokes, dx, dy);   // szkic należy do prostokąta
      d.last = { x: d.last.x + dx, y: d.last.y + dy };
    } else {
      d.b = p;
      this.points = rectPoints(d.a, d.b);
    }
    this.redraw();
  }

  #up(e) {
    const d = this.drag;
    if (!d || e.button !== 0) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    this.drag = null;
    if (d.kind === "stroke") {
      // kreska cała poza prostokątem nic nie rysuje (maska): nie zostaje
      if (!strokeTouchesRect(d.s, bboxOf(this.points))) this.strokes.pop();
      this.strokes = normalizeStrokes(this.strokes);
      this.#syncHud();
      this.redraw();
      return;
    }
    this.closed = validShape(this.points).ok;
    if (!this.closed) { this.points = []; this.mode = "rect"; }
    this.#syncHud();
    this.redraw();
  }

  #key(e) {
    if (e.target?.closest?.("input, textarea, [contenteditable]")) return;
    // a focused HUD button keeps its own Enter: Enter on Cancel must cancel, not confirm the shape. Other focused buttons
    // (the toolbar button that started the tool keeps focus: pointerdown on the canvas is prevented) still confirm.
    if (e.key === "Enter" && e.target?.closest?.("button") && this.hud?.contains(e.target)) return;
    if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); this.finish(null); }
    else if (e.key === "Enter") { e.preventDefault(); e.stopImmediatePropagation(); this.confirm(); }
  }

  // ---------- rysunek ----------
  redraw() {
    if (this.done) return;
    const g = this.gfx;
    const z = zoom();
    g.clear();
    this.sketch.clear();
    this.clipMask.clear();
    if (this.points.length !== 4) return;
    const b = bboxOf(this.points);
    this.#drawSketch(b);
    g.beginFill(COLOR, this.mode === "sketch" ? 0.06 : 0.18);
    g.lineStyle({ width: 2.5 / z, color: COLOR, alpha: 1, join: "miter" });
    g.drawRect(b.x, b.y, b.width, b.height);
    g.endFill();
    if (this.closed && this.mode === "rect") {
      const r = HANDLE_PX / z;
      g.lineStyle({ width: 1.5 / z, color: 0x000000, alpha: 0.8 });
      for (const p of this.points) { g.beginFill(COLOR, 1); g.drawCircle(p.x, p.y, r); g.endFill(); }
    }
  }

  #drawSketch(b) {
    this.clipMask.beginFill(0xffffff, 1).drawRect(b.x, b.y, b.width, b.height).endFill();
    const k = this.sketch;
    for (const s of this.strokes) {
      if (s.pts.length === 1) { k.lineStyle(0); k.beginFill(SKETCH, 1).drawCircle(s.pts[0][0], s.pts[0][1], s.w / 2).endFill(); continue; }
      k.lineStyle({ width: s.w, color: SKETCH, alpha: 1, cap: PIXI.LINE_CAP.ROUND, join: PIXI.LINE_JOIN.ROUND });
      k.moveTo(s.pts[0][0], s.pts[0][1]);
      for (let i = 1; i < s.pts.length; i++) k.lineTo(s.pts[i][0], s.pts[i][1]);
    }
  }
}

/** Dwa przeciwległe narożniki z dowolnej listy punktów (bbox). */
function corners(points) {
  const b = bboxOf(points);
  return [{ x: b.x, y: b.y }, { x: b.x + b.width, y: b.y + b.height }];
}

/**
 * Rysuj prostokąt (i szkic) na płótnie. @returns {Promise<{points:{x,y}[], shape:"rect", strokes}|null>} null = anulowano
 * @param {{points?:{x,y}[], strokes?:object[], mode?:"rect"|"sketch", brush?:string, onBrush?:Function}} [o]
 *   prostokąt i szkic startowy (powrót z okna do poprawki), tryb na start, grubość pędzla
 */
export function drawShape(o = {}) {
  if (!canvas?.ready) { ui.notifications.warn(L("AIIMG.Tile.ErrScene")); return Promise.resolve(null); }
  active?.finish(null);
  active = new DrawTool(o);
  return active.promise;
}

/** Dla testów na żywo i API: aktywne narzędzie (stan i metody). */
export const _activeTool = () => active;
