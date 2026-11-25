# Phase 4, part 1 (agent G / p4g): "Gotowość" board, readiness registry, recipes

Status: done for part 1. Nothing is committed in either repo; the orchestrator commits. All ai-gen dev tests (52 files) and all
Talking Heads dev tests (26 files) pass, except the live, perf and player ones, which I did not run. No paid calls were made.

## 1. What changed

### moinens-ai-gen

New folder `scripts/readiness/`:

| File | What it does |
| --- | --- |
| `registry.mjs` (pure) | STATES (`ready, missing, running, stale, error, n-a`), GAP_STATES, KEY_RE (column keys) and OPT_RE (recipe option keys, camelCase allowed). `cleanEntry`, `cleanStatus`, `createRegistry` (register, unregister, list, changed), `cellStatus`, and `isStale(madeAt, baseAt)`: stale is decided by timestamps. |
| `plan.mjs` (pure) | JobSpec doc, `cleanSpec`, `orderPlan` (stages, waitsFor, blocked, runnable, totals), `gapCells`, `selectable`, `rangeCells`, `toggleCells`, `priceRange`. |
| `recipes.mjs` (pure) | Recipe store (world setting `recipes`, v1), 4 starters (`hero`, `npc`, `extra`, `villain-vs`), one default recipe per actor type, `custom` ("Własny") = the TH genPrefs (`mergeCustom`), `wants`, `tierOf`, `optionsOf`, `upsertRecipe`, `removeRecipe`, `setDefault`, `newRecipeId`. Recipes never hold prompts. |
| `rows.mjs` (pure) | `collapseRows` (unlinked tokens of one actor make one row), `sortRows`, `sheetDescription` / `plainText` (for "Opis z karty"). |
| `aigen-status.mjs`, `aigen-columns.mjs` | ai-gen's four columns: portrait, token, depth and parallax. Each has status, plan, run and open. Portrait plans `needs: "description"` until the actor has a description. |
| `descriptions.mjs` | GM-typed descriptions, kept per browser (localStorage). |
| `recipe-name.mjs` | Localized recipe names. |
| `board-app.mjs` | The "Gotowość" board (ApplicationV2, GM only). |
| `recipes-app.mjs` | The "Przepisy" editor. |
| `index.mjs` | Builds the API and registers settings. |

The board:

- Rows can come from the selected tokens, a folder, scenes, or the combat.
- Each cell shows an icon plus a word.
- Clicking a cell opens the owner's editor at that slot.
- You can select cells with click, shift+click or "Zaznacz braki". Only gap cells (missing, stale or error) can be selected.
- A footer shows the count and the price range ("≈ $low–$high").
- "Pokaż plan" lists the plan in dependency order.
- "Uzupełnij braki · $X" runs stage 1 only, after a confirm that shows the price. Cells that fail stay selected, and the reasons are listed under the table.
- The board never edits assets itself.

Edits to shared files (small insertions):

- `scripts/module.mjs`:
  - `apiVersion` goes from 2 to 3.
  - New API: `api.readiness`, `api.recipes` and `api.openReadiness`, all built for the GM only.
  - New toolbar tool and a `aiImageGen.ready` hook.
- `generate-dialog.mjs`: opens with a focus option.
- `templates/pracownia.hbs` and `pracownia-app.mjs`: a "Gotowość" button in the header.
- `styles/module.css`: small additions. New file `styles/readiness.css`.
- `lang/en.json` and `lang/pl.json`: about 136 `AIIMG.Ready.*` and `AIIMG.Recipes.*` keys, plus `AIIMG.Controls.Readiness`. The Polish plurals use one/few/many/other; en carries copies of the few/many keys, as `test-migrate-id` requires.

New test: `dev/test-readiness.mjs` (14 tests). It covers the registry, statuses, stale, slotActivity, cleanSpec, orderPlan (stages, blocked reasons, cycles), selection, rows and recipes migration.

### moinens-talking-heads

New files:

| File | What it does |
| --- | --- |
| `scripts/expr/recipe.mjs` (pure) | Maps a recipe to the workshop prefs and back. The tier changes the quality only, never the model. Includes `filterSelection` and `fitPrefsWith`. |
| `scripts/expr/readiness-status.mjs` (pure) | Cell statuses built from TH's existing status functions: anchor, expressions, strip, pose, eyes (manual) and intro (manual). |
| `scripts/expr/readiness.mjs` | The six TH columns, their plans and runs, and `registerReadiness`. |

How the TH run works:

- `runActor` merges the anchor and expressions specs of one actor into one TH job.
- It checks the workshop's cap and approves the depth-map price.
- Then it uses the existing `runBatch` / `runNow` and the strip and pose submit/run functions.

Edits to `scripts/expr/workshop.mjs`:

- The workshop shows one line, "Przepis: X … [Zmień…] [Przepisy…]". The old controls sit behind Zmień….
- Changing any old control (except the cap) switches the workshop to "Własny" and syncs it to `api.recipes.saveCustom`, debounced by 800 ms.
- A client setting `genRecipe` (default `custom`) stores the chosen recipe.
- `open(actor, {focus})` scrolls to the slot.
- The readiness registration runs on `aiImageGen.ready` or `ready`. Feature detection works in both directions: if ai-gen is missing, the workshop looks as it did before.

Other TH edits:

- `styles/module.css`: `.mth-ws-recipe*` and `.mth-ws-focus`.
- en/pl: `MTH.Ready.*` keys.

New test: `dev/test-expr-readiness.mjs` (10 tests). It imports ai-gen's `recipes.mjs` from the sibling folder.

## 2. Plan / JobSpec shape for part 2

The full shape is documented at the top of `scripts/readiness/plan.mjs`.

```
JobSpec {
  id "<actorUuid>|<column>", column, module, actorUuid, actorName,
  label (localized, short), count (paid pictures; 0 = free),
  mode "batch"|"fast", tier "type"|"draft"|"good"|"best",
  deps [column keys of the same actor],
  est {cost (upper; limits check this), low (typical), source "learned"|"table", n},
  params {owner-only, JSON-safe; the runner never reads it},
  needs? "description"
}
```

`orderPlan(specs, statusOf)` adds these fields to each spec:

- `stage` (1 = can start now).
- `waitsFor`: the ids of deps planned in the same plan.
- `blocked`: a list of `{column, reason}`. The reason is one of `missing`, `running`, `description`, `blocked` or `cycle`.
- `runnable`.

It also returns `stages`, `total`, `runnable`, `blocked` and `waiting`.

How the part 2 runner should work:

1. Run every runnable spec through its owner's `run(specs, ctx)`, which returns `{ok, failed}`.
2. When a column's status turns `ready`, every spec whose `waitsFor` are all done becomes runnable.
3. One approved ceiling covers the whole run: `plan.total.cost`.

Specs are JSON-safe, so a plan can be stored and resumed after a reload.

## 3. Verified live vs tests only

Live checks on lane 1 (GM "claude", world invincible), at 1366x768, in EN and PL. Screenshots are in `dev/screenshots/phase4/`.

| Screenshot | What it shows |
| --- | --- |
| G-01 | Board, gaps, EN |
| G-02 | Plan, EN |
| G-03 | Fill confirm, EN |
| G-04 | Workshop recipe line, PL |
| G-05 | Zmień… open, PL. Changing a control switched to Własny and synced the custom recipe. |
| G-06 | Recipe editor, PL. Setting a default for superhero changed the rows to that recipe. |
| G-07 | Board with recipes, PL |

Other checks I made live:

- Clicking a cell opens the workshop and scrolls to the slot.
- The Pracownia button, the toolbar tool and `api.openReadiness` all open the board.
- Polish plurals are correct.
- **Fill run** with a fake key in client scope and every outside fetch stubbed:
  - 7 specs failed cleanly, with their reasons shown.
  - 0 batch records were created.
  - 10 outside requests were blocked, all to api.openai.com.
  - No paid call went out.
- **Player** (127.0.0.13, Test Gracz 1):
  - The ai-gen API has no `readiness`, `recipes` or `openReadiness`.
  - There is no toolbar tool and no board element.
  - TH `openWorkshop` returns null.

Checked by tests only:

- A real successful run, where a status turns to running and then ready.
- Stale after a portrait is remade.
- Cycles and `blocked` chains.
- The TH merged anchor+expressions job and the cap and price-change refusals.
- Parallax and depth plans.
- The fast (Teraz) mode.

Cleanup done:

- The recipes setting, genPrefs, genRecipe, fixture flags, descriptions, localStorage and sessionStorage are restored. The language is back to en.
- My 7 blocked-request entries are removed from `FoundryVTT-1/Data/ai-image-gen/_log/2026-11.json`.
- The tab is closed and the viewport reset.
- The slot and lease are released. The lane 1 server is still running: it is the shared lane server, and I did not start or stop it.

## 4. Not done

- Part 2: automatic chaining across stages. Today "Uzupełnij braki" runs stage 1 only, and the plan shows the rest as waiting.
- The expressions status counts all 8 expressions whatever the recipe asks for. It should count only the recipe's levels.
- "Opis z karty" on a challenge actor picks up rules text. The sheet path list needs a per-type filter.
- No adversary or design review of the board's look yet.

## 5. Provisional decisions

- **What the board can select.** Only gap cells: missing, stale or error. Ready, running and n-a cells cannot be selected; remaking a ready picture stays in the owner's editor.
- **Where descriptions live.** GM-typed descriptions are kept per browser (localStorage), not in the world. This is cheap and private, but they do not follow the GM to another browser.
- **TH tiers.** A tier changes the quality only, never the model. "Własny" (custom) means the workshop's own saved prefs.
- **The cap.** Changing the workshop cap does not switch the recipe to Własny.
- **First migration.** The first `mergeCustom` gives the ai-gen columns tier `type` (Własne).
- **Starter defaults.** No default recipe is assigned per actor type. Rows without one use `npc` (FALLBACK_ID).
- **Size and order.** The board window is `min(1320, innerWidth-40) × min(720, innerHeight-50)`. Each stage's columns are listed in board order.
