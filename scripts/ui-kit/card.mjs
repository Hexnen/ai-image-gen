// UX phase 3 (I-13) gen kit: slot card (one image slot: portrait, token, an expression, a strip...) and the
// segmented tier / timing pickers of the generate dialog, for windows outside it.
import { esc, tr, plural, toElement, dataAttrs } from "./util.mjs";
import { statusPillHTML } from "./pill.mjs";
import { costChipHTML } from "./chip.mjs";

/**
 * A button of a card. `action` goes to data-action (the caller's ApplicationV2 actions or its own listener).
 * @typedef {{action:string, label:string, icon?:string, primary?:boolean, disabled?:boolean, title?:string,
 *   iconOnly?:boolean, data?:object}} KitAction
 */
function actionHTML(a) {
  if (!a?.action) return "";
  const icon = a.icon ? `<i class="${esc(a.icon)}" aria-hidden="true"></i>` : "";
  const text = a.iconOnly ? "" : `<span>${esc(a.label ?? "")}</span>`;
  const tip = a.title ?? (a.iconOnly ? a.label : "");
  return `<button type="button" class="aiimg-kit-btn${a.primary ? " is-primary" : ""}${a.iconOnly ? " is-icon" : ""}" data-action="${esc(a.action)}"`
    + `${dataAttrs(a.data)}${tip ? ` data-tooltip="${esc(tip)}"` : ""}${a.iconOnly ? ` aria-label="${esc(a.label ?? "")}"` : ""}`
    + `${a.disabled ? " disabled" : ""}>${icon}${text}</button>`;
}

/**
 * @param {object} p
 * @param {string} [p.img]        image path (none: an empty frame with the status icon)
 * @param {string} p.label        slot name ("Portret", "Radość")
 * @param {string} [p.sub]        second line (model, file, "3 dni temu")
 * @param {string} [p.status]     pill state (STATUS key or alias); [p.statusLabel] its word
 * @param {number|object} [p.cost] a cost chip (number or {cost, source, n, mode})
 * @param {number} [p.versions]   versions waiting / kept ("3 wersje")
 * @param {KitAction[]} [p.actions]
 * @param {boolean} [p.selected]  marked (checkbox-like selection by the caller)
 * @param {object} [p.data]       data-* on the card
 * @param {string} [p.className]
 * @returns {string} HTML
 */
export function slotCardHTML(p = {}) {
  const status = p.status ? statusPillHTML(p.status, { label: p.statusLabel, iconOnly: !!p.compact }) : "";
  const img = p.img
    ? `<img src="${esc(p.img)}" alt="" loading="lazy">`
    : `<span class="aiimg-kit-slot-empty"><i class="fa-regular fa-image" aria-hidden="true"></i></span>`;
  const versions = Number(p.versions) > 0
    ? `<span class="aiimg-kit-slot-versions">${esc(plural("AIIMG.Kit.Versions", Number(p.versions), { one: "{n} version", other: "{n} versions" }))}</span>`
    : "";
  const cost = p.cost !== undefined && p.cost !== null && p.cost !== 0 ? costChipHTML(p.cost, { showMode: true }) : "";
  const sub = p.sub ? `<span class="aiimg-kit-slot-sub">${esc(p.sub)}</span>` : "";
  const actions = (p.actions ?? []).map(actionHTML).join("");
  const cls = `aiimg-kit-slot${p.selected ? " is-selected" : ""}${p.className ? ` ${esc(p.className)}` : ""}`;
  return `<figure class="${cls}"${dataAttrs(p.data)}>`
    + `<div class="aiimg-kit-slot-img">${img}${status ? `<span class="aiimg-kit-slot-status">${status}</span>` : ""}${versions}</div>`
    + `<figcaption><span class="aiimg-kit-slot-label">${esc(p.label ?? "")}</span>${sub}${cost}</figcaption>`
    + (actions ? `<div class="aiimg-kit-slot-actions">${actions}</div>` : "")
    + `</figure>`;
}

/** Same, as an element. */
export const slotCard = (p) => toElement(slotCardHTML(p));

let seq = 0;
/**
 * Segmented choice (real radios: keyboard and screen readers), each option with a price under it.
 * Radios group by `name` within their form (or the whole document outside a form): two pickers outside a form need
 * different names.
 * @param {{name:string, label?:string, options:{id:string, label:string, price?:string, tip?:string, checked?:boolean,
 *   disabled?:boolean}[], disabled?:boolean, className?:string}} p
 * @returns {string} HTML
 */
export function choiceSegHTML(p = {}) {
  const id = `aiimg-kit-seg-${++seq}`;
  const opts = (p.options ?? []).map((o) => `<label class="aiimg-kit-seg-opt"${o.tip ? ` data-tooltip="${esc(o.tip)}"` : ""}>`
    + `<input type="radio" name="${esc(p.name)}" value="${esc(o.id)}"${o.checked ? " checked" : ""}${o.disabled || p.disabled ? " disabled" : ""}>`
    + `<span><b>${esc(o.label)}</b>${o.price ? `<small>${esc(o.price)}</small>` : ""}</span></label>`).join("");
  const label = p.label ? `<span class="aiimg-kit-seg-label" id="${id}">${esc(p.label)}</span>` : "";
  return `<div class="aiimg-kit-choice${p.className ? ` ${esc(p.className)}` : ""}" role="radiogroup"${p.label ? ` aria-labelledby="${id}"` : ""}>`
    + `${label}<div class="aiimg-kit-seg">${opts}</div></div>`;
}

/** Quality tier picker: Szkic / Dobra / Najlepsza (+ the caller's extra options), name "tier" by default. */
export function tierPickerHTML({ name = "tier", tiers = [], selected, disabled, label } = {}) {
  const word = (t) => t.label ?? tr(`AIIMG.GenUi.Tier.${t.id}`, null, { draft: "Draft", good: "Good", best: "Best" }[t.id] ?? t.id);
  return choiceSegHTML({ name, disabled, className: "aiimg-kit-tiers", label: label ?? tr("AIIMG.GenUi.Quality", null, "Quality"),
    options: tiers.map((t) => ({ ...t, label: word(t), checked: t.checked ?? t.id === selected })) });
}

/** Timing picker: Teraz / Partia, name "mode" by default; ids "fast" / "batch". */
export function whenPickerHTML({ name = "mode", fast = {}, batch = {}, selected = "fast", disabled, label } = {}) {
  return choiceSegHTML({ name, disabled, className: "aiimg-kit-when", label: label ?? tr("AIIMG.GenUi.When", null, "When"),
    options: [
      { id: "fast", label: tr("AIIMG.GenUi.Mode.fast", null, "Now"), ...fast, checked: selected === "fast" },
      { id: "batch", label: tr("AIIMG.GenUi.Mode.batch", null, "Batch"), ...batch, checked: selected === "batch" }
    ] });
}

export const tierPicker = (p) => toElement(tierPickerHTML(p));
export const whenPicker = (p) => toElement(whenPickerHTML(p));
