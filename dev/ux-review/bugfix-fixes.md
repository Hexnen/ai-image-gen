# Bugfix hunt: fixes (agent bff, 2026-11-26)

This report covers the fixes for all 19 findings in `bugfix-hunt.md` (6 P1, 13 P2), made on top of ai-gen HEAD f21bccc.

- **Nothing is committed** in either repo. One exception: the Talking Heads agent "intro-var" committed TH `lang/en.json` and `lang/pl.json` in 2a29e10, and that commit carried three of my keys with it: `MTH.Gen.LimitStop`, `MTH.Gen.OpenLimits` and `MTH.Gen.Notify.ThenOtherBrowser`. All other TH changes listed below are uncommitted.
- I re-confirmed every finding in the code before fixing it. None was wrong, and none had already been fixed by bugfix-L.
- Two fixes are partial: H-07 and H-16 (details below).

## Money safety and lane hygiene

**What I used on lane 1**
- Lease `-agent bff` and slot `bff --lane 1`. Both are released.
- One browser tab, now closed.
- GM: `claude` at 127.0.0.11. Player: `Test Gracz 1` at 127.0.0.13.

**No real key, no real request**
- Lane 1 has no API keys.
- A fake OpenAI key was set in client scope only. Its value was never printed or saved.
- A page guard caught every cross-origin fetch, XHR and beacon. Exactly one request was made, `POST api.openai.com/v1/images/generations` (H-01), and the guard answered it with a mock HTTP 500.
- No batch was submitted to any provider. The batch records used in testing were written straight into the world with `putBatch`.

**What I restored**
- World settings: `batch.0`, `batch.3`, `batch.30` and `batch.31`, plus `limit.daily` and `limit.batchSize`, which I changed and set back.
- Actor "Challenge": its image and its (null) ai-gen flags.
- GM-origin localStorage, including `core.language` = en, the readiness, dialog and description prefs, and `batchSeen`. Removed: `batchSecrets` and my `__bff_*` keys.
- Lane files: I deleted the 3 mock images and 2 folders I created. The `ai-image-gen` and `moinens-talking-heads` file lists now match the snapshot exactly.
- `_log/2026-11.json` and `2026-11.bak.json` are restored byte-identical (md5 `b70f09b9…`).

**One side effect of the fix itself:** the new start-up migration (H-06) strips descriptions from batch records whenever a GM loads the world. It will do that on lane 1's next GM load. That is the intended behaviour.

## Results

- **Live** = verified on lane 1, with a screenshot in `dev/screenshots/bugfix/`.
- **Tests** = a regression test now covers it.

| # | Status | Verified | Summary |
|---|---|---|---|
| H-01 | fixed | live + tests | Ponów on a failed token job reopens the dialog on Token (and the placed token) |
| H-02 | fixed | tests only | batch-size limit checked per partia, in the board meter, Uzupełnij and the send |
| H-03 | fixed | live + tests | TH workshop checks the whole run against ai-gen limits before sending |
| H-04 | fixed | live + tests | picked version copied into the type folder; old `_candidates` users get a note |
| H-05 | fixed | tests only | failures decided in a plan move to Historia |
| H-06 | fixed | live (player) + tests | descriptions, prompts and secrets kept out of `batch.<n>`; old records migrated |
| H-07 | partial | tests | honest wording when a stage is re-priced at send time |
| H-08 | fixed | live | "Jeszcze raz" checks limits up front, with Otwórz limity |
| H-09 | fixed | live | AI Tile: meter, limit check, Otwórz limity, console.warn |
| H-10 | fixed | live | Limity from a DialogV2 focuses the field |
| H-11 | fixed | live + tests | one Błędy row per TH failure, timed "partia", naming only what failed |
| H-12 | fixed | live + tests | cut-out failure shows its real reason |
| H-13 | fixed | live + tests | a 2.6 pose alone is labelled Teraz |
| H-14 | fixed | live + tests | "Poza przepisem" for columns the recipe does not make |
| H-15 | fixed | live | sticky toasts expire after 45 s; the pick toast leaves once the pick is made |
| H-16 | partial | live | the difference is explained, not removed |
| H-17 | fixed | live + tests | Cofnij for a version picked from a partia |
| H-18 | fixed | live (hub) + tests | provider name in the no-key notice; "only in this browser" in the hub |
| H-19 | fixed | code + live run | AI Tile reads the v14 Level API |

## Per finding

### P1

**H-01: fixed (live + tests).**
- The Now log row now records `target` and `tokenUuid`, and `retryTarget()` maps the row back to them.
- `GenerateDialog.open(doc, {target, token})` sets the target before the remembered choices load, so the token type's own choices are used.
- Live: a token run that failed (mock 500), then Błędy → Ponów, opened the dialog on "Token". Screenshot: `F-01-retry-token-opens-token.jpg`.
- Test: `test-history` (retryTarget) and `test-pracownia` (log row).

**H-02: fixed (tests only).**
- New `runner.planRequests()` groups jobs the way they are sent: stage | module | column | tier, with depth maps as their own partia, and each Teraz job as its own request.
- That grouping now drives the board meter, Uzupełnij, and the per-partia check at send time in plan-engine (it replaces the old `extraCount` on the whole plan sum).
- Live check not done: the lane recipes plan everything as Teraz, so there was no partia to show.
- Test: `test-plan-runner` (H-02).

**H-03: fixed (live + tests).**
- TH `kit.runBlock(ui, orderOf(est))` checks the whole run against ai-gen's live wallet. The order includes the depth partia.
- When the run does not fit:
  - Generuj is disabled, with a tooltip;
  - a warning line and the limit text appear under the estimate;
  - the meter offers "Otwórz limity";
  - `#runConfirmed` refuses before anything is sent.
- Live: daily limit $0.01 with a $0.046 pose. Screenshot: `F-03-13-th-workshop-limit-and-pose-teraz.jpg`.
- Test: `test-expr-kit`.

**H-04: fixed (live + tests).**
- `keepPicked()` copies the picked `_candidates` file into the image type's folder and applies that copy. Nothing is deleted.
- If the copy fails, the original path is used and the GM gets a warning.
- "Odrzuć wszystko" warns, as a note, when actors, tokens, tiles or items still point into that `_candidates` folder (`candidateUsers`).
- AI Tile batch picks copy into the tile folder.
- Live: the pick saved `ai-image-gen/invincible/actor-challenge/…` and the window explains the copy. Screenshot: `F-04-pick-copies-to-type-folder.jpg`.
- Test: `test-history`.

**H-05: fixed (tests only).**
- Retry, skip and cancel in a plan record a settled window on the job: `{since: sent, until: decision}`.
- Through the job source's `settled()`, `foldPlanFailures` moves the owner's failure rows for that actor in that window to Historia.
- Test: `test-pracownia` (H-05).
- Limitation: these windows disappear when a finished plan is pruned (after 3 days, or beyond 6 plans).

**H-06: fixed (live on the player + tests).**
- `batch/secrets.mjs` takes `description`, `prompt` and `secret` out of every record before it is written. The sending GM's browser keeps them in localStorage `moinens-ai-gen.batchSecrets.<world>`, capped at 64 partie and 60 days.
- At GM start-up, `migrateBatchSecrets()` strips records written before the fix.
- ai-gen side:
  - `api.submitImageBatch` items accept `secret`;
  - the batch apply handler gets `secret`, which is null in another browser.
- TH side:
  - custom clauses travel in `secret`;
  - an anchor ingested in another browser tells the GM which "then" items it could not send (`ThenOtherBrowser`).
- Live: a GM partia with a description, plus an old-style record written straight into `batch.0`. After a GM reload, the old record was stripped and its description was in the GM browser. Test Gracz 1 read every `batch.<n>` slot and the raw world settings: no description, prompt or secret.
- Test: `test-batch-secrets` (4 tests).
- Trade-off (provisional decision):
  - Only the browser that sent a partia knows its descriptions.
  - Another GM still receives and applies the results. It sees no description; the call log's submit row has it.
  - A TH anchor ingested there falls back to the stock clauses and says so.
  - Foundry has no GM-only server store: world settings reach every client.
  - Still open, and out of scope: the call log JSON under `Data/ai-image-gen/_log` is readable over HTTP by anyone who knows the path.

### P2

**H-07: partial.** The send-time price rise comes from TH re-estimating at send time (calibrated or learned prices; the strip estimate counts one reference). It does not come from parent pricing. The stop message now says the stage was re-priced (`AIIMG.Plan.Approve.ceilingRepriced`). The planner itself still prices child stages at plan time. Not re-run live.

**H-08: fixed (live).**
- The preview checks limits before "Jeszcze raz".
- When the limit blocks, the limit line is shown with "Otwórz limity", and the button is disabled with the reason as its tooltip.
- A LimitError is no longer shown as an error.
- Screenshot: `F-08-pick-regen-limit-open-limits.jpg`.

**H-09: fixed (live).**
- The AI Tile dialog has the money meter and checks limits before Generuj (disabled, with a limit line and "Otwórz limity").
- Limit refusals use `console.warn`, in AI Tile and in the TH depth partia.
- Screenshot: `F-09-tile-dialog-limit-meter.jpg`.

**H-10: fixed (live).** The hub takes the focus back at 250, 500 and 900 ms, but only while the focus sits on the page body. Live: a button inside a DialogV2 called `openLimits("daily")`, and the focus ended on `limit.daily`.

**H-11: fixed (live + tests).**
- TH failure rows that came from a partia carry `mode: "batch"` and `fold.batchId`.
- ai-gen folds the partia's own row for that character into them. Its free "Zapisz ponownie" is kept as a second button.
- A partly failed partia names only what failed, in the Pracownia row and in the toast.
- Live: Uśmiech came, Złość was refused. Błędy shows one row, "Mina: Złość · partia", and the toast names only Złość. Screenshot: `F-11-12-th-partia-failures-one-row-with-reason.jpg`.
- Tests: `test-pracownia` and `test-expr-jobs`.

**H-12: fixed (live + tests).**
- A batch handler can throw `userMessage` (plus a short `code`). ai-gen stores it as `[module:<code>] <text>` and shows that text instead of "Dostawca zwrócił błąd".
- TH throws a localised, permanent `noKeyError` (for the anchor, expressions and pose). It codes the failure `cut`, so:
  - the plan or board cell reads `Why.cutFailed`;
  - a Gotowość plan may still try that anchor again;
  - the Błędy row and the toast give the real reason.
- Tests: `test-api-exact-batch`, `test-expr-wave1` and `test-expr-readiness`.

**H-13: fixed (live + tests).**
- `kit.runModeOf()`: when a run has pictures, their mode sets the label. A run of only a strip and/or pose is a partia only if every one of them goes in a partia.
- This label is used by the estimate chip, the fallback text and the confirm dialog.
- In a partia recipe, the recipe line tags a 2.6 strip or pose "(Teraz)".
- Live: a pose alone with mode partia reads "Teraz do ~$0.046".

**H-14: fixed (live + tests).**
- `recipes.unwanted()`: a missing or stale cell in a planned column that the row's recipe does not make reads "Poza przepisem", with a tooltip, in the neutral style. It cannot be selected, including by the row checkbox.
- Ready, running and failed cells, manual columns, and rows without a recipe show as before.
- Screenshot: `F-14-board-not-in-recipe.jpg`.
- Test: `test-readiness`.

**H-15: fixed (live).**
- Every "permanent" ai-gen toast (applied with Cofnij, the digest, live waves) now leaves after 45 s (`STICKY_TOAST_MS`). Everything in them stays in Pracownia and its badge.
- Once a partia stops waiting for a pick, the toasts that offered it are re-shown without it, or removed.
- A stale toast click opens Pracownia, not "nothing to pick".
- Live: the pick toast disappeared after the pick, and the applied toast was gone after 45 s.
- Provisional decision: 45 s.

**H-16: partial (live).** The two figures come from different sources: the meter is the limits' own usage counter for today or this month, and the footer is the call log's total for the last 7 days. The footer tooltip now says so, and says they can differ by a few cents. Unifying the sources was not done.

**H-17: fixed (live + tests).** `batchApplied` no longer excludes pick records, because the pick applies with the partia as its ref. Live: the Historia row for the picked version has "Cofnij". Screenshot: `F-17-picked-version-cofnij.jpg`.

**H-18: fixed (live for the hub; code for the notice).**
- The no-key notice names the provider (for example "OpenAI").
- The hub says "OpenAI (tylko w tej przeglądarce, nie w świecie)" when the key exists only in this browser's copy (`vaultKeyHereOnly`).
- Test: `test-key-store`.

**H-19: fixed (code + live run).**
- New `sceneLevel(scene)` returns the canvas's viewed level, else the scene's first level.
- The background colour, background picture and overhead line are now read from `Level#background` and `Level#elevation.top`, in `composeRegion`, `captureKinds` and `tile-flow`.
- Live: `composeRegion` and `captureRegion` ran without errors. Foundry's "once" warnings could not be re-triggered, so confirming no warning rests on the code: no use of the deprecated Scene getters is left.

## Tests

- **ai-gen:** all 57 `dev/test-*.mjs` files pass.
- **TH, the 22 non-spectacle tests:** all pass (expr, stage, voice, speaker, state).
- **Spectacle (intro-var's area, not touched by me):**
  - `test-spectacle` and `test-spectacle-wave2` pass.
  - At the end of my session, `test-intro-variants` (layout) and `test-spectacle-longer` (intro beats and mount) fail. Those files were being changed and committed by intro-var during my run.

## Files changed (uncommitted)

**ai-gen**
- Scripts:
  - `api.mjs`, `batch-notify.mjs`, `batch-ui.mjs`, `call-log.mjs`, `constants.mjs`
  - `generate-dialog.mjs`, `generate-flow.mjs`, `history-core.mjs`, `history.mjs`
  - `hub-app.mjs`, `key-vault.mjs`, `module.mjs`, `pick-app.mjs`
  - `batch/apply.mjs`, `batch/index.mjs`, `batch/poller.mjs`, `batch/record.mjs`, `batch/secrets.mjs` (new)
  - `readiness/aigen-columns.mjs`, `readiness/board-app.mjs`, `readiness/plan-engine.mjs`, `readiness/recipes.mjs`, `readiness/runner.mjs`
  - `tile/tile-app.mjs`, `tile/tile-flow.mjs`, `tile/tile-image.mjs`
  - `workshop/jobs-model.mjs`, `workshop/pracownia-app.mjs`, `workshop/registry.mjs`
- Templates: `pick.hbs`, `tile-dialog.hbs`.
- `lang/en.json`, `lang/pl.json`.
- Tests:
  - `test-api-exact-batch`, `test-gen-rules`, `test-history`, `test-key-store`
  - `test-plan-runner`, `test-pracownia`, `test-readiness`
  - `test-batch-secrets` (new)
- Screenshots: `dev/screenshots/bugfix/F-*.jpg` (8 files).

**Talking Heads**
- Scripts: `scripts/expr/generate.mjs`, `jobs-source.mjs`, `kit.mjs`, `readiness.mjs`, `readiness-status.mjs`, `strip.mjs`, `workshop.mjs`.
- `lang/en.json`, `lang/pl.json`. Three of these keys were committed by intro-var (see the top of this report); `MTH.Gen.Err.NoKeyCut` and `MTH.Ready.Why.cutFailed` are uncommitted.
- Tests: `dev/test-expr-jobs`, `test-expr-kit`, `test-expr-readiness`, `test-expr-wave1`.

## Provisional decisions (for the owner)

1. **H-06:** secrets live only in the sending GM's browser, and another GM sees no description. The call-log HTTP exposure is still open.
2. **H-15:** sticky toasts last 45 s.
3. **H-16:** the two figures are explained, not unified.
4. **H-07:** the wording is honest about re-pricing, but the planner is unchanged.
5. **H-14:** a failed cell in a column outside the recipe still shows as Błąd, so real failures stay visible.
