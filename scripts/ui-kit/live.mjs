// UX phase 3 (I-6): the money meter's input from this client's live data (Foundry only; index.mjs stays pure).
import { getUsage, committedCost } from "../limits.mjs";
import { getLimit } from "../settings.mjs";
import { LIMIT_ORDER } from "../gen-rules.mjs";
import { walletState } from "./wallet.mjs";

/** Raw limit settings (0 = none), as the limit check reads them. */
export function liveLimits() {
  const out = {};
  for (const k of LIMIT_ORDER) {
    try { out[k] = Number(getLimit(k)) || 0; } catch { out[k] = 0; }
  }
  return out;
}

/**
 * walletState for an order (number or {cost, perImage, count, mode, source, n}) with the numbers the limit check uses:
 * booked usage, the limits and committed = Fast requests in flight in this client + running batches' reserved
 * estimates (limits.mjs committedCost). `overrides` replaces any input (e.g. {limits} while a limit is being typed).
 */
export function liveWallet(order = 0, overrides = {}) {
  let usage = { day: 0, month: 0 };
  let committed = 0;
  try { usage = getUsage(); } catch { /* settings not ready */ }
  try { committed = committedCost(); } catch { /* settings not ready */ }
  return walletState({ usage, limits: liveLimits(), committed, order, ...overrides });
}
