// What the GM chose last time in the generate dialog (client storage), per image type. Shared with the runs that must
// follow the same choices (the Gotowość board's columns).
import { MODULE_ID } from "./constants.mjs";

const PREFS_KEY = `${MODULE_ID}.dialogPrefs`;

export const loadPrefs = () => {
  try { return JSON.parse(localStorage.getItem(PREFS_KEY)) ?? {}; } catch { return {}; }
};
export const savePrefs = (p) => {
  try { localStorage.setItem(PREFS_KEY, JSON.stringify({ ...loadPrefs(), ...p })); } catch { /* storage unavailable */ }
};
/** UX phase 2: what was used last time for one image type (tier, timing, versions, a custom model). */
export const typePrefs = (key) => loadPrefs().byType?.[key] ?? {};
export const saveTypePrefs = (key, p) => {
  if (!key) return;
  const all = loadPrefs().byType ?? {};
  savePrefs({ byType: { ...all, [key]: { ...(all[key] ?? {}), ...p } } });
};
/** The character sheet goes with a run of this type unless the GM switched it off in the dialog. */
export const sheetWanted = (key) => typePrefs(key).sheetRef !== false;
