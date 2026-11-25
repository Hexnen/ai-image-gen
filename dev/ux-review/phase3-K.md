# Phase 3 · agent K (p3k): gen kit (I-13) + Portfel (I-6)

## What changed

### ai-gen (moinens-ai-gen)
New, owned by K (agent P imports, never edits):
- `scripts/ui-kit/index.mjs`: API comment at the top, re-exports, `UI_VERSION = 1`, `buildUiApi(extra)` (frozen object for `api.ui`). Imports nothing Foundry-bound, so node can load it.
- `scripts/ui-kit/util.mjs`: `esc`, `tr` (game.i18n with English fallback), `plural` (Intl plural forms, Polish few/many), `toElement`, `dataAttrs`.
- `scripts/ui-kit/pill.mjs`: `statusPill(state, {label, title, iconOnly})`; states ok / missing / running / pick / warn / error / none, each with icon + word + tone; aliases (done, pending, failed, cancelled, ...) via `statusOf`.
- `scripts/ui-kit/chip.mjs`: `costChip(est, {showMode, showSource, decimals, label})`; one price "do ~$x" (the amount the limits check), the timing word (Teraz / Partia, the dialog's own keys) and the source ("z 14 ostatnich takich" / "z cennika (ostrożnie)"); a table estimate has a dashed edge.
- `scripts/ui-kit/wallet.mjs`: pure `walletState({usage, limits, committed, order, main})` and `committedFromBatches(records)`, `normalizeOrder`.
  - committed = running batches' reserved `estimatedCost` minus their already booked `ingest.cost` (statuses pending / cancelling / submitting). This was the private rule of `limits.mjs pendingBatchCost`; that function now calls `committedFromBatches`, so the meter and the limit check share one rule. The live total also adds this client's Fast requests in flight (`committedCost()`).
  - walletState returns cap / spent / committed / order / remaining / after / over, bar segment widths (cumulative, never past 100 %), state none / ok / warn (≥ 80 %) / over, and `block` = `evaluateLimits()` for the order (so a daily / per-image / batch-size refusal is named too).
- `scripts/ui-kit/meter.mjs`: `moneyMeter(stateOrInput, {compact, title, money, showDay, limitAction, limitLabel})` + pure `meterText`. Spent (solid), in progress (hatched), this order (accent; red when over). No limit = neutral "Bez limitu miesięcznego", no bar. Budget figures always in cents (`budgetMoney`, "<$0.01" for tiny amounts, so "$50.00" never reads as fifty thousand); the order keeps its own precision. Notes: "Po tym zleceniu zostanie $x" / "To zlecenie przekroczy limit o $x" / "Limit wyczerpany" (already over before the order) / "Zatrzyma je limit dzienny" / "Zostało $x".
- `scripts/ui-kit/card.mjs`: `slotCard({img, label, sub, status, cost, versions, actions, selected, data})`, `choiceSeg`, `tierPicker`, `whenPicker` (the dialog's priced segmented radios, outside the dialog).
- `scripts/ui-kit/live.mjs`: `liveWallet(order, overrides)`, `liveLimits()` (Foundry only).
- `styles/ui-kit.css`: all `aiimg-kit-*` styles, Foundry theme variables, dark + light; loaded by `@import` at the top of `styles/module.css` (no manifest change, no server restart needed).
- `dev/test-ui-kit.mjs` (12 tests).

Edited (small insertions):
- `scripts/module.mjs`: `apiVersion: 2`, `api.ui = buildUiApi({ wallet })` on every client (`api.ui.wallet(order)` = live walletState).
- `scripts/limits.mjs`: `pendingBatchCost()` delegates to `committedFromBatches` (same numbers).
- `scripts/generate-dialog.mjs` + `templates/generate.hbs`: compact money meter in the sticky footer above the priced button (order = this run's one price, perImage, count, mode, source/n from estimateTotalInfo); the old "Budżet" row in "Więcej opcji" removed (it is now the footer meter; `budgetSnapshot` stays exported in limits.mjs, unused by the dialog).
- `scripts/hub-app.mjs` + `templates/hub.hbs` (Budżet only): the dl (Dziś / Ten miesiąc / W toku), `<meter>` and the budget line are replaced by the kit meter (hub variant, today always shown); typing the main limit re-renders it live; an invalid value still shows "LimitInvalid". `#budgetLine` and the `budgetView` import removed (budgetView stays in hub-model.mjs with its tests).
- `lang/en.json`, `lang/pl.json`: `AIIMG.Kit.*` (status words, chip, wallet, limit names, version plurals one/few/many/other in both).
- `styles/module.css`: one `@import` line at the top.

### Talking Heads (moinens-talking-heads, not committed)
- `scripts/expr/kit.mjs` (new): `kit()` feature detection (ai-gen active, `api.ui.version >= 1`, builders present, else null), `KIT_STATE` / `kitStateOf` (every workshop status -> kit state: flat / oldAnchor / noAnchor / unprocessed / manual = warn, batch / afterAnchor / generating / processing / depth / depthBatch = running, failed / refused = error), `statusPillFor`, `kitSource`, `orderOf(est)` (total, dearest single image, image count).
- `scripts/expr/workshop.mjs`: tile, strip and pose statuses are kit pills carrying TH's own (gendered) word; the estimate total is a cost chip (Teraz/Partia + source, 3 decimals like the rest of TH) instead of the long mode text; a compact money meter sits over the action buttons. Without the kit every one of these falls back to the previous markup.
- `styles/module.css`: three small rules for the kit inside the workshop.
- `lang/pl.json`: Batch -> "partia" in all 23 Polish strings (Tryb "Partia (pół ceny…)", "w partii…", "mapa głębi w partii…", notifications, hints), matching ai-gen. English untouched.
- `dev/test-expr-kit.mjs` (4 tests, uses the real ai-gen kit).

## Verified
- Tests: every ai-gen `dev/test-*.mjs` passes (incl. lang parity); every TH `dev/test-*.mjs` except the browser-bound live/perf/player ones (not run) passes.
- Live, lane 1 (GM claude, world invincible, outside requests blocked by a fetch stub, no paid call; the lane has no API key):
  - Generate dialog footer meter EN: normal, order over the limit, no limit (K-01, K-02, K-03); PL (K-08). Numbers agree with the limit block message.
  - Hub Budżet: meter, live re-render while typing the limit (0.2 / empty / 50 / 0.16 warn), PL text (K-04).
  - TH workshop: pills on tiles/strip/pose, cost chip, money meter, EN (K-05, K-06) and PL with "Partia" wording (K-07); fallback with `api.ui` removed: no kit markup, old estimate line, no errors.
  - Kit gallery (pills, chips, two meters with committed hatching and an over state, slot cards, tier/when pickers) in dark and light theme, PL (K-09).
- Restored: `limit.monthly` back to 50, client language back to en, tab closed, viewport reset, lease and slot released. Lane 1 server was already running and is left running.

## Not verified / not done
- The committed (hatched) segment was seen only in the gallery with synthetic numbers; no real running batch existed on the lane.
- `slotCard`, `tierPicker`, `whenPicker` are not used by any window yet (available for P / phase 4). The TH tiles keep their own layout; only their status became a pill.
- No PLN, no learned-latency line, no per-day history (I-6 parts for Pracownia / later).
- The meter's per-image limit check in TH uses the dearest single image of the run (approximation; ai-gen checks each request for real).

## Provisional decisions
- Main limit drawn = monthly (hub-model MAIN_LIMIT); the daily limit appears as a small "dziś $a z $b" line and as the stopping reason when it would block.
- The meter's limit link (`limitAction`) is not used in the dialog: its block notice already has "Otwórz limity".
- "manual" (strip/pose set by hand) maps to warn, as TH already coloured it.
- Radio pickers outside a form group by name across the document; callers must pass distinct names (noted in the JSDoc).
- Note for P / orchestrator: `dev/test-generate-choices.mjs` failed mid-run because `scripts/generate-flow.mjs` had been switched to CRLF by another agent; it passes at the end of my run.
