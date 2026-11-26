# Layout pass: Moinens AI Gen (2026-11-26)

Owner's words about the sister module: "so much empty space in this menu, and you still have to scroll". The measurement below found the same pattern here. Most windows opened at a fixed height (520–760 px) set years of phases ago. Short content left an empty band under it (empty Pracownia: 434 px of nothing; Budżet; the board with 4 characters; the depth window: 508 px of empty space). Long content scrolled inside a 600 px box while the screen had 300+ px to spare (log, config editor, hub types and advanced, recipes).

The fix is structural, not cosmetic. Windows now **size themselves to their content when they open**, up to the screen height. After that, **the GM's own resizing wins**. On top of that, three local density/navigation changes target the places that still scroll a lot.

No function, price, tooltip, confirmation, wording or owner decision (decisions.md) was changed. No string was added to the lang files: the new section links reuse existing headings.

## How it works (scripts/fit-window.mjs, new)
- `fitHeight(app, {scrollers, min, growOnly, force})` measures the natural height of the window's scrolling region and resizes the window once. The region is measured synchronously: it may size itself at its current width, with no paint in between.
  - The window gets that height, clamped to [min, screen height − 32]. If it would cross the bottom edge, it moves up.
- It runs on the next animation frame. ApplicationV2 applies `options.position` (the default size) *after* `_onRender`, so a fit inside `_onRender` was overwritten. This was found live.
- **Hand resize wins.** The helper remembers the height it set. If the window's height differs later, the GM dragged it, and only a first render (`force`) fits again. Verified live: hub dragged to 600, then a tab switch, and it stayed 600.
- **Live updates only grow** (`growOnly`), so the bottom edge never jumps away from under the mouse while Pracownia, the log or the batch list refresh themselves. A full fit happens on open and on a deliberate switch: the Pracownia view, the hub tab, the board's table/plan toggle.
- Rows in a side-by-side layout (the hub nav + main, the config list + form, the board grid) are stretched by flexbox. The measurement unstretches them (`align-self`) and keeps their width, so the text wraps as it does on screen.
- Tests: `node dev/test-fit-window.mjs` (7 cases: shrink, grow + move up, growOnly, hand resize vs force, panels, no-op cases).

## Per window (measured live, lane 1, 1920×1000 viewport, Polish UI)
"Scroll" = content height that does not fit (scrollHeight − clientHeight of the window's scrolling region).

| # | Window / state | Before | After | Change and why |
|---|---|---|---|---|
| 01 | Hub · Start | 820×680, scroll 97 | 820×777, **no scroll** | fit: steps + all key rows + "Sprawdź" visible |
| 02 | Hub · Budżet | 820×680, ~230 px empty band | 820×448, **no band, no scroll** | fit per tab |
| 03 | Hub · Budżet, Dodatkowe limity open | 820×680, scroll 7 | 820×687, no scroll | opening the fold grows the window (growOnly) |
| 04 | Hub · Typy obrazów | 820×680, scroll 607 | 820×922, scroll 197 | fit + denser list (rows 40→30 px, gap 4→2): Actor + Item groups visible at once |
| 05 | Hub · Zaawansowane | 820×680, scroll 3130 | 820×922, scroll 2888 | fit, plus **section links** in the nav under "Zaawansowane" (Poziomy jakości, Talking Heads, Pliki i kafelki AI, Paralaksa portretów, Paralaksa tokenów, Ulepszanie opisów, Kreator AI, Szacunki kosztów). One click scrolls the section to the top, and the tiers fold opens itself. Shown only while that tab is open (`05b-hub-advanced-jump-after.jpg`). |
| 06 | Hub · Zaawansowane, tiers open | scroll 3792 | scroll 3550 | as 05 |
| 07 | Config · Obraz | 980×680, form scroll 1148, type list scroll 240 | 980×922, form scroll 284, list scroll 97 | fit: Model, Zapisywany plik, Szablon promptu, Referencje visible together. Type filters are chips at their own width instead of squeezed equal boxes ("Moinen's / Talking / Heads" was on three lines, N11). |
| 08 | Config · Głębia | form scroll 723 | form scroll 388 | fit |
| 09/10 | Generate dialog (closed / all details open) | 460×520 / 460×922 | unchanged | already `height:auto` with sticky priced button; good use of space, nothing to change |
| 11 | Pracownia · Do wyboru / W toku / Błędy (empty) | 820×640, 434 px list with one line in it | 820×312, **no band** | fit per view |
| 11 | Pracownia · Historia (19 rows) | 820×640, scroll 463 | 820×922, scroll 181 | fit; refreshes only grow |
| 12 | Lista partii | 760×520, scroll 12 | 760×532, no scroll | fit |
| 13 | Log wywołań | 1040×620, scroll 739 | 1040×922, scroll 437 | fit: 300 px more of the table |
| 14 | Pick window (3 versions + current) | 760×350 | unchanged | `height:auto`, cards fill the width |
| 15 | Gotowość (4 characters) | 1320×720, ~300 px empty under the table | 1320×439, **no band** | fit (open no longer forces 720 px) |
| 16 | Gotowość · plan | 1320×720 | fits the plan (340 min) | fit on the table/plan toggle |
| 17 | Przepisy | 820×640, scroll 276 | 820×916, **no scroll** | fit (open no longer forces 640 px): the whole recipe incl. "Domyślny dla typów aktorów" and Usuń/Zapisz visible |
| 18 | Historia obrazów | 560×547 | unchanged | auto height |
| 19 | Dodaj głębię (before a run) | 720×760, 508 px empty | 720×685, **shows the source image** | the empty window now previews the image that will be processed (N14), and it fits. Preview images get a height before they load, so the fit is right. After a run, the result/facts grow the window. |
| 20 | Paralaksa | 760×800 | unchanged | dense already; controls region fits |
| 21 | Kafelek AI dialog | 560×750 | unchanged | auto height |
| 23 | Plan confirm (DialogV2) | 520×603 | unchanged | auto height, no scroll |

At **1280×720** (`*-after-1280x720.jpg`), every fitted window is capped at 688 px, stays on screen (top 16 px) and scrolls inside, as before. The board fits 1240 px wide. All of them can still be resized smaller by hand.

## Files
- New: `scripts/fit-window.mjs`, `dev/test-fit-window.mjs`.
- Wired: `scripts/hub-app.mjs` (fit per tab, grow on fold open, `hubJump` section links), `scripts/config-app.mjs`, `scripts/workshop/pracownia-app.mjs`, `scripts/log-app.mjs`, `scripts/batch-app.mjs`, `scripts/readiness/board-app.mjs` (open no longer forces 720 px height), `scripts/readiness/recipes-app.mjs` (open no longer forces 640 px), `scripts/depth/depth-app.mjs`.
- Templates: `templates/hub.hbs` (section links, ids on the Zaawansowane sections), `templates/depth.hbs` (source preview before a run).
- Styles: `styles/module.css` (filter chips, denser type list, hub section links, depth preview heights).
- **Shared UI kit (`api.ui`, `scripts/ui-kit/*`, `styles/ui-kit.css`): not touched**, so Talking Heads sees no change there. `fitHeight` is not exported through the API.

## Screenshots
`dev/screenshots/layout-pass/NN-window-before.jpg` and `NN-window-after.jpg` were taken at the same 1920×1000 viewport, in Polish, cropped to the window. `*-after-1280x720.jpg` are from the small screen. Captured with a headless Chrome through `moinen-maps/dev/tools/cdp-drive.mjs` (built-in browser tools cannot save files). One browser, on lane 1, with the slot and the lease taken and released. The "before" set was taken from the committed code: my edits were stashed and then restored.

The green toast over some "after" shots is a permanent "Gdy cię nie było" notification already in the test world (decision 28). It covers windows that now start at the top of the screen. That is only cosmetic in the test world, and it goes away when the toast does.

## Verified live vs not
- Live (lane 1, world `invincible`, GM `claude`, client language PL in a throw-away profile):
  - All windows in the table were opened, measured and photographed before and after.
  - The section link scrolls Zaawansowane to "Paralaksa portretów" (scrollTop 490).
  - A hand resize survives a tab switch.
  - The 1280×720 caps hold.
- Money safety:
  - A fake key `sk-layout-FAKE…` was set in client scope, in the temporary profile only, and removed at the end.
  - Every cross-origin `fetch`/XHR was blocked in the page.
  - Nothing was generated, nothing was sent, and no plan was started: the plan confirm was closed with "No".
- Node: all 59 `dev/test-*.mjs` pass (58 existing + the new one).
- **Not verified live:**
  - The player view: no module window is open to players except through the kit, which did not change.
  - The light theme. The new CSS uses the existing theme variables and the same border tokens.
  - Windows full of real data: Pracownia with many "Do wyboru"/"Błędy" rows, a log with hundreds of rows, a depth result. The code path is the same grow-only fit as the measured history and log views.
  - The config test drawer docking after the config window changes height. It docks on the config window's position events, as before.
  - The AI Tile dialog with a real map crop (the test points were off-map, so it showed its "draw a rectangle" error state).

## Not done / left as is
- Hub "Zaawansowane" is still ~3700 px of Foundry settings. The section links make each part one click away, but the settings themselves (long hints under every field) were not rewritten. That is a copy/structure decision for the owner (e.g. fold the hints, or move the parallax/builder knobs into their own windows).
- Hub "Typy obrazów" still scrolls ~200 px with 24 types. Going to two columns would truncate the model summaries.
- Gotowość footer: hint + meter on one line, buttons on a second line. Left as is: it is not empty space.
- The Foundry "Configure Settings" tab (38 entries) is Foundry's window, not the module's.
