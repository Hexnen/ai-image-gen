# notify-fix (2026-11-26/27): batch digest / live toast size

## Cause
- The toast is built in `scripts/batch-notify.mjs` `showToast()` (used by the "Gdy cię nie było…" digest `showDigest()` and the
  live wave toast) through `scripts/batch-ui.mjs` `clickableToast()`.
- The "left part cut off" in `dev/screenshots/layout-pass/05b-hub-advanced-jump-after.jpg` comes from how that picture was taken: the
  layout pass cropped its screenshots to the window (`ux-review/layout-pass.md`, "Screenshots"). Live, before the fix, the toast was
  inside the screen at both sizes: x 384–1536 at 1920 and x 256–1024 at 1280 (Foundry's `#notifications` is 60 % of the viewport,
  centred). So there is no real overflow off the screen.
- What really was wrong: (1) the toast used Foundry's full 60 % width (1152 px at 1920), so it covered the windows below it; (2) up to
  4 records plus "i N więcej", and each record's subject unclipped (e.g. "Szara Wampirzyca · Mina: Uśmiech, Szara Wampirzyca · Mina:
  Śmiech, +6"; a long actor name wrapped across two lines), so it could get very tall; (3) Foundry's `line-height: 1em` packs the
  lines tightly; (4) the counts line ended with a stray colon ("gotowe: 3:").

## Fix
- New pure helper `scripts/batch/toast-text.mjs`: `toastSlice` (at most 3 records, or 4 when that is all of them, never "i 1 więcej"),
  `fitSubject` (two names when they fit in 60 characters, else one with "+N", else that one clipped on a word with "…" and "+N" kept),
  `clipText` (the reason in brackets is clipped at 90 characters).
- `batch-notify.mjs`: uses those; the counts line has no trailing colon; a digest with a single record puts the record on its own line.
- `styles/module.css`: new class `aiimg-toast` (added in `clickableToast` and in `history.mjs` `actionToast`, i.e. every batch toast plus
  the "Obraz zastosowany · Cofnij · Historia" toast): centred, `max-width: min(40rem, 100vw - 2rem)`, line-height 1.35,
  `overflow-wrap: anywhere` so a long unbroken word wraps instead of widening.
- Unchanged: the "Otwórz Pracownię" / "Wybierz wersję" action, the click handler, the Cofnij buttons, the 45 s expiry (decision 28),
  the strings (no lang change: en and pl stay as they were).

## Files
- `scripts/batch/toast-text.mjs` (new), `dev/test-toast-text.mjs` (new, 5 tests)
- `scripts/batch-notify.mjs`, `scripts/batch-ui.mjs`, `scripts/history.mjs`, `styles/module.css` (4-line insertion after the clickable-toast rules)
- Screenshots: `dev/screenshots/notify-fix/{before,after}-{1920x1000,1280x720}-*.png` (Polish; digest-3 = the 3 records of the bug
  report, digest-9 = 9 records, -over-window = over the settings window; after-only: digest-errors-first, digest-one-error)

## Verified
- Live on lane 1 (GM "claude", world invincible, Polish, headless shell via `moinen-maps/dev/tools/cdp-drive.mjs --chrome chs`),
  fake records passed to `showDigest()`, no generation, no API call:
  - after: 640 px wide, x 640–1280 at 1920 and x 320–960 at 1280; 9 records: 112 px tall (before 102–116 px tall and 1152/768 px wide,
    with a two-line record); the 3 errors with long names: 169 px; no page errors.
  - 45 s: the digest is still there at 31 s and gone at 47 s; the element carries `aiimg-toast aiimg-toast-clickable`.
- Tests: all 60 `node dev/test-*.mjs` in moinens-ai-gen pass.

## Not done / notes
- moinens-talking-heads not changed: its own `workshopToast` (scripts/expr/generate.mjs) only runs with an old ai-gen and shows one line
  of plain text, so it wraps like any Foundry toast; spectacle files were not touched.
- The click on "Otwórz Pracownię" was not clicked live in this pass (handler code unchanged).
- Before the fix, the error line text "błąd (Dostawca zwrócił błąd (zobacz Szczegóły).)" has nested brackets. That wording comes from
  the existing reason strings and I left it alone.
- Not committed (orchestrator commits). The lane 1 slot and lease were released and no browser was left running.
