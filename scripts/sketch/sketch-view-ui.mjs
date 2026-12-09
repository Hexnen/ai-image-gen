// 2026-12-09 the central-perspective rows (Lean %, Centre % across / % down) of the windows that offer that view: the sketch
// paint window (sketch-app.mjs) and "Generuj scenę" (scene-gen.mjs). Was inline in sketch-app.mjs; one copy now. Values are the
// sketch's paint view (sketch-layout.mjs normalizeView: strength / cx / cy as shares, shown in %).
// 2026-12-09: the Centre label is short ("Centre (%)"; "... % down)" wrapped alone in the 500 px windows); which box is across /
// down is said on the boxes themselves (aria-label, tooltip).
import { esc, hintTip, loc as L } from "../ui-kit/util.mjs";
import { STRENGTH_RANGE } from "./sketch-layout.mjs";

/**
 * The two rows for view `v` ({strength, cx, cy}), side by side in one line (2026-12-09: "Generuj scenę" did not fit a 1080p
 * window), their hints as (?) tooltips; the line has class `cls` (the window shows it for "perspective" only).
 */
export const perspRowsHtml = (v, cls) => `
    <div class="aiimg-pair ${cls}">
    <div class="form-group"><label>${esc(L("AIIMG.Sketch.Strength"))}${hintTip(L("AIIMG.Sketch.StrengthHint"))}</label><div class="form-fields"><input type="number" name="strength" min="${STRENGTH_RANGE[0] * 100}" max="${STRENGTH_RANGE[1] * 100}" step="1" value="${Math.round(v.strength * 100)}"></div></div>
    <div class="form-group"><label>${esc(L("AIIMG.Sketch.Centre"))}${hintTip(L("AIIMG.Sketch.CentreHint"))}</label><div class="form-fields"><input type="number" name="cx" min="0" max="100" step="1" value="${Math.round(v.cx * 100)}" aria-label="${esc(L("AIIMG.Sketch.CentreX"))}" data-tooltip="${esc(L("AIIMG.Sketch.CentreX"))}"><input type="number" name="cy" min="0" max="100" step="1" value="${Math.round(v.cy * 100)}" aria-label="${esc(L("AIIMG.Sketch.CentreY"))}" data-tooltip="${esc(L("AIIMG.Sketch.CentreY"))}"></div></div>
    </div>`;

/** The rows' values as view fields (shares; normalizeView cleans them up). */
export const perspIn = (f) => ({ strength: Number(f.strength?.value) / 100, cx: Number(f.cx?.value) / 100, cy: Number(f.cy?.value) / 100 });
