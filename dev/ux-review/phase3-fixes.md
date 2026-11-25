# UX phase 3 fixes (agent p3fix)

This covers all 14 findings in `phase3-review.md` and the two gaps P left open: the hub's own links, and the TH "Obrazy w partii: n" line. I re-checked every finding in the code before fixing it, and none turned out to be wrong. The work is not committed in either repo. The base was ai-gen da22977 and TH 1ae2679.

## Results

| # | Result | How it was verified |
|---|---|---|
| R-01 | fixed | live + tests |
| R-02 | fixed | live + tests |
| R-03 | fixed | live + tests |
| R-04 | fixed | live |
| R-05 | fixed | live |
| R-06 | fixed | live |
| R-07 | fixed | live (keyboard) |
| R-08 | fixed | live (measured) |
| R-09 | fixed | live |
| R-10 | fixed, with a provisional rule | live |
| R-11 | fixed | tests + live (footer/log agree) |
| R-12 | fixed | live (Teraz cancelled through a hung, stubbed request) + tests |
| R-13 | fixed | live (player) |
| R-14 | fixed | live 1366x768 PL |
| Gap: hub links | fixed | live PL |
| Gap: TH pending line | fixed | live PL |

- **R-01: undo works per target.**
  - `batchApplied`, `canUndoBatch` and `undoBatch` take `{itemIds}`. A Pracownia row undoes only its own items of the batch.
  - Live: clicking Cofnij on Atom Eve put back only Atom Eve. Battle Beast still showed the batch image and kept its own Cofnij. One toast appeared.
  - Cofnij is never the accent button any more. The accent is used only for Wybierz, Zapisz ponownie and Ponów, and never in Historia.
  - Undoing a whole batch is still possible from the batch toast and digest.
- **R-02 / R-03 / R-11: one money rule.** The new `spentOf(entry)` in `log-logic.mjs` is used by both the call log's "spent" total and Pracownia.
  - Counted: delivered images (including ones priced from the table) and failures the provider really charged for.
  - Never counted: limit blocks, batch submits, pending entries, and the estimate the limits keep for a cancelled or timed-out request.
  - A settled batch costs what its ingest booked, never `estimatedCost`. A failed or cancelled batch, a limit block, or a cancelled run shows "nie pobrano" / "no charge". If an estimate is still held by the limits, the tooltip says so.
  - Limit blocks are a new state, "Zatrzymane limitem" / "Stopped by a limit". They go to Historia (not Błędy) and their action is **Limity**.
  - Historia and its sum now cover the same days: from local midnight 6 days ago, which is the log's day boundary. Settled batch records older than that are left out.
  - The footer money is taken from the log entries of that window. "Log wywołań" in the footer opens the log on the same start date (`LogApp.open({from})`).
  - Live: Pracownia showed "spent $0.15" and the log on 2026-11-19..today showed "Spent: $0.1511". They are the same amount at different precision.
- **R-04: Pracownia no longer swallows outcomes.**
  - Automatic re-renders never mark anything as seen. A real look does: opening the window, choosing a view, or a pointer, key, focus or wheel event in it.
  - Failures count as seen only when their row is on screen. Done and cancelled outcomes count as seen on any real look.
  - `batch-notify` treats a minimized window, a hidden tab or an unfocused browser as "not looking". It holds back a toast only when Pracownia's current view shows that outcome.
  - Live: with Pracownia minimized, a batch that failed raised a toast. Badge 2 and title "Studio (2)" agreed, and the batch was not marked seen. A forced auto re-render marked nothing. Opening Błędy marked both failures, and the badge and title cleared together.
- **R-05:** `undoBatch(rec, {report})` reports once, and Pracownia no longer adds a second report.
- **R-06:** `_preRender` remembers the open "Szczegóły" boxes and the focused control (by row and action), and `_onRender` restores them. Live: the nodes were replaced, the box stayed open and focus stayed on the row button.
- **R-07:** the target name is now a `<button>` drawn as a link, with a visible focus ring. Live: Tab focus, then Enter, opened the sheet.
- **R-08:** Pracownia has its own `--prac-error` colour (#ff8f87 dark, #a3201b light), because the kit variable was not defined on it. Measured live: 8.93:1 at 12 px on rgb(11,10,19). Meta, kind and footer opacity went up slightly.
- **R-09:** times use `game.i18n.lang` in Pracownia, the Batches window, notify, history-app and the log. Live: the browser was in pl and the client in en, and the row read "sent Nov 22, 08:01 PM".
- **R-10:** the window title now shows the badge's number (`attention()`). The chips still count every row of their view.
- **R-12:**
  - Running Teraz rows get **Anuluj** and **Otwórz**. Otwórz brings the generate dialog that holds the run back to the front.
  - `executeGeneration` links an AbortController to the caller's signal and hands `cancel` to the job registry (`cancelNowJob`).
  - A request the GM cancelled is now logged with status `cancelled`, not `error`.
  - Cancelled batches and runs offer **Ponów**.
  - Live: a fake key was set in client scope and the fetch was stubbed to hang. Anuluj from Pracownia stopped the run. The dialog showed "Cancelled", the log entry was `cancelled`, and the Historia row read "no charge" with the held estimate in its tooltip.
- **R-13:** `api.ui.wallet` is GM only (`module.mjs`). Live as Test Gracz 1: `wallet` undefined, no `jobs` and no `openPracownia`; the other kit builders are still there.
  - Note: the world setting `usage` itself is still readable by players. That is how Foundry world settings work, so it is unchanged.
- **R-14:** the kit meter has a new `line: true` variant: one row, with the legend in the bar's tooltip and no source line. TH uses it, and its pending line is now one row with a small "Sprawdź teraz" at the end. Live at 1366x768 PL, with the pending line, the no-key warning, the meter and the buttons all present: the bar is 133 of 720 px and the scroll area 520 px. The review measured about 30 % and about 300 px.
- **Gap: hub links.** The hub's Budżet tab now shows "Otwórz Pracownię" and "Historia wydatków" (Pracownia on Historia). The old windows stay in Pracownia's footer and on the API.
- **Gap: TH pending line.** "Obrazy w partii: n" is a link button to `api.openPracownia({view:"running"})`. It is feature-detected and GM only; with an older ai-gen it falls back to the old text. Its hint no longer says "co 30 s" (the poller is adaptive now).

## Files changed

**ai-gen**
- `scripts/log-logic.mjs`: `spentOf`.
- `scripts/log-app.mjs`: spent uses `spentOf`; `open({from,to})`; dates in the UI language.
- `scripts/workshop/jobs-model.mjs`: `historyFrom`/`historyFromDate`; `blocked` state; `spent`/`charge`/`held` on rows; per-target `canUndo`; window filter; actions for cancelled, blocked and cancel; group sums; `historySummary({entries})`.
- `scripts/workshop/pracownia-app.mjs`: look-based seen marking; title equals the badge; details and focus kept; several actions per row; cost cell; cancel, limits and open actions; log date range.
- `scripts/workshop/registry.mjs`: `cancel` / `cancelNowJob`.
- `scripts/history.mjs`: per-item undo; `report` option.
- `scripts/batch-notify.mjs`: "viewing" rule; `markBatchesSeen({ids})`.
- `scripts/batch-app.mjs`: no seen marking while minimized; date language.
- `scripts/generate-flow.mjs`: linked abort; `cancelled` log status.
- `scripts/history-app.mjs`: date language.
- `scripts/hub-app.mjs` and `templates/hub.hbs`: Pracownia links.
- `scripts/module.mjs`: wallet GM only.
- `scripts/ui-kit/meter.mjs` and `styles/ui-kit.css`: `line` variant.
- `templates/pracownia.hbs` and `styles/pracownia.css`.
- `lang/en.json`, `lang/pl.json`.
- Tests: `dev/test-pracownia.mjs` (+6 tests: R-01, R-02, R-03, spentOf, R-11, R-12) and `dev/test-ui-kit.mjs` (+1: line meter).

**Talking Heads**
- `scripts/expr/workshop.mjs`: line meter; pending link; `pracownia` action.
- `styles/module.css`: link button; one-row pending line.
- `lang/en.json`, `lang/pl.json`: PendingLink, PendingLinkTip, PendingHint.

No new files in either `module.json`, so no relaunch is needed. All ai-gen `dev/test-*.mjs` (51) pass, and all TH tests except live/perf/player (22) pass. All edited files are still LF.

## Screenshots
All in `dev/screenshots/phase3/`:
- F-01-undo-one-target-only-one-toast-en
- F-02-history-no-charge-undo-plain-en
- F-03-history-blocked-cancelled-no-charge-pl
- F-04-minimized-toast-badge-title-agree-en
- F-07-errors-name-focus-ring-reason-contrast-en
- F-12-running-now-cancel-open-en
- F-14-th-workshop-1366-compact-bar-pracownia-link-pl
- F-15-hub-budget-leads-to-pracownia-pl

## Provisional decisions (reversible)
1. R-10: the title shows the badge's number, meaning batch outcomes that wait for the GM or are unseen. The chips count rows. The other option, putting TH and Now failures into the badge, was rejected for the same reason P gave: TH failure states stay in memory and would make the badge sticky.
2. R-04: done and cancelled outcomes count as seen on any real look at Pracownia. Failures count only when their row is on screen.
3. Money: the estimate held for a cancelled or timed-out Teraz request is still booked to the limits, so the meter counts it (the provider may bill it). Pracownia and the log do not count it as spend. The row says "no charge" and its tooltip names the held amount.
4. The log's "spent" now also counts delivered images whose price came from the table (`costKind: estimated`, status ok). Before, only `actual` entries counted. This is what makes the log and Pracownia agree, and those images really were paid for.
5. Historia's "last 7 days" means today plus the 6 days before it, measured from local midnight, so it matches the log's date filter.
6. Cancelled rows in Historia offer Ponów as a plain button, not the accent.

## Not verified / notes
- Light theme contrast was not measured live. Its colour is the kit's existing #a3201b.
- Focus detection uses `document.hasFocus()`. The hidden browser pane is never focused, so the "visible and focused, toast held back" path was not exercised live; the minimized and auto-render paths were.
- The footer shows 2 decimals ($0.15) and the log shows 4 ($0.1511). Both are the same sum.
- A real TH batch run and Ponów for a token target were still not tested, as in the review.
- Cleanup on lane 1:
  - The 6 fixture records are removed.
  - Actor images and history flags are restored and checked.
  - The `usage` setting is back to its snapshot (the cancelled run had booked $0.0066).
  - `batchSeen` and the client prefs are restored, the fake key is cleared, and the language is back to en.
  - The lane's `_log/2026-11*.json` were restored from a backup taken before the test (22 entries).
  - Both tabs are closed, the viewport is reset, and the lease and slot are released. The lane server is left running as found.
  - No request left the browser: every outside fetch was stubbed, and the one hung request was aborted.
