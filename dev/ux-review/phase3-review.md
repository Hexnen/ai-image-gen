# UX phase 3 review (agent p3rev)

Subject: ai-gen 4e6a3a9 vs ux-phase2, Talking Heads 1ae2679 vs 09313b6. I read the code myself and checked it live on lane 1. The lane server was restarted so that `styles/pracownia.css` comes from module.json; it does load. Setup: GM "claude" plus player "Test Gracz 1", EN and PL, viewport 1366x768. Every outside fetch was stubbed and none was attempted. The lane has no API key, so there were no paid calls.

Fixtures, all removed afterwards:
- `p3revundo1`: a done batch for Atom Eve and Battle Beast, with real history entries made via `applyWithHistory`.
- `p3revcanc`: a cancelled batch, estimate $0.50.
- `p3revpend`: a young pending batch, estimate $0.30.
- `p3reverr`: an error batch.
- One in-memory Now job.

Cleanup: both actors' images and history flags are back to how they were. The 4 records and their "seen" entries are removed. `limit.monthly` is back at 50 and the client language is back to en. The tab is closed, the viewport is reset, and the lease and slot are released. The lane server is left running.

**Totals: P0 0 · P1 4 · P2 10**

## What holds (checked live)
- **One rule for money.** The dialog meter matches the limit check. With a $0.50 limit, $0.14 spent, $0.30 committed and a $0.044 order, the meter says "$0.01 left after this order" and the button is not blocked. That is consistent with `evaluateLimits`.
- **Committed is counted once.** `committedFromBatches` is shared by `pendingBatchCost` and the meter. The pending fixture showed as "in progress $0.30" in Pracownia, the dialog and the TH workshop, and the dialog total was not doubled.
- **The adaptive poller works.** A young pending record set the next check to about 30 s (`nextCheckAt - now = 29 998 ms`). The code has no timer leak: one `setTimeout` chain, `clearTimeout` before every reschedule, and the window's interval and hooks are cleared in `_onClose`.
- **The player sees nothing GM-only.** There is no control, no badge, no toasts, and `api` has no `jobs`, `openPracownia`, `batch` or `log`.
- **PL wording and plurals are right** ("8 generacji", "2 wersje"). The TH workshop shows the kit chip ("Partia do ~$0.046") and the meter.

---

## P1

### R-01 · P1 · "Cofnij" on one target's row undoes the WHOLE batch, other actors included (live-confirmed)
Repro: a done batch for Atom Eve and Battle Beast. Open Pracownia › Historia. Both groups show a red **Cofnij**. Click Cofnij under **Atom Eve**.

Result: **both** portraits revert (before: both `icons/svg/mystery-man.svg`; after: `atom-eve.webp` **and** `battle-beast.webp`). Two "The previous image is back." toasts appear.

Cause: rows are per target, but the action is per record.
- `scripts/workshop/jobs-model.mjs:139` decides `act = "undo"` from `h.canUndo(rec)` for the whole record.
- `scripts/workshop/pracownia-app.mjs:352-355` calls `undoBatch(rec)`, which runs `undoApplied(batchApplied(rec))` over every target (`scripts/history.mjs:148-150`).

So the row label says "Atom Eve", but the click changes documents the GM never pointed at. It can be recovered through Historia, but it is silent. A related problem: every target's row shows Cofnij when **any** target of the record can be undone.

Also, Cofnij is styled as the red primary button on a *successful* row. That makes a reverting action the most prominent thing in the Historia list (R-01 screenshot).

Evidence: `dev/screenshots/phase3/R-01-history-cancelled-cost-undo-per-row.jpg`, `R-02-undo-one-row-reverted-both-double-toast.jpg`. Console result: `{before:{A:"icons/svg/mystery-man.svg",B:"icons/svg/mystery-man.svg"}, after:{A:".../atom-eve.webp",B:".../battle-beast.webp"}}`.

### R-02 · P1 · Cancelled and failed batches show their reserved estimate as a cost, and Historia adds it to the spend (live-confirmed)
Repro: a cancelled batch with `estimatedCost 0.5` and no `cost`. Historia shows the row "Anulowane … ~$0.500", the group "~$0.506", and the footer "8 generations in the last 7 days · **$0.77**". Of that $0.77, **$0.50** was never spent. The error batch in Błędy likewise shows "~$0.100".

Cause: `scripts/workshop/jobs-model.mjs:132` falls back to `rec.estimatedCost * share` whenever `rec.cost` is missing, whatever the status. `historySummary` (`:341-344`) sums `r.cost` with no regard to estimates.

Impact: the money figure in Pracownia disagrees with the meter ("spent $0.14") and with the Log window. A cancelled or errored batch costs nothing, or only what its ingest booked, so the row should show $0 or "—".

Evidence: R-01 screenshot (Black Samson ~$0.500, footer $0.77) and `R-04-errors-pl-failed-batch-estimate-cost.jpg` (~$0.100 on a failed batch).

### R-03 · P1 · Limit-blocked attempts appear as failures with a price, and that price is added to the history spend (code-only)
- A Now attempt stopped by a limit is logged with the full estimate as cost: `generate-flow.mjs:342`, `preFail(e, "limit-blocked", "blocked", est, "estimated")`.
- A blocked batch is logged per item with `estimatedCost / items.length`: `batch/index.mjs:81`.

`logRows` (`jobs-model.mjs:31`, `:242`, `:251`) keeps `limit-blocked` entries. Their state becomes `error`, so they sit in **Błędy** for 24 h with a "Ponów" button and "~$x". The cost is summed as is. After 24 h they move to Historia, and `historySummary` adds the money that was never spent.

The Log window deliberately excludes these: `log-app.mjs:130` uses `e.costKind === "actual" && e.status !== "blocked"`. So Pracownia's "N generacji · $X" will not match the Log. A GM who hits the limit a few times sees their history spend grow because they were stopped.

### R-04 · P1 · An open, even minimized, Pracownia swallows every new outcome: no toast, no badge, marked seen (live-confirmed)
Repro: open Pracownia and minimize it. A batch then fails (fixture `p3reverr` status error).

Result after 4 s:
- no toast;
- the toolbar badge is empty;
- `batchSeen` already holds `"p3reverr":"error"`.

The only trace is the minimized title "Studio (1)", top-left (`R-03-minimized-no-toast-no-badge.jpg`).

Cause:
- `batch-notify.mjs:158`: `batchesOpen()` treats Pracownia as "the GM is looking" whenever it is `rendered`, and minimized still counts as rendered.
- `pracownia-app.mjs:154`: `_onRender` calls `markBatchesSeen()` on **every** render. That includes re-renders triggered by `batchUpdate`, `logUpdate`, `jobsUpdate` and TH `genProgress`, plus the automatic one every 60 s (`:142`).

The old Batches window was opened for a look and closed. Pracownia replaces Partie and Log as the one entry point and is the window a GM leaves open, so this rule now hides finished and failed work for the whole session.

---

## P2

### R-05 · P2 · Undo reports twice (live-confirmed)
`pracownia-app.mjs:354` is `reportUndo(await undoBatch(rec))`, but `undoBatch` already calls `reportUndo` (`history.mjs:150`). The result is two identical toasts, and they cover Pracownia's view chips and meter at 1366x768 (R-02 screenshot).

### R-06 · P2 · Every refresh collapses "Szczegóły" and drops keyboard focus to `<body>` (live-confirmed)
Any `jobsUpdate`, batch or log update re-renders the whole list, and so does the automatic re-render every 60 s (`pracownia-app.mjs:139-143`).
- An open `<details>` in a reason closes: `open` was true, then false after `api.jobs.changed()`.
- A focused row button loses focus: `document.activeElement` is `BODY` afterwards.

A keyboard or screen-reader user is thrown back to the top of the page every minute and on every poll that changes a record. Only the search caret is preserved (`_preRender`).

### R-07 · P2 · The target name link is not keyboard reachable (live-confirmed)
`templates/pracownia.hbs:31`: `<a class="aiimg-prac-gopen" data-action="openDoc">` has no `href` and no `tabindex`. Calling `a.focus()` leaves `activeElement !== a`, so "open the sheet" works by mouse only.

### R-08 · P2 · Reason text contrast is about 3.4:1 (live-measured)
`.aiimg-prac-reason` is `rgb(206,7,7)` at 12 px on `rgb(11,10,19)`, which is below the 4.5:1 needed for small text. The meter legend is 11 px. See R-04 screenshot: the red line under "character" is hard to read.

### R-09 · P2 · Times use the browser locale, not Foundry's language (live-confirmed)
With the client in EN, a running batch reads "usually ready by **26 lis**, 19:33". `pracownia-app.mjs:35-43` calls `toLocaleTimeString([], …)` / `toLocaleString([], …)`. It should pass `game.i18n.lang`.

### R-10 · P2 · Title count and badge count disagree (live-confirmed + code)
- The window title counts pick and errors rows from every source: batch, Now-log failures, TH rows and blocked attempts (`pracownia-app.mjs:121`).
- The badge counts batch attention only (P's provisional decision 4).

Seen live: title "Pracownia (1)" with no badge (R-04 case). With a TH failure or a limit block, the title says N while the toolbar says nothing. Pick one rule, or explain the difference in the tooltip.

### R-11 · P2 · Historia says "last 7 days" but lists batch records up to 30 days old, and their cost goes into that sum (code-only)
`logRows` filters by `HISTORY_DAYS`, but `batchRows` has no date filter (`jobs-model.mjs:94-165`). Settled records live until `pruneBatches` (30 days, 180 days for picks). `historySummary` counts them under the footer "N generacji w ostatnich 7 dniach · $X".

### R-12 · P2 · The wrong primary action on some states
- **Now in flight:** the only action is "Otwórz" (open the sheet), `jobs-model.mjs:191`. There is no Anuluj, although phase 0 gave Teraz a cancel, and no way back to the preview or dialog that holds it.
- **Cancelled batch:** `ACT_OF.cancelled = "history"` becomes "Otwórz" or "Historia" (R-01 screenshot, Black Samson). The natural next step is **Ponów**, which shows the price first.

### R-13 · P2 · Players can read GM spend and limits through `api.ui.wallet()` (live-confirmed)
As Test Gracz 1, `api.ui.wallet(0)` returns `{spent: 0.145, committed: 0.3, cap: 50, day:{cap:5, spent:0.036}}`. Nothing in the UI shows it, and the world settings are readable anyway, so the risk is low. Still, `api.ui` is described as a UI kit, and `wallet` could be GM-only like `jobs`.

### R-14 · P2 · The TH workshop's action bar is crowded at 1366x768 (live)
At 1366x768 the bar holds the estimate, the chip, the no-key warning, the meter and three buttons. It takes about 30 % of the 720 px window, and the scroll area above shrinks to about 300 px (`R-05-th-workshop-1366-bar-pl.jpg`).

The meter there is a full three-line compact block. Its "Po tym zleceniu zostanie $49.51 / dziś $0.04 z $5.00" says almost the same thing as the chip above it. A one-line variant, or the meter folded into the chip line, would give the grid its room back.

---

## Not verified
- **A real TH run.** No TH batch went through TH's `startPolling` → `kickPoller` path live. The code (`generate.mjs` `startPolling`) returns early after the kick and never starts its own timer, which is correct. "TH batch never finishes" is not reproducible without a key.
- **Zapisz ponownie** was not clicked: there is no provider.
- **Ponów for a token target.** The batch item's main uuid is the actor (`history.mjs:71-75`), so `GenerateDialog.open(doc)` probably opens without the token target. Unproven.
- **The hub Budżet meter** was not re-checked: K showed it, and the hub's own "Open batches / Open log" gap is already known.
- **Polling cadence over 20+ minutes:** the slow pace after 20 min is covered by unit tests only.
