# error-text (2026-11-27): failure reasons inside other messages

## Problem
A reason string ("Dostawca zwrócił błąd (zobacz Szczegóły).") is a whole sentence with its own brackets and full stop. Several
places wrapped it in brackets or glued it after a label colon, which gave nested brackets, doubled punctuation and a repeated
"błąd", e.g. the digest toast line "Mina: błąd (Dostawca zwrócił błąd (zobacz Szczegóły).)" (dev/notify-fix.md).

## Rule now (one pure helper: `scripts/reason-text.mjs`)
A reason is never put in brackets and never follows a colon that already ends a label: it follows the message as the next
sentence. `tidyReason` (trim, drop trailing `. , ; :` and one pair of outer brackets), `reasonSentence` (capital letter, exactly one
closing mark, keeps `… ? !`), `joinReason(head, reason)` ("head. Reason."; the head's own trailing `:`/`.` is dropped; no reason =
head unchanged), `saysState` + `statusWithReason(state, reason, {dedupe})` (when the reason already says the state word,
e.g. "anulowany" + "Anulowano u dostawcy", the reason stands alone), `reasonWithNote(reason, note)` ("Reason. Note.").

## Every place a reason is embedded, and what changed
| Place | Before | After |
| --- | --- | --- |
| Batch toast line, live wave + "Gdy cię nie było" digest (`batch-notify.mjs` `lineFor`) | `Mina: błąd (Dostawca zwrócił błąd (zobacz Szczegóły).)` | `Mina: błąd. Dostawca nie wykonał zlecenia; jego komunikat jest w Pracowni.` |
| same, cancelled | `Kid Thor · Portret: anulowany (Anulowano u dostawcy.)` | `Kid Thor · Portret: Anulowano u dostawcy.` |
| same, partial | `Omni-Man · Smutek: gotowy, część nieudana (Dostawca nie zwrócił dla niego obrazu.)` | `Omni-Man · Smutek: gotowy, część nieudana. Dostawca nie zwrócił dla niego obrazu.` |
| same, en | `Mina: failed (The provider returned an error (see Details).)` | `Mina: failed. The provider did not complete it; its message is in the Studio.` |
| Generic reason (`AIIMG.Batches.Reason.Other`, Pracownia rows + old Batches window, next to the "Szczegóły" disclosure) | `Dostawca zwrócił błąd (zobacz Szczegóły).` / `The provider returned an error (see Details).` | `Dostawca nie wykonał zlecenia; jego komunikat jest w Szczegółach.` / `The provider did not complete it; its message is under Details.` |
| Toast-only generic reason (new key `AIIMG.Batches.Reason.OtherToast`; a toast has no "Szczegóły", so it points at Pracownia, which the toast's one action button opens) | (the Details text above, pointing at nothing) | `Dostawca nie wykonał zlecenia; jego komunikat jest w Pracowni.` / `… its message is in the Studio.` |
| Plan failure (`plan-engine.mjs` `failureText`, key `AIIMG.Plan.Fail.failed`) | `Błąd: Portret (Było w drodze, ale nie przyszło (powód w Pracowni → Błędy) (Dostawca zwrócił błąd (zobacz Szczegóły).)).` | `Nie udało się: Portret. Było w drodze, ale nie przyszło; powód jest w Pracowni → Błędy. Dostawca nie wykonał zlecenia; jego komunikat jest w Szczegółach.` |
| Plan "did not arrive" + detail (`errorText`, key `AIIMG.Plan.Err.didNotArrive`) | `Było w drodze, ale nie przyszło (powód w Pracowni → Błędy) (detail)` | `Było w drodze, ale nie przyszło; powód jest w Pracowni → Błędy. Detail.` |
| Retry save toast (`AIIMG.Batches.RetryFailed`, Pracownia + Batches window) | `Nadal niezapisane: 2: Upload failed for x…` | `Nadal niezapisane: 2. Upload failed for x….` |
| Fast generation, some versions failed (`AIIMG.Gen.SomeFailed`) | `Nieudane wersje: 1 z 3: Dostawca zablokował treść opisu` | `Nieudane wersje: 1 z 3. Dostawca zablokował treść opisu.` |
| AI Tile, some versions failed (`AIIMG.Tile.SomeFailed`, both call sites) | `Nieudane wersje: 2: No image in the batch response` | `Nieudane wersje: 2. No image in the batch response.` |
| Prompt wand errors with a provider detail (`enhance/ui.mjs`, kinds request / server) | `Anthropic odrzucił zapytanie. (messages.0.content: field required)` | `Anthropic odrzucił zapytanie. messages.0.content: field required.` |
| Old Batches window reason line (`templates/batches.hbs`, new context field `reasonLine`) | `Dostawca odrzucił klucz API. (Nieudane: 2)` | `Dostawca odrzucił klucz API. Nieudane: 2.` |

English strings changed the same way (`Failed: {what}.`, `{n} image(s) still not saved. {error}`, `{failed} of {total} versions
failed. {error}`, `{n} version(s) failed. {error}`, didNotArrive with `;` instead of brackets).

## Checked and left alone (no nesting there)
- Pracownia row: reason span + its own "Szczegóły" disclosure (separate elements); log window error column (raw text);
  readiness board notes / "Wysłano" list (`label: error`, raw); generation error card (title, hint, details are separate lines);
  `AIIMG.DepthRun.GpuNo` "niedostępne ({reason})" (reason is a short engine code like "no navigator.gpu");
  `…: {error}` keys whose head is a plain label ("Nie udało się wgrać referencji: …", "Ulepszanie nie powiodło się: …"):
  one colon, no brackets.
- Retry / pick / expiring tails in the toast ("(do ponowienia: 2, bez nowego kosztu)") are short clauses, not reasons: brackets kept.
- Raw English engine texts (shown only under "Szczegóły") are unchanged; they are matched by `reasonFor` as before.

## Kept
- One action button per error toast ("Otwórz Pracownię" / "Wybierz wersję"), Cofnij buttons, click handler, expiry: unchanged.
- Every existing key still exists and still accepts its old placeholders (`Plan.Fail.failed` is still formatted with `error`, now
  empty; the reason is joined after it). Only key added: `AIIMG.Batches.Reason.OtherToast` (en + pl).

## Files
- new: `scripts/reason-text.mjs`, `dev/test-reason-text.mjs` (7 tests, real en/pl strings, checks for nested brackets, doubled
  punctuation, two colons, "błąd" twice, unfilled placeholders over every batch reason × error/cancelled/partial in both languages)
- changed: `scripts/batch-notify.mjs`, `scripts/batch-ui.mjs` (`reasonFor(raw, {toast})`, `recordReason(rec, o)`),
  `scripts/readiness/plan-engine.mjs`, `scripts/batch-app.mjs`, `templates/batches.hbs`, `scripts/workshop/pracownia-app.mjs`,
  `scripts/tile/tile-app.mjs`, `scripts/generate-dialog.mjs`, `scripts/enhance/ui.mjs`, `lang/en.json`, `lang/pl.json`

## Verified
- Tests: all 62 `node dev/test-*.mjs` pass (incl. the new one; test-plan-engine still matches the failure line).
- Live on lane 1 (http://127.0.0.11:30001, GM "claude", world invincible, headless chs via `moinen-maps/dev/tools/cdp-drive.mjs`),
  in Polish (client language set to pl in a throwaway profile, deleted after) and once in English. Mocked failures only: fake
  batch records passed to `showDigest()` (raw errors "Batch failed: INTERNAL 500…", "401 invalid api key", "cancelled",
  "No image in the batch response"), the other texts built by the real module code in the page (`errorText`, `enhanceErrorText`,
  `game.i18n.format` of the changed keys) and shown as toasts. `window.fetch` was wrapped to refuse every request leaving the
  origin: 0 blocked requests, 0 page errors. No key was needed or set; no generation, no API call.
  - Digest (pl, read back from the toast): "Gdy cię nie było: błędy: 2, częściowo nieudane: 1, anulowane: 1 / Szara Wampirzyca ·
    expression: Uśmiech: błąd. Dostawca nie wykonał zlecenia; jego komunikat jest w Pracowni. / Mina · expression: Śmiech: błąd.
    Dostawca odrzucił klucz API. / Omni-Man · expression: Smutek: gotowy, część nieudana. Dostawca nie zwrócił dla niego obrazu. /
    Kid Thor · expression: Portret: Anulowano u dostawcy. Otwórz Pracownię" — one action ("Otwórz Pracownię"), as before.
  - Composed (pl): planFail "Nie udało się: Portret. Było w drodze, ale nie przyszło; powód jest w Pracowni → Błędy. Dostawca nie
    wykonał zlecenia; jego komunikat jest w Szczegółach."; "Nieudane wersje: 1 z 3. Dostawca zablokował treść opisu.";
    "Nadal niezapisane: 2. Upload failed for x: server said "no"."; "Anthropic odrzucił zapytanie. messages.0.content: field
    required."; Batches line "Dostawca odrzucił klucz API. Nieudane: 2."
  - English run gave the matching en strings ("Mina · expression: Śmiech: failed. The provider rejected the API key.", "Kid Thor ·
    …: Cancelled at the provider.", "Failed: Portret. It was on its way …").
  - Screenshots: `dev/screenshots/error-text/0{1,2,3}-*-{pl,en}.png` (01 digest with 4 records, 02 digest with one error,
    03 the composed toasts). "Before" pictures of the old wording: `dev/screenshots/notify-fix/after-*-digest-errors-first.png`
    and `…-digest-one-error.png` (taken before this pass).
- Not verified live: the old Batches window line and the Pracownia "Ponów zapis" / AI Tile / Generate dialog toasts were not
  produced through their real UI flows (their strings were formatted live with the same code and keys, and are covered by the
  node test); the prompt wand with a real Anthropic error was not triggered.

## Not done / notes
- Not committed (orchestrator commits). Lane 1 server (started by me) stopped, lease and slot released, no browser left running.
