# Bugfix L: leftovers of the UX rebuild (agent bfl, 2026-11-26)

Base: ai-gen HEAD d0346ca, TH HEAD 8745b8d. Nothing committed. No paid calls; no keys used or printed (OpenAI/Gemini keys
on lane 1 are empty; the only "send" buttons were never pressed; the plan confirm was cancelled).

| # | Item | Result | Verified |
|---|------|--------|----------|
| 1 | Tier-table selects cut long default labels | fixed | live (1400 px, en + pl) |
| 2 | Hub limit fields do not follow outside changes | fixed | live + node |
| 3 | Dead keys window, stale strings | fixed (one part refuted, see below) | node + live (link target) |
| 4 | Plan job labels frozen in the planning language | fixed | node + live (pl labels) |
| 5 | One-stage plan says "stage by stage" | fixed | node + live (pl confirm) |
| 6 | Square token gets "1536×1024 would be cheaper" | fixed | live + node |
| 7 | TH meter per-image check = dearest image | fixed (real per-request check) | node |
| 8 | Light-theme contrast | fixed (all measured text now >= 4.5:1) | live audit + screenshots |

## 1. Tier table
- Re-confirmed: a cell is ~140 px wide at 1400 px, so "Default: Nano Banana 2 Lite" did not fit.
- Fix: the closed select says only "Default" / "Domyślnie" (`AIIMG.Tiers.DefaultShort`). The full "Default: <model>" text is
  the option's `title`. A new line under the selects (`[data-role=what]`, `.aiimg-hub-tierwhat`) names what the cell
  uses in full and wraps, e.g. "Nano Banana 2 Lite · 1K" or "type's model · type's own". It updates live when a select changes.
- Live: no select overflows (`scrollWidth > clientWidth` = 0) on the OpenAI and Gemini panels, in en and pl.
- Screenshot: `dev/screenshots/bugfix/L-01-tier-table-gemini-1400.jpg`, `L-08-hub-tiers-light.jpg`.

## 2. Hub limit fields
- New `HubApp#syncLimit(key)`, driven by `updateSetting` / `createSetting` hooks for `limit.*` and `usage`.
- An untouched field shows the new value, and the form baseline moves with it, so the hub is not marked dirty. A field
  the GM is typing in is left as typed. The meter follows the main field and the new spend.
- The decision lives in the pure `syncedLimitText({typed, shown, next})` in `hub-model.mjs`, tested in `dev/test-hub-model.mjs`.
- Live:
  - The GM typed 65 into Monthly, then Monthly was set to 80 and Daily to 7 from outside. Monthly stayed 65, Daily showed 7, and the meter read "$0.15 of $65.00 … today of $7.00".
  - After a re-render, outside changes to an untouched form updated the fields, and `isDirty()` stayed false.
- Screenshot: `L-02-limit-typed-kept-daily-synced.jpg`.

## 3. Dead code and stale strings
- **Keys window:** `ApiKeysApp` and `templates/keys.hbs` are removed, along with two CSS lines used only by that template.
  - A grep of every module in Data/modules found nothing outside ai-gen that opens `ApiKeysApp` or imports keys-app.
  - Every caller uses `api.openKeys()` / `openKeys()`, which stays as the shim to the hub's Start tab.
  - The hub's key helpers stay in `keys-app.mjs`.
- **Removed unused keys (en + pl):**
  - `AIIMG.Keys.Title/Save/Saved/MenuName/MenuLabel/MenuHint`
  - `AIIMG.Controls.Batches`, `AIIMG.Controls.Log`
- **`AIIMG.Enhance.Err.model` text: refuted as stated.**
  - The en text already pointed at "settings → Advanced".
  - What was stale was the button beside it: "Open API keys", which opened the keys on Start.
  - Now a model error shows "Open Advanced settings" / "Otwórz ustawienia zaawansowane" (`AIIMG.Enhance.OpenAdvanced`). It opens the hub on Advanced with the enhance-model field focused (live: focus landed on `moinens-ai-gen.enhance.model`).
  - Key errors still open the keys (`scripts/enhance/ui.mjs`).
- **pl "Batch" leftovers, now "partia":**
  - `AIIMG.Gen.VersionsNote.one/many`
  - `AIIMG.History.Source.batch`
  - `AIIMG.Pick.ParkedNote` ("po wysłaniu partii")
- **"wand": kept.** Those strings describe the description-enhance button, which still is a wand
  (`fa-wand-magic-sparkles` in `enhance/ui.mjs`). Decision 17 changed only the sheet-header icon.
- **No other en/pl string** mentions the keys window or Partie/Log toolbar buttons. TH pl has no "batch".

## 4. Plan labels in the rendering language
- Specs and jobs may now carry `labelKey` + `labelData`. A data value `{i18n, raw, lower}` is localized too, for example
  the quality word.
- Implementation:
  - `cleanSpec`, `newPlan` and `markSent` keep them (`labelRef` in `plan.mjs`).
  - `jobLabel(job, game.i18n)` renders them on the board plan list and in the Pracownia plan rows.
  - It falls back to the stored `label`, so old plans still show.
- Owners set them: ai-gen columns (`aigen-columns.mjs`) and TH (`expr/readiness.mjs`, anchor / expressions / strip / pose).
- The quality word is now localized too: pl "jakość wysoka" instead of "jakość high".
- Test: `dev/test-readiness.mjs` (planned in pl, stored as JSON, read back in en and pl; fallbacks; markSent).
- Live (pl): "Wzorzec · jakość wysoka", "Miny · 8 × mina (średnia)".

## 5. One-stage plan text
- `planTextKeys(stages)` in `plan.mjs` picks `AIIMG.Plan.Confirm.TextOne.*` / `AIIMG.Plan.StartedOne.*` (new, en + pl) for a
  single stage. More than one stage keeps "stage by stage".
- Test: `dev/test-readiness.mjs`.
- Live (pl, 4 anchors): "Plan zrobi 4 rzeczy w jednym etapie: wszystkie ruszają od razu. …". The dialog was cancelled and no plan was created.

## 6. Cheaper-frame tip
- Found in `ref-convert.mjs costBreakdown` (calls `image-cost.mjs cheaperSize`). New option `keepAspect` drops the tip.
- Where it applies:
  - The generate dialog passes it for an Actor whose target is token or both (one image used as the token).
  - The type editor passes it for a token sub-type (`isTokenKey`).
- A square portrait still gets the tip ("if the frame allows it"). There the GM chose the frame and may change it.
- Test: `dev/test-ref-convert.mjs`.
- Live (Atom Eve): portrait shows the 13% tip; token and both show none.
- Screenshot: `L-06-token-dialog-no-wide-tip.jpg`.

## 7. TH money meter per-image check
- Now a real per-request check, like the send:
  - ai-gen `walletState` accepts `order.requests: [{cost, count, batch}]` (`ui-kit/wallet.mjs`, `orderBlock`).
  - The per-image and batch-size limits are checked per request: one image = request cost / count, which is what `reserveBudget` checks for a partia.
  - The daily and monthly limits are checked on the whole order.
  - Without `requests`, the meter checks as before.
- TH `orderOf(est, {batch, depthBatch})` (`expr/kit.mjs`) lists the requests:
  - Partia: every part is its own partia. The strip and pose follow their own estimate's mode.
  - Teraz: every picture is its own request.
  - `perImage` stays as the fallback for an older ai-gen.
- The workshop passes the mode (`workshop.mjs`).
- What changes:
  - The meter now flags the batch-size limit, which it never checked before.
  - A partia whose average fits is no longer flagged because of its dearest member.
- Prices are still TH's own (calibrated) estimates; ai-gen re-estimates at send time, as before.
- Tests: `dev/test-ui-kit.mjs` (ai-gen), `dev/test-expr-kit.mjs` (TH).

## 8. Light-theme contrast
- Measured live with the new `dev/contrast-audit.mjs` (`auditAll()`):
  - WCAG AA, with the opacity of every ancestor counted.
  - The parchment counts as its darkest pixel (203,201,189).
  - Windows covered: the generate dialog (portrait and token, all details open), every hub tab, Pracownia (3 views), the board, and the board's plan list.
- Failures found and fixed:
  - **Sticky run footer and drawer were see-through.** Foundry's `--background` is `url(../ui/parchment.jpg)`, which a module stylesheet resolves to `modules/moinens-ai-gen/ui/…` (404). The run footer drew over the dialog's text. They now get the parchment by a path relative to `module.css`.
  - **Kit state colours.** In the light theme they were 3.2–3.8:1 under the pill tint. New light tones: ok #0f421d, info #123f6b, warn #5c3200, error #7a1713. The pill tint is 9%, and muted text is 80% (was 60%).
  - **"Not used" cells on the board.** They were dimmed with opacity .6 (2:1). They are now italic and regular weight.
  - **Segmented choices.** The dark theme's 25% black backing turned the parchment grey (prices 3.9:1). It is 5% in the light theme.
  - **Tier warning.** It was #ee9b3a on parchment (1.35:1); it is now #5c3200-range (#6e3c00).
  - **White text on the accent** (hub nav, hub provider switch, filters, drawer tab, wand hover, board "Fill gaps", Pracownia primary/count). #c9593f gave 4.2:1 in both themes. A new `--aiimg-fill` (accent mixed with 18% black) gives 5.8:1.
  - **Other light-theme text colours** in module / readiness / pracownia CSS moved to the same darker tones.
- After the fixes: 0 failures in every audited window in the light theme. In the dark theme, 0 failures except Foundry's own hover style on the board's "Show plan" button (the mouse rested on it; core CSS, not ours).
- Not covered live: the TH workshop's own CSS (only its kit meter is ai-gen's), and Pracownia/board rows in error or approval states (none in the world). Their colours use the same fixed variables.
- Screenshots: `L-08-dialog-light-footer.jpg`, `L-08-board-light.jpg`, `L-08-board-plan-light.jpg`, `L-08-hub-tiers-light.jpg`.

## Tests
- All 56 ai-gen `dev/test-*.mjs` pass.
- All 25 TH `dev/test-*.mjs` pass, except the skipped crowd-live, perf and player tests.
- An earlier run hit 3 failures in TH `test-spectacle.mjs`. They came from another agent's in-progress spectacle edits, not from files of this task, and they pass in the final run.

## Live test bookkeeping
- Lane 1 (127.0.0.11:30001), user claude, world invincible, at 1400×900. One tab, closed at the end. The slot and lease are released, and the server is left running as found.
- Restored: limits (daily 5, monthly 50), tiers `{}` (never saved), core uiConfig (dark/dark), client language en. Usage is unchanged.
- No plan was created, the hub was closed with discard, and the dialogs were closed without running.
- Seen but not touched: the board meter said "Stopped by the batch-size limit" for a 9-cell plan (batch size 50). This is the whole-plan count from the H-03 work of another agent; please check that it is intended.

## Files
- **ai-gen:**
  - Scripts:
    - `scripts/keys-app.mjs`, `scripts/hub-app.mjs`, `scripts/hub-model.mjs`, `scripts/enhance/ui.mjs`
    - `scripts/ref-convert.mjs`, `scripts/generate-dialog.mjs`, `scripts/config-app.mjs`, `scripts/ui-kit/wallet.mjs`
    - `scripts/readiness/plan.mjs`, `runner.mjs`, `plan-engine.mjs`, `board-app.mjs`, `aigen-columns.mjs`
  - Templates: `templates/hub.hbs`; deleted `templates/keys.hbs`.
  - Styles: `styles/module.css`, `ui-kit.css`, `readiness.css`, `pracownia.css`.
  - Lang: `lang/en.json`, `lang/pl.json` (key parity kept).
  - Tests: `dev/test-hub-model.mjs`, `test-readiness.mjs`, `test-ref-convert.mjs`, `test-ui-kit.mjs`.
  - New tool: `dev/contrast-audit.mjs`.
- **TH:** `scripts/expr/kit.mjs`, `scripts/expr/readiness.mjs`, `scripts/expr/workshop.mjs`, `dev/test-expr-kit.mjs`.
