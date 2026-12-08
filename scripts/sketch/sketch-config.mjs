// 2026-12-08 central perspective, by hand (owner: everything the sketch agent can set must stay editable by the GM in plain
// Foundry): a "Sketch height" field in the Wall, Drawing (placeholders) and Tile (flagged placeholders) settings windows. It
// edits the document's own flag (sketchWall.height / sketchObject.height, grid squares; empty = the default of its kind),
// the same one the agent's set_heights writes and readLayout reads: one source of truth, no copy. The paint mode, centre
// and lean are the scene flag VIEW_FLAG, edited in the paint window (sketch-app.mjs) and by the agent's set_paint_mode.
// Terrain likewise (set_terrain): a ground area's Elevation and Bank width (sketchObject.elevation / .slope), any
// placeholder's Ramp switch (sketchObject.ramp: auto / yes / no); empty = the default of its words. A wall's Sketch wall
// word (sketchWall.label: palisade, curtain wall…; the agent's label_walls).
import { MODULE_ID } from "../constants.mjs";
import { esc, loc as L } from "../ui-kit/util.mjs";
import { OBJECT_FLAG, WALL_FLAG, HEIGHT_MAX, ELEVATION_MAX, SLOPE_MAX, explicitHeight, explicitElevation, explicitSlope, explicitRamp, placeholderLabel, wallLabelOf, LABEL_MAX } from "./sketch-layout.mjs";

/** The flag path of a document's sketch height, or "" when the document is no part of a sketch. */
export function heightPath(doc, documentName = doc?.documentName) {
  if (documentName === "Wall") return `flags.${MODULE_ID}.${WALL_FLAG}.height`;
  if (documentName === "Drawing" || documentName === "Tile") return placeholderLabel(doc, documentName) ? `flags.${MODULE_ID}.${OBJECT_FLAG}.height` : "";
  return "";
}

/** The document's own height (squares) or null (= the default of its kind). */
export function heightOf(doc, documentName = doc?.documentName) {
  const f = documentName === "Wall" ? doc?.flags?.[MODULE_ID]?.[WALL_FLAG] : doc?.flags?.[MODULE_ID]?.[OBJECT_FLAG];
  return explicitHeight(f?.height);
}

const numberGroup = (key, name, value, min, max) => `<div class="form-group aiimg-sketch-height">
    <label>${esc(L(`AIIMG.Sketch.${key}`))}</label>
    <div class="form-fields"><input type="number" name="${name}" min="${min}" max="${max}" step="0.1" value="${value ?? ""}" placeholder="${esc(L("AIIMG.Sketch.HeightAuto"))}"></div>
    <p class="hint">${esc(L(`AIIMG.Sketch.${key}Hint`))}</p>
  </div>`;

/** The fields' HTML (inputs named by the flag paths: the sheet's own submit saves them): a wall's or thing's height; a
 *  ground area's elevation and bank width; a placeholder's ramp switch. */
export function heightField(doc, documentName = doc?.documentName) {
  const path = heightPath(doc, documentName);
  if (!path) return "";
  if (documentName === "Wall") {
    // and its run's word (palisade, curtain wall): it covers this piece and the pieces continuing it in a straight line (sketch-render.mjs wallRuns)
    const word = wallLabelOf(doc?.flags?.[MODULE_ID]?.[WALL_FLAG]?.label);
    return numberGroup("Height", path, heightOf(doc, documentName), 0, HEIGHT_MAX) + `<div class="form-group aiimg-sketch-height">
    <label>${esc(L("AIIMG.Sketch.WallWord"))}</label>
    <div class="form-fields"><input type="text" name="flags.${MODULE_ID}.${WALL_FLAG}.label" maxlength="${LABEL_MAX}" value="${esc(word)}" placeholder="palisade"></div>
    <p class="hint">${esc(L("AIIMG.Sketch.WallWordHint"))}</p>
  </div>`;
  }
  const f = doc?.flags?.[MODULE_ID]?.[OBJECT_FLAG] ?? {}, F = `flags.${MODULE_ID}.${OBJECT_FLAG}`;
  const floor = f.layer === "floor";
  const r = explicitRamp(f.ramp), opt = (v, k) => `<option value="${v}"${String(r ?? "") === v ? " selected" : ""}>${esc(L(`AIIMG.Sketch.${k}`))}</option>`;
  return (floor
    ? numberGroup("Elevation", `${F}.elevation`, explicitElevation(f.elevation), -ELEVATION_MAX, ELEVATION_MAX) + numberGroup("Slope", `${F}.slope`, explicitSlope(f.slope), 0.1, SLOPE_MAX)
    : numberGroup("Height", path, heightOf(doc, documentName), 0, HEIGHT_MAX))
    + `<div class="form-group aiimg-sketch-height"><label>${esc(L("AIIMG.Sketch.Ramp"))}</label><div class="form-fields"><select name="${F}.ramp">${opt("", "RampAuto")}${opt("true", "RampYes")}${opt("false", "RampNo")}</select></div><p class="hint">${esc(L("AIIMG.Sketch.RampHint"))}</p></div>`;
}

/** ready (GM): the field in the three settings windows (before their footer, so it shows on every tab). */
export function installHeightFields() {
  for (const [hook, cls] of [["renderWallConfig", "Wall"], ["renderDrawingConfig", "Drawing"], ["renderTileConfig", "Tile"]]) {
    Hooks.on(hook, (app, element) => {
      try {
        const doc = app.document;
        const root = element instanceof HTMLElement ? element : element?.[0];
        if (!game.user?.isGM || !doc || !root || root.querySelector(".aiimg-sketch-height")) return;
        // (an empty number input saves null and the select "" / "true" / "false": readLayout cleans both up)
        const html = heightField(doc, cls);
        if (!html) return;
        const form = root.matches?.("form") ? root : root.querySelector("form") ?? root;
        const footer = form.querySelector(":scope > footer, footer.form-footer");
        const tpl = document.createElement("template");
        tpl.innerHTML = html;
        if (footer) footer.before(tpl.content); else form.append(tpl.content);
      } catch (e) { console.warn(`${MODULE_ID} | sketch height field`, e); }
    });
  }
}
