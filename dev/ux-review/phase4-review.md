# UX phase 4 review (agent p4rev, adversarial)

Scope: ai-gen 03c9f21 + 47dce74 (vs `ux-phase3`), Talking Heads 35ca45b + 6448801 (vs 81702cb). Code read in full for
`scripts/readiness/*`, TH `expr/readiness*.mjs`, `expr/recipe.mjs`, the workshop and generate.mjs diffs, and the Pracownia
and generate-flow diffs. Live on lane 1 (GM "claude", world invincible, 1366x768, EN and PL; player Test Gracz 1).

Money safety during the test: no key existed anywhere. I set a fake key in client scope only. Every cross-origin fetch, XHR
and beacon was caught in the page: OpenAI `files` and `batches` were mocked, and `images/generations` answered 503 (one run
answered 200 with a 64x64 grey PNG to drive the pick flow). No request left the machine. The key was cleared before every
reload. Two node harnesses (`scratchpad/two-tabs.mjs`, `storm.mjs`, built on the stubs of `dev/test-plan-engine.mjs`)
cover what one browser tab cannot show.

**Counts: 2 P0, 9 P1, 10 P2.**

---

## P0

### R-01 P0: the plan lease never works, so two tabs of the same GM both send every stage, and the plan books it once
- **Repro:** the GM has Foundry open twice as the same user (two windows, desktop app plus browser, a forgotten tab).
  A stage becomes runnable: a parent lands, or the GM presses Approve. That broadcasts one hook to both tabs, both
  `schedule(400)`, and both tick together. Each tab calls the owner's `run()`, so the partia is paid twice. `plan.used`
  counts it once, so the overspend does not show anywhere.
- **Why:**
  1. `normalizePlans()` returns `{v, list}` and drops `lease` (`runner.mjs:303-306`). So `takeLease()` always reads
     `s.lease === undefined` and always takes the lease (`plan-engine.mjs:121-128`). Every later `mutate()` writes
     `lease: store.lease ?? null`, which is `null` (`plan-engine.mjs:58`).
  2. Even with a working lease, `sendReady` ignores whether `markSent` applied: `withPlan(...)` returns true whatever
     `R.markSent` said, and `entry.run(specs)` is called anyway (`plan-engine.mjs:237-257`). A tab whose job was already
     sent by the other tab still pays.
  3. `isDriver()` lets every tab of the active GM user drive (`plan-engine.mjs:97-101`).
- **Evidence (node, two engine instances sharing one world setting, 30 ms round trip):**
  `normalizePlans keeps the lease? false` · `scenario 1 (both tabs tick together): run() calls = 2 | plan used = 0.1 ceiling = 0.1 | lease stored: null`
  · `scenario 2 (another client holds a fresh lease): B sent anyway? run() calls = 1`.
- **Live:** after a plan ran on lane 1, `game.settings.get("moinens-ai-gen","plans").lease` was `null`.
- **Status:** the lease bug and the null lease are live-confirmed. The double send is code plus node only: the
  two-instance rule (server plus one tab) did not allow two GM tabs.
- The "Reload mid-chain … resumed with the same lease" claim in phase4-C passes only because no lease exists at all.

### R-02 P0: while any job is out, the plans world setting is rewritten about twice a second for hours (DB writes, broadcast to every client, GM windows re-render)
- **Repro:** start any plan whose first job is a Batch partia. The partia stays "sent" until it lands, which can take hours.
- **Why:** every tick runs `takeLease()`. Because of R-01 it writes the setting every time. The setting's `onChange`
  calls `schedule()`, and that runs the next tick 400 ms later (`plan-engine.mjs:38-42, 104-128, 145-149`). Each write:
  - sends the whole plan, with descriptions (see R-06), to all players;
  - fires `moinensAiGen.plansUpdate` and `jobsChanged()`, so the board (`board-app.mjs:429-431`) and Pracownia re-render
    every cycle (open selects close, the scene `<details>` collapses).
- **Evidence (node, one tab, auto mode, the setting's real onChange wired):** `job state: sent | world-setting writes in
  the next 10 s with nothing changing: 23`.
- **Status:** code plus node. Live I saw only the null lease, not the write rate.

## P1

### R-03 P1: a job is re-planned but never re-checked, so "Ponów od tego etapu", a second plan, or a cell made by hand pays again for a ready picture
- **Repro (live):** the plan's portrait job for P4 Zbir failed. I set Zbir's portrait to a real picture, as a GM would
  after making it by hand: the cell read `ready`. Pressing Retry from this stage still sent
  `POST /v1/images/generations`.
- **Why:** `replan()` → `entry.plan()`. ai-gen's portrait, token, depth and parallax `plan()` never look at the cell
  (`aigen-columns.mjs:83-95, 211-220`), and `sendReady` never checks it either (`plan-engine.mjs:206-216`). Talking Heads'
  planners do check the cell, so this hits the ai-gen columns. The board's "a plan's cell is never planned twice" guard
  (`planCell`) also fails across two browsers: each board computes its plan before the other one saves.
- **Live-confirmed** (call count before and after: one new generation request on a ready cell).

### R-04 P1: a refused or failed batch picture shows as "Missing" on the board; the plan says "did not arrive" and offers a retry that sends the same refused prompt
- **Why:** `slotActivity` reads `rec.ingest?.failed` (`aigen-status.mjs:36`), but a finished record has `ingest: undefined`
  and keeps `failed` at the top level (`batch/apply.mjs:97`, `ingest.mjs:138`). The unit test passes only because its
  fixture uses the in-progress shape (`dev/test-readiness.mjs:95`). TH's anchor refusal is not persisted either
  (`readiness-status.mjs` anchorCell; adversary TH #5).
- **Live:**
  - A finished partia with a moderation failure gave portrait `{state:"missing"}`. The same failure in the test's
    `ingest.failed` shape gave `{state:"error", title:"Rejected by the safety system"}`.
  - A refused TH anchor of a plan became `anchor:failed:didNotArrive`, with the row text "It was on its way but did not
    arrive (the reason is in Pracownia → Errors)".
  - The workshop tile said "refused (moderation)" while the board said Missing (R-07 screenshot). This contradicts
    "the board and the workshop never disagree".
  - A save failure (paid picture kept, free "Ponów zapis") goes the same way: the plan's primary action re-generates and
    pays, instead of saving the kept picture again for free.
- Screenshots: `R-06-pracownia-refused-anchor-twice-retry-repays.jpg`, `R-07-workshop-refused-vs-board-missing.jpg`.

### R-05 P1: "Ponów od tego etapu" brings back jobs the GM skipped
- **Repro (live):**
  1. The portrait failed.
  2. Pomiń on P4 Szef's VS strip (state `cancelled`).
  3. Retry the portrait. The strip is back to `waiting` and will be made and paid for.
- **Why:** `retry()` resets every cancelled descendant (`runner.mjs:278`). It cannot tell "cancelled because the parent
  was skipped" from "skipped by the GM".

### R-06 P1: the plans world setting gives players the GM's descriptions, which phase 4 deliberately kept private per browser
- **Live (Test Gracz 1):** `game.settings.get("moinens-ai-gen","plans")` returned
  `"SECRET: the boss is secretly the mayor, scarred face, grey suit"`, the planned actor names, and the TH prefs (cap and
  models).
- **Why:** `params.description` goes into every portrait and token job (`aigen-columns.mjs:91`), and plans live in a world
  setting (`plan-engine.mjs:38-42`). The board keeps descriptions in localStorage "cheap and private" (phase4-G §5); the
  plan copies them to everyone. Spoilers for hidden NPCs. With R-02 they are re-broadcast twice a second.
- Phase4-C decision 1 says "not shown anywhere". It is one console line away.

### R-07 P1: picking a recipe and then changing one setting overwrites the GM's own "Własny" settings with the recipe's tiers
- **Repro (live):**
  1. The workshop's own prefs were expressions `low` and anchor `medium`.
  2. Pick "Złoczyńca (VS)" in the workshop.
  3. Open Zmień… and change only the strip quality.
- **Result:** genPrefs became expressions `medium` and anchor `high`, and the world "Własny" recipe was rewritten to
  match. The GM's previous own values are gone, with no notice.
- **Why:** `#toCustom()` switches to custom, but `this.prefs` still holds `prefsFromRecipe(recipe, base)`. The change
  handler then calls `savePrefs(this.prefs)` with every recipe value (`workshop.mjs` change handler, `#toCustom`,
  `#effectivePrefs`).
- **Status:** live-confirmed. Prefs and recipes restored afterwards.

### R-08 P1: one failure, two red buttons; the plan's retry shows no price, holds the default focus, and points to a reason that is in another row
- **Live:**
  - In Pracownia → Błędy the refused anchor appears twice. The plan row is "Ponów od tego etapu" (primary). The batch
    row is "Refused (moderation) … Try again". The token shows the same way: the plan row plus "NPC · Token".
  - The Błędy count doubles.
  - The Decide dialog's first button, "Ponów od tego etapu", has no price and is the focused default, so Enter pays
    (`plan-engine.mjs:405-412`). Phase 2 set the rule that a paid button shows its price.
  - Its text sends the GM to "Pracownia → Błędy" while they are already in it.
- Screenshots: R-06, `R-09-decide-pl-retry-no-price-default.jpg`.

### R-09 P1: every actor without a type default gets "BN" (NPC), so a challenge gets Talking Heads faces, a strip and an anchor
- **Live:** in a folder with a challenge, the challenge row read "NPC" and "Select gaps" selected its Portrait, Token,
  Anchor, Expressions and VS strip (R-01, R-02 screenshots). Only the missing description stopped it. Typing one sends
  faces for an obstacle.
- **Why:** `recipeFor` → FALLBACK_ID `npc` (`recipes.mjs:112-115`). No starter defaults per type (phase4-G §5); vehicles
  are the same.
- **Direction:** challenge and vehicle default to "extra" or nothing, or TH columns `applies()` false for them.

### R-10 P1: the token is made in the same stage as the portrait, from text only, so "Uzupełnij braki" pays for a token showing a different person
- **Why:** the token column has `deps: []` (`aigen-columns.mjs:71`), and the token prompt uses the description and the
  type's fixed refs, never the new portrait (`generate-flow.mjs` describe). The confirm shows "Stage 1: Portrait, Token".
  The board knows that parallax depends on the token, but not that the token depends on the portrait.
- **Status:** code. The confirm text is live (R-03 screenshot).

### R-11 P1: the plans run in the ACTIVE GM's browser, not the one that pressed Start, yet the confirm says "this browser tab must stay open"
- **Why:** `isDriver()` = `game.users.activeGM` (`plan-engine.mjs:97-101`). With two GM users connected, all of these land
  in the other GM's tab:
  - Teraz previews;
  - depth-model download questions;
  - the paid-depth confirm.
  The starter's tab does nothing, and nothing says so. Pairs with R-01 for the same-user case.
- **Status:** code only (one GM online during the test).

## P2

| # | What | Where | Evidence |
| --- | --- | --- | --- |
| R-12 | **Approve adds a stale `need`, not what the button says.** After a partial refund, the button says "+$0.01" but the ceiling rises by $0.05, and the extra lets other jobs through unasked. | `runner.mjs:246` | node: `dialog says approve adds 0.01 … ceiling went 0.05 -> 0.1` |
| R-13 | **Failure text says "Still under way: Anchor, Expressions, VS strip" for jobs that are stopped** by the portrait failure. | `plan-engine.mjs:333` (`going` includes waiting jobs) | live row text |
| R-14 | **Stopped jobs ("⏳ stopped: Portrait failed") are listed under W toku / In progress.** | `jobs-model.mjs` VIEW_OF waiting→running | live |
| R-15 | **A plan's Teraz preview opens under or behind the board.** One click on the board hides it, and the plan waits on a window the GM cannot see. | PickApp z-order vs ReadinessApp | live (z 103 vs 104) |
| R-16 | **Manual cells that are not done read "By hand / Ręcznie"** (eye frame, intro text), which looks like a state, not a gap. | `board-app.mjs:299` | R-08 screenshot |
| R-17 | **The whole-plan limit check ignores other open plans' unspent ceilings.** "Refused up front, not half-built" fails with two plans: the second one is held later instead. | `board-app.mjs:571` | code |
| R-18 | **The depth run auto-confirms up to 1.5× the reserved price**, so a plan can pass its approved ceiling by up to half of a depth map. | `aigen-columns.mjs:164` | code |
| R-19 | **No transitive staleness.** A stale anchor (new portrait) leaves expressions, strip and pose "Ready", and the plan does not remake them. A second plan is needed after the first lands. | `readiness-status.mjs` | code |
| R-20 | **A plan's Teraz pick lives in memory.** A reload while the plan waits on a preview loses the paid picture; "Spróbuj ponownie" pays again. Walk-away plans make this likelier than in the dialog. | `aigen-columns.mjs:130-138` | code |
| R-21 | **EN copy mixes Polish:** "Teraz pictures open a preview" in the English confirm. | `lang/en.json` AIIMG.Plan.Confirm.Picks | live, R-03 |

## Phase 4 claims, verified or not

- **Pick ("wait") verified live.** The Teraz portrait opened the preview, the job went to `pick`, and the children
  waited. "Use this" applied the portrait. The job went to `done`, and the TH anchor partia went out with the NEW portrait
  as its edit source (mocked batches; `used` 0.044 → 0.071). "Bierz pierwszą wersję" was not tested.
- **Not verified live (code read only):**
  - the slot-squeeze line;
  - the TH one-click strip+pose after the anchor. The code path looks right: once-only marker and replaced-anchor
    guard.
  - the multi-actor depth partia;
  - the challenge "Opis z karty".
- **Slot reserve:** only 1 slot is reserved. Every TH anchor or expressions group that lands orders its own depth
  partia outside the plan, so several groups landing together can still hit the slot wall. That outcome is then
  `bumpDepthPending`, as before (adversary TH #1 remains for depth).
- **Phases 0-3:** no regression found in the diffs (generate-dialog `target`, runBatch → prepareBatch split, localized
  slot error, Pracownia source rows). Plan rows carry no `charge`, so they never count as spend. The TH cap sync is
  unchanged except that the cap is no longer a recipe field. I did not re-run the phase 0-3 live walkthroughs.

## UX judgement (impeccable)

- **The board is a view plus one button, and the two-stage plan reads well.** PL and EN at 1366x768 fit 10 columns
  without horizontal scroll (R-08 screenshot).
- **The confirm is honest:** stages, ceiling, range, slots, picks, and the skipped count. The Cancel default is right.
- **Keyboard:** every control is a native button, input or select. Shift-range selection is mouse-only. "Select gaps"
  and the column-head buttons cover it.
- **Weak points:**
  - the plan footer line ("Plan stopped · 0 of 10 done · used up to $0.00 of $0.55") is the only place showing that
    the work is stuck;
  - Pracownia doubles every failure (R-08);
  - "did not arrive" is never actionable (R-04).

## Cleanup

All of these were done:
- fixture folder and its 3 actors deleted;
- my 2 batch records removed (the 2 old ones untouched);
- `plans` set to `{}`;
- recipes, genPrefs and genRecipe restored (checked equal);
- board prefs and my description entries removed from localStorage;
- language back to en and the fake key cleared;
- the generated `ai-image-gen/invincible/actor-npc/p4-szef-mwwo593znk4.png` deleted;
- the lane call log `2026-11.json` restored byte-identical (sha256 e2b30b41…), and my 7 entries stripped from the
  app's rolling `2026-11.bak.json`;
- tabs closed, slot and lease released. The lane-1 server was left running as found.
