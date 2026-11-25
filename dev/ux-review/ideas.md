# Image generation UX: ideas (ai-gen + Talking Heads workshop)

Author: IDEAS agent, 2026-11-25. Planning only: no code changed, nothing run in Foundry, no paid calls.
Scope: Moinens AI Gen (generate dialog, pick, batches, call log, config, depth, parallax, AI Tile) and the generation
workshop of Moinen's Talking Heads (`scripts/expr/workshop.mjs` and the rest of `expr/`, `spectacle/intro-config.mjs`).
I did not read the adversary reports in this folder. Everything below comes from reading the code, templates, lang
files, README, PLAN and dev specs. Nothing has been checked against the running app. Where an idea depends on a fact
I inferred and did not confirm, it says so.

Mode: **Operate.** The GM is one person working on a task, often switching between windows, often leaving. That means
precision and restraint, and patterns he already knows from Foundry (sidebar tabs, document sheets, context menus),
not a new kind of chrome.

---

## 0. What exists today (the problem in one picture)

```
Entry points that start or show a generation today
 ai-gen  toolbar: [Ustawienia] [Batche] [Log wywołań] [AI Tile]
         sheet image button / directory context menu -> GenerateDialog (Fast | Batch)
         Pick window (Now with versions, or from a permanent toast when a batch is ready)
         Depth run window, Parallax window, Token HUD parallax, portrait header control
         Builder drawer (Claude), test drawer, keys window (Configure Settings)
 TH      actor context menu -> "Miny" workshop (anchor, 8 expressions, depth, VS strip, eye frame, intro pose)
         token HUD / actor menu -> intro text window, VS controls
         its own 30 s poller + "Obrazy w batchu: n [Sprawdź teraz]" line
```

What this looks like for the GM, given his habits:

1. **Nothing shows all the work.** Batches lists only ai-gen batch records; Log shows calls after the fact. Now jobs
   in progress, TH's pending images and items that need a pick are spread over toasts, open windows and per-actor
   workshop lines. "What is running, what is ready, what failed, what did it cost" has no single answer.
2. **Everything is per document.** Preparing 8 NPCs means opening 8 dialogs, then 8 workshops, then picking in 8
   windows. Nothing aggregates by character or by session.
3. **Cost is shown as numbers in four places** (generate dialog breakdown, TH estimate line, TH per-run cap, settings
   limits labelled "0 = BEZ LIMITU (brak zabezpieczenia)"). There is no picture of "how much have I spent and how much
   is committed". That gap makes the GM anxious about cost.
4. **Choosing a model repeats in many places.** The TH workshop alone has 6 model/quality selects (main, anchor
   quality, expression quality, strip, pose, depth engine) plus mode, key colour and cap. ai-gen asks again per type.
5. **History is uneven.** TH keeps 3 versions per expression, strip and pose. ai-gen overwrites `img` with no undo
   (I found no history or undo in `generate-flow.mjs` / `batch/apply.mjs`). Pick is ai-gen's own grid; the TH pose
   history is a different row of buttons; tile review is a third window.
6. **Two visual languages.** ai-gen uses Handlebars with `aiimg-*` classes; TH builds HTML strings with `mth-ws-*`. Status
   words, cost formats (`$0.123` and ai-gen's formatter) and button layouts all differ.

---

## 1. Ideas

Each idea gives the problem it solves, a sketch, the effort (S < 1 agent-day, M a few, L a week or more), the risks,
and the code it builds on.

### I-1. "Pracownia": one queue / inbox for ALL generations (both modules)

**Problem:** items 1 and 5 above. The GM queues work, leaves, comes back, and has to reconstruct what happened.

**Idea:** one window (later possibly a sidebar tab) that lists jobs grouped by **what they are for** (actor, item,
scene tile), not by provider batch. It has four views as filter chips over one list, and it replaces the Batches and
Log toolbar buttons.

```
┌ Pracownia ───────────────────────────────────────────────────────────── ─ □ ×┐
│ [Do wyboru 3] [W toku 5] [Błędy 1] [Historia]      Dziś $1.84 ▕████▒▒░░░░▏ $5 │
├──────────────────────────────────────────────────────────────────────────────┤
│ ▸ Omni-Man                                       3 do wyboru · $0.42         │
│    [img][img][img]  Portret · 3 wersje · batch 2.5 Flare medium  [Wybierz ▸] │
│ ▸ Battle Beast                                   W toku                      │
│    ⏳ Miny 6/8 (TH) · batch · wysłano 21:04 · zwykle ~25 min                  │
│    ⏳ Głębia (wzorzec) · czeka na: Miny                                       │
│ ▸ Dach magazynu (AI Tile, scena "Port")          ✗ Błąd: moderacja           │
│    "…" [Złagodź opis] [Ponów] [Usuń]                                         │
├──────────────────────────────────────────────────────────────────────────────┤
│ Historia (zwinięta): 42 wywołania w tym tygodniu · $6.10 · [Pokaż log ▸]     │
└──────────────────────────────────────────────────────────────────────────────┘
```

- Rows come from: batch records (`batch/record.mjs`, including external TH batches with `caller`), an **in-memory
  registry of Now jobs** (new; today `limits.mjs` only keeps an `inflight` cost set), awaiting-pick records, and the
  call log for history.
- A row's thumbnail, label and "open" action come from its **owner module**: TH registers a describer
  (`api.jobs.registerDescriber("moinens-talking-heads", fn)`) that turns its payload into "Miny 6/8" plus an
  "Otwórz pracownię min" action. ai-gen describes its own types. Without a describer, the row falls back to the
  caller and typeKey.
- The full Log table stays, opened from history. The Batches table is deleted; the queue replaces it.

**Effort:** L (the job registry and describers are M; the window is M).
**Risks:** the batch records live in a world setting that players can read (README "Privacy"), so the queue must not
write more there. Keep Now jobs in memory and history in the existing `_log`. The call log is JSON files under Data;
reading a week of it on open needs a cap or index (log-app already has a `capped` notion).
**Builds on:** `batch-app.mjs`, `log-app.mjs`, `pick-app.mjs`, `batch/external.mjs` (`registerBatchApply`), the
`aiImageGen.batchUpdate` hook, `call-log.mjs` `caller` column, TH `pendingBatches()` / `inFlightRows()` in
`gen-plan.mjs`.

### I-2. Coming-back digest, badge, and keeping the browser awake

**Problem:** batches finish while the GM is away. Today every ready-to-pick batch raises its own *permanent* toast
(`notifyPick`, which even rebuilds the toast element by hand to make it clickable). With 8 NPCs that is 8 sticky
toasts. Nothing says that a batch only arrives while the GM's browser is open (TH says so in a hint, ai-gen only in
the README).

**Idea:**
- A **badge** with the count of items needing attention on the toolbar control (and on the Pracownia window
  title). Toasts stop being permanent.
- A **digest on return**, one toast built from the records, shown on `ready` and on `visibilitychange` when the tab
  comes back after more than N minutes:
  `Gdy cię nie było: 4 batche gotowe (19 obrazów), 3 do wyboru, 1 błąd · $0.96 [Otwórz Pracownię]`.
- While jobs are pending: a **Screen Wake Lock** (`navigator.wakeLock.request("screen")`) behind a GM toggle
  "Nie usypiaj komputera, gdy coś się generuje", plus `document.title` prefixed with `(3)` when items are ready. Both
  are standard browser APIs with no permission prompts (I have not tested them in Foundry's Electron/Chromium).
- An optional OS notification (`Notification` API, which needs a one-time permission the GM grants himself) for
  "batch ready" while the tab is hidden.

**Effort:** S (badge plus digest), S (wake lock plus title), S (OS notification).
**Risks:** a wake lock only holds while the tab is visible; Chromium drops it on a hidden tab. The UI has to say
"keep this tab in front", not promise more than that. Foundry's hidden-tab timer throttling may also slow the poller;
the 5-minute poll is coarse enough that this should be fine (unverified).
**Builds on:** `module.mjs` `notifyPick` / `announce`, `batch/poller.mjs` `CHECK_EVERY_MS`, the `getSceneControlButtons`
group.

### I-3. "Gotowość": a character readiness board (the "tonight's 8 NPCs" workflow)

**Problem:** item 2. Before a session the question is "is everyone I need ready to show?", not "generate image X".
Each character has up to ~10 assets in two modules, with dependencies between them (expressions need the anchor, the
anchor needs the portrait, depth needs keyed pictures, the eye strip needs the anchor and the eye frame).

**Idea:** a board with actors as rows and assets as columns. The GM fills it from the selected tokens, a folder, the
actors on chosen scenes, or a combat. Cells show one of six states. Selecting cells and pressing one button makes a
plan, shows its total, and sends it.

```
┌ Gotowość postaci ── źródło: [Sceny dzisiaj ▾] Port, Magazyn ───────────────────────────┐
│                 Portret Token Głębia Paralaksa Wzorzec Miny  Pasek Ramka Poza  Intro   │
│ Omni-Man          ✓      ✓     ✓      ✓        ✓      9/9    ✓     ✓     ✓     ✓      │
│ Battle Beast      ✓      ✓     ⚠      –        ✓      6/9⏳  ○     ○     ○     tekst  │
│ Mauler A          ✓      ○     ○      –        ○      0/9    ○     ○     ○     ○      │
│ Mauler B          ✓      ○     ○      –        ○      0/9    ○     ○     ○     ○      │
│ Policjant (×4)    ○      ○     –      –        –      –      –     –     –     –      │
│ …                                                                                     │
├───────────────────────────────────────────────────────────────────────────────────────┤
│ Zaznaczono 23 braki · przepis [NPC – pełny ▾] · Batch · ≈ $2.40 (≈$1.90–2.90)         │
│ Kolejność: portrety → wzorce → miny + głębia → paski                                   │
│                                        [Pokaż plan]  [Uzupełnij braki · $2.40]        │
└───────────────────────────────────────────────────────────────────────────────────────┘
 ✓ gotowe   ○ brak   ⏳ w toku   ⚠ nieaktualne (np. głębia starsza niż portret)   ✗ błąd   – nie dotyczy
```

- Columns come from a **readiness registry**: each module registers
  `{ key, label, applies(actor), status(actor), plan(actor, recipe) -> jobs, deps }`. ai-gen supplies portrait,
  token, depth and parallax. TH supplies anchor, expressions, strip, eye frame, pose and intro text (text is
  "manual": the cell opens `intro-config`).
- "⚠ nieaktualne" is valuable and cheap. TH already tracks a stale eye frame (`data-stale`), and comparing
  timestamps on depth versus portrait (and expressions versus anchor) catches assets made from an old base.
- Clicking a cell opens the owning editor (generate dialog or TH workshop, scrolled to that slot). The board never
  edits anything itself.
- "Policjant (×4)": unlinked tokens of one actor collapse into one row.

**Effort:** L. The registry and statuses are M (most status functions exist: TH `expressionStatus`, `stripStatus`,
`poseStatus`, `depthStatus`, `missingSelection`). The plan/dependency runner is I-5.
**Risks:** this is the biggest new surface, and it must stay a *view plus one button*, not a second workshop. Cost
ranges for multi-stage plans compound the uncertainty, so show a range (see I-6). Portrait generation needs a
description; rows without one need an inline field or "Opis z karty" (I-11) before they count as plannable.
**Builds on:** TH `gen-plan.mjs` (`planJobs`, `defaultSelection`, `missingSelection`, `overCap`), `art.mjs` statuses,
`depth-plan.mjs`, ai-gen `estimateGeneration`, `depth/depth-index.mjs`, parallax flags.

### I-4. Recipes ("Przepisy") instead of settings fieldsets

**Problem:** item 4. The same decisions (model, quality, mode, key colour, depth engine, strip/pose models,
expression intensity) are re-made or re-checked on every actor. The owner has already decided good defaults
(`DEFAULT_PREFS` cites dated user decisions), but the UI still asks about them every time.

**Idea:** a recipe is a named, saved bundle of every generation choice for a kind of character. The board and the
workshop take a recipe; their settings fieldset becomes a single line with "Zmień…".

```
Przepis: [Bohater – pełny ▾]   2.5 Flare · medium · batch · klucz cyjan · głębia API low · miny poz. 2   [Zmień…]

Przepisy (Ustawienia → Przepisy)
 ● Bohater – pełny      portret high, token, głębia, wzorzec high, 8 min, pasek, poza
 ● NPC – pełny          portret medium, token, głębia, wzorzec, 8 min, pasek
 ● Statysta – tani      portret low, token                     ≈ $0.06 / postać
 ● Złoczyńca – scena VS portret, wzorzec, miny gniew/zaskoczenie/determinacja (poz. 3), pasek, poza
```

- Recipes also carry **per-expression intensity** (TH lets the GM choose levels 1–3 per expression and notes the user
  has not decided defaults). A recipe makes the choice once per character kind.
- They live in a world setting (they hold no secrets), with one marked as the default per actor type.
- The current TH `genPrefs` become the "Własny" (custom) recipe, so nothing is lost.

**Effort:** M.
**Risks:** two sources of truth, since ai-gen per-type config (model, size, prompt template) still exists. Rule:
type config says *how an image of this type is made*; a recipe says *which images to make and at which quality
tier*. A recipe never holds prompt templates.
**Builds on:** TH `DEFAULT_PREFS` / `prefs()` / `migrateDepthPrefs`, `catalog.mjs` `LEVELS`, ai-gen `config-store.mjs`.

### I-5. Chained jobs: "zrób wszystko i odejdź"

**Problem:** a full character takes 3–4 stages that today need the GM in between (portrait, then anchor, then
expressions and depth, then strip). TH already chains one step (depth after expressions; `thenFailed` reports it).
Batch latency per stage multiplies the waiting.

**Idea:** jobs in Pracownia can **wait for another job**. The plan from I-3 or I-4 is a small dependency graph, and
when a parent lands the child is submitted automatically, in the same mode and within the same pre-approved cost
ceiling. The row shows `⏳ czeka na: Miny`.

- **Approval is spent once:** the GM approves "up to $2.90" for the whole plan. If a later stage's real estimate
  would push past that ceiling, the plan pauses at that stage with a "Do akceptacji" item in the inbox. It never
  overspends silently.
- **Picks block children:** if a parent produced several versions, the child waits until the GM picks one. A recipe
  option "Bierz pierwszą wersję" (count 1) avoids the wait for walk-away runs.

**Effort:** L (persisting the graph across reloads is the hard part; batch records already survive reloads).
**Risks:** a failure in the middle of a chain. The row has to say exactly what is done and what is not, with retry
from the failed stage. It needs the browser open across stages, so it pairs with I-2.
**Builds on:** TH `thenFailed` / depth-after-expressions flow in `generate.mjs`, `batch/retry.mjs`,
`batch/ingest.mjs` resumable ingest, `limits.mjs` `pendingBatchCost`.

### I-6. One money meter ("Portfel") with honest estimates

**Problem:** item 3. Most of the cost anxiety comes from not seeing the budget alongside the price of the next
action, and from estimates that do not say how sure they are.

**Idea:** one reusable component, used in the generate dialog footer, TH workshop footer, board footer and Pracownia
header.

```
 Dziś  $1.84 ▕█████▓▓▓▒▒░░░░░░░░░░▏ limit $5.00        █ wydane  ▓ w toku/batche  ▒ to zlecenie
 Ten miesiąc $23.10 z $60 · to zlecenie ≈ $0.42  (z 14 ostatnich takich: $0.36–0.48)
 Batch zamiast Teraz: −$0.40 · zwykle gotowe w ~25 min (max 24 h)
```

- **Committed spend is visible:** in-flight plus pending batches (`pendingBatchCost`) appear as a hatched segment.
  The limit check already counts them, so the meter now explains a refusal before it happens.
- **Confidence comes from `cost-learning.mjs`:** "z 14 ostatnich" when learned (`MIN_SAMPLES` met), otherwise
  "≈ z cennika (ostrożnie)". Show a range, not a false-precision `$0.123`.
- **Learned latency:** the median batch turnaround per provider/model from the log's duration, so "Batch" stops
  meaning "up to 24 h, maybe".
- **No limit is a state, not a warning:** the meter shows "bez limitu" in neutral grey. One warning in settings
  replaces the capitalised hint repeated on all four limits.
- **Optional PLN** (world setting: rate, display only). The user thinks in złoty; limits stay in USD.
- **Merge TH's per-run cap into ai-gen limits:** TH's "Limit na jedno uruchomienie" duplicates `perRequest`/daily.
  Either delete it, or make it a plan ceiling (I-5) that is shown on the meter.
- **Spend over time** (in Pracownia → Historia): a 30-day bar per day stacked by caller (ai-gen / TH / Tile /
  Builder), a "per character" table (call log has `docUuid`), and **"odrzucone wersje: $X"**, the money spent on
  versions never picked. That number is the one that teaches whether 3 versions are worth it.

**Effort:** M (component S; history view M).
**Risks:** a range can still be wrong for a new model. Label the source and never hide the limit check behind the
meter. The chart work must follow the dataviz skill (one hue per caller, readable in both Foundry themes).
**Builds on:** `limits.mjs` (`getUsage`, `pendingBatchCost`, inflight), `cost-learning.mjs`, `image-cost.mjs`,
`batch/cost.mjs`, `call-log.mjs`.

### I-7. "Wybieralnia": one compare / pick / history component

**Problem:** item 5. Three pickers behave differently (ai-gen pick grid, tile review, TH pose and expression history),
and none compares against the *current* image or previews it *where it will be used*.

**Idea:** one picker opened for any slot (portrait, token, expression, strip, pose, tile).

```
┌ Omni-Man · Portret ─────────────────────────────────────────────────────────┐
│  Obecny        #1 ★          #2            #3                               │
│  [   ]        [   ]         [   ]         [   ]                             │
│ Podgląd: (•) siatka  ( ) 2 obok siebie  ( ) przenikanie  ( ) jako token    │
│          ( ) na scenie TH (wycięcie)                                         │
│ 1–4 wybór · Spacja powiększ · X odrzuć · S zachowaj na później              │
│ [Więcej takich jak #1]  [Wygeneruj ponownie]      [Użyj #1]   [Odrzuć resztę]│
│ Wcześniejsze wersje: [v-1][v-2][v-3]  ← przywróć jednym kliknięciem          │
└──────────────────────────────────────────────────────────────────────────────┘
```

- **Context previews:** "jako token" renders inside the token ring/frame; "na scenie" shows the TH cutout on the stage
  background; a tile previews in place (tile review already does this, so keep it as a mode).
- **"Więcej takich jak #1":** regenerate with #1 as `editImage` or a reference. `generateImage` already takes both.
- **Keyboard keys scoped to the picker window.** These must not collide with Foundry core bindings (standing rule
  from the Tactics/Space incident). Digits and X/S fire only while the picker has focus.
- **Previous versions** come from I-8.

**Effort:** M.
**Risks:** "przenikanie" (onion-skin) needs equal sizes. TH sets are fitted to the portrait canvas, so this works
there; for ai-gen versions, fit to cover.
**Builds on:** `pick-app.mjs`, `tile/tile-app.mjs` review window, TH `posePick` / `revertExpression` / `revertStrip`,
`output-preview.mjs`.

### I-8. Version history and undo for ai-gen slots

**Problem:** applying an ai-gen result overwrites `img` (or the token texture) with no way back except the file
browser. TH has `MAX_HISTORY = 3`; ai-gen has nothing. Foundry never deletes files, so old versions are free to keep.

**Idea:**
- After apply, a toast with **[Cofnij]** for ~15 s.
- Per document, a flag holds the last N (5) previous paths per field (`img`, `prototypeToken.texture.src`) with
  model, cost and time, shown in Wybieralnia as "Wcześniejsze wersje".
- The same "versions" shape for TH and ai-gen (`{img, at, model, quality, cost}`), so the picker reads both.

**Effort:** S–M.
**Risks:** flag size on many documents is small (paths only). Files written by hand outside the module are unknown
to the history, which is fine.
**Builds on:** `generate-flow.mjs` apply path, `batch/apply.mjs`, TH `art.mjs` `pushHistory`.

### I-9. Quality tiers instead of model × quality selects

**Problem:** item 4 again. "gpt-image-2.5-flare | medium" is an implementation detail; what the GM decides is "draft,
good or best" and "now or cheaper later".

**Idea:** a three-way segmented control **Szkic · Dobra · Najlepsza**, mapped per job kind to a concrete model and
quality from the owner's decisions (for example depth "Dobra" = 2.5 Sunburst low batch, as decided 2026-11-24).
"Zaawansowane ▸" reveals the current selects unchanged. Recipes (I-4) store tiers, not model ids, so a model
change (2.5 → 2.6 retirements, which README already handles) updates one mapping table, not every recipe.

```
Jakość  [ Szkic | Dobra● | Najlepsza ]    Kiedy  [ Teraz | Taniej, później● ]   Zaawansowane ▸
```

**Effort:** S–M.
**Risks:** the power user will want to see what a tier means. Show the resolved model in the line under it and in
the tooltip. Tier mapping per kind is a decision for the owner, not the agent; give it a provisional default and log
it.
**Builds on:** `image-types.mjs`, model catalog (`test-model-catalog` suggests a catalog module), TH `STRIP_DEFAULTS`,
`POSE_DEFAULTS`, `DEPTH_CHOICES`.

### I-10. "Półka referencji": a reference shelf per character and per campaign

**Problem:** references are re-added by file picker per dialog. Style anchors (the depth style reference rule, the
TH style setting, strip and pose refs) are hidden settings. Each module decides "which ref goes with what" in code.

**Idea:**
- **Per actor:** a shelf of reference images with a role chip each: *postać* (identity), *styl*, *kompozycja*,
  *strój*. The current portrait is always there as an implicit *postać* ref.
- **Per campaign:** a shared shelf ("Styl kampanii Invincible", "Styl głębi: Szara Wampirzyca").
- **Getting images in:** drag from the sidebar, the canvas or another sheet, or **Ctrl+V** a clipboard image into any
  generate surface. Paste is the fastest way to bring in a web reference the GM just copied.
- **Pre-filled by job:** jobs pre-tick the refs their kind needs (token → portrait as identity; depth → campaign depth
  style). The GM sees *which* refs go out and why, as chips. That replaces today's opaque `refTypeLine`.
- **Visible ref costs:** refs cost input tokens, so each chip shows its token share (the estimate breakdown already
  computes it).

**Effort:** M.
**Risks:** Data files are public by URL (README privacy section). The shelf must say so for uploads, as `saveRef`
already implies. Paste needs a size and format check (`ref-convert.mjs` already handles conversion).
**Builds on:** `ref-convert.mjs`, generate dialog `extraRefs` / `refTiles` purpose select / `saveRef`, TH
`styleRefFor` / `STYLE_SETTING` / `stripRefFor` / `poseRefFor`.

### I-11. Smart defaults that remove typing: "Opis z karty"

**Problem:** the generate dialog opens with an empty description (`this.description = ""`). For a character that
already has a filled plus-ultra sheet (powers, biography, look), typing a description is repeated work. The Claude
wand exists, but only rewrites what the GM typed.

**Idea:** pre-fill the description from the sheet (name, look/biography fields, power names, and for items the item
description), with a "Opis z karty" chip that shows the source. The wand then enriches that text. For bulk runs
(I-3), rows without a description use this automatically and are marked "opis automatyczny – sprawdź".

**Effort:** S for a system-pack hook (`systems/invincible`), M if the wand gets read access to the sheet like the
builder.
**Risks:** a weak sheet gives a weak prompt; the chip must make the source obvious. Players can read world settings,
but this writes nothing new.
**Builds on:** `systems/invincible` pack, `enhance/anthropic.mjs`, builder sheet access (`build/harness.mjs`).

### I-12. Failures with one clear next action

**Problem:** errors appear as raw-ish text in a table cell (Batches `error` + `failDetail` tooltip) or a TH warning
line. The GM has to translate each one into an action.

**Idea:** a small mapping from error class to plain Polish plus one button.

| Error | Line | Button |
|---|---|---|
| moderation / safety | "Model odrzucił opis (moderacja)." | Złagodź opis (wand rewrite, GM reviews) |
| no key | "Brak klucza OpenAI w tej przeglądarce." | Otwórz klucze |
| budget | "Przekroczyłby limit dzienny o $0.30." | Podnieś limit na dziś… (confirm) |
| apply handler missing | "Talking Heads jest wyłączony; plik zapisany." | Ponów po włączeniu |
| expired / provider error | "Batch wygasł po stronie dostawcy." | Wyślij ponownie |

**Effort:** S–M.
**Risks:** keep the raw error one click away (copy) for debugging; keys stay masked (`redact.mjs`).
**Builds on:** `redact.mjs`, `batch/retry.mjs`, poller key warning, TH `thenFailed`.

### I-13. One visual language: a shared "gen kit" exposed by ai-gen

**Problem:** item 6. Two modules, two templating styles, two status vocabularies.

**Idea:** ai-gen publishes a small UI kit on its API (`api.ui`, apiVersion bump), with CSS in ai-gen's stylesheet
that TH consumes when ai-gen is active:

| Component | Used by |
|---|---|
| `statusPill(state)`: ✓ ○ ⏳ ⚠ ✗ –, one colour and icon set | board, queue, workshop tiles, batches |
| `costChip(est)`: range + source (learned/table) + mode | dialog, workshop, board, queue |
| `moneyMeter()` (I-6) | all footers |
| `slotCard({img, label, status, actions, versions})` | TH expression tiles, strip, pose, ai-gen portrait/token |
| `tierPicker` / `whenPicker` (I-9) | dialog, workshop, recipe editor |
| `refChips` (I-10) | dialog, workshop, tile |
| `openPicker(slot)` (I-7) | everything that has versions |

- Everything returns DOM (or an HTML string escaped inside), so TH's string-built `_renderHTML` can adopt it piece by
  piece without moving to Handlebars.
- **Fallback:** TH works without ai-gen (it then only lists the set) and keeps minimal local styles for that case.
- Tokens: Foundry v14 theme variables only (both light and dark), with one accent for primary actions and state
  colours for status. No new fonts.

**Effort:** M (kit) plus S per adoption step.
**Risks:** API coupling. Version it (`api.ui.version`) and keep TH's fallback. Per the owner's standing rule, every
visual change goes to a design agent with the full skills, not to hand edits.
**Builds on:** existing `aiimg-*` styles, `templates/*.hbs` patterns, TH `mth-ws-*` CSS, `test-drawer-app.mjs` dock
maths (already planned as `ui/dock.mjs`).

### I-14. Delete or merge

| Today | Proposal | Why |
|---|---|---|
| Toolbar: Ustawienia, Batche, Log, AI Tile | **Pracownia** (badge), **AI Tile**, **Ustawienia** | Batches and Log fold into Pracownia |
| Batches window | delete (Pracownia "W toku" + "Błędy") | same data, worse grouping |
| Permanent per-batch toasts | badge plus a single digest (I-2) | 8 sticky toasts |
| TH settings fieldset (≈10 controls) | recipe line + "Zmień…" (I-4, I-9) | decisions already made by the owner |
| TH per-run cap | merge into ai-gen limits or plan ceiling (I-6) | duplicate safety net |
| TH 30 s poller + ai-gen 5 min poller | one poller in ai-gen, adaptive: 30 s for the first ~20 min after a submit, then 5 min | two clocks, inconsistent "sprawdź teraz" |
| TH "Obrazy w batchu: n" line | per-slot ⏳ state + link to Pracownia | status lives on the slot |
| Separate depth run window vs TH depth line | a depth column on the board; the window stays for power use | same asset, two entry points |
| Keys window via Configure Settings | stays (security reason documented), linked from the error action in I-12 | discoverability, not location |
| "0 = BEZ LIMITU (brak zabezpieczenia)" ×4 | one notice + meter state | repetition |

**Effort:** S each, after I-1/I-6 land.
**Risks:** muscle memory. Keep the old windows reachable for one version via the API (`BatchesApp.open`) for
macros.

### I-15. Small ones worth doing anyway

- **Generate for selected tokens:** a token HUD / canvas multi-select action "Przygotuj zaznaczonych" that opens the
  board (I-3) pre-filled. S once I-3 exists.
- **"Ostatnio użyte":** the generate dialog remembers the last 5 descriptions per type and one-click reuses them
  (local client setting, no secrets). S.
- **Plan preview before paying:** "Pokaż plan" lists every image that will be made, with file names and the stage
  order. TH `gen-plan` already computes this; show it. S.
- **Intro text inside the workshop:** the TH intro window (title, quote, colour) is 3 fields. Embed it as the last
  section of the workshop next to the pose, so "intro ready" is one place. S.

---

## 2. Recommended shortlist and order

The order makes the foundation (one place to see jobs, one meter, one picker) come before the big bulk flow, so the
board inherits finished parts instead of inventing them.

| # | Idea | Effort | Why this position |
|---|---|---|---|
| 1 | **I-2 digest + badge + wake lock** | S | Cheapest relief for "queue and walk away"; works on today's records |
| 2 | **I-13 gen kit (status pill, cost chip, slot card)** | M | Everything after this uses it; do the pill and chip first |
| 3 | **I-1 Pracownia (job registry + describers), I-14 merges** | L | One answer to "what's running/ready/failed"; deletes Batches window and toast spam |
| 4 | **I-6 money meter + learned ranges/latency** (cap merge) | M | Turns cost anxiety into one glance; needed by board totals |
| 5 | **I-8 history/undo + I-7 Wybieralnia** | M | Safe experimentation; one picker for both modules |
| 6 | **I-4 recipes + I-9 tiers** | M | Removes the TH settings wall; prerequisite for bulk |
| 7 | **I-3 Gotowość board** | L | The "8 NPCs tonight" workflow, assembled from 2–6 |
| 8 | **I-5 chained plans** | L | Turns the board into fire-and-forget; last because it carries the most risk |

Smaller ideas you can slot in anywhere: I-12 failure actions (with #3), I-10 reference shelf (with #5 or #6), I-11
"Opis z karty" (with #7), I-15 items.

**Decisions only the owner can make** (log them; do not let builders invent them):
1. Tier → model mapping per job kind (I-9).
2. Whether TH's per-run cap is deleted or becomes the plan ceiling (I-6).
3. Recipe contents and default expression intensities (I-4; TH notes level defaults are undecided).
4. Whether a chain may auto-take version #1 when count > 1 (I-5).
5. Whether to show PLN alongside USD (I-6).

**Verified vs not:** all of this comes from reading the code and docs. Not checked live: the wake-lock and title
behaviour in Foundry's client, hidden-tab poller throttling, and how much log history Pracownia can read quickly. The
statement that ai-gen has no undo rests on a grep of `generate-flow.mjs` and `batch/apply.mjs`.
