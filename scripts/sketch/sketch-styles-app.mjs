// 2026-12-08 the styles window of "Mapa ze szkicu" (paint window -> "Edit styles"): the GM rewrites a built-in style's text
// (Reset brings the default back) or adds / removes own styles, no code. Saved in the world setting STYLES_SETTING; the
// rules are in sketch-styles.mjs (a text equal to the default is not stored; the fixed frame around the text stays).
import { MODULE_ID } from "../constants.mjs";
import { dialogObject, esc, loc as L } from "../ui-kit/util.mjs";
import { STYLES_SETTING, OWN_MAX, TEXT_MAX, NAME_MAX, normalizeSaved, styleList, newOwnId } from "./sketch-styles.mjs";

const localizeOr = (k, f) => (game.i18n?.has?.(k) ? game.i18n.localize(k) : f);

/** The GM's style texts and own styles (world setting; {} when unreadable). Shared by the sketch window and "Generuj scenę". */
export function savedStyles() {
  try { return game.settings.get(MODULE_ID, STYLES_SETTING) ?? {}; } catch { return {}; }
}

/**
 * The paint window's style options: none ("" = the painting as before) first, then `list` (styleList); `current` (styleFor:
 * may be a recorded style no longer in the list) is added when missing, and selected.
 */
export function styleOptionsHtml(list, current, noneLabel) {
  const all = current && !list.some((s) => s.id === current.id) ? [...list, current] : list;
  const sel = current?.id ?? "";
  return [`<option value=""${sel ? "" : " selected"}>${esc(noneLabel)}</option>`,
    ...all.map((s) => `<option value="${esc(s.id)}"${s.id === sel ? " selected" : ""}>${esc(s.name)}</option>`)].join("");
}

/** One style's block of the form (built-in: name fixed, Reset; own: name field, Remove). */
export function styleBlock(s) {
  const id = esc(s.id);
  const name = s.builtin
    ? `<legend>${esc(s.name)}${s.edited ? ` <span class="hint">(${esc(L("AIIMG.Sketch.StylesEdited"))})</span>` : ""}</legend>`
    : `<legend>${esc(L("AIIMG.Sketch.StylesOwn"))}</legend><div class="form-group"><label>${esc(L("AIIMG.Sketch.StylesName"))}</label><div class="form-fields"><input type="text" name="name.${id}" maxlength="${NAME_MAX}" value="${esc(s.name)}"></div></div>`;
  const btn = s.builtin
    ? `<button type="button" data-aiimg-style-reset="${id}" style="flex:0 0 auto;width:auto"><i class="fa-solid fa-rotate-left" inert></i> ${esc(L("AIIMG.Sketch.StylesReset"))}</button>`
    : `<button type="button" data-aiimg-style-remove="${id}" style="flex:0 0 auto;width:auto"><i class="fa-solid fa-trash" inert></i> ${esc(L("AIIMG.Sketch.StylesRemove"))}</button>`;
  return `<fieldset data-aiimg-style="${id}"${s.builtin ? " data-builtin" : ""}>${name}
    <textarea name="text.${id}" rows="5" maxlength="${TEXT_MAX}">${esc(s.text)}</textarea>
    <div style="display:flex;justify-content:flex-end;margin-top:4px">${btn}</div></fieldset>`;
}

/** The form's values -> the setting ({texts, own}, cleaned by normalizeSaved). `get(name)` reads one field. */
export function readStyleForm(ids, get) {
  const texts = {}, own = [];
  for (const { id, builtin } of ids) {
    const text = get(`text.${id}`);
    if (builtin) texts[id] = text;
    else own.push({ id, name: get(`name.${id}`), text });
  }
  return normalizeSaved({ texts, own });
}

/** Open the window. @returns {Promise<boolean>} true when saved */
export async function openStyleEditor() {
  if (!game.user?.isGM) return false;
  const { DialogV2 } = foundry.applications.api;
  const list = styleList(savedStyles(), localizeOr);
  const defaults = new Map(list.filter((s) => s.builtin).map((s) => [s.id, s.defaultText]));
  const content = `<p class="hint">${esc(L("AIIMG.Sketch.StylesIntro"))}</p>
    <div class="aiimg-sketch-styles" style="max-height:60vh;overflow-y:auto">${list.map(styleBlock).join("")}</div>
    <p><button type="button" data-aiimg-style-add><i class="fa-solid fa-plus" inert></i> ${esc(L("AIIMG.Sketch.StylesAdd"))}</button></p>`;
  const result = await DialogV2.wait({
    window: { title: L("AIIMG.Sketch.StylesTitle"), icon: "fa-solid fa-palette" }, position: { width: 620 }, content, rejectClose: false,
    buttons: [
      { action: "save", label: L("AIIMG.Sketch.StylesSave"), icon: "fa-solid fa-floppy-disk", default: true, callback: (ev, b) => {
        const form = b.form;
        const ids = [...form.querySelectorAll("fieldset[data-aiimg-style]")].map((fs) => ({ id: fs.dataset.aiimgStyle, builtin: fs.hasAttribute("data-builtin") }));
        return readStyleForm(ids, (n) => form.elements[n]?.value ?? "");
      } },
      { action: "cancel", label: L("AIIMG.SceneMap.Cancel"), icon: "fa-solid fa-xmark" }
    ],
    render: (ev, dlg) => {
      const el = dlg.element, box = el.querySelector(".aiimg-sketch-styles");
      el.addEventListener("click", (e) => {
        const reset = e.target.closest?.("[data-aiimg-style-reset]"), remove = e.target.closest?.("[data-aiimg-style-remove]"), add = e.target.closest?.("[data-aiimg-style-add]");
        if (reset) { const t = el.querySelector(`textarea[name="text.${reset.dataset.aiimgStyleReset}"]`); if (t) t.value = defaults.get(reset.dataset.aiimgStyleReset) ?? ""; }
        else if (remove) remove.closest("fieldset")?.remove();
        else if (add) {
          if (box.querySelectorAll("fieldset:not([data-builtin])").length >= OWN_MAX) { ui.notifications.warn(L("AIIMG.Sketch.StylesFull")); return; }
          const id = newOwnId({ own: [...box.querySelectorAll("fieldset:not([data-builtin])")].map((f) => ({ id: f.dataset.aiimgStyle, name: "x", text: "x" })) });
          box.insertAdjacentHTML("beforeend", styleBlock({ id, name: "", text: "", builtin: false }));
          box.lastElementChild?.querySelector("input")?.focus();
        }
      });
    }
  }).catch(() => null);
  // Cancel answers "cancel" (DialogV2: `callback() ?? action`), which must never be saved as the styles: only Save's object counts
  if (!dialogObject(result)) return false;
  await game.settings.set(MODULE_ID, STYLES_SETTING, result);
  return true;
}
