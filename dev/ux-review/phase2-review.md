# Phase 2 review (agent p2rev, 2026-11-25)

Subject: commit 7eb864f vs tag ux-phase1. I judged the code and lane 1 live; the authors' reports were only used to know what was claimed.

Live setup:
- Lane 1, GM "claude" at 127.0.0.11, player "Test Gracz 1" at 127.0.0.13, one tab at a time.
- The fake OpenAI key was set in client scope. An in-page fetch/XHR guard stubbed every outside request: images returned a 1x1 PNG with usage 196 tokens, everything else got a 401. No real keys were present on the lane, and none were read or shown.
- Checked in EN and PL, at 1400x900 and at 1366x768.

Screenshots are in `dev/screenshots/phase2/R-*.jpg`.

Counts: **P0 0 · P1 6 · P2 9**.

---

## P1

### R-1: The tier editor accepts any model and provider with no checks; "Szkic" can cost more than "Dobra" and need a missing key. Live
- **Repro:**
  1. Hub → Zaawansowane → tier table → Portret / Szkic = "Nano Banana 2 Lite" → Save. It saved with no warning, though there is no Gemini key.
  2. Open the generate dialog on Atom Eve.
- **Result (dialog text, EN):**
  - `Draft up to ~$0.034*` · `Good up to ~$0.014` · `Best up to ~$0.053`.
  - Block line: `No API key (Google Gemini). Open keys`, and the run button is disabled.
- **Problems:**
  - "Szkic" is now 2.4× the price of "Dobra".
  - The remembered tier puts the GM straight onto a blocked choice. The only suggested way out is to add a key, not to pick a working tier.
  - The quality select in the same table always lists OpenAI quality words (Niska…Maksymalna). For Gemini and OpenRouter models it has no effect.
- **Code:**
  - `scripts/hub-app.mjs:347-352` writes the overrides with no key, price-order or capability check.
  - `scripts/tiers.mjs:111-116` applies a provider switch for every type of that kind, whatever provider the type uses.

### R-2: "Otwórz limity" ignores which limit blocked the run. Live, R-04
- **Repro:**
  1. Set `limit.perRequest` = 0.005.
  2. Open the generate dialog on Draft / Now.
  3. The block says `Per-image limit $0.005: one image of this run may cost up to $0.007.` Click "Open limits".
- **Result:** the hub opens on Budżet with "More limits" closed (`extraOpen:false`). Focus goes to `limit.monthly`. The per-image field that blocked the run is hidden.
- **Code:**
  - `scripts/generate-dialog.mjs:814` calls `openLimitSettings()` with no argument. That covers both the block line (`info: g.limit` is built at :577 but never passed on) and the error box (`#onErrorAction` → `#doAction`).
  - `HubApp.openLimits(which)` / `limitTarget` (hub-model.mjs:58) already support this. Nothing in the dialog calls it with `which`.

### R-3: The Talking Heads cap set in the hub is silently reverted by an open TH workshop. Live
- **Repro:**
  1. Open the TH workshop for Battle Beast (`cap` = 1).
  2. Hub → Zaawansowane → Talking Heads → 3 → Save. `genPrefs.cap` = 3.
  3. In the workshop, change "Kolor klucza" to Magenta.
- **Result:**
  - `genPrefs.cap` is back to 1.
  - The workshop's own cap field still showed 1 the whole time.
- **Impact:** the reverse case loosens a money guard. Set 0.5 in the hub, then touch any workshop option, and the cap goes back to 1.
- **Code:**
  - `scripts/hub-app.mjs:354-361` writes the setting.
  - TH `scripts/expr/workshop.mjs:676` `savePrefs(this.prefs)` writes the whole in-memory object back.
  - Neither side listens for the other's change.
- After the test I restored TH prefs to their original values.

### R-4: "Wygeneruj więcej" after a partial failure shows fewer versions and a lower price than it then makes and charges. Code only
- **The dialog:** the Teraz run passes `regenerate: () => generateCandidates(..., { count, ... })` with the original `count` and no `regenerateInfo` (`scripts/generate-dialog.mjs:726-729`).
- **The pick window:** it computes the label from `regenEstimate(candidates)`, which uses `count = list.length`, the successful candidates only, and their average actual cost (`scripts/pick-logic.mjs:14-20`).
- **Example:** a Gemini or OpenRouter run of 3 versions with 1 failure shows "Generate 2 more · ~$X(2)". Clicking it sends 3 requests and reserves and charges 3.
- **Scope:** this is from phase 0, but it breaks the "one price everywhere" goal phase 2 was meant to close. Gemini/OpenRouter partial failures are the only path. OpenAI sends one request with `n`, so all versions fail or succeed together.

### R-5: The tier table rows "Kafelek AI", "Mapa głębi" and "Inne moduły" do nothing. Code + live R-05
- `tierChoice` is called only by `generate-dialog.mjs` (`grep tierChoice scripts`). The generate dialog only opens for Actor/Item/Macro types, so the kinds `tile`, `depth` and `other` (Talking Heads, Sketch Reveal) never reach it.
- The GM gets 18 selects that save, show a "changed" badge, and change no run.
- The "Dobra keeps the type's quality for depth" rule (tiers.mjs:35) is also dead.
- **What the GM may think:** that depth maps or TH expressions now use a cheaper model.

### R-6: One tier click (or a remembered tier) hides the type's own tuned settings, and later edits to the type no longer apply in the dialog. Live
- **Repro:**
  1. Atom Eve (superhero portrait type, owner-tuned to 2.5 Sunburst / low) opened on "Custom".
  2. Click Draft. "Custom" disappears from the row (`generate-dialog.mjs:315` only lists `custom` while it is the current tier).
  3. Run. Then reopen the dialog.
- **Result:** it starts on Draft (`*` on `Draft up to ~$0.007`) and "Custom" is not offered.
- **Why:** `initialChoices` lets a remembered tier win over the type match (`generate-choices.mjs:45`).
- **Consequence:**
  - The type's saved model and quality are now bypassed on every run from this browser. Draft/Best ignore the type's model entirely, and Good forces medium.
  - If the GM edits the type in the editor, the dialog keeps running the remembered tier.
  - The only way back is to pick the exact model and quality by hand in "Więcej opcji". Nothing says that clearing this is possible.

---

## P2

### R-7: Two prices: the pick "Again" button vs the dialog button. Live, R-03
- This confirms the author's note.
- **Live values:** dialog `Generate now · up to ~$0.007` (Draft / Now). Preview window `Again (~$0.006)` and `#1 · $0.006`.
- **Why they differ:** "Again" takes the average actual cost of the first run (`pick-app.mjs:88` → `regenEstimate`). The limit check for "Again" reserves the $0.0066 table/learned estimate (`executeGeneration` → `estimateFast`).
- **Consequence:** with less than $0.007 left, "Again" shows a price that fits, then gets a limit refusal.

### R-8: The dialog's block line stays stale after the limit is fixed. Live
- **Repro:** follow R-2, set per-image back to 1 in the hub and Save.
- **Result:** the still-open dialog keeps `Per-image limit $0.005 …` and the run button stays disabled until something re-renders it.
- **Why:** there is no `updateSetting` / `onChange` hook to re-render the dialog.

### R-9: The hub has no unsaved-changes guard, and an empty limit field gives mixed messages.
- **No guard (code):** `hub-app.mjs` has no close guard, unlike the type editor (phase 0 F7). Edits typed in any section are lost silently on close.
- **Empty field (live):**
  1. Empty "Monthly budget".
  2. The live line says `Spent $0.15. No monthly limit.`
  3. Save says `Nothing changed.` and 50 stays.
- So the preview and the save disagree.

### R-10: Wording that points to places that no longer exist.
- **Live, PL:** Ctrl+Enter with no Anthropic key gives `Brak klucza API Anthropic. Dodaj go w oknie Klucze API.` That window is gone; the keys are now in the hub's Start section.
- **Same stale pointer elsewhere, en+pl:** `AIIMG.Gen.NoKey`, `AIIMG.Test.WhyNoKey`, `AIIMG.BatchNoKey`, `AIIMG.Err.key.Hint`, `AIIMG.Enhance.Err.no-key`, `AIIMG.Enhance.Err.auth`.
- **en `AIIMG.Enhance.Err.model`:** still says "Fix the id in the settings".
- **`AIIMG.Hub.Step.generateText`:** says to click "the wand next to the image". The new phase-2 entry is a picture icon in the title bar, and on Invincible sheets the title bar already holds two other wands: Pixel VFX, and chargen with the same `fa-wand-magic-sparkles` icon (R-02).

### R-11: Polish and English text.
- **Batch has four names:**
  - "Taniej, później" (dialog), and its button says "Do kolejki".
  - "Wsadowo" (`AIIMG.Copy.ModeBatch`).
  - "Partie w toku" (hub).
  - "Batch (pół ceny…)" in the TH workshop.
- **`AIIMG.GenUi.Run.batchApply`:** "wstawi się sam w ciągu 24 h, z Cofnij" reads oddly. Suggest "…; można cofnąć".
- **en:** "Discard all 1 version(s)?" in the pick confirmation.

### R-12: Other modules' title-bar buttons appear on ai-gen's Generate and Preview windows. Live, R-03
- **What shows:** both windows get Character generator, Team & base, AI builder, and on the preview also Pixel VFX.
- **Why:** they expose `this.document` (the actor), and those modules decorate any ApplicationV2 with a document.
- **Impact:** clutter, plus a chance of launching the chargen or AI builder from inside the generate dialog. This is older than phase 2, but phase 2 aims to cut the dialog's load.

### R-13: On OpenRouter, "Szkic" is not cheaper than "Dobra". Code only
- **Draft:** `google/gemini-3.1-flash-lite-image` and **Good:** the type's model (default `google/gemini-nano-banana-2.1`). Both are estimated at $0.08 (`openrouterEstimate`), and quality is not sent to OpenRouter. So the two tiers cost the same.
- **Best:** `openai/gpt-image-2.6-sunburst`, estimated at $0.25.
- **Effect:** "Szkic" there is a different model, not a cheaper one.

### R-14: Money precision differs side by side.
- Hub Budżet shows `Today $0.042` next to `This month $0.15` and `Spent $0.15 of $50.00`. `fmtMoney` uses 3 decimals below $0.10.
- Seen live, R-01 and R-04.

### R-15: Ctrl+Enter in the description runs the Claude "enhance" (a paid Anthropic call when a key exists), not the main button.
- Live: the no-key message appeared. Known to the author (F16).
- Many users expect Ctrl+Enter to run the dialog's main action. Enter inserts a newline, which is fine, and Esc closes the window as in Foundry.

---

## Checked and OK

- **Foundry settings list:** only the "Open settings" hub menu and the client setting `parallaxFxDeviceOff` remain (live, GM).
- **Settings menu while the hub is open:** clicking it does not create a second hub (live).
- **Hub at 1366x768 (EN and PL):**
  - Sections switch without losing other sections' edits.
  - The tier table saves and resets (live).
  - The long "Zaawansowane" list scrolls, and the footer Save stays visible.
- **Generate dialog:**
  - Tier, timing and button prices agree with each other and with the limit check for the run itself. Batch uses the same table and learned estimate (`tableEstimate` = `estimateBatchCost`).
  - The request carried `gpt-image-2.5-flare / low / 1024x1024 / n=1` for Draft.
  - Teraz opened the preview, and Discard asked first with the cost (live).
  - At 1366x768 with "Więcej opcji" and the prompt open, the window fits and the priced button stays visible (R-06).
- **Header entry:**
  - The visible picture icon and the header-menu entry are both on the Invincible actor sheet, and the menu entry opens the dialog (live).
  - For the player Test Gracz 1, on an owned actor there is no ai-gen header button, no ai-gen toolbar group, `HubApp.open` returns null, and `api.openHub` is undefined (live).
- **Talking Heads:**
  - The workshop opens and renders through `api.openWorkshop`.
  - `api.estimateGeneration({typeKey:"moinens-talking-heads.expression"})` returns a full estimate.
  - TH types get no starter templates (live).
  - TH does not call `openLimitSettings` / `openKeys` (grep).
- **Hub and key fields:** the hub form's key fields (`apiKey.*`, no module prefix) are not written by the generic settings loop (hub-app.mjs:335-336), so the keys only go through `saveKeysFromForm`.

## Side effects on lane 1
- These were restored:
  - usage (day $0.03633 / month $0.1449555)
  - `tiers` = {}
  - `limit.perRequest` = 1
  - TH `genPrefs`
  - the GM client's language (en), fake key removed, `dialogPrefs`/`descriptions` localStorage reset
- One mock Teraz run left a call-log row ($0.006, gpt-image-2.5-flare, Atom Eve) in the file-based log. It was not removed.
- The lane 1 server was already running and was left running. My tab is closed, and the slot and lease are released.
