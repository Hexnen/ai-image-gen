// 2026-12-09 the central-perspective rows (Lean %, Centre % across / % down) of the windows that offer that view: the sketch
// paint window (sketch-app.mjs) and "Generuj scenę" (scene-gen.mjs). Was inline in sketch-app.mjs; one copy now. Values are the
// sketch's paint view (sketch-layout.mjs normalizeView: strength / cx / cy as shares, shown in %).
// 2026-12-09: the Centre label is short ("Centre (%)"; "... % down)" wrapped alone in the 500 px windows); which box is across /
// down is said on the boxes themselves (aria-label, tooltip).
import { esc, loc as L } from "../ui-kit/util.mjs";
import { STRENGTH_RANGE } from "./sketch-layout.mjs";

/** The two rows for view `v` ({strength, cx, cy}); each row has class `cls` (the window shows them for "perspective" only). */
export const perspRowsHtml = (v, cls) => `
    <div class="form-group ${cls}"><label>${esc(L("AIIMG.Sketch.Strength"))}</label><div class="form-fields"><input type="number" name="strength" min="${STRENGTH_RANGE[0] * 100}" max="${STRENGTH_RANGE[1] * 100}" step="1" value="${Math.round(v.strength * 100)}"></div><p class="hint">${esc(L("AIIMG.Sketch.StrengthHint"))}</p></div>
    <div class="form-group ${cls}"><label>${esc(L("AIIMG.Sketch.Centre"))}</label><div class="form-fields"><input type="number" name="cx" min="0" max="100" step="1" value="${Math.round(v.cx * 100)}" aria-label="${esc(L("AIIMG.Sketch.CentreX"))}" data-tooltip="${esc(L("AIIMG.Sketch.CentreX"))}"><input type="number" name="cy" min="0" max="100" step="1" value="${Math.round(v.cy * 100)}" aria-label="${esc(L("AIIMG.Sketch.CentreY"))}" data-tooltip="${esc(L("AIIMG.Sketch.CentreY"))}"></div><p class="hint">${esc(L("AIIMG.Sketch.CentreHint"))}</p></div>`;

/** The rows' values as view fields (shares; normalizeView cleans them up). */
export const perspIn = (f) => ({ strength: Number(f.strength?.value) / 100, cx: Number(f.cx?.value) / 100, cy: Number(f.cy?.value) / 100 });
