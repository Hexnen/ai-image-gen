# UX phase 4, part 2 (agent p4c): plan runner, batch slot planning, leftovers, Talking Heads

Nothing is committed in either repo. ai-gen HEAD is still 03c9f21. Talking Heads (TH) is also uncommitted.

## What changed

### ai-gen

**New files**

- `scripts/readiness/runner.mjs`: the plan state machine (pure, no Foundry).
  - Job states: waiting, approval, sent, pick, done, skipped, failed, cancelled.
  - Functions: `newPlan`, `startable`, `holdOf`, `observe`, `admit` (the ceiling check), `markSent` / `markSubmitFailed` (refunds), `markApproval`, `approve`, `resumeFitting`, `retry`, `skipJob`, `cancelPlan`, `failureReport`, `prunePlans`, `cellJob`.
  - Slot planning: `slotPlan`, `freeSlots`, `slotVerdict`.
- `scripts/readiness/plan-engine.mjs`: the Foundry side.
  - **Storage.** Plans live in the world setting `plans` (config:false). Every change goes through one serialised read-change-write.
  - **Driver.** The active GM drives the plans. A lease keeps a second tab of the same GM from also driving; the client id is kept in sessionStorage, so an F5 keeps the lease.
  - **Ticks.** The engine ticks on hooks (batch update, jobs, updateActor, TH progress, readiness) and every 15 s while a plan is open.
  - **Before each stage it:**
    - re-plans the job with the plan's recipe snapshot;
    - checks the remaining ceiling and the ai-gen limits;
    - checks for free batch slots (1 slot kept in reserve);
    - marks the jobs sent, then calls the owner's `run()` once per column with every actor whose turn it is.
  - **Pracownia.** A job source "plans" adds a plan summary row and job rows: "⏳ czeka na: …", "Do akceptacji" (Decide…), failed (Retry from this stage), pick.
  - **`decide()` dialog** offers approve (+$X), try again / limits, skip this and what waits for it, cancel the rest, open the editor, and retry.
- Two new test files:
  - `dev/test-plan-runner.mjs`: 11 tests (state machine, ceiling, approve, resumeFitting, failure and retry, picks, skip, cancel, slots note, slot planning, store prune, the challenge "Opis z karty" fix, Pracownia rows).
  - `dev/test-plan-engine.mjs`: 6 tests. The engine is driven by fake owners: a whole chain, a reload mid-chain, ceiling and limit holds, failure / retry / pick / slots, skip / cancel, plus the live-found double-count regression.

**Modified files**

- `board-app.mjs`:
  - "Fill gaps" is now one plan.
  - It refuses up front if the whole plan breaks a limit (with a button to the limits).
  - Batch-slot line before the confirm: "the plan makes about K batches, at most P at once; F free". When they do not fit, the line is orange and says the plan waits for slots; nothing fails because of it.
  - The confirm lists each stage, the ceiling line, the pick hint and the skipped hint. Yes reads "Start the plan · up to $X".
  - Cells a plan owns show waits / to-decide / failed, and are not selectable.
  - Footer list of open plans with "Open Pracownia".
  - Changing the recipe now re-reads the statuses (bug found live: the count stayed at 8 after switching to a 3-expression recipe).
- `aigen-columns.mjs`:
  - Portrait batch specs are grouped into one `submitBatch` per provider and model.
  - New recipe option "Bierz pierwszą wersję" (default: wait).
  - Error codes "limit" and "slots" are passed to the engine.
- `generate-flow.mjs`: `prepareBatch()` split out of `runBatch`.
- `batch/record.mjs`: the slot error is localised (`AIIMG.BatchSlots.Full`) with code "slots", and says what to do.
- `registry.mjs`: `status(actor, ctx)` now gets the recipe.
- `index.mjs`:
  - `api.plans` (list / get / approve / retry / skip / cancel / remove).
  - `api.readiness.status(actor, key, ctx)`.
- `module.mjs`: starts the engine (dynamic import, so no manifest change).
- `rows.mjs`: "Opis z karty" on a challenge reads only appearance / subtitle, never rules text.
- Pracownia (`jobs-model.mjs`, `pracownia-app.mjs`):
  - New states "approve" and "waiting".
  - A source row can be primary.
  - A source row may name its caller, so plan rows show no "plans" tag.
- `lang/en.json`, `lang/pl.json`: about 90 keys (AIIMG.Plan.*, AIIMG.BatchSlots.Full, Pracownia states), with plural forms in both languages. English uses "batches"; Polish uses "partia".
- `styles/readiness.css`: small block for the plan list, plan-owned cells, stage headings and the slot warning line.

### Talking Heads

- `scripts/expr/generate.mjs`:
  - Item builders, so a plan can batch several characters at once: `anchorBatchItem`, `exprBatchItems`, `stripBatchItem`, `poseBatchItem`, `submitCastBatch`.
  - **#4:** a batch anchor can carry `then.strip` / `then.pose`. When that anchor arrives they are made from the NEW anchor, each in its own mode, exactly once (the replay marker). If the anchor was replaced in between, nothing is sent and the GM is told.
  - `pendingBatches` lists strip and pose as waiting for the anchor.
  - `submitDepthBatchCast` and `flushDepthQueue(batchId)`: depth maps for several characters of one finished batch go out as ONE depth partia.
- `scripts/expr/readiness.mjs`:
  - `run()` collects the batch parts of every actor in the call into one partia per kind, model and quality (all anchors together, all expressions together, and so on).
  - Teraz parts run as before.
  - Ai-gen limit and slot refusals keep their code.
  - A Teraz strip or pose failure now carries the real reason, not "Failed." (found live).
  - The expressions status counts only the recipe's expressions (`wantedKeys`), e.g. 0/3 instead of 0/8.
- `scripts/expr/workshop.mjs`: a batch run that makes a new anchor sends the strip and pose with it (`thenParts`) instead of from the old picture. The confirm says "reference: the new anchor … after the anchor arrives".
- `scripts/expr/gen-plan.mjs`: lists a strip or pose that was not sent.
- `lang`: `MTH.Gen.Strip.Ref.newAnchor` and `MTH.Gen.Strip.AfterAnchor` (en and pl).
- New test `dev/test-expr-cast.mjs` (7 tests):
  - three characters' anchors, expressions and strips each go out as one partia;
  - slot / limit codes and the per-character cap;
  - #4 strip and pose after the anchor, sent once, and the replaced-anchor case;
  - the multi-actor depth partia and the depth queue flush;
  - the recipe's expression count.

## Verified

**Tests:** all non-browser dev tests pass. ai-gen: 54 files. TH: 24 files (live, perf and player tests excluded).

**Live on lane 1**, world invincible, GM "claude":

- **Setup and money safety.**
  - A fake OpenAI key was set in client scope.
  - Every cross-origin fetch and XHR was caught in the page. `api.openai.com` got an offline stub: files and batches mocked, poll answered "in_progress", anything else answered 503. No request was blocked or sent for real.
  - The key was cleared before every reload and the guard installed again first. After one reload the key was still set for a moment, but the page's resource timing showed 0 outside requests.
  - Parents "landed" by writing the TH art on the fixture actors and marking the mock records done.
- **Board (EN):** Villain (VS) recipe shows Expressions 0/3 (C-01).
- **Confirm (EN):**
  - Two stages listed. Ceiling line: "up to $0.42", no doubled range after the fix.
  - Slot line: "about 5 batches, at most 3 at once; 32 free" (C-02).
- **Started:**
  - ONE partia for 3 anchors.
  - Board cells read In progress / waits (tooltips "waits for: Anchor").
  - Footer: "Plan running 0 of 12" (C-03).
  - Pracownia rows read "⏳ waits for: Anchor".
- **Reload mid-chain:** the plan came back from the world setting and the engine resumed with the same lease. Nothing was sent twice.
- **Anchors landed:** ONE partia went out with 9 expressions for 3 characters.
- **Bug found and fixed:** strip and pose were wrongly held as "Do akceptacji". The cause was that an earlier column of the same tick was counted twice, because Foundry's `settings.get` returns the live object. Fixed (the plan is re-read per column), with a regression test that fails on the old code.
- **Ceiling holds that fit again now resume by themselves** (`resumeFitting`). Limit holds still wait for the GM.
- **Failure path (EN, C-04, C-05):**
  - "Done: Anchor. Failed: VS strip (…)". "Still under way: …" was added afterwards (tests only).
  - The Decide dialog has Retry / Open the editor / Skip / Cancel.
  - "Retry from this stage" sent the strip again.
- **Do akceptacji (EN, C-06, C-07):**
  - Produced by lowering the ceiling in the setting.
  - Row and dialog read "costs up to $0.046, only $0.010 left, approving adds $0.036".
  - Approve raised the ceiling by exactly that and the job went out.
- **Teraz poses:** they hit the 503 stub and failed with the provider's reason (after the TH fix).
- **End state:** strips and expressions landed, giving 9 of 12 done and "Plan stopped" (C-08). Skipping the poses from Pracownia finished the plan.
- **Polish (C-09 to C-11):** Pracownia errors and the Decide dialog, plus a new one-stage plan confirm ("Zgadzasz się wydać do $0.14").
- **Player (127.0.0.13, Test Gracz 1):**
  - The ai-gen API has no `plans` / `readiness` / `openReadiness`.
  - No board, no Pracownia, no plan toasts.
- **Cleanup:**
  - Fixture actors and folder deleted.
  - My 5 batch records cleared. The 2 old records are untouched.
  - `plans` set back to `{}`. Usage was unchanged.
  - Board prefs set back to recipe "auto". Language set back to en. Key cleared.
  - The lane call log restored byte-identical from the backup (hash checked).
  - Tab closed. Slot and lease released. The lane-1 server was already running and was left as found.

## Not verified live (tests only) or not done

- **Batch slot squeeze live:** the confirm's orange "SlotsWait" line and the "waits for a free batch slot" hold. Tests only, because I did not fill 31 slots in the world.
- **Pick flow:** the "Bierz pierwszą wersję" option, a Teraz portrait whose preview blocks the children, and a discarded preview (which stays as "pick" in Pracownia until retried or skipped). Tests only.
- **The TH workshop's own batch run with #4:** one-click anchor, then strip and pose from the new anchor. Node test only; not clicked through in the workshop UI.
- **The multi-actor depth partia:** Node test only.
- **Real ingest of a finished batch:** parents landed by fixtures, not through ai-gen's result download. That code was not changed.
- **Challenge "Opis z karty":** test only.
- **Stored labels.** Job labels are stored at plan start in the GM's language then. A plan started in EN shows "quality medium" in PL until the job is re-planned.
- **Single-stage confirm text.** It still opens with "stage by stage". The "later stages" hint is now hidden when there is one stage (code only, not re-checked live).
- **No Foundry restart was needed:** every new file is a dynamic import.

## Provisional decisions (for the orchestrator)

1. **Storage.** Plans are stored in the world setting `plans`. Finished plans are pruned (6 kept, 3 days). Failed plans stay until retried or cancelled. Like ai-gen's batch records, the setting's data reaches player clients (not shown anywhere). Moving it would need a GM-only document.
2. **No double payment.** A job is marked sent before the owner is called. A reload at that moment can lose a job (it fails as "no effect" after 2 min and can be retried) but can never pay twice.
3. **Limits are checked up front.** The whole plan goes through the limit check before it starts; if it does not fit, nothing starts. Later stages are checked again against the ceiling AND the limits.
4. **Slots.** The plan waits for slots instead of refusing, and 1 slot is kept free. A slot refusal from ai-gen at submit time becomes a wait, not a failure.
5. **Approval.**
   - A ceiling hold that fits again (after a skip, a refund or a cheaper re-price) resumes by itself.
   - Approving adds exactly what is missing.
   - Each held job shows its own "adds $X". Approving one can make another fit.
6. **Picks.** The pick option defaults to "wait" (Teraz opens a preview); "first" takes the first version and goes on.
7. **Failures.**
   - A missing key or a provider error fails the job with its reason, and the GM retries it.
   - Owner errors with the codes "limit" and "slots" become holds.
   - "Skip" marks the job and its descendants cancelled; the rest of the plan goes on.
8. **TH cap.** The per-character workshop cap is still checked inside TH's `run()`, per character.
