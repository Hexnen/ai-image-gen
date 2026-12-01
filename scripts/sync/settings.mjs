// C6 (2026-11-30) seam, stage 5 (2026-12-01): the module's ONE way to read a setting without throwing (before registration, before
// init, in node tests) and to watch setting changes.
//   settingGet: unchanged (the stored value as is, also null / undefined; the library's S9 get would give the fallback for
//               undefined, which callers here do not expect).
//   watchSettings: the world hooks and this tab's clientSettingChanged as before, PLUS (in Foundry, through the moinen-sync S9
//               `settings.watch`) a client setting changed in ANOTHER tab of this browser: Foundry fires clientSettingChanged only
//               in the writing tab (F10, bughunt R5-71); the library hears the `storage` event. Also deleteSetting (a world setting
//               reset to its default deletes the Setting document).
import { MODULE_ID } from "../constants.mjs";
import { inFoundry, syncLib } from "./lib.mjs";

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

/** fn() once the settings are registered and the library can be built (Foundry: setup), or now when that is already so. */
function afterSetup(fn) {
  const g = globalThis.game;
  if (g?.users && g?.settings?.settings?.size) { fn(); return; }
  globalThis.Hooks?.once?.("setup", fn);
}

/**
 * Watch setting changes. `match(fullKey)` gets "<namespace>.<key>" (String of the key, "" when missing).
 * world: create / update / deleteSetting (Setting documents, any client); client: clientSettingChanged (this tab) and, in Foundry,
 * a write in another tab of this browser (storage event, through the library: keys registered by setup).
 * fn(fullKey, info): info = {scope: "world", doc} or {scope: "client", value}. Returns off().
 */
export function watchSettings(match, fn, { world = true, client = true } = {}) {
  const ids = [];
  let offLib = null, dead = false;
  if (world) {
    const onDoc = (doc) => { const k = String(doc?.key ?? ""); if (match(k)) fn(k, { scope: "world", doc }); };
    ids.push(["updateSetting", Hooks.on("updateSetting", onDoc)], ["createSetting", Hooks.on("createSetting", onDoc)]);
    if (inFoundry()) ids.push(["deleteSetting", Hooks.on("deleteSetting", onDoc)]);
  }
  if (client) {
    const onClient = (key, value) => { const k = String(key ?? ""); if (match(k)) fn(k, { scope: "client", value }); };
    ids.push(["clientSettingChanged", Hooks.on("clientSettingChanged", onClient)]);
    if (inFoundry()) afterSetup(() => {
      if (dead) return;
      try {
        const keys = [...(game.settings.settings?.entries?.() ?? [])].filter(([k, c]) => c?.scope === "client" && match(String(k))).map(([k]) => k);
        if (keys.length) offLib = syncLib().settings.watch(keys, (k, value, info) => { if (info?.source === "storage") fn(String(k), { scope: "client", value }); });
      } catch (e) { console.warn(`${MODULE_ID} | settings watch (other tabs)`, e); }
    });
  }
  return () => {
    dead = true;
    for (const [h, id] of ids.splice(0)) Hooks.off(h, id);
    try { offLib?.(); } catch { /* gone */ }
    offLib = null;
  };
}
