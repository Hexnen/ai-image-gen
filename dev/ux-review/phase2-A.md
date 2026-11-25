# Phase 2, part A: settings hub, config window, tiers contract (agent p2a)

Findings covered: F21 (one settings hub), F5 (one main budget), N6 (tier contract), F26 (copy / apply to group / starters).
Nothing is committed (the orchestrator commits).

## What changed (files)

New:
- `scripts/tiers.mjs`: the contract for agent B. `tierChoice(kind, tier, { base, overrides })` returns `{provider, model, quality, imageSize?, thinkingLevel?, source}`.
  - Defaults per tier:
    - Szkic = cheapest model of the type's provider, low.
    - Dobra = the type's model, medium.
    - Najlepsza = best model, high.
  - The world setting `tiers` (an override per kind/tier, edited in Zaawansowane) wins over the defaults.
  - Also exports `KINDS`, `kindOfTypeKey`, `normalizeTierOverrides`, `tierTable`, `TIER_SETTING`.
- `scripts/hub-app.mjs` + `templates/hub.hbs`: the "Moinens AI Gen: settings" window. It has four sections:
  - Start: steps plus keys with the free check.
  - Budżet: the monthly limit, spend, and log and batch links. The other limits sit under "Additional limits".
  - Typy obrazów: the list of types; each opens the editor.
  - Zaawansowane: the tier table, the Talking Heads per-run cap, and every other setting in groups.
  - The window is one form with one Save button. Sections switch without a re-render, and arrow keys move along the tabs.
  - `HubApp.open({tab, focus})` and `HubApp.openLimits(which)`. `api.openHub` and `api.openLimits` are set on `aiImageGen.ready`.
- `scripts/hub-model.mjs` (pure): groups, budget view, limit targets, tier form → overrides, start steps.
- `templates/key-rows.hbs`: the key rows partial, shared by the hub and the old keys window.
- `dev/test-tiers.mjs` (9 tests) and `dev/test-hub-model.mjs` (11 tests).

Changed:
- `scripts/settings.mjs`:
  - Registers the world setting `tiers`.
  - `moveSettingsToHub()` sets `config:false` on every world setting of the module that was in Foundry's list. Values and keys are unchanged, so no migration is needed.
  - The client setting `parallaxFxDeviceOff` stays in Foundry's list, because players need it.
- `scripts/keys-app.mjs`:
  - Key helpers are exported (`keyFieldsContext`, `checkKeyInto`, `saveKeysFromForm`, …).
  - The settings menu is now the single "hub" button.
  - `openKeys()` opens the hub at Start. `ApiKeysApp` is kept and still renders (checked live).
- `scripts/limits.mjs`: `openLimitSettings(which)` opens the hub at Budżet and focuses that limit. "Additional limits" opens for daily and per-request.
- `scripts/config-ui-model.mjs`: `CONFIG_PARTS`, `applyParts`, `diffParts`, `siblingTypes`, `STARTERS`, `startersFor`, `applyStarter`, `diffSnippets`.
- `scripts/config-app.mjs` + `templates/config.hbs`:
  - Header buttons "Copy from type…" and "Apply to group…". Both show a live "What changes" list before you confirm.
  - A "Starter templates" box appears for a type that has never been saved (except the AI tile and virtual types).
- Shared files, small insertions only:
  - `scripts/module.mjs`: a toolbar tool "Settings" (opens the hub).
  - `lang/en.json` and `lang/pl.json`:
    - New keys under `AIIMG.Controls.Hub`, `AIIMG.Hub.*`, `AIIMG.Tiers.*`, `AIIMG.Copy.*` (Polish plurals one/few/many/other) and `AIIMG.Starter.*`.
    - Pointers in `OutOff`, `Gen.LimitsNoAccess`, `Est.Source` and pl `Enhance.Err.model` now name the new place.
  - `styles/module.css`: appended `.aiimg-hub-*`, `.aiimg-edit-*`, `.aiimg-starters*` and `.aiimg-copy*`.

Phase 0 check: the config window already had the sticky Save/Reset footer and the Depth basic/advanced split, so I changed nothing there.

## Verified live (lane 1, GM, fake key, every outside request stubbed; 0 requests got out)

Screenshots are in `dev/screenshots/phase2/`.
- A-01: Foundry's module settings list shows only the hub button plus the device-off client setting.
- A-02, Start:
  - The free key check with a fake key returns the "auth" message.
  - A save with nothing changed says "Nothing changed".
- A-03, Budżet:
  - Saving 60 and reverting to 50 works.
  - `openLimitSettings("perRequest")` opens "Additional limits" and focuses the field.
- A-04: Typy obrazów list.
- A-05, tier table:
  - An override saves and `tierChoice` reads it.
  - "Reset to defaults" works after its confirmation.
- A-06: Advanced groups. `tileFadeSeconds` and `optimizeImages` save and revert.
- Talking Heads cap: writing 0 into `moinens-talking-heads.genPrefs.cap` and then 1 again works, and the other prefs are kept.
- A-07: the item starter fills the prompt, 1024 size and 256 webp transparent, and marks the type unsaved.
- A-08: Copy from type changes the draft only.
- A-09: Apply to group saved 6 item types.
- A-10: a second run shows the overwrite warning.
  - All test saves were reset afterwards. Only `invincible.Actor.superhero` is configured, as before.
- A-11 to A-16: Polish pass. Hub Start, Budżet, Advanced and the tier table; the copy dialog with Polish quotes „…” and plurals; the config window with starters.
  - After this pass I fixed a Polish hint text and the label line-height. Those two edits were not reloaded and re-shot.
- The old keys window still renders 4 key rows. `api.openHub`, `api.openLimits` and `api.openKeys` exist.

All `node dev/test-*.mjs` pass (49 files), including key parity in test-migrate-id.

## Only by tests / not verified

- Talking Heads itself was not opened. TH's calls into ai-gen (`openLimitSettings`, `openKeys`, the API) keep their signatures and were checked live through ai-gen. TH was not edited.
- The tier table is not used by the generate window yet; agent B wires `tierChoice` into it.
- Headless Edge sometimes drew the hub as a 200x52 box at 0,0 after a viewport resize. It did not happen when opened normally. I believe it is a headless artifact; a real window was not checked.
- No player-side check of the hub. Its settings menu is `restricted`, and the toolbar tool is GM-only like the other tools.

## Not done

- "Typy obrazów" lists the types and opens the existing editor; the editor is not embedded in the hub.
- `ApiKeysApp` is kept but nothing opens it anymore. It can be deleted later.
- The en text of `AIIMG.Enhance.Err.model` is unchanged; only pl was re-pointed.

## Provisional decisions

- The monthly limit is the one main limit. Daily, per-request and batch size are under "Additional limits" (closed by default; opened when a LimitError points at one).
- Tier defaults per provider:

  | Provider | Draft (Szkic) | Best (Najlepsza) |
  |---|---|---|
  | OpenAI | 2.5 Flare / low | 2.6 Sunburst / high |
  | Gemini | flash-lite 1K minimal | 3 Pro 2K |
  | OpenRouter | gemini-3.1-flash-lite | gpt-image-2.6-sunburst |

  - A tier never switches provider on its own; an override can.
- Depth "Dobra" keeps the type's saved quality instead of medium, because the owner tuned depth to low.
- The TH cap stays in TH's own per-browser setting (default 1, 0 = off). The hub only edits it, so nothing is migrated.
- Starter prompts are in English, like the existing default prompts.
- Apply to group saves into the other types at once (after the confirmation that lists every change). Copy from type only changes the editor draft, so you save it yourself.
