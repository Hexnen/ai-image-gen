# UX phase 2, part B (agent p2b): generate dialog + sheet header entry

Covers F14, F15, I-9, F17, N2 from proposal.md phase 2. Nothing committed (the orchestrator commits).

## What changed

| File | Change |
| --- | --- |
| `scripts/generate-choices.mjs` (new, pure) | Tier match/start logic, per-type remembered choices, remembered description per document, the run button's label/consequence keys. No Foundry globals. |
| `scripts/generate-dialog.mjs` | Dialog rebuilt around 4 visible decisions: target (Portret/Token/Oba, actors only), description, quality tier (Szkic / Dobra / Najlepsza, plus "Własne" when it applies), timing (Teraz / Taniej, później). One main button with price and consequence. Model, model quality (Gemini: image size), size, versions, transparent background, extra refs, final prompt, saved-as / estimate / budget / tokens are under a collapsed "Więcej opcji" (open state remembered). A model or quality picked there switches the tier to "Własne"; clicking a tier drops it. |
| `templates/generate.hbs` | New layout (segmented radios, `<details class="aiimg-more">`, single `data-action="run"` button). |
| `scripts/generate-flow.mjs` | `effectiveConfig(key, overrides)` (exported); `describe()` and the dialog both use it, so the price shown and the run's config are the same. `readiness(document, typeKey, overrides)` takes the run's overrides (key, batch and ref checks follow the tier's model). Old exports and signatures unchanged (TH imports this file and only uses `estimateInfo`; api.mjs, tile, depth, config-app untouched). |
| `scripts/sheet-button.mjs` | Title-bar entry on every DocumentSheetV2 (Actor/Item/Macro): a visible `fa-image` icon button with tooltip "Generuj obraz AI" next to the header menu, plus the same entry in the header menu (`getHeaderControlsApplicationV2`). Legacy v1 sheets: a header button "Obraz AI" (`getDocumentSheetHeaderButtons`). All gated by the existing `canGenerate` (GM + type known + document editable/not locked). The portrait-corner wand, history, depth, parallax and token HUD buttons are unchanged. |
| `scripts/context-menu.mjs` | No change needed (still opens `GenerateDialog.open(doc)`). |
| `styles/module.css` | Appended block "UX phase 2 (p2b)": segmented control, "Więcej opcji", accent primary button, scrolling window content with a sticky priced footer. |
| `lang/en.json`, `lang/pl.json` | 35 new keys under `AIIMG.GenUi.*` (appended), Polish plural forms for versions (one/few/many). |
| `dev/test-generate-choices.mjs` (new) | 14 tests: tier matching, start choices, batch fallback, custom memory, description memory/cap, run button, plus source contracts (one price path, one run button, header hooks, every GenUi key in en+pl). |

### Behaviour details
- **Prices:** every number (each tier, each timing, the button, the estimate line) is `estimateTotalInfo` = `estimateInfo().limit`, computed for exactly the config that tier/timing would run with (count and extra refs included) — the same amount the limits reserve. A tier shows the price of the run you would get by clicking it (in its real timing: a model without Batch shows its Teraz price).
- **Tiers:** `tierChoice(kindOfTypeKey(typeKey), tier, { base: getConfig(typeKey) })` from agent A's `scripts/tiers.mjs` (imported, not edited). The start tier is the one remembered for this image type; otherwise the tier the type's own settings already equal; otherwise "Własne" (= the type's saved settings, nothing overridden; tooltip says so).
- **Timing:** "Taniej, później" is disabled with the reason (tooltip + "nie dla tego modelu" in place of the price) when the model has no Batch API; a remembered Batch falls back to Teraz with a one-line note. Teraz keeps phase 1's preview/picker; Batch keeps auto-apply + Undo.
- **Button:** "Generuj teraz · do ~$X" + "podgląd przed wstawieniem" / "wybierzesz jedną z N wersji"; "Do kolejki · do ~$X" + "wstawi się sam w ciągu 24 h, z Cofnij" / "wybierzesz jedną z N wersji, gdy będą gotowe (do 24 h)". Disabled with the reason line + action (no key → Otwórz klucze, limit → Otwórz limity, empty description) as in phase 0.
- **Description:** remembered per document in client storage (`moinens-ai-gen.descriptions`, capped at 300 documents, no document writes), saved on run and on close after typing. Without one it starts from the document name, unless the type's prompt template already contains `{name}` (then empty, and an empty description is allowed because the prompt is not empty). A small label says "z ostatniego razu" / "na start: nazwa" until the user types.
- **Remembered per type** (`dialogPrefs.byType[typeKey]`): tier, timing, versions, custom model; saved when a run starts. Switching target (portrait ↔ token) loads that type's own choices; description and versions stay.
- Run phase 0/1 features kept: history button, Teraz cancel + elapsed, error box with one action, blockers, paste/drop refs, save ref to type, token target from HUD (`open(actor, {token})` on an open dialog still switches it to Token).

## Verified live (lane 1, world `invincible`, fake key in client scope, all outside requests caught by an in-page guard + offline stub)
- Header button present on `InvincibleActorSheet` and `InvincibleItemSheet`; header-menu entry "Generuj obraz AI" opens the item dialog (B-03, B-06).
- Dialog EN and PL (B-01, B-02, B-04, B-06, B-07): tiers with prices, Własne for a type configured off-tier (superhero token: 2.5 Sunburst low), batch disabled for 2.6 with reason, "Więcej opcji" model/quality change → Własne + note, plural "3 wersje" / "5 wersji".
- Teraz on Szkic: the (stubbed) request carried `gpt-image-2.5-flare / low / 1024x1024`; the preview window opened (B-05); discarded, nothing applied.
- Batch (Do kolejki): mock files + batches POST, record created, notification text correct; the record was removed afterwards.
- Remembered description ("z ostatniego razu") and remembered tier/timing per type after reopening; target switch loads the token type's own tier.
- No key → button off with "Brak klucza API (OpenAI). Otwórz klucze"; empty description → off with reason.
- Tall dialog: window content scrolls, priced button sticky; opening "Więcej opcji" moves the window back on screen (setPosition clamp).
- `api.generate(actor)` and the token path `GenerateDialog.open(actor, {token})` still work.
- Not seen live: legacy v1 sheet header button (no v1-sheet system in this world; covered by the source-contract test only); the context-menu entry was not clicked (file unchanged).

## Tests
`node dev/test-generate-choices.mjs` 14 passed; also re-run and passing: test-gen-rules (27), test-enhance (22), test-history (22), test-tiers (9), test-batch-outcomes (17), test-ai-tile-requests (9), test-api-exact-batch (9), test-depth-gen (7). `test-lang-expand` has no failures from my keys/files (its failures during my run were agent A's in-progress `AIIMG.Copy.*`; 0 at my last run).

## Not done / unverified / side effects
- Legacy v1 header path not exercised live (see above).
- Lane 1 side effects: one mock Teraz run added a call-log row and **$0.006 mock spend to `usage`** (day/month) in the test world; one mock batch log row. The mock batch record was removed. Fake key removed, client language back to `en`, my localStorage entries (descriptions, byType) cleared. The two older pending batch records on lane 1 (`bmwv5vh8puqjc`, `bmwv5s3zuw25u`) are not mine and were left alone. Lane 1 server was already running and left running (shared with agent A); my tab is closed, slot and lease released.
- The pick window's "Again (~$0.006)" price comes from pick-app (not my file) and can differ from the dialog's limit price ($0.007) — a remaining two-prices spot for whoever owns pick-app.
- Ctrl+Enter still runs the Claude enhance (F16), not the main button: enhance/ui.mjs is outside my files.
- TH workshop does not open this dialog (it only imports `generate-flow.mjs` for `estimateInfo`); nothing to change there.

## Provisional decisions (reversible)
1. Header icon is `fa-image` (a picture), not the module's wand: Invincible sheets already carry Pixel VFX's wand in the same title bar (F16). The portrait-corner button, context menu and HUD keep the wand.
2. Header entry is shown both as a visible icon and in the header menu (the menu is where Foundry users look; the icon is the discoverable one).
3. A type whose saved settings match no tier opens on "Własne" (its own settings), never silently on "Dobra".
4. Size and versions do not change the tier (a tier is model + quality only); they are per-run options in "Więcej opcji".
5. Remembered choices are saved when a run starts (not on every click); descriptions are saved on run and on close after typing; both in this browser only.
6. Prices on the tier/timing segments are shown (honest prices next to each decision), not only on the button.
