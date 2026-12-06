// API keys of the GM (W5-F, bughunt-2 #1), edited in the hub's Start section. The four key settings and the builder pre-warm are client-scope
// settings registered with `config: false`: v14's Configure Settings hides only WORLD settings from players (`restricted`
// does nothing for client settings), so a `config: true` key would show up, in clear text, in every player's settings
// window. They are edited in the hub (hub-app.mjs) instead: a settings menu registered with `restricted: true` (hidden from users without
// SETTINGS_MODIFY), password inputs (masked, with a show toggle), and a GM check before every render.
// W6-H: the keys are saved in the GM-only world store (key-store.mjs / key-vault.mjs), so they follow the GM to any browser.
// The old client copies (`<module>.apiKey.<p>` in localStorage) are never cleared or overwritten from here; a provider
// whose client copy differs from the world store is marked as a conflict (names only, never values).

import { MODULE_ID, PROVIDER_IDS } from "./constants.mjs";
import { checkApiKey } from "./key-check.mjs";
import { vaultKey, vaultStatus, saveVault } from "./key-vault.mjs";
import { probeKey, canProbe } from "./key-probe.mjs";
import { HubApp } from "./hub-app.mjs";
import { settingGet } from "./sync/settings.mjs";

/** client settings edited here (order = order in the window) */
export const KEY_SETTINGS = Object.freeze([...PROVIDER_IDS.map((p) => `apiKey.${p}`), "apiKey.anthropic", "apiKey.runware"]);
const PREWARM = "build.prewarm";

const has = (key) => game.settings.settings.has(`${MODULE_ID}.${key}`);
const get = (key) => settingGet(key, undefined);
const providerOf = (key) => key.replace(/^apiKey\./, "");
/** the value this browser uses (world store or its client copy) */
const keyValue = (key) => vaultKey(providerOf(key));

// bugfix L-3: the old stand-alone keys window (ApiKeysApp + templates/keys.hbs) is gone; nothing opened it any more
// (every "API keys" button and api.openKeys() lead to the hub's Start section). What stays here are the key rows the hub
// renders, their reveal / free check / save helpers, the settings-menu registration and the openKeys() shim.

/** UX phase 2: the key rows of the hub's Start section. `idBase` makes the input ids unique. */
export function keyFieldsContext(idBase) {
  const show = game.i18n.localize("AIIMG.Keys.Show");
  const status = vaultStatus();
  const conflicts = new Set(status.conflicts);
  const keys = KEY_SETTINGS.filter(has).map((key) => {
    const cfg = game.settings.settings.get(`${MODULE_ID}.${key}`);
    const value = String(keyValue(key) ?? "");
    return {
      name: key,
      provider: providerOf(key),
      canCheck: canProbe(providerOf(key)),
      id: `${idBase}-${key.replace(/\W/g, "-")}`,
      label: game.i18n.localize(cfg?.name ?? key),
      hint: cfg?.hint && cfg.hint !== "AIIMG.Settings.ApiKey.Hint" ? game.i18n.localize(cfg.hint) : "",
      value,
      filled: !!value.trim(),
      // W6-B: a stored key that still has a visible non-ASCII character (saved before the check) is flagged
      bad: !checkApiKey(keyValue(key)).ok,
      // W6-H: this browser's client copy differs from the world store (this browser uses its own copy)
      conflict: conflicts.has(providerOf(key))
    };
  });
  const prewarm = has(PREWARM) ? {
    name: PREWARM,
    id: `${idBase}-prewarm`,
    label: game.i18n.localize("MAIG.Settings.Build.Prewarm.Name"),
    hint: game.i18n.localize("MAIG.Settings.Build.Prewarm.Hint"),
    checked: get(PREWARM) !== false
  } : null;
  const storeNote = !status.loaded ? game.i18n.localize("AIIMG.KeyStore.NotLoaded")
    : status.migration === "failed" ? game.i18n.localize("AIIMG.KeyStore.MigrateFailed") : "";
  return {
    keys, prewarm, show, storeNote,
    checkLabel: game.i18n.localize("AIIMG.Keys.Check"),
    checkTip: game.i18n.localize("AIIMG.Keys.CheckTip"),
    badText: game.i18n.localize("AIIMG.Keys.NonAscii"),
    conflictText: game.i18n.localize("AIIMG.KeyStore.Conflict")
  };
}

/** eye button: show / hide one key (the input stays a password input otherwise) */
export function revealKey(root, target) {
  const input = root?.querySelector(`input[name="${CSS.escape(target.dataset.target ?? "")}"]`);
  if (!input) return;
  const reveal = input.type === "password";
  input.type = reveal ? "text" : "password";
  target.setAttribute("aria-pressed", String(reveal));
  target.classList.toggle("fa-eye", !reveal);
  target.classList.toggle("fa-eye-slash", reveal);
}

/**
 * UX F5: free key check. Checks the value in the field now (saved or not) with one free listing GET (models list /
 * key info), never a generation. The result goes next to the field; the key is never shown or logged.
 */
export async function checkKeyInto(root, target) {
  const name = target.dataset.target ?? "";
  const provider = providerOf(name);
  const input = root?.querySelector(`input[name="${CSS.escape(name)}"]`);
  const out = root?.querySelector(`[data-role="check-${CSS.escape(provider)}"]`);
  if (!input || !out || target.disabled) return;
  target.disabled = true;
  out.hidden = false;
  out.dataset.state = "busy";
  out.textContent = game.i18n.localize("AIIMG.Keys.Checking");
  let res;
  try { res = await probeKey(provider, input.value); }
  catch { res = { state: "unknown" }; }
  finally { target.disabled = false; }
  const label = game.i18n.localize(game.settings.settings.get(`${MODULE_ID}.${name}`)?.name ?? name);
  out.dataset.state = res.state;
  out.textContent = game.i18n.format(`AIIMG.Keys.Probe.${res.state}`, { status: res.status ?? "", key: label });
}

/** bughunt r5: the conflict note of a provider was rendered and its section is shown (not inside a hidden panel). */
function conflictNoteShown(form, provider) {
  const note = form?.querySelector?.(`[data-role="conflict-${CSS.escape(provider)}"]`);
  return !!note && !note.closest?.("[hidden]");
}

/**
 * Save the key fields of the hub form. Only providers whose value changed are written (the hub saves
 * other sections with the same button). Throws (names only, never values) when a key was refused or the store failed.
 * @returns {Promise<boolean>} something was saved
 */
export async function saveKeysFromForm(form, data) {
  if (!game.user?.isGM) return false;
  // W6-B: strip invisible characters of a pasted key (NBSP, zero-width, BOM, newline...); a key with a visible
  // non-ASCII character (e.g. "…") is not saved and its field is marked. The other fields are saved as usual.
  const refused = [];
  const values = {};
  const savedInputs = [];
  const conflicts = new Set(vaultStatus().conflicts);
  for (const key of KEY_SETTINGS) {
    if (!has(key) || !(key in data)) continue;
    const { key: v, ok } = checkApiKey(data[key]);
    const input = form?.querySelector?.(`input[name="${CSS.escape(key)}"]`);
    if (!ok) {
      refused.push(game.i18n.localize(game.settings.settings.get(`${MODULE_ID}.${key}`)?.name ?? key));
      input?.setAttribute("aria-invalid", "true");
      continue;
    }
    input?.removeAttribute("aria-invalid");
    if (input && input.value !== v) input.value = v;
    // bughunt r4: a field the GM did not edit (still the value it was rendered with) is not written, even when the
    // store changed meanwhile (another GM / tab saved a newer key): comparing with the live value would write the
    // stale rendered key back over it. `defaultValue` is the rendered value attribute.
    // (An untouched field still writes the cleaned form of the SAME stored key: invisible characters stripped.)
    const untouched = !!input && checkApiKey(input.defaultValue).key === v;
    const live = String(keyValue(key) ?? "");
    // a conflicting browser copy is written too (saving settles the conflict on the shown value), but an untouched
    // field only when the GM saved with the conflict note in view (bughunt r5): a hub Save from Budget / Types /
    // Advanced, or a conflict that appeared after the render, must not push this browser's old copy over the store.
    const settle = conflicts.has(providerOf(key)) && (!untouched || conflictNoteShown(form, providerOf(key)));
    if (settle || (v !== live && (!untouched || checkApiKey(live).key === v))) {
      values[providerOf(key)] = v;
      if (input) savedInputs.push([input, v]);
    }
  }
  // W6-H: to the GM-only world store (the client copies stay as they are); a failure keeps the window open
  let saved = false;
  if (Object.keys(values).length) {
    try {
      await saveVault(values); saved = true;
      // the saved value is now the field's baseline (the window may stay open after the save)
      for (const [input, v] of savedInputs) input.defaultValue = v;
    }
    catch (e) { console.warn(`${MODULE_ID} | API key store: save failed (${e?.message ?? e})`); throw new Error(game.i18n.localize("AIIMG.KeyStore.SaveFailed")); }
  }
  if (has(PREWARM) && PREWARM in data) {
    const v = !!data[PREWARM];
    if (v !== (get(PREWARM) !== false)) { await game.settings.set(MODULE_ID, PREWARM, v); saved = true; }
  }
  // throwing keeps the window open (ApplicationV2 shows the error as a notification and skips closeOnSubmit);
  // the text names the field only, never the value
  if (refused.length) throw new Error(game.i18n.format("AIIMG.Keys.NonAsciiField", { keys: refused.join(", ") }));
  return saved;
}

/** Settings menu (init): GM-only entry in Configure Settings -> this module. */
// UX phase 2 (F21): Foundry's list keeps one button, the hub (keys, budget, image types, advanced). The name stays
// registerKeysMenu because module.mjs calls it at init.
export function registerKeysMenu() {
  game.settings.registerMenu(MODULE_ID, "hub", {
    name: "AIIMG.Hub.MenuName",
    label: "AIIMG.Hub.MenuLabel",
    hint: "AIIMG.Hub.MenuHint",
    icon: "fa-solid fa-wand-magic-sparkles",
    type: HubApp,
    restricted: true
  });
}

/** F5 / phase 2: every "Klucze API" button opens the hub on its Start section (the keys live there). GM only. */
export const openKeys = () => HubApp.open({ tab: "start" });
