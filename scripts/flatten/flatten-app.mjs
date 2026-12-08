// Flatten window (GM): what the flattening of the viewed level would do, then Flatten / Restore / Cancel. A small DialogV2 like the
// scene tools' windows (scene/scene-buttons.mjs); the work is flatten-flow.mjs, the progress a Foundry progress notification.
import { MODULE_ID } from "../constants.mjs";
import { esc, fmtSafe as F, loc as L } from "../ui-kit/util.mjs";
import { KEEP_REASONS } from "./flatten-core.mjs";

const errText = (e) => {
  const k = e?.code ? `AIIMG.Flatten.Err.${e.code}` : "";
  return k && game.i18n.has(k) ? L(k) : F("AIIMG.Flatten.Failed", { error: esc(e?.message ?? e) });
};

function progressNote(message) {
  try {
    const n = ui.notifications.info(message, { progress: true });
    if (typeof n?.update === "function") return n;
  } catch { /* older notifications */ }
  return { update: () => {} };
}

/** The window's body for a plan (flatten-flow planFlatten). */
export function planHtml(p) {
  const rows = [];
  rows.push(`<p><strong>${esc(L("AIIMG.Flatten.Level"))}:</strong> ${esc(p.level?.name ?? "")}</p>`);
  rows.push(`<p>${esc(F("AIIMG.Flatten.Bake", { n: p.bake.length }))}</p>`);
  const keep = KEEP_REASONS.filter((r) => p.keep[r]).map((r) => `${esc(L(`AIIMG.Flatten.Why.${r}`))} ${p.keep[r]}`);
  if (keep.length) rows.push(`<p>${esc(L("AIIMG.Flatten.Keep"))} ${keep.join(", ")}</p>`);
  rows.push(`<p>${esc(F("AIIMG.Flatten.Size", { w: p.geo.W, h: p.geo.H }))}</p>`);
  if (p.geo.size.shrunk) rows.push(`<p class="notification warning">${esc(F("AIIMG.Flatten.Shrunk", { ow: p.geo.native[0], oh: p.geo.native[1] }))}</p>`);
  if (!p.geo.hasPicture) rows.push(`<p class="notification warning">${esc(L("AIIMG.Flatten.NoPicture"))}</p>`);
  if (p.damage) rows.push(`<p class="notification warning">${esc(F("AIIMG.Flatten.Damage", { n: p.damage }))}</p>`);
  if (p.under && !p.underLayers) rows.push(`<div class="form-group"><label class="checkbox"><input type="checkbox" name="under"> ${esc(F("AIIMG.Flatten.Live", { n: p.under }))}</label></div>`);
  if (p.record) rows.push(`<p class="notification info">${esc(F("AIIMG.Flatten.Again", { n: p.record.n ?? 1 }))}</p>`);
  rows.push(`<p class="hint">${esc(L("AIIMG.Flatten.Hint"))}</p>`);
  return `<div class="aiimg-flatten">${rows.join("")}</div>`;
}

/** Open the window for the viewed scene. @returns {Promise<object|null>} the run's / restore's result, null when cancelled */
export async function openFlatten({ scene = globalThis.canvas?.scene } = {}) {
  const Flow = await import("./flatten-flow.mjs");
  let plan;
  try { plan = Flow.planFlatten(scene); }
  catch (e) { ui.notifications.warn(errText(e)); return null; }
  const { DialogV2 } = foundry.applications.api;
  const buttons = [];
  const canRun = plan.bake.length > 0 || plan.under > 0;
  if (canRun) buttons.push({ action: "flatten", label: L("AIIMG.Flatten.Run"), icon: "fa-solid fa-layer-group", default: true,
    callback: (ev, button) => (button.form?.elements?.under?.checked ? "flattenUnder" : "flatten") });
  if (plan.record) buttons.push({ action: "restore", label: L("AIIMG.Flatten.Restore"), icon: "fa-solid fa-rotate-left", default: !canRun });
  buttons.push({ action: "cancel", label: L("AIIMG.Flatten.Cancel"), icon: "fa-solid fa-xmark", default: !buttons.length });
  const choice = await DialogV2.wait({
    window: { title: F("AIIMG.Flatten.Title", { name: scene.name }), icon: "fa-solid fa-layer-group" },
    position: { width: 460 }, rejectClose: false,
    content: planHtml(plan) + (canRun ? "" : `<p class="notification warning">${esc(L("AIIMG.Flatten.Err.noTiles"))}</p>`),
    buttons
  }).catch(() => null);
  if (choice === "flatten" || choice === "flattenUnder") return flattenWithProgress(Flow, scene, choice === "flattenUnder");
  if (choice === "restore") {
    try {
      const r = await Flow.restoreFlatten({ scene, levelId: plan.levelId });
      ui.notifications.info(F(r.bgRestored ? "AIIMG.Flatten.Restored" : "AIIMG.Flatten.RestoredTilesOnly", { tiles: r.tiles }));
      return r;
    } catch (e) { console.error(`${MODULE_ID} | flatten restore`, e); ui.notifications.error(errText(e)); return null; }
  }
  return null;
}

async function flattenWithProgress(Flow, scene, underLayers = false) {
  const note = progressNote(L("AIIMG.Flatten.S.save"));
  try {
    const r = await Flow.runFlatten({
      scene, underLayers,
      onStatus: (c, d) => {
        if (c === "draw") note.update({ message: F("AIIMG.Flatten.S.draw", { chunk: d.chunk, chunks: d.chunks }), pct: 0.8 * d.pct });
        else note.update({ message: L(`AIIMG.Flatten.S.${c}`), pct: c === "save" ? 0.85 : 0.95 });
      }
    });
    note.update({ pct: 1, message: F("AIIMG.Flatten.Done", { tiles: r.tiles, s: (r.ms / 1000).toFixed(1) }) });
    return r;
  } catch (e) {
    note.update({ pct: 1 });
    console.error(`${MODULE_ID} | flatten`, e);
    ui.notifications.error(errText(e));
    return null;
  }
}
