# UX adversary: Moinens AI Gen, core image generation

DEGRADED: single context (static review of code, templates, CSS and lang only; no Foundry, no browser, no detector run, no sub-agents, per the brief). Every finding is from reading code; nothing here was observed in a live client. Line numbers are from the working tree on 2026-11-25 (HEAD 5ba218d).

Method: impeccable `critique` (Nielsen heuristics, cognitive load, states, copy, consistency, accessibility), adapted to an ApplicationV2 module that a Polish-speaking GM uses at the table. Mode = Operate: success means "the right picture lands on the right document, at a known cost, with no surprises".

Scope: the image pipeline (sheet/directory entry, generate dialog, pick window, batch, call log, keys, config window, limits) plus how the depth, parallax, AI Tile and wand entry points sit next to it. Out of scope: the AI builder drawer (`scripts/build/*`) and the Talking Heads workshop.

---------------------------------------------------------------------------------------------------

## 1. Map of entry points and screens (as I understand them)

Entry points (GM only, all of them):

| # | Where | What opens | Code |
|---|---|---|---|
| E1 | 22 px round overlay button at the bottom-right corner of the sheet portrait (Actor, Item, MacroConfig) | Generate dialog for that document | `sheet-button.mjs` `inject()`; style `module.css:27` |
| E2 | Right-click on an entry in the Actor / Item / Macro directory (and in compendium windows) | Same Generate dialog | `context-menu.mjs` |
| E3 | Left toolbar, own category "Moinens AI Gen" (wand icon): 4 tools | Config ("Ustawienia Moinens AI Gen"), Batches, Call log, AI Tile | `module.mjs:169-197` |
| E4 | Foundry Configure Settings, module tab: "Edytuj klucze API" menu + about 20 plain settings (limits, Claude model/effort, optimisation, estimate tables, tile fade, portrait/token parallax, builder) | Keys window; Foundry's own settings form | `keys-app.mjs:140`, `settings.mjs`, `parallax/*`, `build/build-settings.mjs` |
| E5 | Overlay buttons next to E1: "Dodaj głębię" (when depth is on for the type), "Pokaż paralaksę" (when a depth file exists) | Depth window / parallax window | `depth/entry.mjs`, `parallax/entry.mjs` |
| E6 | Actor sheet header menu: "Generuj głębię (portret)"; token HUD: "Generuj głębię (obraz tokenu)" | Depth window | `parallax/portrait.mjs:816`, `token-parallax.mjs:962` |
| E7 | Permanent notification "Batch dla X gotowy: wybierz wersję" (click on the toast) | Pick window (disk) | `module.mjs:21-45` |
| E8 | `game.modules.get("moinens-ai-gen").api` (other modules, macros) | generateImage / submitImageBatch / pick window in hand-off mode | `api.mjs` |

Screens:

- S1 Generate dialog (`generate-dialog.mjs`, `generate.hbs`): description + Claude wand, extra references (drop/paste/pick, per-image "purpose"), "save as permanent reference", versions 1-8, transparent (some models), "Podgląd przed zapisem" (only when versions = 1), collapsible final prompt, a read-only summary (provider, model, resolution, refs n/max, saved-as, estimate, token breakdown), buttons **Teraz** and **Batch (24 h, −50%)**.
- S2 Pick window (`pick-app.mjs`, `pick.hbs`): grid of versions, zoom, "Użyj tej", "Zachowaj pozostałe", "Wygeneruj więcej", "Odrzuć wszystko"; close asks Save all / Discard all / Cancel.
- S3 Batches window (`batch-app.mjs`, `batches.hbs`): table (created, provider/model, items, status, cost) and icon buttons: pick, retry save, cancel, abandon, remove; "Sprawdź teraz".
- S4 Call log (`log-app.mjs`, `log*.hbs`): filters, totals (spent, queued, avg time), expandable rows, CSV/JSON export, clear.
- S5 Config window (`config-app.mjs`, `config.hbs`, 980×680): type list with group filters, a usage line, tabs Image | Depth, cards Model and size / Default mode / Output / Prompt template / References; Depth tab with about 25 controls; Save / Reset; docked Test drawer (`test-drawer-app.mjs`) with paid test runs.
- S6 Keys window (`keys-app.mjs`, `keys.hbs`): four provider keys + Anthropic + builder pre-warm.
- S7 AI Tile dialog and review (`tile/tile-app.mjs`, `tile-dialog.hbs`, `tile-review.hbs`), depth window (`depth.hbs`), parallax window (`parallax.hbs`).

Flows:
- Teraz, 1 version, preview off (the default): generate → save → `doc.update({img})` → toast. No picture is shown before it is applied.
- Teraz, more than 1 version or preview on: generate → S2 → "Użyj tej" applies.
- Batch, 1 version: submit → poller every 5 min while a GM with the key is online → result saved and **applied to the document automatically**.
- Batch, more than 1 version: as above → status "awaiting-pick" → permanent toast E7 → S2 (disk).

---------------------------------------------------------------------------------------------------

## 2. Design health score

| # | Heuristic | Score | Key issue |
|---|---|---|---|
| 1 | Visibility of system status | 2 | A Teraz run shows only a spinner (up to 3+ min). Batches that finish or fail say nothing (F4). |
| 2 | Match system / real world | 2 | Errors are raw provider text in English (F11). Labels use "Batch", tokens, endpoint and raw model ids. |
| 3 | User control and freedom | 1 | No cancel for Teraz (F9). No undo of an applied image (F1, F2). Unsaved type edits are dropped silently (F7). |
| 4 | Consistency and standards | 2 | Cost confirmation differs between paths (F12). One wand icon means four things (F16). "Otwórz ustawienia" opens the wrong type (F13). |
| 5 | Error prevention | 2 | Good: no paid call when the image cannot be applied (`assertCanApply`). Bad: "0 = no limit", Enter discards paid images, Reset has no confirm. |
| 6 | Recognition rather than recall | 2 | Keys live in Foundry's settings; descriptions are not remembered (F5, F15). |
| 7 | Flexibility and efficiency | 1 | No multi-document batch; model and quality cannot change per run (F6, F14). |
| 8 | Aesthetic and minimalist design | 2 | Dense summary in S1; settings in three places (F21, F28). |
| 9 | Error recovery | 2 | Good: "Ponów zapis" for paid but unsaved images. Bad: moderation blocks and budget blocks give no next step (F8, F11). |
| 10 | Help and documentation | 2 | Many hints, but no first-run guidance and two stale "wkrótce" notices (F22). |
| **Total** | | **18/40** | **Needs work. The core engine is careful; the journey around it is not.** |

Strengths worth keeping:
- Money safety in the engine is real: budget reservation across parallel calls, refusal before paying when the document cannot be updated, a paid image moved to the picker when the save fails, "Ponów zapis" for batch results, and redacted errors.
- Transparency: the exact final prompt is visible and copyable, the estimate says whether it is learned or from the table, and the call log has real-vs-estimated tokens.
- Accessibility basics in S5 (radiogroups, `aria-*`, focus restore after re-render), icon buttons with `aria-label` in S3 and S4.

---------------------------------------------------------------------------------------------------

## 3. Scenario walk-throughs

**A. A new GM wants a token for an NPC.** Enable the module → nothing tells them what to do next. Open an NPC sheet → there is a tiny wand circle on the portrait corner (if they notice it) → dialog shows "Brak klucza API dla tego dostawcy. Dodaj go w ustawieniach modułu." with no button → they open the toolbar "Ustawienia Moinens AI Gen" (the obvious "module settings"): no keys there → find Configure Settings → module tab → "Edytuj klucze API" → paste → back to the sheet, reopen the dialog. Type a description (required even for "Goblin", because the default template is just `{description}`) → "Teraz" → spinner for 20-180 s, no cancel → the actor **portrait** is replaced without being shown first. The **token** is unchanged: the module never writes `prototypeToken.texture.src` and has no token entry point; the token HUD offers only "Generuj głębię". Breaks at: F5, F3, F2, F9, F15.

**B. Regenerate 8 item icons cheaply overnight.** The cheap path is Batch, but the default model (gpt-image-2.6) has no Batch API, so the Batch button is disabled with a tooltip → change the model in the config window for each item subtype involved (no copy between types) → back to each of 8 sheets or directory entries → type 8 descriptions → click Batch 8 times = 8 batch records (32-slot ceiling) → leave. Results come only while a GM browser with the key is open (poll every 5 min). With 1 version each, every result **replaces the item image automatically**, unseen, overwriting anything changed since. With more versions, 8 permanent toasts pile up. Breaks at: F6, F1, F4, F14, F25.

**C. A batch failed while I was away.** Come back → no toast for "error", "cancelled", "done with failures" or "retry available" (only "awaiting-pick" announces itself) → you only learn by opening the Batches window by hand → error text is English and provider-raw, partly only in a tooltip → three similar icon buttons (cancel / abandon / remove) with long tooltips. A Gemini batch not collected within 48 h loses its result files; after 72 h the record becomes "No result after 72 h; abandoned locally." with no notice. Breaks at: F4, F18, F11.

**D. I hit the budget cap mid-run.** Dialog error: "Przekroczony zostałby budżet dzienny 5 USD." It does not say what was spent, what the run would cost, or where to change the cap. The dialog's estimate (~$0.20) can fit under the remaining budget and still be blocked, because the limit uses a different, padded number. A GM who sets the cap to 0 "to stop spending" turns the protection off. Breaks at: F8.

---------------------------------------------------------------------------------------------------

## 4. Findings, ranked

Severity: **P0** loss of paid work or data with no warning; **P1** major (breaks a core scenario or risks money or document state); **P2** moderate (friction, confusion, inconsistency); **P3** minor (polish, wording).

No P0 found: the engine's money safety holds. The worst items are P1.

### F1. P1: a 1-version Batch replaces the document image unattended, with no review and no undo
- Scenario: B, C.
- Where: `generate-flow.mjs` `runBatch` (`pick: count > 1`); `batch/apply.mjs:49` `applyImage(...)` for non-pick records; toast `AIIMG.Gen.Queued` "Zastosuje się automatycznie po zakończeniu."
- Why it hurts: the result lands hours later, maybe mid-session in front of players, and overwrites whatever the GM put on the document in the meantime. Nobody sees it first. The previous image path is not kept, so the only way back is to dig through the file browser.
- Direction: treat every batch result as "ready to review" (or make auto-apply an explicit opt-in per run). Before applying, check that the document image is still the one it had at submit time; if it changed, park the result for review. Keep the previous `img` (for example in a flag) and offer "Przywróć poprzedni obraz".

### F2. P1: "Teraz" with the defaults applies an image the GM has never seen
- Scenario: A.
- Where: `generate-dialog.mjs:93` (`preview` from prefs, default false); `#run` → `runFast` → `commitCandidate(..., apply: true)`.
- Why it hurts: the first-ever result goes straight onto the sheet. If it is bad (wrong style, moderation-softened, odd crop), the old image is gone. The checkbox "Podgląd przed zapisem" is the safe path, it is off by default, and it disappears when versions > 1 (`showPreview`).
- Direction: always show the result in S2 (one card is fine), with "Użyj tej" as the default button and Enter as the shortcut. Drop the checkbox, or invert it ("Zastosuj od razu, bez podglądu") for power users. Pair this with "previous image" undo (F1).

### F3. P1: there is no token image flow
- Scenario: A ("token for an NPC").
- Where: `generate-flow.mjs` `FIELD = "img"`, `save-image.mjs:260` `applyImage(uuid, path, "img")`; `image-types.mjs` has one key per Actor subtype; the token HUD has only depth (`token-parallax.mjs:962`).
- Why it hurts: in Foundry the token is what players see on the map. A GM expects "generate token" and gets a portrait. Portrait and token need different framing (bust vs top-down or round, transparent background, smaller size), but one type key per actor subtype cannot hold two prompt templates.
- Direction: add a "Cel: Portret / Token / Oba" choice in S1 (writing `prototypeToken.texture.src`, and placed tokens on request). Give each actor type a second sub-config for tokens (template, size, transparent). Put "Generuj token AI" in the token HUD next to the depth button.

### F4. P1: batch outcomes other than "awaiting-pick" are silent
- Scenario: C.
- Where: `module.mjs:160-166` (`announce` fires only for `awaiting-pick`); `batch/poller.mjs` `enforceMaxAge` (72 h) silently marks records `error`; nothing announces `done`, `error`, `cancelled` or `retryable`.
- Why it hurts: "a batch failed while I was away" is invisible unless the GM remembers to open S3. Paid-but-unsaved results (`retryable`) are the case that most needs attention, and it is silent. The toolbar Batches tool has no badge or count.
- Direction: one summary notification at login and on change ("Batche: 2 gotowe, 1 błąd, 1 do ponowienia zapisu", clickable to S3). A count badge on the toolbar tool. Warn before the 48 h Gemini and 72 h local expiry while a GM is online.

### F5. P1: first setup of API keys is hidden and the hints point to the wrong place
- Scenario: A.
- Where: keys exist only as a settings menu (`keys-app.mjs:140`). The dialog warning `generate.hbs:2-4` "Dodaj go w ustawieniach modułu" has no button, while the wand (`enhance/ui.mjs:80`) and the test drawer (`test-drawer-app.mjs:128`) do open the keys window. The toolbar tool is called "Ustawienia Moinens AI Gen" (`AIIMG.Controls.Open`) and has no keys. `AIIMG.BatchNoKey` repeats "w ustawieniach modułu".
- Why it hurts: "ustawienia modułu" naturally reads as the module's own settings window, which is the one place the keys are not. The Teraz button stays enabled without a key and fails with an English "No API key for OpenAI." that also writes an error row to the log (`generate-flow.mjs` `preFail`). There is no "check key" action: a wrong key shows up only as a CORS/network error on the first paid attempt (`providers/util.mjs` `normalizeError`).
- Direction: add a "Klucze API" button to the S1 warning, to S5 (header or footer) and as a fifth toolbar tool. Disable Teraz/Batch while the key is missing, and say why on the button. On first GM login with no keys, show a one-time "Zacznij: dodaj klucz" notice. Add a free key check (a models-list GET) with the result shown next to each field.

### F6. P1: there is no multi-document generation; "cheap overnight for N documents" is N manual dialogs
- Scenario: B.
- Where: entry points are per document only (`sheet-button.mjs`, `context-menu.mjs`); `runBatch` makes one record per document; `batch/record.mjs:8` `SLOTS = 32` with the English error "Too many tracked batches (32); remove finished ones from the list." (`record.mjs:95`).
- Why it hurts: batch is the money-saving feature, yet it is the most laborious path. Eight sheets, eight descriptions, eight records, eight possible permanent toasts. The slot ceiling turns a large job into a hard stop mid-way.
- Direction: a "Generuj dla zaznaczonych" directory context entry (multi-select or folder) that opens one batch builder: a table of documents with a description cell each (prefilled from name or last description), one model and quality choice, one estimate and one record. Results go to a single review grid.

### F7. P1: unsaved type edits vanish silently; Reset has no confirmation
- Where: `config-app.mjs` `#onSelectType` and `#onFilter` set `draft = null`; `_onClose` drops the draft; `#onReset` calls `resetConfig` immediately (it wipes prompt template, references and output).
- Why it hurts: S5 is a long two-column form. Edit the prompt, click another type in the list to compare, and the edit is gone without a word. Reset next to Save destroys a carefully built type, references included, in one click.
- Direction: a dirty marker on the type in the list and on Save. Ask "Zapisać zmiany w {typ}?" (Zapisz / Odrzuć / Anuluj) on switch and close. Put Reset behind a confirmation that names what is lost, or move it into a "…" menu.

### F8. P1: budget blocks are opaque, inconsistent and easy to misconfigure
- Scenario: D.
- Where: `limits.mjs` `check()`; texts `AIIMG.Limits.*`. The limit uses `estimateInfo().limit` (learned median × 1.25, never below the dearest of the last 3, `cost-learning.mjs:10`), while S1 shows `.display` (`generate-flow.mjs` `estimateTotalInfo`). The OpenAI per-request limit is checked against the whole `n`-image request, Gemini/OpenRouter per image (`executeGeneration`: `perRequest: provider === "openai" ? est : one`). Limits live in Foundry settings (`settings.mjs:66-77`); current usage is shown only in the S5 sidebar (`config.hbs:29-32`), and without the limits.
- Why it hurts:
  - The GM sees "~$0.20" with $0.50 left and is still blocked, which looks like a bug.
  - 8 versions on OpenAI are blocked by the $1 per-request cap while the same 8 on Gemini pass.
  - The message gives no spent amount, no remaining amount, no run cost and no route to the setting.
  - "0 = BEZ LIMITU" is a trap for someone who wants to stop spending; the caps warning only helps if they read the hint.
- Direction: the block message names the spend, the remaining budget and the padded estimate ("Dziś wydano 4,62 z 5,00 USD; ten przebieg może kosztować do 0,48 USD (szacunek z zapasem)"), with a "Zmień limit" button. Show the same padded number in S1 as "do ~X". Apply the per-request cap per image for every provider. Show "dziś X / limit Y" in S1 and S4. Replace "0 = no limit" with an explicit "bez limitu" checkbox.

### F9. P1: a Teraz run cannot be cancelled; closing the dialog hides the outcome
- Where: `generate-dialog.mjs` `#run` passes no `signal` to `runFast` or `generateCandidates` (the core supports it). The template footer has no cancel. If the window is closed mid-run, the catch branch calls `this.render()` on a closed app, so the inline error is never seen (only `console.error`). The AI Tile dialog has a Cancel button (`tile-dialog.hbs` `cancelRun`).
- Why it hurts: a high-quality OpenAI call may run for minutes (`GPT_IMAGE_TIMEOUT_MS = 180_000`, scaled by `n`), and the table waits. The GM has no idea whether closing is safe, whether the image still arrives (it does, and may be auto-applied), or what went wrong.
- Direction: an "Anuluj" button wired to an AbortController, as in AI Tile, with a note that the provider may still bill. Show elapsed time and a typical-time hint (the log has average durations). If the dialog is closed mid-run, keep the run going and report the result or error as a notification.

### F10. P1: the pick window makes it easy to throw away paid images
- Where: `pick-app.mjs:155` makes "Odrzuć wszystko" the `default: true` button of the close dialog, so Enter discards. The footer "Odrzuć wszystko" (`#onDiscard`) has no confirmation, for memory or for a disk batch (which it closes for good). "Wygeneruj więcej" (`#onRegenerate`) spends another N× with no cost shown and no confirmation.
- Why it hurts: these are paid images. The safe default for a close prompt over paid work is "Anuluj" or "Zapisz". "Wygeneruj więcej" next to "Odrzuć" is a costly mis-click.
- Direction: make Cancel (or Save all) the default; confirm "Odrzuć wszystko" with the count and the cost already paid; label regenerate with its cost ("Wygeneruj jeszcze 4 (~$0,21)").

### F11. P2: moderation blocks and provider errors come through raw, in English, with no next step
- Where: `providers/util.mjs` `httpError` / `errorText` (e.g. "OpenAI gpt-image-2.6-flare HTTP 400: … [moderation_blocked]"); `providers/gemini.mjs:38` "Gemini: brak obrazu w odpowiedzi (…raw JSON…)"; `batch/gemini.mjs:110-112` "blocked (SAFETY)". Hard-coded English in `generate-flow.mjs` ("Save the document first…", "Too many reference images…", "Versions must be between 1 and 8.", "Empty prompt.") and `record.mjs` / `poller.mjs`. Hard-coded Polish in `batch/index.mjs` and `providers/index.mjs`.
- Why it hurts: a moderation block is the commonest "failure" for superhero content (named characters, violence). The GM needs "change the wording, avoid real or brand character names, try the wand", not a JSON fragment. The mixed languages also look broken.
- Direction: classify errors (moderation, auth/key, quota/rate limit, network/CORS, timeout possibly billed, provider outage, invalid size). Show a localized title with one concrete next step, and keep the raw text behind "Szczegóły". Move every user-facing string to lang files.

### F12. P2: cost confirmation differs between paths
- Where: the test drawer confirms each run (`config-app.mjs:1019`), generative depth confirms (`depth-app.mjs:280`), AI Tile shows the estimate without a confirm, and the main dialog, pick regenerate and Batch never confirm.
- Why it hurts: the GM cannot form one rule ("will it ask before charging?"). The cheapest action (a test) gets the most ceremony and the most expensive (8 versions, regenerate) gets none.
- Direction: one policy. Show the estimate on the action button itself ("Teraz · ~$0,42"); confirm only above a user-set threshold, everywhere, through one shared helper.

### F13. P2: "Otwórz ustawienia" from the dialog opens the wrong type
- Where: `generate-dialog.mjs:388` calls `ImageConfigApp.open()`, which selects the first type in the list (`config-app.mjs:399`). The AI Tile link preselects its own type (`tile-app.mjs:208-210`).
- Why it hurts: the GM came to configure this document's type and lands on another one; editing it by mistake is likely.
- Direction: `ImageConfigApp.open({ typeKey })`, used by every entry point (S1, S2, depth).

### F14. P2: model, quality, size and mode cannot be chosen per run
- Where: the S1 summary (`generate.hbs` `dl.aiimg-summary`) is read-only; only the transparent background is a one-off override (`#overrides`).
- Why it hurts: "this one cheap", "this one high quality", "this one wide" all mean editing the type config and changing it back, which also changes the next generation of every document of that type. The dialog lists provider/model/resolution as facts the GM cannot touch where they are shown.
- Direction: a collapsed "Ustawienia tego przebiegu" row in S1 with model, quality and size (pre-set from the type, not saved), and a per-run "Szybko / Taniej (batch)" switch with the estimate.

### F15. P2: descriptions are not remembered and the document is not used as a starting point
- Where: `generate-dialog.mjs` constructor `this.description = ""`; `DEFAULT_CONFIG.promptTemplate = "{description}"` (`config-store.mjs:16`); `AIIMG.Gen.NeedDescription` blocks an empty description.
- Why it hurts: regenerating means retyping. With the default template the document name is not used at all, so "Goblin" needs a typed description to produce anything. The log keeps every description, but there is no "use again".
- Direction: remember the last description per document (flag or client storage) and prefill it. Default template `{name}, {description}` with an empty description allowed. Add "Ostatnie opisy" (from the log) as a small menu.

### F16. P2: one wand icon means four things, and Ctrl+Enter runs the paid Claude rewrite
- Where: `fa-wand-magic-sparkles` is used for the toolbar category and config tool (`module.mjs:177,191`), the sheet button (`sheet-button.mjs:75`), the dialog title and the enhance button (`enhance/ui.mjs:115`). Ctrl+Enter in the description runs enhance (`AIIMG.Enhance.Run`).
- Why it hurts: in the dialog the GM sees two wands with different meanings and different billing (enhance is not budgeted and not logged, per the README). Ctrl+Enter is the common "submit" shortcut, so pressing it to generate rewrites the text through Claude instead.
- Direction: keep the wand for "generate image"; give enhance a distinct icon (pen with sparkles) and label ("Ulepsz opis (Claude)"); give the config tool a gear. Make Ctrl+Enter run the primary generate action, and give enhance something else (Alt+Enter) or none.

### F17. P2: the main entry point is barely discoverable
- Where: `module.css:27` (22 px circle, 11 px glyph, opacity .75); up to three identical circles stacked (wand, depth, parallax, `sheet-button.mjs:80-95`); no `:focus-visible` style for `.aiimg-btn`; not in the sheet header menu, while depth is (`portrait.mjs:816`); hidden without explanation when `canGenerate` is false.
- Why it hurts: the core action is the hardest to find, and the three look-alike circles are easy to mis-hit (one of them may start a paid generative depth run). The hit target is small at table distance and on a tablet.
- Direction: add a header menu entry "Generuj obraz AI" (and "Generuj token AI"). Make the overlay buttons at least 28 px with distinct shapes and a visible focus ring. When generation is unavailable for that document (locked compendium, no permission), show a disabled button with the reason instead of nothing.

### F18. P2: batch window actions are cryptic and the status gives no timing
- Where: `batches.hbs`: icon-only cancel (`fa-ban`), abandon (`fa-link-slash`), remove (`fa-trash`), with very long tooltips (`AIIMG.Batches.Abandon` "Porzuć (przestań śledzić; anuluje u dostawcy, jeśli się da)"); cancel without confirmation (`#onCancel`); `names` limited to 3; raw model id; no document link or thumbnail; no "last checked / next check"; "Sprawdź teraz" gives no feedback when nothing changed.
- Why it hurts: cancel and abandon look and sound alike. A GM cannot tell how long "Oczekuje" will last or whether the system is even polling (it is not, when no GM with the key is online).
- Direction: text buttons in an overflow menu ("Anuluj u dostawcy", "Przestań śledzić", "Usuń z listy") with a one-line difference. Show "sprawdzono 14:02 · następne ~14:07" and the age ("wysłano 3 h temu, zwykle do 24 h"). Link item names to documents and show result thumbnails for finished batches.

### F19. P2: Batch silently depends on a GM browser that has the key
- Where: `batch/poller.mjs` (runs only on GM clients with a key, every 5 min); `AIIMG.Gen.Queued`; `AIIMG.BatchNoKey` shown once per provider per session.
- Why it hurts: "overnight" means nothing is collected until the GM opens Foundry again, and the toast's "applied automatically" suggests otherwise. Gemini result files expire after 48 h (`MAX_AGE_MS` comment).
- Direction: state this in the Batch tooltip and toast ("wyniki pobierze przeglądarka MG z kluczem; Gemini: odbierz w ciągu 48 h"), and warn at login about batches close to expiry.

### F20. P2: the call log does not answer "how much have I spent against my limits"
- Where: `log-app.mjs` summary over the filtered rows (all time by default); no limits shown; no image thumbnail or document link; `#onClear` confirmation (`AIIMG.Log.ClearConfirm`) does not say that clearing also resets the learned estimates (`cost-learning.mjs` reads the log).
- Why it hurts: the GM's money question is "today / this month vs my cap". The log answers "sum of whatever the filter shows". Clearing the log quietly makes every estimate fall back to the cautious table, and the GM then sees more budget blocks.
- Direction: header chips "Dziś X / Y USD · Miesiąc X / Y USD" with presets (Dziś, Ten miesiąc). Rows link to the document and offer "Generuj ponownie z tym opisem". The clear confirmation names the estimate reset.

### F21. P2: settings sprawl across three places
- Where: Foundry settings: about 20 entries (`settings.mjs` 8, `parallax/portrait.mjs` 3, `token-parallax.mjs` 3, builder, keys menu), including the raw JSON field `est.outputTokens`. S5: two tabs, the Depth tab with about 25 controls. The test drawer.
- Why it hurts: the money controls (limits) and keys sit in Foundry's form, the per-type settings in S5, usage in the S5 sidebar and spend in S4. A GM looking for "how much may it spend" has to know all three.
- Direction: one "Moinens AI Gen" hub with sections Start (keys, check), Budżet (limits + usage), Typy obrazów (current S5), Zaawansowane (estimate tables, Claude, builder, parallax performance). Move expert-only knobs (token tables, prices) out of Foundry's list.

### F22. P2: stale "coming soon" notices contradict shipped features
- Where: `config.hbs:297` banner `AIIMG.Depth.Banner` ("Okno z paralaksą … będą później") and the Parallax card tagged `AIIMG.Depth.Soon` (`config.hbs:509`). The parallax window ships ("Pokaż paralaksę") and reads these settings (`parallax/entry.mjs:11-14`).
- Why it hurts: the GM ignores settings that actually change what players see, or concludes the feature is missing.
- Direction: drop the "wkrótce" tag from the Parallax card, rewrite the banner, and keep "wkrótce" only on ComfyUI.

### F23. P2: the test drawer discards paid results when the GM closes the window or switches type
- Where: `config-app.mjs:1037-1042` (a warning appears only after the fact: `AIIMG.Test.Discarded`).
- Why it hurts: switching type in the list is a normal move while waiting; the paid images are lost.
- Direction: block type switching and closing while a test runs (as S2 does with `BusyClose`), or keep the finished results under their type.

### F24. P2: invalid states are reported only after a click
- Where: `generate.hbs` footer. Teraz and Batch stay enabled when the key is missing, references exceed the maximum (`refsOver` shows a red line but still allows the click), or the prompt is empty.
- Why it hurts: the GM clicks, waits for a render and reads an error. For a missing key it also writes a log row.
- Direction: disable the buttons, with the reason in the tooltip and next to the button.

### F25. P2: permanent "ready to pick" toasts stack and their click target is invisible
- Where: `module.mjs:21-45` (`permanent: true`, one per batch, click on the `li`).
- Why it hurts: after a multi-batch night the notification column fills with permanent toasts. Nothing says they are clickable.
- Direction: one aggregated toast ("3 batche czekają na wybór: Otwórz"), or a visible link-styled "Wybierz" inside it.

### F26. P2: the default type configuration produces generic, inconsistent art
- Where: `config-store.mjs:11-33` (`{description}`, 1024², medium, no references) for every detected type; no "copy settings from another type" in S5.
- Why it hurts: Invincible has 9 item types and 5 actor types. A shared house style means editing each one by hand, and before that every item gets a different look.
- Direction: "Kopiuj ustawienia z…" and "Zastosuj do wszystkich typów w grupie". Ship sensible starter templates per document class (portrait, item icon, macro icon).

### F27. P3: Polish wording and terminology
- Untranslated or jargon: "Batch" everywhere (`AIIMG.Batch`, `BatchShort`, `Batches.Title` "Batche Moinens AI Gen"), "Placeholdery" (`Config.PromptHint`), "Thinking" (`Log.Thinking`), "Endpoint" (`Log.Route`), "Tokeny wej. -> wyj.", "AI Tile", "Szuflada testu", "Zlecił moduł".
- Mixed language in the example: `Gen.Placeholder` "np. dwarf kowal z bliznami" (the test drawer says "krasnoluda-kowala").
- Inconsistent names for the same thing:
  - "Ustawienia Moinens AI Gen" (tool) vs window title "Moinens AI Gen" vs "ustawienia modułu" in hints.
  - Three depth labels for one feature: "Dodaj głębię", "Generuj głębię (portret)", "Generuj głębię (obraz tokenu)".
- Overlong tooltips that are really sentences: `Batches.RetrySave`, `Batches.Abandon`.
- Number formats: "$0.053" with a dot next to "0,65 do 8,3 megapiksela" in the same window.
- Direction (closest translation, fewer words): "Batch" → "Wsadowo" or "Partia" (pick one and use it everywhere, e.g. "Wsadowo (do 24 h, −50%)"); "Placeholdery" → "Pola"; "Thinking" → "Rozumowanie"; "Endpoint" → "Adres API"; "Szuflada testu" → "Próba"; one name for the config window ("Moinens AI Gen: typy obrazów") and say "okno kluczy API" instead of "ustawienia modułu"; format money with `Intl.NumberFormat(game.i18n.lang)`.

### F28. P3: the S1 summary buries the one number that matters
- Where: `generate.hbs` `dl.aiimg-summary`: provider, model, resolution, refs n/max, saved-as ("WEBP · ≤ 2048 px · 90%"), estimate, then a token breakdown with a third-party-source disclaimer.
- Why it hurts: at the table the GM needs cost and time; the rest is configuration trivia. Seven rows plus a disclaimer is the heaviest block in the dialog.
- Direction: one line on the buttons ("Teraz · ~$0,05 · ~30 s", "Wsadowo · ~$0,03 · do 24 h"); collapse the rest under "Szczegóły".

### F29. P3: the version count silently changes what happens after generation
- Where: `runBatch` `pick: count > 1`; `showPreview` only when count is 1.
- Why it hurts: 1 version = auto-apply, 2+ = pick later, and nothing in S1 says so.
- Direction: a short outcome line under the buttons ("Wynik: wybierzesz wersję" / "Wynik: zastąpi obraz"); this is solved by F1 and F2.

### F30. P3: no comparison with the current image in the pick window
- Where: `pick.hbs` grid shows only the candidates.
- Why it hurts: the decision is "better than what I have?", and the current image is not on screen.
- Direction: a pinned "Obecny" card first, not selectable.

### F31. P3: pick window errors are not redacted
- Where: `pick-app.mjs` `#onUse` / `#onRegenerate`: `this.#error = e?.message` (escaped by Handlebars, but not passed through `safeMessage` as everywhere else).
- Why it hurts: it is inconsistent with the redaction rule; a provider error that quotes a key fragment would show in S2.
- Direction: use `safeMessage` / `redact`.

### F32. P3: the log fills with "No API key" and "Empty prompt" rows
- Where: `generate-flow.mjs` `preFail` logs every pre-flight refusal as `status: "error"`.
- Why it hurts: noise in the spend view, and these rows are not provider calls at all.
- Direction: log only real API calls and limit blocks; show pre-flight problems in the UI (F24).

### F33. P3: the low-opacity secondary text is likely below contrast at table distance
- Where: `module.css` `opacity: .6/.65` on `small` and `dt` (lines 10, 13, 34, 44, 71, 181); `.is-off` at .35.
- Why it hurts: model ids, names and dates in S3 and S4 are the parts the GM scans. Not verified (no render).
- Direction: use a muted colour token instead of opacity; check against the dark Foundry theme.

---------------------------------------------------------------------------------------------------

## 5. Cognitive load (S1 Generate dialog)

Visible decisions before the first click:
1. description
2. wand or not
3. extra images
4. per-image purpose
5. save as permanent reference
6. versions
7. transparent
8. preview
9. open the final prompt
10. Teraz or Batch

That is 10, over the guideline of about 4 at one decision point. Three of them (purpose, save as reference, transparent) are expert choices that could collapse into "Więcej opcji". The read-only summary adds 7 more facts to parse.

Failed checklist items: no single primary path; the consequence of the main buttons is not stated (apply now / pick later / auto-apply later); the cost is not on the button; invalid states are not disabled up front.

## 6. Emotional journey

- Peak: seeing several versions side by side in S2 is the best moment of the module.
- Valleys:
  - first setup (F5);
  - the silent spinner (F9);
  - the unseen auto-applied image (F1, F2);
  - coming back to unexplained batch states (F4);
  - the bare budget refusal (F8).
- End: a toast "Obraz dla X wygenerowany." with no thumbnail and no undo. The end of the flow is weaker than its middle.

## 7. Persona red flags

- GM mid-session, players waiting: cannot cancel, cannot see time left, and risks an image swapping in front of players hours later (F1, F9).
- Budget-conscious GM: cannot see "today vs cap" where they generate; setting the cap to 0 removes it (F8, F20).
- Polish GM with little English: provider errors, several pre-flight errors and batch errors arrive in English (F11).
- Keyboard or tablet user: 22 px overlay targets with no focus ring; Ctrl+Enter does something unexpected (F16, F17).

## 8. Provocative questions

- Should anything ever write to a document without the GM looking at the picture first?
- Is "type config" the right unit for a GM, or should the dialog own model, quality and target, with the type only providing defaults?
- If batch is the money saver, why is it the hardest path to use for many documents?

---------------------------------------------------------------------------------------------------

## 9. Counts

- Total findings: 33.
- P0: 0. P1: 10 (F1-F10). P2: 16 (F11-F26). P3: 7 (F27-F33).
- Scenarios walked: 4 (new GM token, overnight batch of 8, failed batch while away, budget cap).
- Verified live: none. All static, from code, templates, CSS and lang (en/pl have identical key sets, 831 keys).

Questions skipped: adversary report for the orchestrator; prioritisation is the owner's call.
