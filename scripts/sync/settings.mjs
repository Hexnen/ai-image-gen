// C6 (2026-11-30), seam for moinen-sync S9 `settings`: the module's ONE way to read a setting without throwing (before
// registration, before init, in node tests) and to watch setting changes. Same behaviour as the try/catch getters and
// hand-made Hooks.on observers it replaced; at the migration stage the moinen-sync `settings` primitive replaces this file.
import { MODULE_ID } from "../constants.mjs";

/** A fallback no setting can hold: `settingGet(k, UNSET) === UNSET` means "could not be read" (skip, keep a default). */
export const UNSET = Symbol("setting unset");

/**
 * game.settings.get(ns, key), or `fallback` when that throws (not registered yet, no game). The stored value is returned
 * as is (also null / undefined): callers that want the fallback for an empty value add `?? fallback` themselves.
 * `g` = an injected game object (tests, readBuildSettings); the global `game` otherwise.
 */
export function settingGet(key, fallback, ns = MODULE_ID, g) {
  try { return (g ?? game).settings.get(ns, key); } catch { return fallback; }
}

/**
 * Watch setting changes. `match(fullKey)` gets "<namespace>.<key>" (String of the key, "" when missing).
 * world: updateSetting + createSetting (Setting documents, any client); client: clientSettingChanged (this browser).
 * fn(fullKey, info): info = {scope: "world", doc} or {scope: "client", value}. Returns off().
 */
export function watchSettings(match, fn, { world = true, client = true } = {}) {
  const ids = [];
  if (world) {
    const onDoc = (doc) => { const k = String(doc?.key ?? ""); if (match(k)) fn(k, { scope: "world", doc }); };
    ids.push(["updateSetting", Hooks.on("updateSetting", onDoc)], ["createSetting", Hooks.on("createSetting", onDoc)]);
  }
  if (client) {
    const onClient = (key, value) => { const k = String(key ?? ""); if (match(k)) fn(k, { scope: "client", value }); };
    ids.push(["clientSettingChanged", Hooks.on("clientSettingChanged", onClient)]);
  }
  return () => { for (const [h, id] of ids.splice(0)) Hooks.off(h, id); };
}
