# UX adversary: "make a character table-ready" (Talking Heads workshop + Moinens AI Gen)

⚠️ DEGRADED: single-context (I run as a sub-agent and was told not to re-delegate; the impeccable detector is not installed locally; opening Foundry or a browser was forbidden because a perf measurement is running). This is a code, template, CSS and lang review only. Nothing here was seen rendered. Every layout claim is inferred from CSS and markup and is marked **(inferred)**.

Method: impeccable `critique`, Assessment A only, adapted to an Operate-mode Foundry ApplicationV2 tool used by one GM, with the UI in Polish.

Read: TH `scripts/expr/workshop.mjs`, `generate.mjs`, `gen-plan.mjs`, `art.mjs` (statuses), `strip.mjs`, `pose.mjs`, `catalog.mjs`, `scripts/spectacle/intro-config.mjs`, `vs-controls.mjs` (entry points), `styles/module.css`, `lang/pl.json`, `dev/reviews/wave2-expressions.md`, `dev/review-ux.md`. ai-gen `scripts/limits.mjs`, `batch-app.mjs`, `batch/record.mjs`, `templates/batches.hbs`, `templates/generate.hbs`, `lang/pl.json` (batch, limit and depth keys), `api.mjs` (batch item names).

Severity: **P0** loses money or data with no warning · **P1** a normal journey goes wrong or confuses · **P2** friction or inconsistency · **P3** polish.

---

## Journey map: one character, defaults (pictures Batch, depth through the API Batch, strip 2.5 Batch, pose 2.6 Now)

| # | Step | Where | Clicks | Windows | Confirms | Wait |
|---|------|-------|--------|---------|----------|------|
| 1 | Right-click the actor > "Talking Heads: miny…" | actor directory | 2 | +1 workshop | | |
| 2 | Check the default selection (everything + strip + pose), scroll past settings, tiles, strip, eye frame and pose to the estimate and button | workshop | 0 (scroll) | | | |
| 3 | "Generuj zaznaczone ($x)" | footer | 1 | +1 dialog | | |
| 4 | Confirm (list: anchor, N expressions, depth line, strip, pose) | DialogV2 | 1 | -1 | 1 | |
| 5 | Anchor batch + strip batch are sent; then the **pose runs Now** while the whole workshop is disabled | workshop | | | | W1: pose Now, about 30-90 s, blocking |
| 6 | Anchor batch arrives; the expressions batch is sent automatically (toast) | background | | | | W2: anchor batch, minutes up to 24 h |
| 7 | The anchor's depth map goes out as its own depth batch; the expressions batch arrives; their 8 maps go out as another depth batch | background | | | | W3 + W4: two more batch round trips |
| 8 | Reopen the workshop to look at the results | directory | 2 | +1 | | |
| 9 | (often) The pose has an extra limb: regenerate the pose, confirm, wait, pick from history | pose panel | 3 | +1 dialog | 1 | W5: Now, blocking |
| 10 | (sometimes) Move the strip band: slider + "Zastosuj" | strip panel | 2 | | | |
| 11 | (strip refused) Drag the eye frame, "Zapisz ramkę" | eye frame | 2+ | | | |
| 12 | Right-click the actor > "Przedstawienie postaci", type title, quote, colour, "Pokaż mi", "Zapisz" | separate intro window | 5 + typing | +1 | | |

- **Happy path:** about 11 clicks, 3 windows (workshop, confirm, intro) plus a reopen, 1 confirmation, 4 sequential waits (pose Now, anchor batch, expressions batch, depth batches), and 5 provider batches + 1 Now call.
- **Realistic** (one pose retry, one crop): about 18 clicks, 2 confirmations, 5 waits.
- **Cast of 8 NPCs before a session:** about 90-145 clicks, 24-32 window opens, 8-16 confirmations, 40 provider batches (8 anchor + 8 strip + 8 expression + 16 depth), and 8 blocking pose waits. No screen shows which of the 8 are done.
- **Fastest possible "table-ready" in Batch mode:** three chained batch round trips (anchor > expressions > depth). Every trip only progresses while a GM browser with the key is open. The UI tells the GM "a few minutes, at most 24 h" for one of them.

---

## Ranked findings

### 1. P0: the bulk cast run can run out of ai-gen's 32 batch slots part-way through, and the failure lands hours later in English
- **Scenario:** before a session the GM opens 8 NPC workshops in turn and clicks Generate on each (defaults). That sends 8 anchor batches and 8 strip batches at once (16 active). Each anchor that arrives sends 1 expressions batch and, once its batch settles, 1 anchor-depth batch. Each expressions batch that arrives sends 1 more depth batch. Active records overlap, so the peak comes close to or passes 32. `putBatch` then throws `Too many tracked batches (32); remove finished ones from the list.` (English, `batch/record.mjs:95`). Where that lands:
  - expressions after an anchor: `thenNotSent` shows a permanent toast, and the keys go back to "missing";
  - depth: `bumpDepthPending`, which gives up silently after 3 tries (`DEPTH_PENDING_TRIES`);
  - a later strip, pose or manual run: a toast in the middle of a session.
- **Where:** `generate.mjs` runBatch / submitExpressions / submitStrip / submitDepthBatch (one batch per actor per stage); `record.mjs` SLOTS = 32 (only finished records can be evicted).
- **Why it matters:** the GM did everything right and paid for the anchors, and the set is silently half-built. The default design spends batch slots on stage × actor, not on work.
- **Direction:** a cast-level run that puts all actors' anchors in one batch, all strips in one, and so on. Failing that, a pre-flight check before the confirm: "this run needs about K batch slots, F are free". Localize the slot error and say what to do.
- **Verified?** Slot count, eviction rule and per-stage batch creation are read from code. The exact peak depends on arrival timing and was not measured.

### 2. P1: nothing tells the GM a character is "complete", and there is no cast view
- **Scenario:** two days before a session the GM asks: "which of my 8 NPCs are ready?" The only way is to open 8 workshops and read 9 tile statuses, the strip status, the eye-frame state and the pose status in each, then open 8 intro windows. "Ready" itself is undefined. Is a tile `gotowa, bez mapy głębi` (flat) ready? `ze starego wzorca`? A strip that was refused but has an eye frame?
- **Where:** `workshop.mjs` (per-actor only); `intro-config.mjs` (separate, not linked); the actor directory shows nothing.
- **Why:** this is the job's end state, and it is invisible. Peak-end: the end of the journey is a guess.
- **Direction:** one readiness line at the top of the workshop: anchor ✓, 8/8 expressions, 9/9 depth, VS image (strip or eye frame), pose, intro text. Show it in the directory too (a context-menu badge or tooltip), plus a "Cast" window listing the scene's or folder's actors with the same columns, multi-select, and one combined estimate/confirm.

### 3. P1: "Now" does not mean "now", and one default run mixes four delivery modes the GM did not pick
- **Scenario:** the GM picks `Tryb: Teraz` to get faces before tonight's session. Pictures come back in this browser, but the depth line still says `Model obrazu przez API, batch`, so each tile reads `mapa głębi w batchu…` and parallax arrives minutes or hours later. Meanwhile, under the default Batch mode the pose silently runs Now (2.6 Sunburst has no batch) and locks the window. The confirm dialog's head says one mode (`headMode` = the pictures' mode), and its closing hint is either Confirm.Batch or Confirm.Now. It never says "pose now, the rest later".
- **Where:** `workshop.mjs:346` (mode), `:353` (depthChoice, independent), `#poseOpts` / `#stripOpts` (shared mode, but downgraded per model); `#runConfirmed` headMode; lang `Pose.ModelHint`.
- **Why:** four separate model/mode selectors (pictures, depth, strip, pose) plus a shared mode with silent per-model fallback make the arrival time unpredictable. The ai-gen dialog solves the same choice with two buttons showing both prices side by side (`generate.hbs` footer: `Teraz $x` / `Batch $y`). TH uses a dropdown with one price.
- **Direction:** the confirm dialog gets a "when it arrives" column per line (now / batch, about N min / after the anchor). Put the mode on the Generate buttons the ai-gen way: "Teraz ($a)" and "Batch ($b)". Depth follows the run's mode unless the GM overrides it in an "Advanced" section.

### 4. P1: a one-click Batch run makes the strip and pose from the PORTRAIT, a Now run makes them from the ANCHOR, and the Now confirm text says the wrong one
- **Scenario A (Batch):** new character, defaults. `#runConfirmed` sends the anchor batch, then runs `#runStrip` / `#runPose` immediately. `stripRefFor` / `poseRefFor` find no anchor yet, so both use the portrait flattened on grey. Strip.About promises "na podstawie wzorca (inaczej portretu)". The GM gets a strip and pose that do not match the cleaned-up anchor style, pays to redo them, and does not know why.
- **Scenario B (Now):** the confirm dialog computes `Referencja: portret` before the run. `runNow` then makes the anchor first, and the strip and pose use the anchor. The dialog was wrong.
- **Where:** `workshop.mjs:719-720` (confirm refs), `:748-749` (order); `generate.mjs` stripRefFor / poseRefFor.
- **Direction:** chain strip and pose after the anchor the way expressions are (`then`), or at least show "after the anchor" in the confirm and have the reference resolved when the job is sent.

### 5. P1: failed or refused expressions are forgotten on reload, so "Zaznacz brakujące" walks the GM into the same refusal again
- **Scenario:** a batch returns `sad` refused by moderation and `angry` failed. One permanent toast lists them, and the tiles show `odrzucony (moderacja)` / `błąd`. Those tile states live only in the in-memory `progress` map (`reportPictureFailures` → setProgress). After F5 or tomorrow, both tiles read `brak`. Default selection and "Zaznacz brakujące" re-select them, and the GM repeats the refused prompt. Strip and pose do persist their error (`vsStripGen.error`, `introPoseGen.error`) and show a FailedNote, so the same kind of failure behaves two ways in one window.
- **Where:** `generate.mjs:497-510`; `gen-plan.mjs` defaultSelection / missingSelection; `art.mjs` expressionStatus.
- **Direction:** persist the last error per item (like strip/pose), show it on the tile, and leave refused items out of the default selection (strip/pose already do: "a refused character is not asked again by default").

### 6. P1: failure toasts send the GM to the ai-gen batch window, which cannot fix the problem and cannot say whose items they are
- **Scenario:** toast: `nie przyszły obrazy z batcha: … Szczegóły i ponowienie: okno batchy Moinens AI Gen.` The GM finds that window under ai-gen's own scene-control category; nothing links there from the toast or the workshop. Its rows list item names `anchor.k3j9xq_raw, smile.p0a8de_raw` or `smile depth`, with no actor name. With 8 NPCs, 40 rows look alike. Its only "retry" is "Ponów zapis", which re-downloads a paid image that failed to save. Regenerating a failed or refused expression can only be done in the TH workshop.
- **Where:** lang `Notify.PicsBatchFailed`, `Notify.DepthBatchFailed`; `batch-app.mjs:71` (names = `meta.name`); `generate.mjs` stems() → item `name`.
- **Direction:** put the actor name in the item name or meta, and have the batch window show "Talking Heads · <actor> · <stage>". Change the toast copy to "Generate again in the workshop (Miny)". Add a button in the workshop's pending line that opens the batch window (`aigen().openBatches`), filtered to this actor if possible.

### 7. P1: the budget the GM approves is not the budget that gets checked; the chained stages are re-checked hours later against ai-gen's daily/monthly limits
- **Scenario:** daily limit $2. The GM confirms 8 full sets one after another. Each confirm shows only its own run and TH's per-run cap ($1 default, client-scoped). ai-gen reserves only the anchor batch (`pendingBatchCost` counts the submitted record). When the anchors arrive, the 8 expression batches and then 16 depth batches are checked against the daily limit as they go out. Some fail with `Przekroczony zostałby budżet dzienny`, which becomes `thenNotSent` or a silently bumped depth marker. The GM approved a whole set, gets half, and the explanation is a toast while they are away.
- **Where:** `limits.mjs` check(); `generate.mjs` runBatch `then`, orderDepthBatch; `workshop.mjs` cap.
- **Direction:** show "today: spent $a + pending $b of $L" in the workshop estimate. Check the whole chained run (anchor + then + depth) against the daily/monthly remainder before the confirm and refuse up front. Or reserve the chained cost on the anchor's record.

### 8. P1: the window's hierarchy buries the result and the action; settings come first, and the price and button come last after about 2000 px
- **Scenario (inferred from markup/CSS):** order: head, an 8-group settings fieldset (model, mode, 2 qualities, key colour, depth engine, strip model+quality, pose model+quality, cap, each with a hint paragraph), the depth hint, 9 tiles (5 per row at 860 px, 9:16 thumbnails, about 2 rows × 290 px), the strip panel with crop preview, the eye-frame tool (380 px picture + canvas), the pose panel with history, the pending line, the estimate, and finally the footer. The cost and "Generuj" sit at the very bottom of a scroll. The settings the GM changes once are above the faces they came to see, every time.
- **Where:** `workshop.mjs:371` assembly order; `module.css:167-210`.
- **Direction:** a sticky footer with estimate + Generate; settings collapsed into a `<details>` ("Generowanie: GPT Image 2.5 Flare · Batch · medium/high · zmień"); tiles first; the eye-frame tool collapsed when a strip exists (its own state text already says the frame is unused then).

### 9. P2: one selection drives two different paid actions
- **Scenario:** the GM ticks 3 existing expressions to redo their depth ("Głębia zaznaczonych"), confirms, done. The ticks stay. Later the GM clicks "Generuj zaznaczone" to fill the missing ones, and the run regenerates those 3 paid pictures as well. The confirm lists them by key, so it is caught only if read. `selected` is cleared after a Generate run but not after a depth run.
- **Where:** `workshop.mjs` #onDepthSelected (uses `this.selected`), `#depthConfirmed` (no reset).
- **Direction:** clear the selection after a depth run, or give depth its own per-tile action and drop "Głębia zaznaczonych" for a "Brakujące mapy głębi" button that never touches the picture selection.

### 10. P2: Now runs cannot be cancelled, lock the whole window, and the copy gives the wrong warning
- **Scenario:** a Now run of anchor + 8 expressions plus a 2.6 pose. Every control is disabled for minutes. `runNow` accepts a `signal`, but the workshop never passes one, so there is no Stop button (ai-gen's own dialog shows a spinner on the active button). Confirm.Now says "Nie zamykaj tego okna do końca". By design (wave-2 M1) the run continues when the window is closed. What actually loses money is reloading or closing the browser tab mid-request: that request is unrecoverable, and the tile returns to `brak`.
- **Where:** `workshop.mjs:743` (no signal), lang `Confirm.Now`.
- **Direction:** a Stop button wired to an AbortController (stops new requests; paid ones still finish), and a progress line "3/9 · $0.04". Change the copy to "Okno możesz zamknąć; nie przeładowuj strony do końca."

### 11. P2: ai-gen's own settings say generative depth is "never through Batch" while TH defaults to exactly that
- **Where:** ai-gen lang `AIIMG.Depth.GenConfirmHint` = "Każde użycie pokazuje szacunek kosztu i czeka na Twoje OK. Nigdy automatycznie, nigdy przez Batch." (config.hbs:376). TH: `DEPTH_PREFS_V` migration to generative + batch, auto-ordered after pictures. TH also answers ai-gen's per-map confirm itself (`confirmPaid` within the approved figure).
- **Why:** a GM checking "can this spend money without asking?" in ai-gen's settings is told no. Through TH it can, within one earlier confirm, including the start-up re-queue (`requeuePendingDepth`).
- **Direction:** reword the ai-gen hint for the module-driven case ("…when started from this sheet; modules such as Talking Heads may order maps in batch after you confirm their run"), and list TH's owed depth orders in the batch window.

### 12. P2: status language does not match across the two modules, and Polish gender is wrong in TH's shared status keys
- TH tile statuses are lower-case adjective phrases with an ellipsis (`w batchu…`, `po wzorcu…`, `mapa głębi w batchu…`, `opłacony, nieprzetworzony`). ai-gen batch statuses are capitalized (`Oczekuje`, `Wysyłanie`, `Gotowy`, `Błąd`). The same state has different words in each.
- `Status.*` is shared by tiles (mina, feminine), the strip (`pasek`, masculine) and the pose (`poza`, feminine). The results are `Pasek VS: gotowa`, `Poza intro: ustawiony ręcznie` and `Poza intro: odrzucony (moderacja)`.
- Batch wording appears three ways: TH `Batch (pół ceny, wyniki po kilku minutach, najdłużej 24 h)`, TH depth `batch (pół ceny, przychodzi później)`, ai-gen `Batch (24 h, −50%)`.
- Cost formatting: the TH main estimate shows `$0.123` (no ≈), the TH strip/pose lines show `≈ $0.012`, ai-gen batches show `~$0.012` (estimate) or `$0.012` (real), and the ai-gen test dialog shows `~0.012 USD`.
- Icon collision: `fa-layer-group` is ai-gen's Batches control, and TH uses it for "depth map".
- **Direction:** one status vocabulary (noun-free, gender-neutral: `gotowe`, `w kolejce (batch)`, `w toku`, `błąd`, `odrzucone`), one cost format (`≈ $0.012` estimate, `$0.012` paid), one batch phrase, and a distinct depth icon (e.g. `fa-mountain` / `fa-cube`).

### 13. P2: the "paid, not processed" state is high-stakes but looks like any other tile
- `is-unprocessed`, `is-refused`, `is-batch` and `is-afterAnchor` get no styling (`module.css:175-176` colours only failed/oldAnchor/flat). The free recovery is an unlabelled gear icon (`fa-gears`, tooltip only), one of up to 6 icon buttons on a 150 px tile.
- **Direction:** a warning colour and a labelled button "Przetwórz (za darmo)" on that tile, plus a count in the head ("1 opłacony obraz czeka na przetworzenie").

### 14. P2: the intro text is a separate journey with no link from the workshop
- The workshop makes the pose the intro shows. The intro window (title, quote, colour, "Pokaż mi") is reached only from the token HUD or the directory menu. The workshop's pose panel has no "Podgląd intro" or "Tekst intro" link, and the intro window shows nothing about whether a pose exists.
- **Direction:** a link "Przedstawienie postaci…" plus the current title next to the pose panel, and a preview button there.

### 15. P3: smaller items
- **Icon-only buttons:** tile buttons (regen, revert, reprocess, depth, stage) and strip/pose buttons have `data-tooltip` but no `aria-label`. ai-gen's batches template sets both. **(a11y, consistency)**
- **Prefs scope:** `genPrefs` (model, mode, cap) is client-scoped. On another browser the per-run cap silently reverts to $1 and the model to the default.
- **Eye frame delete:** "Usuń ramkę" (trash) deletes the saved eye frame with no undo and no confirm. Revert and pose-clear are reversible.
- **Opening the window:** the workshop opens at 860 px with auto height. With the eye tool's 380 px view and the 2-row tile grid it will exceed a 1080p viewport **(inferred)**.
- **`About` copy:** opens with internal concepts ("jedna przeróbka portretu na jednolitym tle kluczującym") before telling the GM what to do. One line would do: "Kliknij Generuj: najpierw wzorzec (mina neutralna), potem pozostałe miny."
- **Multiple GMs:** `progress` and the run lock are per client. A second GM (or a second tab) sees no `generuje…` and can start a duplicate Now run. Batch duplicates are caught because records are world-scoped.

---

## Strengths (keep these)
1. **Money-safety engineering is serious:** one in-flight lock per actor that survives closing the window; the pending/in-flight de-duplication with an explicit "this will pay again" warning in the confirm; paid-but-unprocessed pictures kept and re-processable for free; replay guards; depth orders persisted and re-queued after reload.
2. **The confirm dialog is itemized:** anchor, expressions with keys and levels, strip and pose with model and reference, and depth with style sources, then a total. Few tools show this much before charging.
3. **Free recoveries exist and are labelled "bez kosztu"/"za darmo":** revert, strip re-crop, pose history, reprocess. They match ai-gen's "Ponów zapis (… bez nowej generacji i kosztu)".

## Heuristics (Nielsen, 0-4)

| # | Heuristic | Score | Key issue |
|---|-----------|-------|-----------|
| 1 | Visibility of system status | 2 | Per-tile states are rich, but completeness, cast state, chained-stage ETA and failures after reload are invisible (2, 3, 5) |
| 2 | Match with the real world | 2 | "wzorzec / klucz / batch / mapa głębi w batchu…" is pipeline vocabulary, not GM goals |
| 3 | User control and freedom | 2 | No Stop for Now, no cancel for chained stages from TH, one selection for two actions (9, 10) |
| 4 | Consistency and standards | 1 | Two status vocabularies, three batch phrases, four cost formats, gender errors, icon collision, contradicting ai-gen hint (11, 12) |
| 5 | Error prevention | 2 | Strong de-duplication, but budget and slot limits are checked after the confirm (1, 7) |
| 6 | Recognition rather than recall | 2 | The GM must remember which actors were done and where the batch window lives (2, 6) |
| 7 | Flexibility and efficiency | 1 | No bulk path for a cast; 8 windows, 8 confirms, 40 batches (1, 2) |
| 8 | Aesthetic and minimalist design | 2 | Settings and long hints above the content; eye tool always expanded (8) |
| 9 | Error recovery | 2 | Good free recoveries, but toasts point to a window that cannot recover (6); refused items are re-selected (5) |
| 10 | Help and documentation | 3 | Hints are thorough, sometimes too long, and one contradicts ai-gen (11) |
| **Total** | | **19/40** | **Works for one careful GM and one character; breaks down for a cast** |

## Cognitive load
- **Decision points over 4 options:** the settings fieldset has 11 controls; each tile has up to 6 actions + a checkbox + a level; the footer has 3 primary-looking buttons.
- **Working-memory tasks:** which run mode applies to which part; which actors are done; which ai-gen batch row belongs to whom.

## Persona red flags
- **GM prepping 8 NPCs at 23:00 before a session:** no cast view, serial waits, invisible chained stages. They will close the laptop believing the sets are coming, but batches only progress with a GM browser open (`Mode.hint` says so in one hint line under a dropdown).
- **Budget-conscious GM:** approves a total that is not what is checked (7). The per-run cap is per browser.

## Provocative questions
- Should "table-ready" be a first-class state that both modules compute, so the directory, the workshop and a cast window all read one function?
- Is per-stage batching worth its cost in slots and waiting, versus one cast-wide batch per stage?
- Does a GM ever need four separate model selectors on the main screen, or are strip/pose/depth models an "Advanced" concern?

Questions skipped: the caller asked for a report file, not an interactive critique close.
