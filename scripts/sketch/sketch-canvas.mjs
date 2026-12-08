// 2026-12-08 (Sonnet retest, problem 14): the GM's canvas shows the sketch's ground areas and things overhead with the same
// DASHED outline the schematic gives them (Foundry drawings have no dash style). A refreshDrawing hook redraws the outline of
// our flagged placeholders as dashes after Foundry drew the shape; the fill stays Foundry's. The geometry is pure
// (dev/test-sketch-fixes.mjs); the hook is the only Foundry part.
import { MODULE_ID } from "../constants.mjs";
import { OBJECT_FLAG } from "./sketch-layout.mjs";

/** Layers whose outline is dashed (the schematic's dash for floor areas and things overhead). */
export const DASHED_LAYERS = Object.freeze(["floor", "overhead"]);
/** Dash and gap as a share of one grid square (sketch-render.mjs shapeOp: S * 0.18 / S * 0.12). */
export const DASH = Object.freeze({ on: 0.18, off: 0.12 });

/** The outline of a drawing's shape in its own local px ({type r|e|p, width, height, points}); closed ring. */
export function drawingOutline(shape) {
  const w = Number(shape?.width) || 0, h = Number(shape?.height) || 0;
  if (shape?.type === "p") {
    const p = Array.from(shape.points ?? [], Number), out = [];
    for (let i = 0; i + 1 < p.length; i += 2) out.push([p[i], p[i + 1]]);
    if (out.length > 3 && out[0][0] === out.at(-1)[0] && out[0][1] === out.at(-1)[1]) out.pop();
    return out;
  }
  if (shape?.type === "e" || shape?.type === "c") {
    const n = 48;
    return Array.from({ length: n }, (_, i) => { const t = (i / n) * Math.PI * 2; return [w / 2 + (w / 2) * Math.cos(t), h / 2 + (h / 2) * Math.sin(t)]; });
  }
  return [[0, 0], [w, 0], [w, h], [0, h]];
}

/** Dashes along a closed ring: [[a, b], …] segments of `on` px every `on + off` px (the pattern runs on round the corners). */
export function dashPath(ring, on, off) {
  const out = [];
  if (!(on > 0) || ring.length < 2) return out;
  let phase = 0;   // distance into the current on+off period
  for (let i = 0; i < ring.length; i++) {
    const a = ring[i], b = ring[(i + 1) % ring.length];
    const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (!L) continue;
    const at = (t) => [a[0] + ((b[0] - a[0]) * t) / L, a[1] + ((b[1] - a[1]) * t) / L];
    let t = 0;
    while (t < L - 1e-9) {
      const inOn = phase < on;
      const step = Math.min(L - t, inOn ? on - phase : on + off - phase);
      if (inOn) out.push([at(t), at(t + step)]);
      t += step; phase += step;
      if (phase >= on + off - 1e-9) phase = 0;
    }
  }
  return out;
}

/** Is a Drawing one of our dashed placeholders? -> its layer or null */
export function dashedLayerOf(doc) {
  const f = doc?.flags?.[MODULE_ID]?.[OBJECT_FLAG];
  return f && DASHED_LAYERS.includes(f.layer) ? f.layer : null;
}

let installed = false;
/** Once per page: the refreshDrawing hook. */
export function installSketchDashes() {
  if (installed) return;
  installed = true;
  Hooks.on("refreshDrawing", (drawing, flags) => {
    try {
      if (!flags?.refreshShape || !drawing?.shape || !dashedLayerOf(drawing.document)) return;
      const doc = drawing.document, g = drawing.shape, S = canvas?.dimensions?.size ?? 100;
      const ring = drawingOutline(doc.shape);
      if (ring.length < 3) return;
      // Foundry drew a solid outline: draw the fill again without it, then the dashes
      g.clear();
      if (doc.fillType) {
        g.lineStyle({ width: 0 });
        g.beginTextureFill(drawing._getFillStyle());
        g.drawPolygon(ring.flat());
        g.endFill();
      }
      g.lineStyle({ width: doc.strokeWidth, color: doc.strokeColor, alpha: doc.strokeAlpha });
      for (const [a, b] of dashPath(ring, S * DASH.on, S * DASH.off)) { g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); }
      g.line?.reset?.();
    } catch (e) { console.warn(`${MODULE_ID} | sketch dashes`, e); }
  });
}
