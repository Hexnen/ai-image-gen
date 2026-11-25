// UX phase 3 (I-6) gen kit: the money meter ("Portfel"). Spent this month / committed in running jobs / this order,
// against the ONE main limit, with the estimate's source said honestly. No limit is a neutral state, not a warning.
import { fmtMoney } from "../gen-rules.mjs";
import { esc, tr, toElement } from "./util.mjs";
import { walletState } from "./wallet.mjs";
import { priceText, sourceText } from "./chip.mjs";

/**
 * Budget figures (spent, limit, left): always cents, so "$50.00" never reads as fifty thousand in Polish (hub R-14);
 * a non-zero amount under half a cent shows as "<$0.01", not "$0.00". The order's own price keeps its precision.
 */
export const budgetMoney = (v) => (Number(v) > 0 && Number(v) < 0.005 ? `<${fmtMoney(0.01, 2)}` : fmtMoney(v, 2));

const LIMIT_EN = { daily: "daily", monthly: "monthly", perRequest: "per-image", batchSize: "batch-size" };

/** A walletState() result, or its input (then it is computed here). */
const asState = (s) => (s && typeof s === "object" && s.bar && "hasCap" in s ? s : walletState(s ?? {}));

/**
 * The meter's words, pure (tested in node): every line the HTML shows.
 * @returns {{title:string, sum:string, legend:{key:string, text:string, tip:string}[], note:string, noteTone:string,
 *   source:string, day:string, aria:string}}
 */
export function meterText(input, { title, money, showDay = false } = {}) {
  const s = asState(input);
  const m = typeof money === "function" ? money : budgetMoney;
  const o = s.order;
  const t = title ?? (s.main === "daily"
    ? tr("AIIMG.Kit.Wallet.Today", null, "Today")
    : tr("AIIMG.Kit.Wallet.Month", null, "This month"));
  const sum = s.hasCap
    ? tr("AIIMG.Kit.Wallet.SumCap", { spent: m(s.spent), cap: m(s.cap) }, "{spent} of {cap}")
    : m(s.spent);
  const legend = [{ key: "spent", text: tr("AIIMG.Kit.Wallet.Spent", { v: m(s.spent) }, "spent {v}"),
    tip: tr("AIIMG.Kit.Wallet.SpentTip", null, "Booked: real costs of finished requests.") }];
  if (s.committed > 0) legend.push({ key: "committed", text: tr("AIIMG.Kit.Wallet.Committed", { v: m(s.committed) }, "in progress {v}"),
    tip: tr("AIIMG.Kit.Wallet.CommittedTip", null, "Reserved estimates of batches still running and requests in flight. They are booked when the results arrive; the limits already count them.") });
  if (o.cost > 0) legend.push({ key: "order", text: tr("AIIMG.Kit.Wallet.Order", { v: priceText(o.cost) }, "this order {v}"),
    tip: tr("AIIMG.Kit.ChipTip", null, "Upper estimate: the budget limits check this same amount.") });

  let note = "";
  let noteTone = "muted";
  const other = s.block && s.block.which !== s.main ? s.block : null;
  if (!s.hasCap) {
    note = s.main === "daily"
      ? tr("AIIMG.Kit.Wallet.NoCapDay", null, "No daily limit")
      : tr("AIIMG.Kit.Wallet.NoCap", null, "No monthly limit");
  } else if (s.used >= s.cap) {
    note = tr("AIIMG.Kit.Wallet.Reached", null, "Limit reached"); noteTone = "error"; // before this order: say so, not "over by"
  } else if (o.cost > 0) {
    if (s.over > 0) { note = tr("AIIMG.Kit.Wallet.OrderOver", { v: m(s.over) }, "This order would go {v} over the limit"); noteTone = "error"; }
    else { note = tr("AIIMG.Kit.Wallet.After", { v: m(s.after) }, "{v} left after this order"); noteTone = s.state === "warn" ? "warn" : "muted"; }
  } else {
    note = tr("AIIMG.Kit.Wallet.Left", { v: m(s.remaining) }, "{v} left"); noteTone = s.state === "warn" ? "warn" : "muted";
  }
  if (other && !(s.over > 0)) {
    note = tr("AIIMG.Kit.Wallet.OtherLimit", { limit: tr(`AIIMG.Kit.Limit.${other.which}`, null, LIMIT_EN[other.which] ?? other.which) },
      "Stopped by the {limit} limit");
    noteTone = "error";
  }
  const source = o.cost > 0 ? sourceText(o) : "";
  const day = s.main === "daily" ? ""
    : s.day.cap !== null ? tr("AIIMG.Kit.Wallet.Day", { spent: m(s.day.spent), cap: m(s.day.cap) }, "today {spent} of {cap}")
      : showDay ? tr("AIIMG.Kit.Wallet.DayNoCap", { spent: m(s.day.spent) }, "today {spent}") : "";
  const aria = [t, sum, ...legend.slice(1).map((l) => l.text), note].filter(Boolean).join(", ");
  return { title: t, sum, legend, note, noteTone, source, day, aria };
}

/**
 * @param {object} input  walletState() result or its input ({usage, limits, committed, order})
 * @param {{compact?:boolean, line?:boolean, title?:string, limitAction?:string, limitLabel?:string, className?:string,
 *   money?:(v:number)=>string, showDay?:boolean}} [o]  money: own formatter (default fmtMoney with shared decimals);
 *   showDay: today's spend even without a daily limit
 *   compact: footer layout (thin bar, one line); line: ONE row (title + sum, bar, note; legend in the bar's tooltip,
 *   no source line: for crowded action bars, R-14); limitAction: a data-action for a small "Zmień limit" link button
 *   (shown when the order is over a limit or there is none to see); the caller wires the action
 * @returns {string} HTML
 */
export function moneyMeterHTML(input, o = {}) {
  const s = asState(input);
  const x = meterText(s, { title: o.title, money: o.money, showDay: o.showDay });
  const cls = `aiimg-kit-meter${o.compact || o.line ? " is-compact" : ""}${o.line ? " is-line" : ""}${o.className ? ` ${esc(o.className)}` : ""}`;
  const seg = (k) => (s.bar[k] > 0 ? `<span class="aiimg-kit-meter-seg" data-seg="${k}" style="width:${s.bar[k]}%"></span>` : "");
  // line: the legend is folded into the bar's tooltip (the aria label already carries it)
  const barTip = o.line ? ` data-tooltip="${esc(x.legend.map((l) => l.text).join(" · "))}"` : "";
  const bar = s.hasCap
    ? `<div class="aiimg-kit-meter-bar" role="img" aria-label="${esc(x.aria)}"${barTip}>${seg("spent")}${seg("committed")}${seg("order")}</div>`
    : "";
  const legend = x.legend.map((l) => `<li data-seg="${l.key}" data-tooltip="${esc(l.tip)}">${esc(l.text)}</li>`).join("");
  const link = o.limitAction && (s.state === "over" || x.noteTone === "error")
    ? ` <button type="button" class="aiimg-kit-link" data-action="${esc(o.limitAction)}">${esc(o.limitLabel ?? tr("AIIMG.Kit.Wallet.ChangeLimit", null, "Change the limit"))}</button>`
    : "";
  const src = x.source && !o.line ? `<span class="aiimg-kit-meter-src">${esc(x.source)}</span>` : "";
  const day = x.day ? `<span class="aiimg-kit-meter-day">${esc(x.day)}</span>` : "";
  return `<div class="${cls}" data-state="${s.state}" role="group" aria-label="${esc(tr("AIIMG.Kit.Wallet.Name", null, "Wallet"))}">`
    + `<div class="aiimg-kit-meter-head"><span class="aiimg-kit-meter-title">${esc(x.title)}</span><span class="aiimg-kit-meter-sum">${esc(x.sum)}</span></div>`
    + bar
    + (o.line ? "" : `<ul class="aiimg-kit-meter-legend">${legend}</ul>`)
    + `<p class="aiimg-kit-meter-note" data-tone="${x.noteTone}"><span>${esc(x.note)}</span>${link}${src}${day}</p>`
    + `</div>`;
}

/** Same, as an element. */
export const moneyMeter = (input, o) => toElement(moneyMeterHTML(input, o));
