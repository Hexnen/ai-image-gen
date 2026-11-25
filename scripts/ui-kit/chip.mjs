// UX phase 3 (I-13, I-6) gen kit: cost chip. One price (the amount the limits check, from gen-rules / estimateInfo),
// how sure it is (learned from the log, or the cautious price table) and when it runs (Teraz / Partia).
import { fmtMoney } from "../gen-rules.mjs";
import { esc, tr, toElement } from "./util.mjs";
import { normalizeOrder } from "./wallet.mjs";

/** "do ~$0.040": the one price, an upper estimate (it is what the limits compare). "?" when unknown. */
export function priceText(cost, decimals) {
  const v = Number(cost) || 0;
  if (!(v > 0)) return "?";
  return tr("AIIMG.Kit.UpTo", { usd: fmtMoney(v, decimals) }, "up to ~{usd}");
}

/** Where the number comes from, said honestly: "z 14 ostatnich takich" / "z cennika (ostrożnie)". "" when unknown. */
export function sourceText(est) {
  const o = normalizeOrder(est);
  if (o.source === "learned" && o.n > 0) return tr("AIIMG.Kit.Src.learned", { n: o.n }, "from the last {n} like it");
  if (o.source === "table") return tr("AIIMG.Kit.Src.table", null, "from the price list (cautious)");
  return "";
}

/** "Teraz" / "Partia" (the dialog's own words for the timing). */
export function modeText(mode) {
  if (mode === "batch") return tr("AIIMG.GenUi.Mode.batch", null, "Batch");
  if (mode === "fast") return tr("AIIMG.GenUi.Mode.fast", null, "Now");
  return "";
}

const MODE_ICON = { fast: "fa-solid fa-bolt", batch: "fa-solid fa-clock" };

/**
 * @param {number|{cost:number, source?:"learned"|"table", n?:number, mode?:"fast"|"batch", count?:number}} est
 * @param {{showMode?:boolean, showSource?:boolean, decimals?:number, className?:string, label?:string}} [o]
 *   showSource: the source as visible text (default: only in the tooltip); label: text before the price
 * @returns {string} HTML
 */
export function costChipHTML(est, o = {}) {
  const e = normalizeOrder(est);
  const price = priceText(e.cost, o.decimals);
  const src = sourceText(e);
  const mode = o.showMode === false ? "" : modeText(e.mode);
  const tipParts = [
    tr("AIIMG.Kit.ChipTip", null, "Upper estimate: the budget limits check this same amount."),
    src ? `${tr("AIIMG.Kit.Source", null, "Source")}: ${src}` : "",
    mode ? `${tr("AIIMG.GenUi.When", null, "When")}: ${mode}` : ""
  ].filter(Boolean);
  const cls = `aiimg-kit-chip${o.className ? ` ${esc(o.className)}` : ""}`;
  const icon = mode ? `<i class="${MODE_ICON[e.mode]}" aria-hidden="true"></i>` : "";
  const modeHtml = mode ? `<span class="aiimg-kit-chip-mode">${icon}${esc(mode)}</span>` : "";
  const lab = o.label ? `<span class="aiimg-kit-chip-label">${esc(o.label)}</span>` : "";
  const srcHtml = o.showSource && src ? `<span class="aiimg-kit-chip-src">${esc(src)}</span>` : "";
  return `<span class="${cls}" data-source="${e.source || "none"}" data-mode="${e.mode || "none"}" data-tooltip="${esc(tipParts.join(" · "))}">`
    + `${modeHtml}${lab}<span class="aiimg-kit-chip-price">${esc(price)}</span>${srcHtml}</span>`;
}

/** Same, as an element. */
export const costChip = (est, o) => toElement(costChipHTML(est, o));
