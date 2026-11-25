# Phase 4: fixes for the review (p4fix)

This answers `phase4-review.md`, findings R-01 to R-21. Nothing is committed; the orchestrator commits.
Base commits: ai-gen 21e946e, Talking Heads 6448801.

## How it was checked

- **Node tests.** Every ai-gen `dev/test-*.mjs` passes (56 files). Every Talking Heads `dev/test-*.mjs` passes except the three browser-only ones (crowd-live, perf, player), which I skipped.
- **The reviewer's harnesses are now real tests:**
  - `dev/test-plan-race.mjs` (8 tests): two tabs with Web Locks, two tabs without them, a foreign lease, an already-marked job, two GMs or two browsers, the migration race, and R-12. With `AIGEN_ROOT` pointing at a `git archive` copy of 21e946e, 7 of the 8 tests fail.
  - `dev/test-plan-storm.mjs` (3 tests): 5 quiet seconds while a partia is out, with real hook dispatch. New code: 0 world writes, 0 store writes, 0 announces, 0 status reads. Old code: `{"world":11,"store":0,"status":11,"announce":11}`, so it fails.
- **Live on lane 1** (lease and slot `p4fix`, both released afterwards):
  - Setup: GM user "claude" at 127.0.0.11, player "Test Gracz 1" at 127.0.0.13, one tab at a time. A fetch guard blocked every request to another host, and nothing was blocked: 0 outside requests.
  - No API key was present (the stored values are empty) and no paid call was made. Plans used a mock column (`p4fake`) registered through `api.readiness`.
  - Restored afterwards, each checked to be identical:
    - TH `genPrefs` and `genRecipe`;
    - ai-gen `recipes`, including the "custom" recipe;
    - `moinens-ai-gen.descriptions` (length 753 again);
    - the plan store key, removed;
    - the core language, back to en.
  - Call logs untouched: the lane 1 `_log/2026-11.json` and `.bak.json` are both dated 23:05, before my session.
- Screenshots are in `dev/screenshots/phase4/F-*.jpg`.

## Per finding

| # | Result | Proof |
|---|---|---|
| R-01 P0 | **fixed** | node race tests (fail old / pass new) |
| R-02 P0 | **fixed** | node storm test (fail old / pass new) + live: 10 quiet s = 0 store writes, 0 announces, 0 world-setting updates |
| R-03 | **fixed** | node (`test-plan-engine` R-03) + live: second plan on a ready cell → `skipped`, 0 runs |
| R-04 | **fixed** | node (finished-record fixture, refused/save codes, TH anchor refusal) + live: refused → "Change the description"; save → "Ponów zapis (za darmo)" default (PL); failed→ready → `done` |
| R-05 | **fixed** | node (runner) |
| R-06 | **fixed** | node + live as player (see below) |
| R-07 | **fixed** | node (`customBase`) + live (dialog, "mine" kept own prefs, only the change saved) |
| R-08 | **fixed** | node (`foldPlanFailures`, plan rows) + live: one row in Błędy, retry shows price, default not paid |
| R-09 | **fixed** | node + live: challenges read "Thing (no faces)", Select gaps took only Portrait + Token |
| R-10 | **fixed** | live: confirm shows Stage 1 Portrait, Stage 2 Token, token priced with +1 ref; tests only for the run path |
| R-11 | **fixed** | live confirm text (screenshot) |
| R-12 | fixed | node (race file) |
| R-13 | fixed | node (runner) |
| R-14 | fixed | node (engine rows) + live (one row, no "in progress" stopped jobs) |
| R-15 | fixed | code only (bringToFront after open, twice); not seen live (no Teraz call made) |
| R-16 | fixed | live EN "Missing · by hand", PL "Brak · ręcznie" |
| R-17 | fixed | node (`openCeiling`) |
| R-18 | fixed (ai-gen) / partial (TH) | node (`withinApproved`) |
| R-19 | fixed | node (TH cells) |
| R-20 | fixed | code only (no paid Teraz run possible without a key) |
| R-21 | fixed | lang |

## What changed

### R-01: one sender (P0)
- **Where plans live.** Plans now live in the starting GM's browser store (see R-06). Each plan carries a lease `{owner, until}`, where `owner = userId:tabId` and `tabId` is kept in sessionStorage. `normalizePlans` keeps the lease, and `leaseCheck` decides who holds it.
- **When the lease is taken.** Only when there are startable jobs, under the store lock. The lock is Web Locks, with a token-and-verify mutex fallback for http pages.
- **Order of a send.** `markSent` runs under the lock and only while the lease is held. `run()` is called only for the ids that this write marked. A job already marked by another tab is watched only through its end state.
- **Two GMs, or two browsers.** Each browser drives only its own plans.

### R-02: no writes when nothing changed (P0)
- `mutate` compares the stored text before and after, and writes nothing when they match.
- The engine's own `plansUpdate`/`jobsUpdate` are ignored by its own listeners (an `emitting` guard). Ticks come only from real hooks, the 15 s interval, or another tab's storage event.

### R-03: re-check the cell before sending
`sendReady` reads `cellStatus` right before sending:
- ready or n-a → the job is `skipped`;
- running elsewhere → the job is held as `busy` ("already in progress, started outside the plan").

The re-plan uses the saved description.

### R-04: refusals and save failures are not gaps
- `slotActivity` reads the finished record's top-level `failed` as well as `ingest.failed`.
- Errors carry a `code` (`refused`, `save`, `unprocessed`). `cleanStatus` keeps it, and `observe` stores it on the job.
- A failed job is watched: when its cell turns ready (saved again, or made by hand), the job becomes `done` and the plan goes on, with nothing paid again.
- The Decide dialog offers the free way out first:
  - `save`: "Save again (free)", the default;
  - `refused`: "Change the description", with a hint;
  - `unprocessed`: a hint.
- TH: `anchorCell(fail)` reads the newest failed anchor try from ai-gen's finished batch records. When it is newer than the anchor, the cell shows error/refused, as the workshop tile does. `statusText` maps `why` to `code`.
- The `test-readiness` fixture now has the real finished shape.

### R-05: retry respects skips
Cancelled jobs carry `cancel.by`, set to "gm", the id of the skipped parent, or "plan". A retry brings back only descendants cancelled by that job or by the plan's cancel. Jobs the GM skipped stay skipped.

### R-06: plan data never reaches players
**Refuted direction: a hidden or GM-owned document would not have worked.** Foundry v14 sends every world document and setting to every client (`dist/packages/world.mjs` dumps Actor, JournalEntry and Setting unfiltered). Live, the player's client holds the hidden journal "Core Rules" (`game.journal.get(...)` exists, `visible: false`).

So plans live in the GM browser's localStorage under `moinens-ai-gen.plans.<world>.<user>`. The world setting `plans` stays registered only for a one-time migration: the first GM browser claims it, waits 2.5 s, takes the plans and sets the setting to `{}`. The node test covers the migration race.

Live checks:
- As GM, a plan with a "SECRET p4fix" description stayed in localStorage, and the world setting was `{}`.
- As the player, with that plan open: the `plans` setting was `{}`, no world setting contained the secret, and the player's origin had no plan keys.

### R-07: changing a setting under a recipe asks first
In the TH workshop, changing a setting field under a recipe other than Własny opens a dialog:
- "My settings + this change" (the default);
- "The settings of «recipe» + this change";
- Cancel, which puts the control back.

Choosing a recipe still saves nothing. The cap is never a recipe field.

### R-08: one failure, one Pracownia row
- A plan's failed row carries `fold`. `foldPlanFailures` removes the owner's error rows for the same actor (from 60 s before the job was sent). The owner's free "Save again" survives as a second button (`altSave`).
- The plan's summary row shows only when nothing needs the GM.
- Retry always shows its price and is never the default. In the approval dialog the default is "Decide later".

### R-09: things get no faces
- New starter recipe "Thing (no faces)" / "Rzecz (bez twarzy)": portrait and token only.
- `recipeFor` gives `challenge`, `vehicle`, `hazard`, `trap`, `loot`, `party` and `group` the "thing" recipe when the GM set no default for that type. If the GM deleted "thing", these types get "extra".
- `seeded` is now the list of starters already offered. Old stores (`true`) count as the first four, so "thing" is added once, and a deleted starter never comes back.

### R-10: the token is made from the portrait
- The token column has `deps: ["portrait"]`.
- At run time, the actor's current portrait (the one the GM picked) is sent as an extra reference in every path: batch, first version and preview.
- The price includes the extra reference.

### R-11: honest confirm text
EN and PL: the plan runs in this browser; keep a Foundry tab of it open; closing it pauses the plan; another GM's browser does not run it.

### R-12 to R-21
- **R-12:** approving adds exactly the need the button showed.
- **R-13:** "Still under way" lists only jobs that really move (`moving()`).
- **R-14:** jobs stopped by another failure are no longer listed under In progress.
- **R-15:** a preview a plan opens, or reopens, is brought to front after it renders.
- **R-16:** a manual gap reads "Missing · by hand" / "Brak · ręcznie".
- **R-17:** the whole-plan limit check adds what other open plans may still spend (`openCeiling`). The refusal text names that amount.
- **R-18:** an ai-gen depth map runs without asking only within 2% of its approved price (was 1.5×); a dearer one asks with both prices. TH's plan run check is also 2% (`PLAN_SLACK`).
  - Partial: TH's own deferred depth step keeps the workshop's `APPROVE_SLACK` (1.5× + $0.005). Changing that touches the workshop's batch-depth pipeline.
- **R-19:** a stale anchor makes ready expressions, strip and pose stale (`anchorOld`). A strip or pose set by hand stays ready. The planner remakes every wanted expression when the anchor is stale.
- **R-20:**
  - **Saving and reopening.** A plan's Now preview saves its versions to the type's folder right away (not applied) and records `pick.paths`. "Decide" then reopens them from disk for free. `commitCandidate` reuses the saved file, so it is never saved twice. Discarding a reopened set says the files stay in the type folder.
  - **Not fixed: the memory preview's discard note.** In a plan's preview that is still in memory, the discard note still says the versions will be lost, but they are now on disk.
- **R-21:** the English "Teraz" left in the text is now "Now" (`Plan.Opt.pick`, `Plan.Confirm.Picks`).

## Provisional decisions, for the orchestrator to confirm
1. Plans are per browser and per GM user. A plan started in one browser does not show in another GM's browser, and survives only in that browser. This is what makes R-01, R-06 and R-11 true.
2. A token is now blocked when there is no portrait and the portrait is not part of the plan (R-10). Before, it could be made from text alone.
3. The type → "thing" mapping is a fixed list (`TYPE_DEFAULTS`). A GM default always wins.
4. R-18 for TH's in-pipeline depth is left at the workshop's slack (see above).

## Files changed
- **ai-gen:**
  - `scripts/readiness/`: `runner.mjs`, `plan-engine.mjs` (rewritten), `aigen-status.mjs`, `aigen-columns.mjs`, `registry.mjs`, `recipes.mjs`, `board-app.mjs`, `index.mjs`
  - `scripts/workshop/`: `jobs-model.mjs`, `pracownia-app.mjs`
  - `scripts/generate-flow.mjs`, `scripts/pick-app.mjs`
  - `lang/en.json`, `lang/pl.json`
  - tests: `dev/test-plan-runner.mjs`, `dev/test-plan-engine.mjs`, `dev/test-pracownia.mjs`, `dev/test-readiness.mjs`; new `dev/test-plan-race.mjs`, `dev/test-plan-storm.mjs`
  - screenshots: `dev/screenshots/phase4/F-04-*`, `F-07-*`, `F-08-*`, `F-09-*`, `F-11-*`
- **Talking Heads:**
  - `scripts/expr/`: `readiness-status.mjs`, `readiness.mjs`, `recipe.mjs`, `workshop.mjs`
  - `lang/en.json`, `lang/pl.json`
  - `dev/test-expr-readiness.mjs`

## Leftovers (p4fix2)
- **R-18 (TH): fixed.** The workshop's later depth step now uses ai-gen's plan rule. A map runs unasked only within 2% of its approved per-map price. A dearer one asks the GM with both prices; a "no" ends as `notApproved`, as before.
  - Code: `APPROVE_SLACK` is 1.02 and `withinApproved` drops the extra $0.005 (`depth-plan.mjs`). New `approveDepthPrice` in `generate.mjs` is used by the sync engine's `confirmPaid` and by the batch submit (`submitDepthBatchCast`, so also the flushes). `readiness.mjs` `PLAN_SLACK` now equals `APPROVE_SLACK`. New lang keys `MTH.Gen.DepthDearer.*`, and the `notApproved` text now says the higher price was not approved (en + pl).
  - Tests: `dev/test-expr-depth.mjs` (2% edge, old 1.5x and +$0.005 gone). `dev/test-expr-depth-batch.mjs` checks a batch at 1.5x the approval: it asks once with both prices, yes sends, no refuses, within 2% asks nothing. The old code fails it because it never asks.
- **R-20 (discard note): fixed.** New `discardNoteKey` (`pick-logic.mjs`), used by `pick-app.mjs`. When every version on screen has a `savedPath` (a plan's Now preview), the note says they are already saved in the type's folder and stay there (`AIIMG.Pick.DiscardSavedNote[One]`, en + pl). Other cases are unchanged, including a version made later with "Again", which is not on disk. Test: `dev/test-batch-outcomes.mjs`.
  - Not changed: closing that preview with X still shows "Unsaved versions … Save or discard?" (`AIIMG.Pick.CloseBody`), which is also untrue there. Saving is harmless because `commitCandidate` reuses `savedPath`.
- **Verification.** Node only, with no live check. All 56 ai-gen `dev/test-*.mjs` pass, and all Talking Heads `dev/test-*.mjs` pass except the skipped crowd-live, perf and player. No paid calls and no keys were used. Nothing was committed.
- **p4fix3 (X-close prompt): fixed.** New `closePromptOf` (`pick-logic.mjs`, reuses `discardNoteKey`): when every version in the preview has a `savedPath` (not a handoff), X closes with no "Unsaved versions" prompt and an info note that the file(s) stay in the type's folder (`AIIMG.Pick.ClosedSavedOne` / `DiscardedKept`, en + pl); any unsaved version ("Again") still asks. Test in `dev/test-batch-outcomes.mjs`; all `dev/test-*.mjs` pass, not live-checked, not committed.
