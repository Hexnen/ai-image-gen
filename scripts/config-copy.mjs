// Type editor (ImageConfigApp, config-app.mjs): UX phase 2 F26 dialogs: copy parts from another type, apply this type's
// parts to its group, starter templates. C7 (2026-11-30): split out of config-app.mjs; the editor's actions call these with
// the app (draft, selectedKey, isDirty, render) and its form reader.
import { safeMessage } from "./redact.mjs";
import { detectImageTypes } from "./image-types.mjs";
import { getConfig, setConfig, isConfigured, fitConfig } from "./config-store.mjs";
import * as providers from "./providers/index.mjs";
import { diffSnippets, PART_IDS, DEFAULT_PARTS, applyParts, diffParts, siblingTypes, applyStarter } from "./config-ui-model.mjs";
import { pluralForm } from "./log-logic.mjs";
import { escapeHTML as esc, loc as L } from "./ui-kit/util.mjs";

const { DialogV2 } = foundry.applications.api;

/** Localized name of a part / field / count (Polish plurals through Intl.PluralRules). */
function plural(base, n) {
  const form = pluralForm(n, game.i18n.lang, (f) => game.i18n.has(`${base}.${f}`));
  return game.i18n.format(`${base}.${form}`, { n });
}

/** One value of a changed field, short and readable ("GPT Image 2.5 Flare", "3 obrazy", "„Portret …"”). */
function fmtValue(field, v, cfg) {
  if (v === undefined || v === null || v === "") return "—";
  switch (field) {
    case "provider": return providers.PROVIDERS[v]?.label ?? String(v);
    case "model": return providers.listModels(cfg?.provider).find((m) => m.id === v)?.label ?? String(v);
    case "quality": return game.i18n.has(`AIIMG.Quality.${v}`) ? L(`AIIMG.Quality.${v}`) : String(v);
    case "transparent": case "outQualityAuto": return L(v ? "AIIMG.Copy.Yes" : "AIIMG.Copy.No");
    case "refs": return plural("AIIMG.Copy.RefsN", v.length);
    case "refPurposes": return String(v.length);
    case "depth": return L(v?.enabled ? "AIIMG.Copy.DepthOn" : "AIIMG.Copy.DepthOff");
    case "outMaxEdge": return v ? `${v} px` : L("AIIMG.Config.OutNoResize");
    case "outQuality": return `${Math.round(Number(v) * 100)}%`;
    case "defaultMode": return L(v === "batch" ? "AIIMG.Copy.ModeBatch" : "AIIMG.Copy.ModeFast");
    case "promptTemplate": { const s = String(v).replace(/\s+/g, " ").trim(); return game.i18n.format("AIIMG.Copy.Quoted", { v: s.length > 48 ? `${s.slice(0, 48)}…` : s }); }
    default: return String(v);
  }
}

/** <ul> of what changes, grouped by part ("Model i jakość: model GPT Image 2.6 Flare → GPT Image 2.5 Flare; …"). */
function changesHtml(changes, before, after) {
  if (!changes.length) return `<p class="aiimg-copy-none">${esc(L("AIIMG.Copy.NoChanges"))}</p>`;
  const byPart = new Map();
  for (const c of changes) { if (!byPart.has(c.part)) byPart.set(c.part, []); byPart.get(c.part).push(c); }
  const items = [...byPart].map(([part, list]) => {
    const fields = list.filter((c) => c.field !== "refPurposes" || list.length === 1).map((c) => {
      let [b, a] = [fmtValue(c.field, c.before, before), fmtValue(c.field, c.after, after)];
      // a long text shows the place where it differs, not just its (equal) start
      if (c.field === "promptTemplate") [b, a] = diffSnippets(c.before, c.after).map((v) => game.i18n.format("AIIMG.Copy.Quoted", { v }));
      return `${esc(L(`AIIMG.Copy.Field.${c.field}`))}: ${esc(b)} → ${esc(a)}`;
    });
    return `<li><strong>${esc(L(`AIIMG.Copy.Part.${part}`))}</strong>: ${fields.join("; ")}</li>`;
  });
  return `<ul class="aiimg-copy-changes">${items.join("")}</ul>`;
}

/** Part checkboxes (house style ticked by default). */
function partsHtml() {
  const boxes = PART_IDS.map((p) => `<label class="aiimg-copy-part"><input type="checkbox" name="part" value="${p}"${DEFAULT_PARTS.includes(p) ? " checked" : ""}> ${esc(L(`AIIMG.Copy.Part.${p}`))}</label>`);
  return `<fieldset class="aiimg-copy-parts"><legend>${esc(L("AIIMG.Copy.What"))}</legend>${boxes.join("")}</fieldset>`;
}

function checkedParts(root) {
  return [...root.querySelectorAll("input[name=part]:checked")].map((i) => i.value);
}

/** F26: "Kopiuj z typu…": take parts of another type into the editor (not saved until Save). Lists the changes live. */
export async function copyFrom(app, readForm) {
  readForm();
  const types = detectImageTypes().filter((t) => t.key !== app.selectedKey);
  if (!types.length) return ui.notifications.warn(L("AIIMG.Copy.NoOther"));
  const groups = new Map();
  for (const t of types) { const g = game.i18n.has(`DOCUMENT.${t.group}`) ? L(`DOCUMENT.${t.group}`) : t.group; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(t); }
  // the first saved type of the same group is the likely source
  const self = detectImageTypes().find((t) => t.key === app.selectedKey);
  const pick = types.find((t) => t.group === self?.group && !!t.token === !!self?.token && isConfigured(t.key)) ?? types.find((t) => isConfigured(t.key)) ?? types[0];
  const options = [...groups].map(([g, list]) => `<optgroup label="${esc(g)}">${list.map((t) =>
    `<option value="${esc(t.key)}"${t.key === pick.key ? " selected" : ""}>${esc(t.label)}${isConfigured(t.key) ? ` · ${esc(L("AIIMG.Copy.SavedTag"))}` : ""}</option>`).join("")}</optgroup>`).join("");
  const draft = app.draft;
  const preview = (root) => {
    const key = root.querySelector("select[name=source]")?.value;
    const parts = checkedParts(root);
    const after = fitConfig(applyParts(draft, getConfig(key), parts));
    const out = root.querySelector("[data-role=changes]");
    if (out) out.innerHTML = changesHtml(diffParts(draft, after, parts), draft, after);
    const btn = root.querySelector("button[data-action=apply]");
    if (btn) btn.disabled = !parts.length;
  };
  const content = `<div class="aiimg-copy">
    <div class="form-group"><label for="aiimg-copy-src">${esc(L("AIIMG.Copy.From"))}</label><div class="form-fields"><select id="aiimg-copy-src" name="source">${options}</select></div></div>
    ${partsHtml()}
    <p class="aiimg-copy-h">${esc(L("AIIMG.Copy.WillChange"))}</p>
    <div data-role="changes" aria-live="polite"></div>
    <p class="hint">${esc(L("AIIMG.Copy.NotSaved"))}</p></div>`;
  const res = await DialogV2.wait({
    window: { title: game.i18n.format("AIIMG.Copy.Title", { type: self?.label ?? "" }), icon: "fa-solid fa-copy" },
    position: { width: 520 },
    content,
    render: (event, dialog) => {
      const root = dialog.element;
      preview(root);
      root.querySelectorAll("select[name=source], input[name=part]").forEach((i) => i.addEventListener("change", () => preview(root)));
    },
    buttons: [
      { action: "apply", label: L("AIIMG.Copy.Apply"), icon: "fa-solid fa-copy", default: true,
        callback: (event, button) => ({ key: button.form.elements.source.value, parts: checkedParts(button.form) }) },
      { action: "cancel", label: L("AIIMG.Config.Cancel"), icon: "fa-solid fa-xmark" }
    ],
    rejectClose: false
  });
  if (!res?.key || !res.parts?.length) return;
  const after = fitConfig(applyParts(app.draft, getConfig(res.key), res.parts));
  if (!diffParts(app.draft, after, res.parts).length) return ui.notifications.info(L("AIIMG.Copy.NoChanges"));
  app.draft = Object.assign(app.draft, after);
  app.render();
  ui.notifications.info(L("AIIMG.Copy.Done"));
}

/**
 * F26: "Zastosuj do grupy…": write parts of this type (as it is in the editor) to its sibling types (same group, same
 * kind). Saves them at once; the dialog lists every type and what changes in it before anything is written.
 */
export async function applyGroup(app, readForm) {
  readForm();
  const types = detectImageTypes();
  const self = types.find((t) => t.key === app.selectedKey);
  const sibs = siblingTypes(types, app.selectedKey);
  if (!sibs.length) return ui.notifications.warn(L("AIIMG.Copy.NoSiblings"));
  const source = fitConfig({ ...app.draft });
  const dirty = app.isDirty();
  const plan = (root) => {
    const parts = checkedParts(root);
    const chosen = new Set([...root.querySelectorAll("input[name=target]:checked")].map((i) => i.value));
    return sibs.filter((t) => chosen.has(t.key)).map((t) => {
      const before = getConfig(t.key);
      const after = fitConfig(applyParts(before, source, parts));
      return { t, before, after, changes: diffParts(before, after, parts), saved: isConfigured(t.key) };
    });
  };
  const preview = (root) => {
    const rows = plan(root);
    const changing = rows.filter((r) => r.changes.length);
    const out = root.querySelector("[data-role=changes]");
    if (out) out.innerHTML = changing.length
      ? changing.map((r) => `<details class="aiimg-copy-type"><summary><strong>${esc(r.t.label)}</strong> · ${esc(plural("AIIMG.Copy.ChangesN", r.changes.length))}${r.saved ? ` · <em>${esc(L("AIIMG.Copy.Overwrites"))}</em>` : ""}</summary>${changesHtml(r.changes, r.before, r.after)}</details>`).join("")
      : `<p class="aiimg-copy-none">${esc(L("AIIMG.Copy.NoChanges"))}</p>`;
    const warn = root.querySelector("[data-role=overwrite]");
    if (warn) warn.hidden = !changing.some((r) => r.saved);
    const btn = root.querySelector("button[data-action=apply]");
    if (btn) {
      btn.disabled = !changing.length;
      const span = btn.querySelector("span") ?? btn;
      span.textContent = changing.length ? plural("AIIMG.Copy.ApplyN", changing.length) : L("AIIMG.Copy.Apply");
    }
  };
  const targets = sibs.map((t) => `<label class="aiimg-copy-part"><input type="checkbox" name="target" value="${esc(t.key)}" checked> ${esc(t.label)}</label>`).join("");
  const content = `<div class="aiimg-copy">
    <p>${esc(game.i18n.format("AIIMG.Copy.GroupLead", { type: self?.label ?? "" }))}</p>
    ${dirty ? `<p class="aiimg-warn" role="status"><i class="fa-solid fa-circle-info" aria-hidden="true"></i> ${esc(L("AIIMG.Copy.GroupDirty"))}</p>` : ""}
    ${partsHtml()}
    <fieldset class="aiimg-copy-parts"><legend>${esc(L("AIIMG.Copy.Targets"))}</legend>${targets}</fieldset>
    <p class="aiimg-copy-h">${esc(L("AIIMG.Copy.WillChange"))}</p>
    <div data-role="changes" aria-live="polite"></div>
    <p class="aiimg-warn" data-role="overwrite" role="status" hidden><i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i> ${esc(L("AIIMG.Copy.OverwriteWarn"))}</p></div>`;
  let rows = null;
  const ok = await DialogV2.wait({
    window: { title: game.i18n.format("AIIMG.Copy.GroupTitle", { type: self?.label ?? "" }), icon: "fa-solid fa-people-group" },
    position: { width: 560 },
    content,
    render: (event, dialog) => {
      const root = dialog.element;
      preview(root);
      root.querySelectorAll("input[name=part], input[name=target]").forEach((i) => i.addEventListener("change", () => preview(root)));
    },
    buttons: [
      { action: "apply", label: L("AIIMG.Copy.Apply"), icon: "fa-solid fa-check", default: false,
        callback: (event, button) => { rows = plan(button.form).filter((r) => r.changes.length); return true; } },
      { action: "cancel", label: L("AIIMG.Config.Cancel"), icon: "fa-solid fa-xmark", default: true }
    ],
    rejectClose: false
  });
  if (ok !== true || !rows?.length) return;
  let done = 0;
  const failed = [];
  for (const r of rows) {
    try { await setConfig(r.t.key, r.after); done++; }
    catch (e) { failed.push(`${r.t.label}: ${safeMessage(e.message)}`); }
  }
  if (done) ui.notifications.info(plural("AIIMG.Copy.AppliedN", done));
  if (failed.length) ui.notifications.error(failed.join(" · "));
  app.render();
}

/** F26: a starter template into the editor of a fresh type (prompt, size, saved file); Save keeps it. */
export function starter(app, readForm, target) {
  readForm();
  app.draft = Object.assign(app.draft, fitConfig(applyStarter(app.draft, target.dataset.id)));
  app.render();
}
