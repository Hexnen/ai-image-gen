// C7 (2026-11-30): split out of generate-dialog.mjs (still re-exported there). Kept out of reason-text.mjs on purpose: that
// file is pure (no Foundry, node-tested) and this one needs game.i18n, the error classifier and the key redactor.
import { redact } from "./redact.mjs";
import { classifyError } from "./gen-rules.mjs";
import { loc as L } from "./ui-kit/util.mjs";

/**
 * UX F11/I-12: an error as {kind, title, hint, action, actionLabel, detail}: a localized title, one next step,
 * the raw provider text (redacted) only behind "Szczegóły". Pre-flight errors from the flow are already localized.
 */
export function describeError(e, { isGM = game.user?.isGM } = {}) {
  const { kind, action: rawAction } = classifyError(e);
  const msg = String(e?.message ?? e ?? "");
  let hint = L(`AIIMG.Err.${kind}.Hint`);
  let detail = redact(msg, 1500);
  // the keys and the limits are GM-only windows: a player gets the hint without the button
  const action = (rawAction === "openKeys" || rawAction === "openLimits") && !isGM ? "" : rawAction;
  if (kind === "limit") { hint = msg + (isGM ? "" : ` ${L("AIIMG.Gen.LimitsNoAccess")}`); detail = ""; }
  else if (kind === "key" && !isGM) hint = L("AIIMG.Err.key.HintPlayer");
  else if (kind === "other" && e?.code) { hint = msg; detail = ""; } // our own localized pre-flight message
  else if (kind === "cancelled") detail = "";
  return {
    kind, action, hint, detail, title: L(`AIIMG.Err.${kind}.Title`), actionLabel: action ? L(`AIIMG.Err.${kind}.Action`) : "",
    limitWhich: e?.info?.which ?? "" // R-2: which limit refused, for "Otwórz limity"
  };
}
