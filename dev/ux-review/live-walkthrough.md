# Live UX walkthrough: Moinens AI Gen + Talking Heads generation (2026-11-25)

Method: impeccable critique/audit, run as one agent (no sub-agents, no detector: the launcher is not installed). Everything below was **seen live** in Foundry v14, world `invincible` on lane 1 (127.0.0.11:30001, user `claude`, GM), UI language switched to Polish in a throw-away browser profile. One headless Edge client driven over CDP (the only Foundry client open during the run), at 1600x900 and 1280x800.

Money safety: lane 1 had **no API keys**. For the paid paths a fake OpenAI key (`sk-uxwalk-FAKE...`, client scope, throw-away profile) was set and every cross-origin request was caught in the page by a fetch/XHR guard: 15 requests to `api.openai.com` were intercepted and answered by an offline stub (mock PNG, mock moderation error, mock batch). **Nothing left the machine and nothing was paid.** Not exercised live: anything that would download the depth model (~669 MB), a real test-drawer run, and the multi-actor TH cast scenario.

Screenshots: `C:\Users\santa\AppData\Local\Temp\claude\48dc353776a1781e\157e03a1-c212-4488-af5f-a72ab212e5d0\scratchpad\aigen-ux\` (names below are relative to that folder). No key was ever on screen: every key field was empty.

State restored afterwards: Gorilla portrait, `usage` (day 0 / month 0.1086), `limit.daily` 5, fake key removed, the two test batch records removed, no tile left on the scene, my 20 rows removed from the lane's `ai-image-gen/_log/2026-11.json` (+ `.bak`; originals backed up in `scratchpad\log-backup\`). Left behind (lane-local, harmless): mock images under lane 1 `Data/ai-image-gen/` (`actor-npc/gorilla-*.webp`, `_candidates/bmww5kflcby51/`, tile output). No module code changed.

---------------------------------------------------------------------------------------------------

## 1. Per-screen observations

### Foundry Configure Settings, "Moinens AI Gen" tab (`01-*`, `50-settings-1280`)
- 38 entries in one 3950 px scroll (7 screens at 1600x900). Order: keys button, enhance model/effort, 4 money limits, 9 "Kreator AI" builder knobs, image optimisation, 14 parallax knobs, then the estimate price tables and a raw JSON field at the very end.
- The money controls (daily / monthly / per-request / batch size) are entries 4-7, between Claude effort and the builder; each says "0 = BEZ LIMITU (brak zabezpieczenia)". No current usage next to them.
- Long two-line labels ("Kreator AI: zapytania do modelu na wiadomość") wrap under Foundry's tall line-height and look broken (p1).
- Foundry chrome is English ("Game Settings", "Save Changes"); not the module's fault, but the module's Polish sits inside an English frame.
- The keys hint is now accurate ("klucze są zapisane w świecie dla MG").

### Keys window (`02-keys-window-empty-1600`, `50-keys-1280`)
- Four password fields; the "show" eye button wraps onto its own line under each field, so every row is two lines and the field is not aligned with its label.
- No per-key status (set / not set / last check), no "Sprawdź klucz", no link to where a key is obtained.
- "Kreator AI: rozgrzewanie cache promptu" (a builder option) lives in the keys window.

### Toolbar category (`03-toolbar-aigen-category-crop`)
- Wand category is 13th of 16; four icon-only tools. Over a busy map the dark icons blend in.

### Config window "Moinens AI Gen" (`04-*`, `05-*`, `06-*`, `50-config-1280`)
- 980x680. Left: filter chips + type list; the chips "AI Tile", "Moinen's Talking Heads", "Sketch Reveal" wrap to 2-3 lines in tiny boxes.
- Image tab scrolls 1711 px; **Save / Reset are only at the very end** (not sticky). Depth tab: 79 controls, 2077 px.
- Bottom-left "Wydano dziś / miesiąc: 0.00 / 0.11 USD" without the limits.
- Reference size: the chip row "Przeznaczenie referencji" shows *Detal / twarz · 384 px* selected while the select "Maks. dłuższy bok wysyłany" right under it shows *512 px*: two controls for one value disagree.
- Ref hint names the old folder `ai-image-gen/_refs/...`; "Placeholdery" still there.
- Test drawer: "Generuj test" is enabled without a key; with an empty example the final prompt reads "disco elysium: , bez podkrążonych oczu". At 1280 the drawer flips to the left edge (x=0) and covers the scene controls.

### Sheet entry point (`07-*`, `21-*`, `23-*`)
- **Invincible NPC/actor sheets (plus-ultra restyle): the button is not on the main tab at all.** It exists only on the 6th side tab "Portret", 22x22 px, opacity .75, half over the frame's bottom-right border, grey on blue (`07-npc-corner-button-zoom`). The header has a wand too, but that one is Pixel VFX's ("konfiguracja mocy"), plus the builder's robot.
- Item sheet: the button sits on the 90 px item icon (visible, small). Macro config: 22x32 over the 64 px icon.

### Directory context menu (`14-directory-context-menu-1600`)
- 15 entries; "Generuj obraz AI" is 11th. Talking Heads adds "Pokaż przedstawienie postaci" and "Przedstawienie postaci" right after each other (which one edits?). Single-document only.

### Generate dialog (`08`-`20`, `22`, `24`, `25`, `50-gen-1280`)
- 460x738 at 1600x900 (fits at 1280x800: 685). Warnings on top, description, refs, versions/transparent/preview, collapsible prompt, a 7-row summary with a token paragraph and a 4-line disclaimer, then **Teraz** and **Batch** as equal-weight buttons at the bottom right (the default mode gets the `primary` class but looks almost the same).
- Missing key: orange line "Brak klucza API dla tego dostawcy. Dodaj go w ustawieniach modułu. (OpenAI)", no button; Teraz stays enabled; click -> red "No API key for OpenAI." (English) and an error row in the log.
- **What the GM sees while waiting (`12`)**: every input dims, a small spinner replaces the bolt on "Teraz", nothing else: no elapsed time, no typical time, no cancel. The window X stays live. When the image arrives the dialog closes itself, the portrait is replaced without a preview (`13`), and a toast "Obraz dla Gorilla wygenerowany." disappears after a few seconds. The token image is untouched.
- Two estimates in one box: "Szacowany koszt: Teraz ~$0.032 · z 6 generacji" next to "Tokeny (szacunek): ≈ $0.043 za obraz"; with 3 versions "~$0.095" vs "≈ $0.130 w tym żądaniu". The limit then uses a third number (log row "Zablokowane limitem ~$0.0397").
- Moderation (`18`): "OpenAI gpt-image-2.6-flare HTTP 400: Your request was rejected as a result of our safety system… [image_generation_user_error]" in red English, no next step; 4 versions = 4 error rows in the log.
- Budget cap (`19`): "Przekroczony zostałby budżet dzienny 0.2 USD." Nothing about spent / remaining / where to change it. The red line stays after the limit is raised, until the next click.
- Ctrl+Enter in the description (`20`) runs the Claude rewrite, not the generation; without an Anthropic key it shows "Brak klucza API Anthropic…" with a link.
- The version count is remembered (4 -> next time 4/3) but the description is not (empty on every reopen).
- "Podgląd przed zapisem" disappears when versions > 1, so the outcome changes silently with the number.
- Item and Macro open with the generic default type (1024², WEBP, no downscale, no transparency): icons get portrait settings.

### Pick window (`16`, `17`, `30`)
- 760 px wide, four ~160 px thumbnails, "Użyj tej" per card, a checkbox "Zachowaj pozostałe", "Wygeneruj więcej" (no price), "Odrzuć wszystko". No current image to compare. Cards show "660 KB → 14 KB".
- Closing with X: dialog "Niezapisane wersje" with **"Odrzuć wszystko" autofocused** (Enter discards paid images). Polish: "4 wygenerowanych wersji nie jest jeszcze zapisanych".
- From a batch (disk): "Odrzuć wszystko" closes the batch for good with **no confirmation** (checked: record went to `done`).

### Batches window (`27`, `28`, `29`, `50-batches-1280`)
- 640x420 table. Raw model ids, icon-only cancel / abandon / remove. TH rows read "smile.97te8w_raw, laugh.zl98ak_raw, sad.92jwp3_raw" with no actor name; a 3-version batch reads "Superhero, Superhero, Superhero".
- "Sprawdź teraz" gives no feedback at all (no spinner, no time, no toast) when nothing changed.
- A failed batch: status "Błąd" plus the raw JSON `{"data":[{"code":"invalid_request",…}]}` in dark red, **no toast**. Measured contrast of the error red: 3.4:1 at 12 px, the JSON detail about 2:1 at 10 px.
- Ready-to-pick: permanent toast "Batch dla Superhero gotowy: wybierz wersję." with nothing showing it is clickable (it is).

### Call log (`31`, `50-log-1280`)
- 1040x620; 6 filters + 2 dates + search, CSV/JSON/clear. Totals "Wydane", "W batchach (szac.)", "Śr. czas Teraz". No "today vs limit".
- **"W batchach (szac.)" never goes down**: every batch-submit row stays "Oczekuje" after the batch finished or failed (rows from 24.11 still pending; with no active batch the line showed ~$0.15). The failed batch got no result row at all.
- Pre-flight refusals (no key) and limit blocks are logged next to real calls.

### AI Tile (`32`-`35`)
- Draw HUD is clear ("Przeciągnij…, Enter = dalej, Esc = anuluj"). Dialog 560x807 (touches the bottom at 900 px). Mode is a radio group here, two buttons in the generate dialog. It has a real **Anuluj** while running. The review offers "Oryginał" (compare with current: the pick window lacks this). "Odrzuć" throws the paid result away without a question; "Powtórz" shows no price.

### Depth window (`36`, `50-depth-1280`)
- 720x760 and almost empty: path field, engine select, one jargon line "Model da2-large · fp16 · 518 px · maska: birefnet-lite · invincible.Actor.npc" (raw type key), one button. No preview of the image. Not run (would download the model).

### Parallax window (`37`, `50-parallax-1280`)
- The best-looking screen. At 1280x800 it takes the full height (y=0..800). Sliders are ~40 px wide; "Płaszczyzna nieruch…" is truncated. Changes are per session only ("Domyślne"), nothing saves to the type.

### Talking Heads workshop (`38`, `39-*`, `41`, `42`, `50-ws-1280`)
- 860x822 (1600x900) / 860x800 (1280x800), `height: auto`. Content is 3340 px (Szara Wampirzyca) / 2779 px (new character).
- **The window cannot be scrolled.** `.window-content` has `overflow-y: hidden`; a mouse-wheel over it does nothing (scrollTop stays 0, `38-th-workshop-after-wheel`), while the same wheel scrolls the ai-gen config window by 400 px. The expression tiles, strip, eye frame, pose, estimate and **"Generuj zaznaczone"** are below the fold and out of reach with the mouse at both sizes. The `39-*` frames were taken by setting scrollTop from script.
- Top of the window = the 11-control settings fieldset with long hints; tiles start ~900 px down; the three action buttons are stacked at the very end.
- Tiles: 6 small icon buttons each, "gpt-image-2.5-flare · medium · L2 · $0.011" under each face.
- The eye-frame tool is fully expanded although the text says it is unused because a strip exists.
- Estimate/button: "Generuj zaznaczone ($0.258)" while the line under it adds "+ 9 × mapa głębi przez API ($0.010) = $0.092": the button and the confirm's "Szacunek: $0.258" leave the depth cost out (real total ~$0.35).
- Confirm dialog (`42`): itemised, good; but "Yes / No" in English, keys "smile L2, laugh L2…" in English, pose "Teraz" inside a run headed "Batch", strip and pose "Referencja: portret". "No" is autofocused (safe default, good).

### Intro editor (`40`, `50-intro-1280`)
- 420x414: Tytuł, Hasło, Kolor akcentu (placeholder "#rrggbb" while the swatch shows yellow), hint, three buttons. No pose preview, no link to/from the workshop.

---------------------------------------------------------------------------------------------------

## 2. Verification of the static findings (P1/P2)

Legend: **CONFIRMED** (seen live), **CODE** (confirmed in code, not run), **PARTLY**, **REFUTED**, **NOT EXERCISED**.

### adversary-core.md

| # | Sev | Finding | Verdict | Evidence |
|---|---|---|---|---|
| F1 | P1 | 1-version Batch auto-applies, no review/undo | CONFIRMED | Toast `26`: "Zastosuje się automatycznie po zakończeniu."; no previous-image flag on the actor. The apply step itself ran only for Teraz (F2), not for a finished 1-version batch. |
| F2 | P1 | Teraz with defaults applies an unseen image | CONFIRMED | `12` -> `13`: dialog closed itself, portrait replaced, no preview. |
| F3 | P1 | No token flow | CONFIRMED | After generation `prototypeToken.texture.src` still `creature.svg`. |
| F4 | P1 | Non-pick batch outcomes are silent | CONFIRMED | `28`: batch failed on "Sprawdź teraz", no notification; raw JSON in the row. |
| F5 | P1 | Key setup hidden; hints point to the wrong place | CONFIRMED | `08`/`10`: no button in the warning, Teraz enabled, English "No API key for OpenAI.", error row logged. Keys window has no check (`02`). |
| F6 | P1 | No multi-document generation | CONFIRMED | `14`: one-document menu entry only; batch window one row per document. |
| F7 | P1 | Unsaved type edits vanish; Reset no confirm | CONFIRMED (switch) / CODE (Reset) | Edited prompt, clicked NPC, back: edit gone, no dirty marker, no question. Reset not clicked (code: no confirm). |
| F8 | P1 | Budget blocks opaque / inconsistent | CONFIRMED | `19`: bare "Przekroczony zostałby budżet dzienny 0.2 USD."; dialog ~$0.032 vs log "Zablokowane limitem ~$0.0397". "0 = BEZ LIMITU" in `01`. Per-request OpenAI-vs-Gemini split not exercised. |
| F9 | P1 | Teraz cannot be cancelled | CONFIRMED | `12`: spinner only, no Anuluj; AI Tile has one (`34`). |
| F10 | P1 | Pick window makes discarding paid images easy | CONFIRMED | `17`: "Odrzuć wszystko" autofocused; disk batch discard with no confirm; "Wygeneruj więcej" no price (`16`). |
| F11 | P2 | Moderation/provider errors raw, English | CONFIRMED | `18`. |
| F12 | P2 | Cost confirmation differs by path | CONFIRMED | Main dialog and AI Tile: none; TH: itemised confirm (`42`); test drawer/generative depth confirm per code (not run). |
| F13 | P2 | "Otwórz ustawienia" opens the wrong type | CONFIRMED | From the NPC dialog the window opened on "Superbohater" (`11`). |
| F14 | P2 | Model/quality/size not per run | CONFIRMED | Summary is read-only (`08`). |
| F15 | P2 | Descriptions not remembered | CONFIRMED | Empty on reopen right after a run; version count *is* remembered. |
| F16 | P2 | One wand, four meanings; Ctrl+Enter runs Claude | CONFIRMED | `20`; on Invincible sheets a fifth wand (Pixel VFX header). |
| F17 | P2 | Main entry point barely discoverable | CONFIRMED, worse | `07`: only on the 6th sheet tab, 22 px, .75 opacity, over the frame border. |
| F18 | P2 | Batch actions cryptic, no timing | CONFIRMED | `27`: icon-only, raw ids, no last/next check, "Sprawdź teraz" silent. |
| F19 | P2 | Batch silently needs a GM browser with key | PARTLY | ai-gen toast/dialog do not say it (`26`); TH's mode hint does ("Batch: wyniki przychodzą, gdy świat jest otwarty…", `38`). |
| F20 | P2 | Log does not answer "spent vs limits" | CONFIRMED | `31`; plus the stuck "W batchach" (new N5). |
| F21 | P2 | Settings sprawl over three places | CONFIRMED | `01` (38 entries, 3950 px), `04`/`05`, `06`. |
| F22 | P2 | Stale "wkrótce" notices | CONFIRMED | `05`: banner "Okno z paralaksą i silnik ComfyUI będą później", Parallax card "Okno z paralaksą wkrótce"; the parallax window works (`37`). |
| F23 | P2 | Test drawer discards paid results on close/switch | NOT EXERCISED | Would need a test run; code unchanged. |
| F24 | P2 | Invalid states reported only after a click | CONFIRMED | Teraz enabled without key (`08`); "Generuj test" enabled without key (`06`). |
| F25 | P2 | Permanent pick toasts, click target invisible | CONFIRMED | `29`. |
| F26 | P2 | Generic default type config | CONFIRMED | Item and Macro dialogs: 1024², WEBP, no downscale, not transparent (`22`, `24`). |
| F33 | P3 | Low-opacity secondary text below contrast | PARTLY REFUTED | Muted text measured 7.0-8.0:1 (fine); the real failures are the 10-11 px sizes and the error red (3.4:1, ~2:1 detail). |

### adversary-th-workshop.md

| # | Sev | Finding | Verdict | Evidence |
|---|---|---|---|---|
| 1 | P0 | 32 batch slots run out in a cast run | NOT EXERCISED | Needs 8 actors and real batch timing. |
| 2 | P1 | No "complete" state, no cast view | CONFIRMED | Workshop and directory show nothing per actor (`14`, `38`). |
| 3 | P1 | "Now" ≠ now; four delivery modes | CONFIRMED | `42`: run headed "Batch", pose "Teraz"; estimate line says "Batch" for a 2.6 pose (`39-4`). |
| 4 | P1 | Batch run makes strip/pose from the portrait | CONFIRMED (text) | `42`: "Referencja: portret" for strip and pose under Batch. Result not run. |
| 5 | P1 | Failed/refused expressions forgotten on reload | NOT EXERCISED | No failed tile available; code unchanged. |
| 6 | P1 | Toasts point to a batch window that cannot say whose items | CONFIRMED | `27`: "smile.97te8w_raw, …", no actor. |
| 7 | P1 | Approved budget ≠ checked budget | PARTLY | No daily/monthly remainder in the workshop or confirm (seen); chained re-check not run. New: button total omits depth (N3). |
| 8 | P1 | Hierarchy buries result and action | CONFIRMED, worse | The window does not scroll at all (N1). |
| 9 | P2 | One selection drives two paid actions | CODE | Selection cleared only after Generate (`workshop.mjs` 750), not after depth. |
| 10 | P2 | Now runs cannot be cancelled | CODE | No `signal`/AbortController in `workshop.mjs`. |
| 11 | P2 | ai-gen hint "never through Batch" vs TH default | PARTLY | TH default "Model obrazu przez API, batch" seen (`38`); the ai-gen hint only shows with the generative engine selected (not opened). |
| 12 | P2 | Status/batch/cost vocabularies differ | CONFIRMED | "gotowa" vs "Gotowy"; three batch phrases on screen; "$0.258" vs "≈ $0.011" vs "~$0.003". |
| 13 | P2 | "Paid, not processed" tile unstyled | NOT EXERCISED | No such tile in the fixture. |
| 14 | P2 | Intro text a separate journey | CONFIRMED | `40`: no pose, no link either way. |

**Counts (40 P1/P2 findings):** confirmed live 31 (core 24, TH 7), confirmed in code only 2 (TH 9, TH 10; also F7's Reset half), partly 3 (F19, TH 7, TH 11), not exercised 4 (F23, TH 1, TH 5, TH 13), refuted 0. Of the P3 items checked, F33 is partly refuted.

---------------------------------------------------------------------------------------------------

## 3. New findings (missed by both static reviews), ranked

| # | Sev | Finding | Evidence |
|---|---|---|---|
| N1 | **P0** | **TH workshop cannot be scrolled.** `height:auto` + `.window-content{overflow-y:hidden}` with 2779-3340 px of content in 784 px: tiles, strip, pose, estimate and "Generuj zaznaczone" are unreachable with the mouse at 1600x900 and 1280x800. Mouse-wheel test: scrollTop stays 0 (works in other windows). | `38-th-workshop-after-wheel-1600`, `50-ws-1280` |
| N2 | P1 | On Invincible actor sheets the "Generuj obraz AI" button is only on the 6th tab (Portret), 22 px, half over the frame border; the header wand belongs to Pixel VFX. A GM on the main tab has no visible entry. | `07-npc-sheet-corner-button-1600`, `07-npc-corner-button-zoom` |
| N3 | P1 | TH: "Generuj zaznaczone ($0.258)" and the confirm "Szacunek: $0.258" leave out the depth maps listed on the next line (+$0.092): the approved figure is ~26% below the real total. | `41`, `42` |
| N4 | P2 | Generate dialog shows two different estimates for the same run (~$0.032 vs ≈ $0.043/image; ~$0.095 vs ≈ $0.130 for 3), and the limit uses a third (~$0.0397). | `19`, `50-gen-1280`, `31` |
| N5 | P2 | Call log "W batchach (szac.)" never decreases: batch-submit rows stay "Oczekuje" forever; a failed batch writes no result row. | `31` |
| N6 | P2 | Config window: Save/Reset only after 1711 px (Image) / 2077 px (Depth, 79 controls); no sticky footer. | `04-*`, `05` |
| N7 | P2 | Config: reference "Przeznaczenie" chip (384 px) and "Maks. dłuższy bok wysyłany" select (512 px) contradict each other. | `04-config-image-tab-scroll2-1600` |
| N8 | P2 | Error red fails contrast: 3.4:1 at 12 px; raw JSON detail ~2:1 at 10 px (batches, dialog errors). | `28` |
| N9 | P2 | Polish/English slips: "4 wygenerowanych wersji nie jest jeszcze zapisanych"; TH confirm "Yes/No" and "smile L2, laugh L2…"; "No API key for OpenAI."; HTTP text. | `17`, `42`, `10` |
| N10 | P2 | Test drawer: enabled without key; empty example gives "…: , bez…" in the final prompt; at 1280 it docks over the left scene controls. | `06`, `50-config-1280` |
| N11 | P3 | Config filter chips wrap to 3 lines ("Moinen's / Talking / Heads"). | `04` |
| N12 | P3 | Batch rows repeat the name per version ("Superhero, Superhero, Superhero"); "Wybierz wersję" shares the warning colour family with errors. | `29` |
| N13 | P3 | Directory menu: 15 entries; "Pokaż przedstawienie postaci" vs "Przedstawienie postaci" side by side. | `14` |
| N14 | P3 | Depth window: 760 px tall, mostly empty, no image preview, raw type key and model ids. | `36` |
| N15 | P3 | AI Tile review: "Odrzuć" drops the paid result without a question, "Powtórz" has no price; dialog 807 px tall at 900. | `33`, `35` |
| N16 | P3 | Keys window: eye buttons wrap under fields; builder pre-warm option inside the keys window. | `02` |
| N17 | P3 | A budget error stays in the dialog after the limit is raised. | `20` |
| N18 | P3 | Pick cards: "660 KB → 14 KB" file-size jargon; ~160 px thumbnails for a face decision. | `16` |

---------------------------------------------------------------------------------------------------

## 4. The five screens that hurt most

1. **TH workshop** (`38-th-workshop-after-wheel-1600.png`, `39-th-workshop-forced-scroll4-1600.png`): unscrollable, so the core action is unreachable; settings first, faces second, action last.
2. **Generate dialog** (`12-generate-waiting-teraz-1600.png`, `18-generate-moderation-error-1600.png`, `19-generate-budget-cap-hit-1600.png`): no cancel while waiting, raw English errors, two estimates, applies unseen.
3. **Config window "Moinens AI Gen"** (`04-config-image-tab-1600.png`, `05-config-depth-tab-1600.png`): Save at the end of a long scroll, silent loss of edits on type switch, contradicting reference-size controls, stale "wkrótce".
4. **Batches window** (`27-batches-window-1600.png`, `28-batches-failed-silent-1600.png`): failures silent and unreadable, rows nobody can attribute, icon-only actions.
5. **Sheet entry point on Invincible sheets** (`07-npc-sheet-portrait-tab-1600.png`, `07-npc-corner-button-zoom.png`): the module's main door is on the 6th tab, 22 px, half off the frame. (Honourable mention: the Foundry settings tab, 38 entries over 3950 px, `01-foundry-settings-aigen-p0-1600.png`.)

## 5. Scenario walk results

| Scenario | How | Result |
|---|---|---|
| New GM first setup | Live, no keys | Warning without a button -> Teraz still clickable -> English error + log row; keys found only via Foundry settings / Configure Settings tab; keys window has no check. |
| NPC portrait | Live, stubbed OpenAI | Entry hidden on the 6th tab; spinner only; image applied unseen; token untouched; description forgotten. |
| Item icon | Live (dialog only) | Button visible on the icon; generic 1024² portrait defaults. |
| Regenerate cheaply via Batch | Live, stubbed batch (submit, fail, complete) | Submit toast promises auto-apply; failure silent; ready toast not obviously clickable; disk discard without confirm. |
| Budget cap hit | Live (daily limit temporarily 0.2, restored) | Bare message, no route; padded number differs from shown estimate. |
| Missing key | Live | See first setup; Ctrl+Enter path also hits a missing Anthropic key. |
| Moderation-style error | Live, stubbed 400 | Raw English provider text, no next step, one error row per version. |
| TH table-ready for one character | Live up to the confirm (answered No) | Action unreachable by mouse; confirm itemised but total excludes depth; mixed modes. |
