# End-to-end bug hunt: UX phases 0-4 together + Talking Heads (agent bfh, 2026-11-26)

Subject: ai-gen HEAD d0346ca (tags ux-phase0..4), Talking Heads 8745b8d. I walked whole journeys live on lane 1 (world
`invincible`, GM "claude" at 127.0.0.11:30001, player "Test Gracz 1" at 127.0.0.13), UI in Polish, viewport 1366x768,
one tab. I read code only to place a finding.

Money safety: no real key was used anywhere. A fake OpenAI key was set in client scope only and cleared before every
reload. A page-level guard caught every cross-origin fetch, XHR and beacon:
- OpenAI `images/generations|edits`, `files`, `batches` (submit/poll/cancel), `files/{id}/content` and `/models` answered from a mock. The mock returns a transparent PNG with a coloured figure, and refusal or 503 when asked.
- Any other host was blocked. Zero requests left the browser.

**Counts: P0 0 · P1 6 · P2 13.**

Evidence screenshots: `dev/screenshots/bugfix/H-01..H-05-*.jpg`.

## P1

### H-01 P1: "Ponów" on a failed Token job opens the dialog on Portret, so the retry overwrites the portrait
- **Repro:**
  1. Open the token HUD and use "Generuj obraz tokenu (AI)".
  2. Teraz fails (moderation). Pracownia → Błędy shows the row "NPC · Token … Ponów".
  3. Click Ponów. The dialog opens with Cel = **Portret**. It also takes the portrait type's remembered tier, timing and versions (Szkic · Partia · 3 wersje), not the failed job's settings (Token · Własne · Teraz · 1).
- **Effect:** "Wyślij partię" in that dialog would replace the actor's portrait (with history), not the token. The placed token is lost from the retry.
- **Code:** `scripts/workshop/pracownia-app.mjs:504-517`. `#retry` calls `GenerateDialog.open(doc)` with no `target` and no `token`. The row knows the target: its type key ends in `.token` ("NPC · Token").
- **Live-confirmed.** `H-01-retry-token-opens-portrait.jpg`.

### H-02 P1: the plan's limit check and the board meter count every image of the whole plan against "rozmiar partii"
- **Repro:**
  1. Gotowość → Folder with 4 NPCs → Zaznacz braki. This selects anchor + 8 expressions + strip for 3 actors, and portrait/token for 1.
  2. The footer meter already says "Zatrzyma je limit rozmiaru partii".
  3. Uzupełnij braki refuses the plan: "Limit rozmiaru partii: obrazy 57, dozwolone 50. Nic nie wysłano".
- **Why it is wrong:** the plan sends 9 jobs as separate partie (largest 16 images, the 8 expressions + 8 depth). No single partia is near 50. The batch-size limit is per partia, but the code sums all stages.
  - `board-app.mjs:574`: `limitStatus(ceiling + others, { count: <sum of all jobs>, batch: true })`.
  - `board-app.mjs:372-375`: the meter uses the same `run.count`.
- **Effect:** a normal 4-NPC cast cannot be planned. The GM can only raise the batch limit, which also loosens the real per-partia guard.
- **Live-confirmed.** `H-03-plan-batchsize-whole-plan.jpg`. Raising batchSize to 100 let the same plan run normally.

### H-03 P1: the TH workshop does not check ai-gen's limits for the whole run, so a run is paid half and then refused
- **Repro:**
  1. Set the daily limit so $0.02 is left.
  2. In the workshop select 1 expression (+ depth by API, partia) = $0.033. The meter says "Zatrzyma je limit dzienny", but "Generuj zaznaczone ($0.033)" stays enabled.
  3. The confirm dialog does not mention the limit. Click Generuj: the expression partia is sent and paid.
  4. When it lands, the depth partia is refused: "Talking Heads: nie udało się wysłać w partii map głębi … (Limit dzienny $2.10: …). Obrazy zapisano bez mapy".
- **Contrast:** the ai-gen dialog disables its button and the plan refuses up front ("nie zaczynamy w połowie"). The workshop has no "Otwórz limity" action either.
- **Code:** TH `scripts/expr/workshop.mjs:959`. `#runConfirmed` only checks TH's own `overCap(est.total, p.cap)`, never ai-gen `limits.limitStatus(est.total, …)`.
- **Live-confirmed.** `H-05-th-workshop-limit-half-sent.jpg` and the console error from `limits.mjs:94` via `submitDepthBatchCast`.

### H-04 P1: a version picked from a partia stays in `_candidates/<batch>/`, the folder the UI calls leftovers
- **Repro:**
  1. Send a 3-version partia (Oba) and pick #2 in Pracownia → Wybierz.
  2. The actor's `img` and the prototype token become `ai-image-gen/_candidates/bmwwqqvf6rsnj/bfh-gamma-….webp`.
  3. The pick window said "niewybrane wersje zostają w: ai-image-gen/_candidates/bmwwqqvf6rsnj".
  4. "Odrzuć wszystko" tells the GM to delete that folder (`AIIMG.Pick.DiscardedDisk`).
- **Effect:** a GM who cleans `_candidates` as told breaks portraits and tokens that are in use. The picked file is also never re-saved with the type's output settings or into the type folder.
- **Code:** `scripts/pick-app.mjs:302` applies `chosen.path` (the candidate file) directly; `lang/pl.json:457-458`.
- **Live-confirmed.**
- **Note:** probably older than phase 0, but it sits on the main batch → pick journey.

### H-05 P1: after a plan retry or skip, the owner's old failure row comes back in Błędy with a primary "Ponów"
- **Repro:**
  1. A plan's stage-1 TH anchor partia fails, so Pracownia shows one row per actor ("Zdecyduj…"), with the TH row folded.
  2. Zdecyduj → "Zapłać ponownie i spróbuj". The anchor is made and the plan finishes the actor.
  3. Błędy now shows the old TH row again: "BFH Alfa · Błąd · Wzorzec · partia · Moinen's Talking Heads … Ponów". The same happens after "Pomiń to" for Beta.
- **Effect:** the GM is invited to pay again for an anchor that exists or that they chose to skip. Błędy keeps a stale count.
- **Code:** `scripts/workshop/jobs-model.mjs:357-365`. `foldPlanFailures` folds the owner's row only while the plan row is itself in `errors`. Once the job is done or cancelled the fold disappears, and nothing resolves the owner row.
- **Live-confirmed.** `H-04-stale-th-failure-after-plan-retry-skip.jpg`.

### H-06 P1: players can read the GM's descriptions and prompts through the batch records
- **Repro:** as Test Gracz 1, run `game.settings.get("moinens-ai-gen","batch.N")`.
  - It returns full records: item prompts ("Using the reference image, change the facial expression to …", strips) and, for ai-gen dialog partie, `meta.description`. `api.mjs:274` stores `description` in the record.
- **Why it matters:** decisions 2 and 3 keep plans and typed descriptions in the GM's browser "żeby gracze nie widzieli opisów". Every description that goes into a partia still reaches every client through the `batch.<n>` world settings.
- **Live-confirmed** on the player client (TH prompts). The ai-gen description is code-confirmed: my own ai-gen records had been overwritten by the slot test before the player check.

## P2

### H-07 P2: plan child stages are priced without their parent, so walk-away plans stop at "Do akceptacji" near the end
- **Repro:**
  1. Plan: Beta strip + Delta and Wyzwanie (anchor → expressions + strip).
  2. The confirm priced each strip at ~$0.0105. At send time the last strip cost $0.017 (+60%): the new anchor is now a reference.
  3. The plan stopped on the last item: "Ten etap kosztuje teraz do $0.017, a z zatwierdzonej kwoty zostało $0.004".
- **Live-confirmed** once, with mock images. The planner's estimate code was not traced. Likely systematic for every stage whose reference is made by an earlier stage.

### H-08 P2: "Jeszcze raz" in the Teraz preview does not pre-check limits and has no "Otwórz limity"
- **Repro:** the daily limit leaves $0.006. Jeszcze raz asks "Wygenerować teraz jeszcze 1 wersję? ~$0.044" (Yes/No). After Yes it shows the limit text in red, with no action.
- **Contrast:** the dialog disables its button up front and offers "Otwórz limity" (that path works: it focuses `limit.daily` with "Dodatkowe limity" open).
- **Code:** `pick-app.mjs` has no `limitStatus` or `openLimits`.
- **Live-confirmed.** `H-02-pick-again-limit-no-open-limits.jpg`.

### H-09 P2: AI Tile has no money meter, no pre-check and no "Otwórz limity"
- **Repro:** at the limit, "Generuj" stays enabled. After a click the dialog shows the same limit text, with no action.
- The refusal is also logged as `console.error` with a stack (`tile-app.mjs:237`). TH logs its depth refusal the same way.
- **Live-confirmed.**

### H-10 P2: "Limity" pressed inside a DialogV2 opens the hub without focusing the field
- **Where:** the plan refusal "Limity" and the plan stage "Zdecyduj… → Limity".
- **What happens:** the hub opens on Budżet with "Dodatkowe limity" open, but `document.activeElement` is BODY. The dialog closing probably steals focus back.
- **Live-confirmed** twice. From the generate dialog the focus is right.

### H-11 P2: one TH refusal gives two Błędy rows, and they disagree
- **Repro:** a partia of Uśmiech + Złość where Złość is refused. Błędy shows:
  - "Częściowy błąd · Mina: Uśmiech, Mina: Złość · partia · … Ponów". It lists the expression that succeeded.
  - "Odrzucone · Mina: Złość · **teraz** · Moinen's Talking Heads · Otwórz miny". The timing is wrong: it was a partia.
- **Live-confirmed.**

### H-12 P2: a TH cut-out failure is reported as a provider error
- **Repro:** the anchor came back without the key colour (`generate.mjs:759`, `noKey`). The user sees:
  - the toast "Dostawca zwrócił błąd (zobacz Szczegóły)";
  - the plan row "Błąd: Wzorzec (Ostatnia próba się nie udała.)".
- **Effect:** the real reason ("no cyan background found, the picture could not be cut out") is never shown.
- **Live** (mock images without a key colour).

### H-13 P2: the workshop labels a 2.6 pose "Partia"
- **Repro:** the pose estimate and the footer chip read "Partia · do ~$0.046 · GPT Image 2.6 Sunburst". The confirm (correctly) says the pose runs Teraz: 2.6 has no Batch API.
- **Live-confirmed.**

### H-14 P2: the board shows "Brak" and "0/8" for columns the row's recipe does not want
- **Repro:** a challenge on "Rzecz (bez twarzy)" shows "Brak" for Wzorzec, Pasek VS, Poza intro and "0/8" for Miny. Zaznacz braki correctly leaves them out.
- **Live-confirmed.**

### H-15 P2: permanent toasts pile up and cover window headers
- **Repro:**
  - "Obraz … zastosowany. Cofnij Historia", the digest and the "gotowy, wybierz wersję" toasts stay until clicked.
  - They covered the generate dialog's Cel row (`H-01-*.jpg`).
  - The "wybierz wersję" toast stays after the version was picked in Pracownia. Clicking it says "W tej partii nie ma już nic do wyboru".
- **Live-confirmed.**

### H-16 P2: two spend figures in Pracownia differ by a cent
- **Repro:** the header shows "wydane $0.28" and the footer of the same window shows "wydano $0.29" (later $0.33 / $0.34), both for this month.
- **Cause:** probably usage (booked) vs the log's table-priced rows (decision 5). Nothing on screen explains the difference.
- **Live.**

### H-17 P2: Pracownia offers no "Cofnij" for a version picked from a partia
- **Repro:** the toast after the pick has Cofnij, but the Historia row only has "Historia". An auto-applied partia gets "Cofnij".
- **Code:** `history.mjs:126`, `batchApplied` returns `[]` when `rec.pick`.
- **Live.**

### H-18 P2: Polish copy and key-status details
- "…ta przeglądarka nie ma klucza API **openai**". The provider id is shown instead of "OpenAI" (no-key notice at load).
- The hub Start says "Klucz API: Zapisane: OpenAI." for a key that exists only in this browser's client copy, not in the world store. Edge case, but the line next to it says the keys are stored in the world.
- **Live.**

### H-19 P2: AI Tile uses deprecated v14 APIs (removed in v16)
- `Scene#foregroundElevation` at `tile/tile-image.mjs:85` and `Scene#backgroundColor` at `tile/tile-flow.mjs:73`.
- **Live** console warnings.

## Walked and fine
- **Hub Start → Sprawdź key:** "Klucz działa" (mocked `/models`). Budżet, focus from the dialog's "Otwórz limity" is correct.
- **Sheet header icon → dialog:** 4 decisions, one price on the button and the meter.
- **Teraz:** always a preview with the current image → Użyj tej → toast Cofnij/Historia → Historia Przywróć round trip (history list right).
- **Partia Oba:**
  - reload while pending, then the "Gdy cię nie było" digest;
  - auto-apply to portrait + prototype token;
  - Pracownia Historia Cofnij restores both slots.
- **Multi-version partia:** reload → toast "wybierz wersję" → Pracownia Wybierz → apply to both targets.
- **Token HUD button:** target Token, ≤512 px output.
- **Moderation error:** the dialog shows "Dostawca zablokował treść opisu" + "Popraw opis". The Błędy row is right.
- **Dialog limit:** button disabled with the reason; a limit change refreshes the open dialog live.
- **Gotowość:**
  - Folder source, recipe select, "Opis z karty" on a challenge (subtitle only, not the rules biography), description input;
  - plan view, confirm text (stages, ceiling, browser note, slots);
  - stage chaining (anchor → expressions + strip with depth);
  - failure → Zdecyduj → Zapłać ponownie / Pomiń; reload mid-plan resumes and finishes;
  - "Bierz pierwszą wersję" (portrait applied, no preview);
  - limit-held stage "Do akceptacji" with the same limit text → raise the limit → Spróbuj ponownie → done;
  - ceiling approval "Akceptuj (+$0.012)";
  - plan `used` stayed ≤ ceiling.
- **Slot squeeze:** 30 fake running records. The confirm reads "…6 partii, do 3 naraz, a wolnych miejsc jest tylko 2…", the job waits (not fails), and it is sent once slots free up.
- **TH workshop:**
  - recipe line;
  - one-click partia anchor → strip partia + pose (Teraz) + depth partia ordered from the new anchor (expressions marked "ze starego wzorca");
  - refused expression shows "odrzucona (moderacja)" and no depth map is ordered for it;
  - the money meter shows the same month/day figures as ai-gen.
- **Player (Test Gracz 1):** no AI header button, no Pracownia/Gotowość tools, no toasts, API limited to `ui`/`registerImageType`/`parallax`/`depthMaps`. Only an unattributed 404 in the console.
- **Console (GM):** no uncaught errors or rejections across all journeys. The only errors are the limit refusals (H-09) and the deprecations (H-19).

## Not verified
- The multi-actor TH depth partia. In my plans the anchors landed per actor, so every depth partia had 1 item.
- Whether the strip and pose really used the NEW anchor as reference. The chain fired after the new anchor; reference identity was not checked (files are resized).
- The legacy v1 header path. Lane 1 has only the `invincible` world. By code, `getDocumentSheetHeaderButtons` adds a labelled, GM-gated button; I saw nothing wrong.
- The real (non-mock) price drift for H-07, and the light theme.

## Cleanup (lane 1)
- **Actors and scene:** the fixture folder "BFH fixture", its 5 actors and the 1 placed token are deleted. The other 36 actors and 94 tokens were compared with the snapshot: equal.
- **World settings:** all ai-gen and TH world settings were restored to the snapshot. 24 values were reset, and 12 batch slots I created were deleted (43 = 43, no diff).
- **This browser's storage:** restored (readiness, dialogPrefs, descriptions, batchSeen). Removed: the plan store `moinens-ai-gen.plans.invincible.<user>` and my `__bfh_*` keys. The fake key was cleared and the language set back to en.
- **Files:** 313 files I created under lane `Data/ai-image-gen` and `Data/moinens-talking-heads` were deleted, with their folders. The file list equals the pre-session list.
- **Call log:** `ai-image-gen/_log/2026-11.json` and `2026-11.bak.json` were restored byte-identical (sha256 e2b30b41…).
- **Lane:** the tab is closed, the viewport reset, and the slot and lease released. The lane server was left running.
