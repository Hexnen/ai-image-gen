// UX phase 4: the remembered description per document, shared with the generate dialog (same client storage key, same
// rememberDescription rule: generate-dialog.mjs F15). Client-only (localStorage): no document write, nothing for players.
import { MODULE_ID } from "../constants.mjs";
import { rememberDescription } from "../generate-choices.mjs";

const DESC_KEY = `${MODULE_ID}.descriptions`;
const load = () => { try { return JSON.parse(localStorage.getItem(DESC_KEY)) ?? {}; } catch { return {}; } };

/** The remembered description of a document ("" when none). */
export const descriptionOf = (uuid) => { const r = load()[uuid]; return String((typeof r === "string" ? r : r?.t) ?? "").trim(); };

/** Remember (or with "" forget) a description; the generate dialog opens with it next time. */
export function saveDescription(uuid, text) {
  try { localStorage.setItem(DESC_KEY, JSON.stringify(rememberDescription(load(), uuid, text))); } catch { /* storage unavailable */ }
}
