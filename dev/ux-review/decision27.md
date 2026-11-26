# Decyzja 27: prompty i opisy poza plikiem logu

Decyzja właściciela: pliki `Data/ai-image-gen/_log/*.json` nie zawierają promptów ani opisów. Trzyma je tylko przeglądarka MG-a, który zlecił wywołanie (tak jak sekrety partii, `scripts/batch/secrets.mjs`).

## Jak to działa

- Nowy moduł `scripts/log-secrets.mjs`: rozdziela wpis na część publiczną i sekret (`prompt`, `description`), magazyn w `localStorage` pod kluczem `moinens-ai-gen.logSecrets`. Każdy tekst jest zapisany raz (prompty mapy głębi się powtarzają). Prawdziwy log: 130 wpisów, 140 KB tekstu, po deduplikacji 18 KB. Magazyn **nie** jest per świat, bo katalog `_log` jest wspólny dla wszystkich światów w Data. Kiedy pamięć przeglądarki się zapełni, najpierw usuwane są najstarsze prompty. Prompty, które właśnie zapisujemy, nigdy nie są usuwane.
- `scripts/call-log.mjs`: w pamięci wpisy są pełne. Przy zapisie miesiąca sekrety trafiają **najpierw** do `localStorage`, a dopiero potem wysyłany jest plik bez nich. Wpis, który miał prompt albo opis, dostaje w pliku publiczny znacznik `localOnly: true`. Przy wczytywaniu wpisy odzyskują prompt z lokalnego magazynu. Kopie `.bak` są zapisywane bez sekretów. Odłożone pliki `*.corrupt-*.json` mają wartości tych pól wymazane w tekście (`"prompt":null`).
- Migracja (GM, przy starcie, w `initLog`): każdy plik miesiąca, który jeszcze ma prompty, trafia najpierw do magazynu, a potem jest przepisywany. Potem raz na stronę czyszczone są `.bak.json` i `.corrupt-*.json`. Migracja jest idempotentna: czysty plik niczego nie zmienia i nie powoduje uploadu. Przerwanie nie gubi danych. Jeśli przeglądarka nie zdołała zapisać starych promptów, plik nie jest przepisywany (wyjątek `retryable:false`). Jeśli upload się nie uda, plik zostaje bez zmian i zapis jest ponawiany.
- `clearLog` (Wyczyść) usuwa też prompty wyczyszczonych wpisów z tej przeglądarki.

## Czytelnicy (wszyscy znalezieni)

| Miejsce | Po zmianie |
|---|---|
| Log wywołań (`log-app.mjs`, `templates/log.hbs`): kolumna Prompt, pełny prompt, Opis, Kopiuj prompt, wyszukiwanie, eksport CSV/JSON | U tego MG-a bez zmian. W innej przeglądarce lub u innego MG-a kolumna pokazuje kursywą „prompt w innej przeglądarce”, a szczegóły: „Prompt jest zapisany tylko w przeglądarce, w której {user} zlecił to wywołanie. Plik logu nie przechowuje promptów ani opisów.” Przycisk kopiowania jest ukryty. Eksport zawiera to, co widać. |
| `logBatchResult` / `settleBatchLog` (wynik partii dziedziczy prompt z wiersza wysyłki) | Dziedziczy z pamięci, a plik i tak go nie dostaje. W innej przeglądarce wynik nie ma promptu. |
| Pracownia: Historia, „Ponów”, „Pokaż w logu” (`workshop/*`) | Nie czytała promptów ani opisów z logu (sprawdzone grepem). Działa bez zmian, także bez lokalnego magazynu. |
| `cost-learning.mjs` | Nie czyta promptów. |
| `api.callLog` (eksport API) | Zwraca to samo co `readLog` (tylko GM). |

## Inne pliki pod Data/ai-image-gen

Sprawdziłem prawdziwy `Data/ai-image-gen` i lane 1 pod kątem plików innych niż obrazy oraz słów `"prompt"` i `"description"`:
- Prompty mają tylko pliki logu: `_log/2026-10.json`, `2026-10.bak.json`, `2026-11.json`, `2026-11.bak.json` w prawdziwym Data. Zostaną przepisane przy następnym starcie świata przez MG-a z nową wersją modułu. Prompty trafią wtedy do przeglądarki tego MG-a. Celowo nie ruszałem ich ręcznie.
- Moduł zapisuje też sidecar mapy głębi (`depth/run.mjs`, JSON). Ma tylko silnik, model, rozmiar i ścieżki, bez promptu.
- Nie znalazłem żadnych innych plików tekstowych ani JSON.
- Uwaga, poza zakresem: dokumentacja w README nadal mówi, że świat trzyma prompty szablonów typów i metadane partii (ustawienia świata). To osobna sprawa, opisana tam od dawna.

## Zmienione pliki

- `scripts/log-secrets.mjs` (nowy)
- `scripts/call-log.mjs`
- `scripts/log-app.mjs`, `templates/log.hbs`, `styles/module.css` (2 reguły `.aiimg-log-elsewhere`)
- `lang/en.json`, `lang/pl.json` (`AIIMG.Log.PromptElsewhere`, `AIIMG.Log.PromptElsewhereShort`)
- `scripts/batch/secrets.mjs` (tylko komentarz: wiersz wysyłki w logu nie ma już opisu)
- `README.md` (sekcja o publicznych plikach Data)
- `dev/test-log-secrets.mjs` (nowy, 10 testów)

## Weryfikacja

Testy: `node dev/test-*.mjs` przechodzą wszystkie. Nowy `dev/test-log-secrets.mjs` sprawdza:
- rozdzielanie wpisów i ich idempotencję,
- magazyn: deduplikację, usuwanie, kompaktowanie i zachowanie przy pełnej pamięci przeglądarki,
- wymazywanie promptów w zepsutym pliku,
- przerwaną migrację: magazyn zapisany, plik nietknięty,
- dokończenie migracji: miesiąc, `.bak` i `.corrupt` są czyste,
- dziedziczenie promptu przez wynik partii,
- ponowne wczytanie: zero uploadów i wszystkie prompty odzyskane,
- drugą przeglądarkę lub drugiego MG-a,
- gracza i `clearLog`.

Na żywo (lane 1, świat `invincible`, bez płatnych wywołań; wpis testowy dopisany przez `logCall`):
- Start MG-a `claude` z nową wersją zmigrował lane'owy `2026-11.json` i `.bak.json`: 22 wpisy, wcześniej wszystkie z promptami, teraz 0 z promptami i 22 z `localOnly`. W pamięci wszystkie 22 prompty zostały, a magazyn ma 22 id i 14 tekstów.
- Nowy wpis „D27 test”: plik ma `docName` i `localOnly`, nie ma promptu ani opisu.
- MG po przeładowaniu, z językiem PL: log pokazuje pełny prompt i Opis (`dev/screenshots/bugfix/D27-01-gm-log-prompt.jpg`).
- Symulacja innej przeglądarki (magazyn odłożony na bok, potem przywrócony): kolumna „prompt w innej przeglądarce”, notka w szczegółach, brak przycisku kopiowania, brak błędów (`D27-02-other-browser-no-prompt.jpg`). Pracownia → Historia działa (`D27-03-pracownia-history-no-prompt.jpg`).
- Gracz `Test Gracz 1` (127.0.0.13): `fetch` pliku `2026-11.json` i `.bak.json` zwraca 200, 23 wpisy i zero pól prompt/description (`D27-04-player-log-file.jpg`).
- Język lane'a przywrócony na EN, karta zamknięta, lease i slot zwolnione. Serwer lane 1 działał już przede mną i dalej działa.

Kopia lane'owego `_log` sprzed testu leży w scratchpadzie sesji. Lane jest testowy, więc nie przywracałem z niej plików.

## Czego nie zrobiłem lub nie sprawdziłem

- Nie sprawdzałem na żywo pliku `.corrupt-*.json` ani pełnej pamięci przeglądarki. To pokrywają tylko testy.
- Nie było drugiej prawdziwej przeglądarki z innym MG-iem. Symulowałem ją przez usunięcie magazynu w tej samej przeglądarce.
- Prawdziwy `Data/ai-image-gen/_log` użytkownika nadal ma prompty, dopóki MG nie uruchomi świata z nową wersją. Wtedy migracja zrobi to sama.
- Ograniczenie wynikające z decyzji: prompty żyją w `localStorage` jednej przeglądarki i jednego adresu (origin). Wyczyszczenie danych przeglądarki albo wejście z innego adresu (np. inny host lub port) oznacza, że w logu tych promptów już nie będzie.
