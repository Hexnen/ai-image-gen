# ai-gen + TH generation: UX proposal (synthesis, 2026-11-25)

Sources: adversary-core.md (33), adversary-th-workshop.md (15), ideas.md (15 ideas), live-walkthrough.md (31 confirmed live, 0 refuted, 18 new, 73 screenshots).

## Phase 0: bugs, no decision needed
- TH workshop cannot scroll (N1 P0); TH cost leaves out depth (N3) — fixer running.
- One price everywhere: the dialog shows two prices and the limit checks a third (N4, F8). The limit message says spent / remaining / where to change it.
- Buttons disabled up front with the reason (no key, too many refs, empty prompt) (F24); test drawer too (N10).
- Pick window: Enter must not mean "Odrzuć wszystko"; confirm discard; "Wygeneruj więcej" shows its cost (F10).
- Config: warn on unsaved changes, confirm Reset (F7); "Otwórz ustawienia" opens this document's type (F13); drop stale "wkrótce" (F22); test drawer keeps paid results (F23).
- Call log: batch totals settle; failed batch writes a row (N5).
- Errors in Polish with one action button (moderation → soften, no key → keys, budget → limits) (F11, I-12).
- Polish wording pass (F27, N9); error red contrast (N8).

## Phase 1: never lose or overwrite an image unseen
- History + undo for every apply, last 5 versions per slot (I-8).
- Token image flow (F3): portrait and token as separate targets.
- Batch outcomes announced; "Gdy cię nie było…" digest + toolbar badge instead of stacked permanent toasts (F4, F25, I-2).
- Teraz: elapsed time + Cancel (F9).

## Phase 2: settings and the generate dialog
- One "Moinens AI Gen" hub: Start (keys + check), Budżet (one limit + usage), Typy obrazów, Zaawansowane (F21, F5). Foundry's settings list keeps only a button.
- Config window: Save/Reset sticky; Depth tab split into basic / advanced (N6); "Kopiuj z typu…" / "Zastosuj do grupy" + starter templates (F26).
- Generate dialog: description (remembered, name prefilled) + quality tier (Szkic / Dobra / Najlepsza) + timing (Teraz / Taniej, później) with the price and the consequence on the button; everything else under "Więcej opcji" (F14, F15, I-9, cognitive load 10 → 4).
- Visible entry point in the sheet header on every system (F17, N2).

## Phase 3: one place for all generation work
- "Pracownia": queue/inbox for Now and Batch from both modules, grouped by target, with Do wyboru / W toku / Błędy / Historia (I-1); replaces Batches + Log buttons.
- "Portfel": spent / committed / this order vs one limit (I-6).
- Shared UI kit on api.ui so TH's workshop speaks the same language (I-13).

## Phase 4: the whole cast
- "Gotowość" board: actors × assets (portrait, token, depth, anchor, expressions, strip, eye frame, pose, intro), select gaps, recipe, "Uzupełnij braki · $X" (I-3, I-4).
- Batch slot planning so a cast does not overflow 32 slots (TH #1).
- Chained plans with one approved cost ceiling (I-5).

## Decisions for the owner
1. A 1-version Batch result: apply automatically (today) or wait in Pracownia for a pick?
2. "Teraz" with 1 version: always show a preview before applying?
3. One limit for everything (drop TH's per-run cap) — yes/no?
4. What each quality tier means per job kind (model + quality).
5. Show PLN next to $?
6. Order of phases / where to start.

## Owner decisions (2026-11-25)
- Phases 0 and 1 approved, started.
- 1-version Batch result: applies automatically, old image goes to history, Undo offered in the digest/notification.
- "Teraz" with 1 version: always a preview before applying (Use / Discard / Again), next to the current image.
- Phase 2 started ("Dawaj"). Provisional defaults until the owner decides (record, reversible):
  - Decision 3: Budżet shows ONE ai-gen limit as the main control; TH's per-run cap is not removed, it moves to Zaawansowane as an optional extra cap (off = use the main limit).
  - Decision 4: tiers map per job kind to model+quality: Szkic = cheapest model/low, Dobra = default model/medium, Najlepsza = best model/high; the mapping is visible and editable in Zaawansowane, and the button always shows the resulting price.
  - Decision 5: no PLN yet.
- Phases 2-4 done (tags ux-phase2..4). Provisional choices awaiting the owner are listed in phase2-fixes.md, phase3-fixes.md, phase4-fixes.md.
