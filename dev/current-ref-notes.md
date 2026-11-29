# Obecny obraz jako wzór (2026-11-29)

Prośba właściciela: przy generowaniu portretu albo tokenu dołączyć OBECNY obraz dokumentu jako referencję, razem
z referencjami typu z ustawień AI gen. Przykład: Kid Omni-Man ma już portret w innym stylu; chcemy go przerysować
w naszym stylu, zachowując, kim jest.

## Co zbudowano
- Okno generowania: pod opisem wiersz „Wyślij obecny obraz” (pole wyboru + miniatura tego, co pójdzie + skąd:
  „Portret · 1024×1024 · 412 KB → 512×512 · …”). Dymek mówi, co się stanie.
- Obraz idzie PIERWSZY, przed referencjami typu i dodatkowymi. Prompt zaczyna się od ról obrazów:
  „Image 1 is the subject: redraw this same character. Keep who it is: face, build, hair, costume, colours and
  recognisable features; keep the pose unless the description asks for another one. Do not copy its art style.
  Images 2-N are style references only: take the art style, linework, colouring and rendering from them, not their
  content.” (bez referencji stylu: „Draw it in the style described below.”), potem pusta linia i zwykły prompt typu.
  Podgląd „Prompt końcowy” pokazuje dokładnie ten tekst.
- Kod: `scripts/current-ref.mjs` (czysta logika), `generate-flow.mjs` (`subjectRef` w generateCandidates /
  executeGeneration / prepareBatch, `buildPrompt(..., subject)`), `generate-dialog.mjs`, `templates/generate.hbs`,
  `styles/module.css`, `providers/openai.mjs` + `batch/openai.mjs` (tło „opaque”), `lang/en.json` + `lang/pl.json`.
- Testy: `dev/test-current-ref.mjs` (14, w tym prawdziwy flow z udawanym fetch: kolejność obrazów, prompt, tło,
  limit, koszt, batch, rozmiary). Poprawione wzorce w `test-gen-rules.mjs` i `test-generate-choices.mjs`.

## Decyzje tymczasowe (do potwierdzenia)
1. **Domyślnie wyłączone**, a wybór jest zapamiętywany per typ obrazu (jak poziom jakości i tryb): kto raz włączy
   dla „Superhero · token”, ma włączone przy następnym tokenie. Zapis przy uruchomieniu (jak reszta wyborów).
2. **Gdzie w oknie**: widoczne od razu pod opisem (nie w „Więcej opcji”), bo zmienia, co wyjdzie.
3. **Skąd obraz**: najpierw miejsce, do którego generujemy, potem drugie:
   - Portret: portret, potem token (postawiony z HUD-a, potem prototyp).
   - Token: postawiony token (HUD), prototyp, potem portret — token z domyślną ikoną bierze portret (przypadek Kid
     Omni-Mana: portret jest, tokenu nie ma).
   - Oba (jeden obraz na portret i token): najpierw portret (bogatszy obraz), potem token.
   - Przedmioty / makra: ich obraz (prośba mówiła o portrecie i tokenie, ale to ten sam kod i nic nie kosztuje).
4. **Brak obrazu / domyślna ikona / SVG / wideo**: wiersz zostaje, pole wyboru wyłączone, obok powód („Domyślna
   ikona: nie ma czego zachować”, „Ikona SVG: nie wysyłamy”, „Wideo: nie wysyłamy”, „Brak obecnego obrazu”).
   Domyślne = `CONST.DEFAULT_TOKEN`, `DEFAULT_ICON` klasy dokumentu i wszystko z `icons/svg/`. Własne domyślne
   obrazki systemów (np. „systems/x/default.png”) NIE są rozpoznawane: pójdą jak zwykły obraz.
5. **Rozmiar i format**: jak każda referencja (ref-convert): przeznaczenie „max” (OpenAI: dłuższy bok 512 px, WebP
   q 0.9, z alfą; Gemini/OpenRouter: bez przekodowania, górny limit 1536 px), z limitem `refMaxEdge` typu.
   Obraz jest czytany raz, przy kliknięciu: „Jeszcze raz” w oknie wyboru wysyła ten sam obraz, nawet po „Użyj”.
   Nieudane wczytanie (np. obraz z innej domeny bez CORS) = czytelny błąd w oknie, nic nie jest płatne.
6. **Limit obrazów modelu**: obecny obraz liczy się do limitu (OpenAI 16, Gemini 14 / Pro 9). Za dużo = przycisk
   wyłączony z powodem (jak dotąd przy dodatkowych obrazach); nic nie jest po cichu pomijane.
7. **Koszt**: szacunek liczy o jeden obraz wejściowy więcej (tabela i wyuczona mediana po `refsCount`); linia tokenów
   doliczą tokeny obecnego obrazu (OpenAI).
8. **Batch**: każda pozycja ma ten sam zestaw (obecny obraz pierwszy); 1 wersja nakłada się sama tylko wtedy, gdy
   dokument nadal pokazuje ten obraz (bez zmian, jak dotąd).
9. **Tło przy OpenAI**: z obecnym obrazem i bez przezroczystości wysyłamy `background: "opaque"` (Teraz i Batch),
   bo edycje gpt-image z kilkoma obrazami potrafią oddać przezroczyste tło. Przy przezroczystym tle zostaje
   „transparent”. Zwykłe przebiegi bez obecnego obrazu się nie zmieniły (można rozszerzyć na każde edycje
   z 2+ obrazami — do decyzji).
10. **Dodatkowe obrazy** (przeciągnięte do okna) idą po referencjach typu i prompt nazywa je też „style
    references”. Jeśli ktoś doda obraz z treścią (np. broń), prompt mówi „styl, nie treść” — do decyzji, czy
    dodatkowe mają mieć osobną rolę.
11. Historia / cofanie: bez zmian (wynik idzie przez podgląd albo okno wyboru jak każdy inny).
12. Publiczne API (`api.generateImage`) i tablica Gotowości: bez tej opcji (nie były w prośbie).

## Sprawdzone
- testy node: `dev/test-current-ref.mjs` + wszystkie `dev/test-*.mjs`.
- na żywo, linia 2, świat invincible (stary `ai-image-gen` wyłączony na czas testu i przywrócony; kopia modułu
  w linii przywrócona): okno dla „Invincible” pokazuje miniaturę portretu i „Portret · 1209×1920 · 85 KB → 320×512”;
  po zaznaczeniu cena rośnie ($0.003 → $0.009, Batch, Niska), linia tokenów 0 → 640, „Finalny prompt” zaczyna się
  od ról obrazów; cel „Token” bierze obraz tokenu; „Denizen” (ikona SVG) = pole wyłączone z powodem; prawdziwe
  `loadRefs` + `sendableRefs` w przeglądarce dają WebP 320×512 jako pierwszy obraz. Bez klucza (nic nie wysłano).
- zrzuty: `dev/videos/current-ref/` (EN i PL, przypadek SVG, podgląd promptu).

Uwaga (istniejące zachowanie ref-convert, nie zmieniane): obraz 500×500 przy „max” idzie jako 512×512 (zaokrąglenie
do kafelka) i jako WebP bywa większy niż oryginał.

## Niesprawdzone
- prawdziwy wynik modeli (czy faktycznie zachowują postać i biorą styl z referencji) — żadnego płatnego wywołania,
- czy gpt-image 2.5/2.6 przyjmuje `background: "opaque"` na `/images/edits` (wg skilla openai-image2 gpt-image-2
  przyjmuje `opaque|auto`; dla 2.5/2.6 niezweryfikowane),
- obraz tokenu z innej domeny (CORS).
