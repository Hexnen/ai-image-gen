// ============================================================================================================
// Moinens AI Gen "gen kit" (UX phase 3, I-13 + I-6 "Portfel"). Shared look for every generation window
// (ai-gen dialog/hub/Pracownia, Talking Heads workshop). Published as `game.modules.get("moinens-ai-gen").api.ui`
// (apiVersion 2, `api.ui.version` = UI_VERSION). CSS: styles/ui-kit.css (classes `aiimg-kit-*`, Foundry theme
// variables, light + dark). Every builder has an HTML-string form (`xxxHTML`, all text escaped inside, for
// string-built renders) and a DOM form (`xxx`, returns an HTMLElement). Builders are pure except the DOM forms.
//
//   statusPill(state, {label?, title?, iconOnly?})       state: ok|missing|running|pick|warn|error|none (+ aliases:
//                                                        done, pending, failed, cancelled, ...; statusOf() maps them)
//   costChip(est, {showMode?, showSource?, label?})      est: number | {cost, source:"learned"|"table", n, mode:"fast"|"batch"}
//                                                        "do ~$0.040", the one price from gen-rules/estimateInfo().limit
//   moneyMeter(stateOrInput, {compact?, title?, limitAction?, limitLabel?})
//                                                        Portfel: spent this month / committed / this order vs the
//                                                        main (monthly) limit; "no limit" is a neutral state
//   walletState({usage, limits, committed, order, main?}) pure numbers of the meter (wallet.mjs); see its JSDoc
//   committedFromBatches(records)                        pure: running batches' reserved estimates minus booked ingest
//   slotCard({img, label, sub?, status?, statusLabel?, cost?, versions?, actions?: [{action, label, icon?,
//            primary?, disabled?, iconOnly?, data?}], selected?, data?})
//   tierPicker({name?, tiers:[{id, label?, price?, tip?, disabled?}], selected}) / whenPicker({fast, batch, selected})
//   choiceSeg({name, label?, options}) generic segmented radio group; esc(), tr(), plural() helpers
//
// Live data (Foundry only): import { liveWallet } from "./live.mjs" -> walletState with this client's usage,
// limits and committed (requests in flight + running batches: limits.mjs committedCost, what the limit check uses);
// on the API: api.ui.wallet(order). This file imports nothing Foundry-bound, so node tests can load it.
// ============================================================================================================
import { esc, tr, plural, toElement } from "./util.mjs";
import { STATUS, statusOf, statusPill, statusPillHTML } from "./pill.mjs";
import { costChip, costChipHTML, priceText, sourceText, modeText } from "./chip.mjs";
import { walletState, committedFromBatches, normalizeOrder, WALLET_MAIN, COMMITTED_STATUSES } from "./wallet.mjs";
import { moneyMeter, moneyMeterHTML, meterText, budgetMoney } from "./meter.mjs";
import {
  slotCard, slotCardHTML, choiceSegHTML, tierPicker, tierPickerHTML, whenPicker, whenPickerHTML
} from "./card.mjs";

/** Bumped when a builder's signature or markup contract changes (callers feature-detect). */
export const UI_VERSION = 1;

export {
  esc, tr, plural, toElement,
  STATUS, statusOf, statusPill, statusPillHTML,
  costChip, costChipHTML, priceText, sourceText, modeText,
  walletState, committedFromBatches, normalizeOrder, WALLET_MAIN, COMMITTED_STATUSES,
  moneyMeter, moneyMeterHTML, meterText, budgetMoney,
  slotCard, slotCardHTML, choiceSegHTML, tierPicker, tierPickerHTML, whenPicker, whenPickerHTML
};

const choiceSeg = (p) => toElement(choiceSegHTML(p));

/** The object published as api.ui (without the live `wallet`, added by module.mjs). Frozen. */
export function buildUiApi(extra = {}) {
  return Object.freeze({
    version: UI_VERSION,
    esc, tr, plural,
    STATUS, statusOf, statusPill, statusPillHTML,
    costChip, costChipHTML, priceText, sourceText,
    walletState, committedFromBatches, moneyMeter, moneyMeterHTML, meterText, budgetMoney,
    slotCard, slotCardHTML, choiceSeg, choiceSegHTML, tierPicker, tierPickerHTML, whenPicker, whenPickerHTML,
    ...extra
  });
}
