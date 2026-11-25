# Phase 2 fixes (agent p2fix), 2026-11-25

Base: HEAD bb1cf61. Nothing is committed. All 15 findings were re-checked in the code first. None was refuted.

- Tests: all 49 `dev/test-*.mjs` in ai-gen pass, and all 23 TH dev tests pass.
- Live checks: lane 1 (GM, world `invincible`), 1400x900, in EN and PL.
  - A fake OpenAI key was used. Every outside request was stubbed.
  - The one mocked image call went to `api.openai.com/v1/images/generations` and got a stub reply. Nothing reached a real API.
- Screenshots: `dev/screenshots/phase2/F-*.jpg`.

| # | Status | Verified |
|---|---|---|
| R-1 tier editor | fixed | live + tests |
| R-2 Open limits target | fixed | live + tests |
| R-3 TH cap overwrite | fixed | live (both directions) + TH tests |
| R-4 / R-7 Again price | fixed | live + tests |
| R-5 dead tier rows | fixed (rows removed) | live + tests |
| R-6 type's own settings | fixed | live + tests |
| R-8 stale block state | fixed | live |
| R-9 unsaved guard / empty limit | fixed | live |
| R-10 stale pointers, "z Cofnij" | fixed | tests (lang) + live text |
| R-11 one Batch term, plurals | fixed | live (EN/PL) + tests |
| R-12 foreign title-bar buttons | fixed | live |
| R-13 OpenRouter Szkic price | fixed in the UI (estimates unchanged) | live + tests |
| R-14 money precision | fixed | live + tests |
| R-15 Ctrl+Enter | fixed | live + tests |

## Per finding

**R-1**
- The tier editor now has one panel per provider, switched with a provider segment. A key icon on the segment marks a provider with no key.
- Each panel:
  - offers only that provider's models;
  - offers that provider's quality field: OpenAI quality, Gemini image size, or none for OpenRouter;
  - shows a live price per cell (the same estimate the dialog uses);
  - shows "types using this provider: N";
  - shows a no-key warning;
  - shows a row warning when Draft is not cheaper than Good, or Best is not dearer.
- Storage is now `{provider: {kind: {tier: {model?, quality?|imageSize?}}}}`. A tier never switches the type's provider.
- The old phase-2 shape `{kind: {tier: {provider, model, quality}}}` is migrated in `normalizeTierOverrides`. Entries are read under their own provider.
- The dialog no longer starts silently on a remembered choice that cannot run (no key). It falls back to the type's own settings and shows a note (`GenUi.FellBack`).
- Live: the Gemini and OpenRouter panels showed the no-key warning. A saved override stored as `{openai:{portrait:{draft:{quality:"medium"}}}}` and the dialog price followed it.
- Screenshots: F-01, F-13.

**R-2**
- The block line's "Open limits" carries `data-which` and opens the hub on that limit.
- Live: with a per-image limit of $0.005, "Open limits" opened Budget with "More limits" expanded and focus in "Max cost per image". Before the fix it went to the monthly limit.
- Screenshots: F-02.

**R-3**
- The hub writes the TH cap only when it was edited in the hub (`thCapShown`).
- An untouched hub field follows TH changes live (`clientSettingChanged` → `syncThCap`).
- TH `ExpressionWorkshop.syncCap` updates the open workshop's in-memory prefs and its cap input. This is the `onChange` on `genPrefs`, a 15-line TH change.
- Live:
  - The hub saved 2. The workshop then showed 2, and a later workshop write (quality) kept 2.
  - The workshop set 3. The hub field showed 3, was not dirty, and saving the hub kept 3.

**R-4 / R-7**
- `PickApp.open` gets `regenerateInfo()`, which is asked fresh each time. It returns the count and cost from `estimateTotalInfo` for the config that is really sent, the same figure `executeGeneration` reserves. The api.mjs handoff path does the same.
- Live: the dialog showed $0.007 and "Again (~$0.007)". The card shows the actual $0.006.
- Screenshot: F-04.

**R-5**
- Tile, depth and other rows are gone: nothing read them. The dead depth "good keeps quality" rule is gone too.
- Stored overrides for those kinds are dropped on read.

**R-6**
- New tier "Own" / "Własne" (`type`). It is always present and is the default when there is no remembered choice. An old remembered "custom" with nothing set becomes "type".
- "custom" is now labelled "Manual" / "Ręczne" and only appears when something is set in "More options".
- Live: with "Own" selected, saving the type with quality High changed the dialog to "High" and $0.054 without reopening it. Restored afterwards.

**R-8**
- Open generate dialogs re-render (debounced 60 ms, description focus and caret kept) on `updateSetting`, `createSetting` and `clientSettingChanged` for `moinens-ai-gen.*`. The hub also refreshes them after saving.
- Live: raising the limit in the hub removed the block line. Setting it from code brought the line back, and restoring it removed the line again.

**R-9**
- The hub has an unsaved-changes guard on close: Save / Discard changes / Cancel. Save keeps the hub open if saving failed.
- An empty limit saves as 0 ("no limit"), matching the live preview's "No monthly limit". A non-number is rejected with a message naming the field (`cleanLimitInput`).
- Live: the guard appeared, and Save stored the change. An empty monthly limit stored 0 (restored to 50 afterwards).
- Screenshot: F-09.

**R-10**
- Every "API keys window" pointer now says "Moinens AI Gen: settings → Start" (pl "ustawienia → Start"). `Enhance.Err.model` points to "→ Advanced".
- The "wand" step now describes the picture icon in the title bar or the ⋮ menu.
- PL "z Cofnij" was rewritten.

**R-11**
- The Polish Batch term is "partia" everywhere in ai-gen: Partia, "Wyślij partię", "w partii". "Wsadowo", "tryb wsadowy" and "Taniej, później" are gone. The mode row is "Tryb" / "Mode".
- Plurals use `Intl.PluralRules` keys (one/few/many/other) for the Discard and Regenerate confirms.
- Also found live and fixed: the discard confirm for a single version said "They were never saved" and "Discard all". It now says "It was never saved…" / "Discard" (new key `Pick.DiscardMemoryNoteOne`).
- TH text was not touched; TH does not reuse these strings.
- Screenshot: F-06-11.

**R-12**
- The cause: other modules decorate any ApplicationV2 that has an `app.document`. GenerateDialog, PickApp and HistoryApp now keep the document as `this.doc`. No other module was changed.
- Live: the Generate, Preview and History title bars show only ⋮ and close. The actor sheet still has all foreign buttons (image, wand, robot, people…).

**R-13**
- The OpenRouter estimate really is the same ($0.08) for Nano Banana 2 Lite and 2.1. Gemini 1K Lite vs 2.1 differ by 0.6%.
- The estimates were not changed. Both the hub row and the dialog now say Draft costs the same as Good, using a 3% tolerance, which is the same figure once shown.
- Screenshot: F-13.

**R-14**
- Budget figures shown together all use cents. A non-zero spend under half a cent shows as "<$0.01". A 3-decimal "$50.000" would read as fifty thousand in Polish.
- The Preview window formats every figure with shared decimals (`moneyDecimals`). The pick-logic `money` is the dialog's `fmtMoney`.
- Live (PL): "Dziś $0.04, Ten miesiąc $0.15, Wydano $0.15 z $50.00, zostało $49.85."
- Screenshot: F-14.

**R-15**
- Ctrl/Cmd+Enter in the description clicks the main run button when it is enabled. The enhance shortcut is off in this window (`mountEnhance(..., shortcut:false)`). The run button has `aria-keyshortcuts`.
- Live: Ctrl+Enter sent one (stubbed) images/generations request and opened the Preview. No enhance call was made.

## Provisional decisions (for the orchestrator / user)

- "partia" is the Polish Batch term.
- The new tier labels are "Own" / "Własne" for the type's settings and "Manual" / "Ręczne" for More options.
- Tier overrides are stored per provider, with migration of the old shape.
- R-13 is handled in the UI, not by changing price estimates.
- R-12 is handled by renaming `document` to `doc` in three ai-gen windows, not by changing other modules.
- Hub budget figures use cents. Exact costs stay in the call log, the dialog and the Preview.

## Known leftovers (not fixed)

- Tier-cell selects are narrow at 1400 px, so long default labels are cut off ("Default: Nano Banar…"). The full text is in the option list.
- The hub's limit fields do not refresh when a limit is changed from outside while the hub is open. The dialog does refresh.

## Files changed

ai-gen:
- `scripts/tiers.mjs`, `scripts/hub-model.mjs`, `scripts/gen-rules.mjs`, `scripts/hub-app.mjs`
- `scripts/generate-choices.mjs`, `scripts/generate-dialog.mjs`, `scripts/enhance/ui.mjs`
- `scripts/pick-logic.mjs`, `scripts/pick-app.mjs`, `scripts/history-app.mjs`, `scripts/api.mjs`
- `templates/hub.hbs`, `templates/generate.hbs`, `styles/module.css`
- `lang/en.json`, `lang/pl.json` (key parity kept)
- Tests: `dev/test-tiers.mjs`, `dev/test-hub-model.mjs`, `dev/test-generate-choices.mjs`, `dev/test-batch-outcomes.mjs`, `dev/test-gen-rules.mjs`

TH:
- `moinens-talking-heads/scripts/expr/workshop.mjs` (`syncCap` + `onChange` on `genPrefs`)

## Test-world state

The following were restored on lane 1 to the snapshot taken before testing:
- usage, tiers, limits, `imageTypes`, TH `genPrefs`
- the OpenAI key (empty again), client language (en), `dialogPrefs`

My one mocked call-log row was removed from lane 1 `ai-image-gen/_log/2026-11.json`. The tab is closed, and the slot and lease are released. The lane 1 server was left running, as it was found.
