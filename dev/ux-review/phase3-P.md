# UX phase 3, agent P: Pracownia + job registry + one poller (I-1, I-14)

Nothing is committed in either repo. The orchestrator commits.

## What changed

### ai-gen (modules/moinens-ai-gen)
New files:
- `scripts/workshop/jobs-model.mjs` is the pure job registry. It turns every source into one row shape: `{id, source, state, view, group:{key, uuid, name, img, kind}, what, detail, caller, cost, costEstimated, at, timing, count, act, attention, ref}`. Describers:
  - `batchRows`: batch records, one row per target of a record. A batch for 3 actors gives 3 rows, each under its own actor. State is worked out per target: pick / running / expiring / retry / error / refused / partial / cancelled / done. The cost is that target's share of the record. Primary action codes: pick, check, retrySave, retry, and undo when `canUndoBatch` allows it, else history.
  - `nowRows`: Now runs in flight. Callers that registered their own source (`ownsNow`) are hidden here so they do not show twice.
  - `logRows`: the call log. One row per run, because the versions of one Now run share a timestamp. Batch results whose record still exists are skipped. The history window is 7 days, capped at 150 runs. A Now failure stays in **Błędy** for up to 24 h, unless a later success for the same target and type resolves it. After that it moves to Historia with its real pill.
  - `sourceRows`: rows from modules that register their own source. States are clamped. A row can only use its own source's action.
  - Board: `groupRows` (by target; groups that need the GM come first), `viewCounts`, `defaultView`, `historySummary`, `targetKind` (actor, item, tile, scene, token, macro, journal… compendium uuids included).
- `scripts/workshop/registry.mjs` keeps in-memory Now jobs (`startNowJob`) and registered sources (`registerJobSource({id, title, list, act, ownsNow})`). A change fires the local hook `moinensAiGen.jobsUpdate`. Nothing is written to the world.
- `scripts/workshop/pracownia-app.mjs` + `templates/pracownia.hbs` + `styles/pracownia.css` make the **Pracownia** window (EN "Studio"):
  - Header: the four view chips Do wyboru / W toku / Błędy / Historia with counts, plus the **Portfel** meter from K's kit (`moneyMeterHTML(liveWallet(0), {compact, limitAction})`; its "change the limit" link opens Hub limits).
  - A search box (the caret survives re-renders) and the poll line with "Sprawdź teraz".
  - Groups by target: thumbnail, name (links to the sheet), and kind (Aktor, Przedmiot, Kafelek AI…, or the module title for module-only work).
  - Each row has the kit status pill, what is being made (with "3 wersje"), and a meta line: teraz/partia · module · sent / usually ready by / finished at, after N. Running Now rows show a live elapsed time. Each row also has the cost (~ means estimate), the readable reason (with Szczegóły), and ONE primary button:
    - **Wybierz** opens the existing pick window.
    - **Sprawdź teraz**.
    - **Zapisz ponownie** (retry save).
    - **Ponów** opens the generate dialog for the document, so the price is shown before paying. For Talking Heads items it goes to TH's opener (the workshop); for an AI Tile it goes to AI Tile.
    - **Cofnij** / **Historia** use the existing undo and history window; a row with no history gets Otwórz.
    - The source's own action, e.g. "Otwórz miny tej postaci".
    - **Pokaż w logu**.
  - Batch rows also get a "⋯" button that opens the old Batches window focused on that record, for cancel, abandon and remove.
  - Footer: "N generacji w ostatnich 7 dniach · $X", plus the links **Lista partii** and **Log wywołań**.
  - The window title carries the count of items waiting ("Pracownia (3)"). Opening the window marks batch outcomes as seen, like the Batches window did.
- `scripts/batch/poll-plan.mjs`: the pure `nextPollDelay(records, now, {kickedAt})`. It returns 30 s while an active batch is younger than 20 min, or one is cancelling, or within 20 min of a kick; otherwise 5 min.
- `dev/test-pracownia.mjs`: 15 tests (model, poll plan, registry).

Edited (small insertions):
- `scripts/batch/poller.mjs`: the poller is now an adaptive setTimeout chain using poll-plan. A new pending/submitting record only brings the next check forward, never pushes it back. New `kickPoller()`; `pollState.adaptive/fastMs/slowMs`. `CHECK_EVERY_MS` is still exported, as the slow interval.
- `scripts/batch/index.mjs` exports `kickPoller`.
- `scripts/generate-flow.mjs` `executeGeneration`: registers the run as a Now job and ends it in `finally`. This is 5 lines and the only change there.
- `scripts/batch-notify.mjs`:
  - A toast or digest click opens Pracownia in the fitting view (pick → Do wyboru, failures → Błędy…), focused on the batch when there is one. A single pick still goes straight to the pick window.
  - The action text is "Otwórz Pracownię".
  - The badge is painted on the Pracownia tool (plus the category button).
  - "GM is looking" now also counts Pracownia, so no live toasts appear while it is open.
- `scripts/module.mjs`:
  - The toolbar replaces **Partie** and **Log** with one **Pracownia** tool, which carries the badge.
  - The API gains `openPracownia({view, focus})` and `jobs: {register, changed, list}`.
  - `openBatches` and `openLog` stay on the API for macros.
- `module.json`: adds `styles/pracownia.css`.
- `lang/en.json`, `lang/pl.json`: the `AIIMG.Pracownia.*` block (inserted after `AIIMG.Controls.Category`), `AIIMG.Controls.Pracownia`, `AIIMG.Notify.OpenPracownia`. Polish plurals use one/few/many/other ("6 generacji", "2 wersje"). In English the window is called "Studio", so it does not clash with TH's "workshop".

### Talking Heads (modules/moinens-talking-heads)
- New `scripts/expr/jobs-source.mjs`: `thJobRows(progress, labelOf)` and `registerJobSource(api, …)`. Registration is feature-detected: with an older ai-gen that has no `api.jobs` it does nothing.
  - Rows cover: generating → running; cutting out / depth map → processing (with TH's own status word); failed / refused (moderation, correct Polish gender for the anchor); and paid-but-unprocessed pictures → "Do dokończenia" with the stored error.
  - The action opens that character's expression workshop. `ownsNow: true`, so ai-gen hides its own anonymous Now rows for TH calls.
  - `genProgress` calls `api.jobs.changed()`. That hook is attached once.
- `scripts/expr/generate.mjs` (3 small edits):
  - imports jobs-source;
  - `registerWithAigen` registers the source;
  - **`startPolling` merge**: when ai-gen has `batch.pollState.adaptive` and `kickPoller`, TH calls `kickPoller()` and does not start its own 30 s timer. The old timer remains the fallback for an older ai-gen. TH's "Sprawdź teraz" (forced check) is unchanged.
- New `dev/test-expr-jobs.mjs`: 3 tests (row states and words, unprocessed rows and dedupe, feature-detected registration, hook attached once).
- I did not touch TH's workshop UI rendering (K's area).

## Poller merge (I-14): done
It was a clean merge. TH's timer only called ai-gen's `checkBatches({force:true})` for all batches. ai-gen now does exactly that adaptively, and a TH submit kicks it into the 30 s pace.

One behaviour changed on purpose, as I-14 proposes. Before, TH asked every 30 s for as long as one of its batches was out, even for hours. Now it asks every 30 s for the first 20 min after the submit, then every 5 min. "Sprawdź teraz" stays available in both modules.

## Verified live (lane 1, GM "claude", world invincible; no keys on the lane; every outside fetch stubbed, 0 requests tried)
- The toolbar shows Ustawienia, Typy, **Pracownia** (badge 2) and AI Tile. Partie and Log are gone from the toolbar and still open from Pracownia and the API.
- Fixtures: a pick record (3 versions), a pending mixed record (3 TH expressions + 1 actor), a done record where one target was refused, an in-memory Now job and TH progress (anchor cutting out + a refused expression).
  - Every view showed the right groups and rows in EN and PL: P-01..P-06.
  - The adaptive poller switched to the 30 s pace as soon as the young pending record appeared (`nextCheckAt - now ≈ 29.5 s`).
- Actions:
  - Wybierz opened PickApp.
  - Ponów on the refused actor opened GenerateDialog for Black Samson.
  - The TH row action opened ExpressionWorkshop for Black Samson.
  - "⋯" opened the Batches window focused on the record.
  - Sprawdź teraz ran a check (nothing left the browser).
- A digest with a pick + a partial: clicking it opened Pracownia on Do wyboru. The single-pick digest still says "Wybierz wersję" and goes to the pick window.
- Player (Test Gracz 1): no AI Gen control, no badge, no toasts; `api` has no `jobs`, `openPracownia`, batch or log.
- Cleanup: my 3 fixture records were removed and their "seen" entries cleared; the Now job was ended and TH progress cleared; the client language went back to en; the tab was closed; the lease and slot were released. The two old records (`bmwv5…`, both `done`, not mine) were left as found.

Screenshots: `dev/screenshots/phase3/P-01-pick-en.jpg`, `P-02-running-en.jpg`, `P-03-errors-en.jpg`, `P-04-running-pl.jpg`, `P-05-errors-pl.jpg`, `P-06-history-pl.jpg`.

## Tests only / not verified
- **The new stylesheet needs a world relaunch.** The lane server read module.json before `styles/pracownia.css` was added, so live I loaded it with an injected `<link>`. After the next world launch Foundry loads it from module.json; that path itself was not seen live.
- Two small fixes came out of the live check. Groups were shrinking in a long Historia list; with `flex: 0 0 auto` they no longer do, and P-06 was taken after that fix. The group cost is now hidden when a group has one row; this is in the PL screenshots (P-04..P-06) but not the EN ones.
- Not clicked live: Cofnij (no undoable record in the world) and Zapisz ponownie (needs a provider). The paths are the existing `undoBatch` and `retryBatchSave`.
- I did not leave a hidden tab for 20+ min to watch the poller drop to 5 min; the rule is covered by unit tests.
- A real TH Now run showing up as a live "generuje…" row was simulated through `progress`, not made by a paid call.

## Provisional decisions (reversible)
1. English name "Studio"; Polish "Pracownia".
2. History reads the last 7 days of the call log, at most 150 runs; older entries are in the full log ("Log wywołań").
3. A Now failure counts in Błędy for 24 h unless a later success for the same target and type resolves it. Module sources report their own failures (TH), so their log rows go straight to Historia.
4. The badge keeps phase 0's rule (batch attention only). TH source rows are counted in the chips and in the window title, not in the badge: TH failure states stay in memory until the next run and would otherwise make the badge sticky.
5. "Ponów" never pays by itself. It opens the generate dialog (or the module's own place), so the price is shown first.
6. The Batches window (cancel, abandon, remove, per-item details) is kept behind "⋯" and "Lista partii" instead of being deleted. I-14 says to keep the old windows reachable for one version.

## Gaps and follow-ups for others
- The hub (K's `hub-app.mjs`/`hub.hbs`) still has its own "Open batches" / "Open log" buttons. Pointing them at Pracownia is for whoever owns the hub.
- I-14's "TH 'Obrazy w batchu: n' line → link to Pracownia" is in TH's workshop UI (K's area). It can call `game.modules.get("moinens-ai-gen").api.openPracownia({view: "running"})`.
- `AIIMG.Controls.Batches` / `AIIMG.Controls.Log` are now unused and left in place.
- Line endings: during work some edited files briefly got CRLF from a Python rewrite. All of them were converted back to LF (checked); the files were LF before.
