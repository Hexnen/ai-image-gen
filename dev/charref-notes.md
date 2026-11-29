# Karta postaci (character reference) (2026-11-29)

Prośba właściciela: każda postać ma w AI gen miejsce „character reference”, gdzie budujemy kartę postaci. Wejście:
obrazy z zewnątrz, portret, token. W opcjach AI gen definiujemy prompt główny i wzór karty (reference sheet), który
idzie do modelu jako wzór układu. Gotowa karta służy potem jako referencja przy kolejnych generacjach tej postaci.

## Co zbudowano
- **Menu portretu > „Karta postaci”** (ikona legitymacji, zaraz po „Generuj obraz”): okno jednej postaci.
  - Na górze karta w użyciu (duży podgląd, klik = powiększenie), pole „Używaj przy generowaniu”, niżej wcześniejsze
    wersje z „Użyj” i „Usuń z listy (plik zostaje)”.
  - „Obrazy postaci”: kafelki Portret i Token (pole wyboru; domyślna ikona / SVG / wideo = wyłączone z powodem),
    obrazy z zewnątrz (pole wyboru + usuń) i strefa „Upuść albo wklej obrazy” z przyciskami „Z dysku” i „Z Foundry”
    (FilePicker). Wklejanie (Ctrl+V) działa w całym oknie (poza polem tekstowym). Licznik „2/6”.
  - „Uwagi o postaci” (trafiają do `{description}` promptu głównego).
  - „Z ustawień typu”: miniatura wzoru, model · jakość · rozmiar, „Wysyłane obrazy: postać 2 · wzór 1 · styl 1 (4/16)”,
    przycisk „Ustawienia” (otwiera ustawienia typu od razu na zakładce „Karta postaci”), „Finalny prompt” (dokładnie to,
    co pójdzie).
  - Przycisk „Generuj kartę · do ~$0.05” (cena przed uruchomieniem, ta sama co limity), powód blokady pod spodem,
    „Anuluj” w trakcie.
- **Ustawienia typu > zakładka „Karta postaci”** (tylko typy portretów postaci): prompt główny (z „Domyślny prompt”),
  wzór karty (ścieżka + Wybierz / Wyczyść + podgląd), kształt karty (poziomo 3:2 / kwadrat / pionowo 2:3), „Wysyłaj
  referencje stylu typu”, szacunek jednej karty. Model i jakość jak w zakładce Obraz. Zapis w `cfg.charRef`
  (normalizowane w `charref-core.mjs`; stare zapisy dostają domyślne).
- **Okno generowania**: gdy postać ma kartę (i „Używaj przy generowaniu”), pod „Wyślij obecny obraz” jest wiersz
  „Wyślij kartę postaci” (pole + miniatura + „Karta postaci · 1536×1024 · … → 512×341”). Karta idzie zaraz po obecnym
  obrazie (albo jako obraz 1, gdy obecny obraz nie idzie), przed referencjami stylu; prompt mówi o roli. Teraz,
  „Jeszcze raz” i Batch.
- Kod: `scripts/charref/charref-core.mjs` (czysta logika), `charref-flow.mjs` (Foundry: plan, przebieg, zapis, flagi),
  `charref-app.mjs` + `templates/charref.hbs` (okno), `portrait-menu-core.mjs` / `portrait-menu.mjs` (pozycja menu),
  `config-store.mjs` (`charRef`), `config-app.mjs` + `templates/config.hbs` (zakładka), `current-ref.mjs`
  (`subjectPrompt` z kartą), `generate-flow.mjs` (`sheetRef`), `generate-dialog.mjs` + `templates/generate.hbs`
  (wiersz), `styles/module.css`, `lang/en.json` + `lang/pl.json` (klucze `AIIMG.CharRef.*`, `AIIMG.Gen.Sheet.*`,
  `AIIMG.PortraitMenu.CharRef`, `AIIMG.Tabs.CharRef`).
- Testy: `dev/test-charref.mjs` (18; m.in. prawdziwy przebieg z udawanym fetch i uploadem: kolejność obrazów, prompt,
  rozmiar, tło, folder zapisu, flaga; karta jako referencja w Teraz i Batch; limity). Poprawione wzorce w
  `test-current-ref.mjs`, `test-gen-rules.mjs`, `test-generate-choices.mjs` (nowy parametr `sheetRef`).

## Decyzje tymczasowe (do potwierdzenia)
1. **Gdzie**: osobne okno z menu portretu (nie zakładka arkusza). Działa na każdym arkuszu z menu portretu, w tym na
   przerobionych arkuszach invincible-plus-ultra, i nie dotyka ich HTML-a.
2. **Kto**: tylko MG (pozycja menu, okno, przebieg). Flaga leży na aktorze (gracze z prawem podglądu mogą ją
   technicznie odczytać, ale nic im jej nie pokazuje).
3. **Przechowywanie**: pliki w `ai-image-gen/_charref/<system>/<nazwa-postaci>-<id>/` (karty) i `…/inputs/` (obrazy
   z zewnątrz, oryginalne bajty, bez przekodowania), stan we fladze aktora `flags.moinens-ai-gen.charRef`
   `{ path, versions[], inputs[], usePortrait, useToken, use, notes }`. Folder jest wspólny dla świata Data (jak reszta
   modułu, `ai-image-gen/…`), nie w folderze świata. Obrazy „Z Foundry” są zapisywane tylko jako ścieżka (bez kopii).
4. **Wersje**: max 6 na liście; nowa karta od razu staje się „w użyciu”. Usunięcie z listy nie kasuje pliku.
   Historia portretu/tokenu (`HistoryApp`) jej nie obejmuje: karta to nie obraz dokumentu.
5. **Ile wejść**: portret, token i do 6 obrazów z zewnątrz (max 20 MB, PNG/JPEG/WebP po zawartości). Domyślnie
   zaznaczony portret, token nie (zwykle to wycinek tego samego portretu). Łączny limit = limit modelu (OpenAI 16,
   Gemini 14 / Pro 9): za dużo = przycisk wyłączony z powodem, nic nie jest pomijane po cichu.
6. **Kolejność i role w prompcie**: najpierw obrazy postaci (portret, token, z zewnątrz; „gdy się różnią, rozstrzyga
   obraz 1”), potem wzór („tylko układ: widoki, kadry, podpisy, tło; nie postać ani styl z niego”), potem referencje
   stylu typu („styl, nie treść”). Pusta linia, potem prompt główny z `{name}`, `{description}` (= uwagi),
   `{type}`. Bez obrazów postaci można generować tylko z uwagami (postać z opisu).
7. **Rozmiary wysyłki** (ref-convert): obrazy postaci jak „obecny obraz” (przeznaczenie „max”: OpenAI 512 px),
   wzór „detail” (384 px; układ, nie szczegóły), referencje stylu wg ich ustawień w typie.
8. **Wynik**: domyślnie poziomo 1536×1024 (karta z obrotem postaci), dopasowane do modelu (Gemini: najbliższy
   dozwolony aspekt). Zawsze nieprzezroczyste tło (OpenAI: `background: "opaque"`, gdy idzie obraz postaci). Zapis
   w pełnej rozdzielczości modelu (bez zmniejszania), format z ustawień Output typu.
9. **Tylko „Teraz”** (bez Batcha): kartę chce się zobaczyć od razu; jedna wersja na przebieg (kolejne kliknięcia
   dokładają wersje). Przebieg jest w logu wywołań i w Pracowni („W toku”) jak każdy inny, liczy się do limitów.
10. **Karta jako referencja później**: domyślnie WŁĄCZONA, gdy postać ma kartę z „Używaj przy generowaniu”
    (zapamiętywane per typ obrazu w oknie generowania, jak „Wyślij obecny obraz”). Wysyłana jak obecny obraz
    (rozmiar wysyłki: punkt 12). Liczy się do limitu obrazów i do ceny.
11. Publiczne API, tablica Gotowości i HUD tokenu: bez karty (nie były w prośbie).
12. **Rozmiar karty wysyłanej jako referencja** (prośba właściciela 2026-11-29: do wyboru w ustawieniach). Pole
    „Karta wysyłana jako referencja” w zakładce „Karta postaci” ustawień typu (`cfg.charRef.sendSize`, obok kształtu
    karty; rządzi typ portretu aktora, także gdy generujemy inny obraz tej postaci). Dwie opcje, bo tyle ma sens przy
    tym, jak OpenAI przyjmuje obrazy (dłuższy bok ≤512 bez zmian, 513–1023 → zmniejszane do 512, ≥1024 → połowa, limit
    1536 tokenów na obraz):
    - „Standard · 512 px” = dotychczasowe zachowanie (karta 1536×1024 idzie jako 512×336, ~670 tok.),
    - **„Ostra · do 1536 px” (DOMYŚLNA)**: karta idzie jako 1536×1024, OpenAI widzi ją jako 768×512 (1536 tok., dokładnie
      limit), ok. $0.007 więcej za przebieg przy $8/1M; kwadrat 1536 → 1248×1248 (39×39 kafelków ≤ limit). Boki co 32 px,
      nigdy powiększanie; źródło ≤1024 px idzie zwykłą drabinką (po połowieniu i tak ≤512, więc bez zysku).
      Domyślna „Ostra”, bo przy 512×341 widoki i twarze na karcie mają po kilkadziesiąt pikseli.
    - Gemini / Google przez OpenRouter: bez zmian, zawsze do 1536 px (ostrożny górny limit modułu) — pole działa tylko na
      reguły OpenAI (także `openai/*` przez OpenRouter); podpowiedź pod polem to mówi.
    - Kod: `SEND_SIZES` / `sendEdge` w `charref-core.mjs`; `planRef({edge})` + `bigRef` w `image-cost.mjs`;
      `prepareRefs(…, edges)` + klucz `measureRef` w `ref-convert.mjs`; `sheetSendEdge(doc)` i parametr `sheetEdge`
      w `sendableRefs` (Teraz, Jeszcze raz, Batch) w `generate-flow.mjs`; wiersz okna generowania mierzy to samo.
      Testy: `dev/test-image-cost.mjs` (edge), `dev/test-charref.mjs` (ustawienie, przebieg z udawanym canvasem).
    - Niesprawdzone na żywo (pole w zakładce, wiersz „Wyślij kartę postaci” z nowym rozmiarem) i bez płatnego wywołania:
      czy OpenAI naprawdę liczy 1536 tok. i czy model trzyma postać lepiej przy ostrzejszej karcie.

## Sprawdzone
- testy node: `dev/test-charref.mjs` + wszystkie `dev/test-*.mjs`.
- na żywo, linia 2, świat invincible (stary `ai-image-gen` wyłączony na czas testu i przywrócony; kopia modułu
  w linii zamieniona na junction do głównego folderu i przywrócona; kopia Atom Eve „ZZ-CharRef Atom Eve” usunięta;
  ustawienia typu Superhero przywrócone; udawany klucz `sk-test-…` w ustawieniu klienta usunięty; `fetch` strony
  podmieniony: każde żądanie poza localhost zablokowane, OpenAI dostawało udawaną odpowiedź — nic nie wyszło):
  - menu portretu na arkuszu plus-ultra ma „Karta postaci” zaraz po „Generuj obraz”,
  - okno: bez klucza przycisk wyłączony z powodem „No API key (OpenAI)”; Portret zaznaczony, Token odznaczony,
  - zakładka „Karta postaci” w ustawieniach (wzór `dev/videos/char-ref/template-test.png`, podgląd, szacunek
    „One sheet (1536×1024, 2 images in): up to ~$0.031”),
  - wklejenie obrazu (zdarzenie paste) = prawdziwy upload do `ai-image-gen/_charref/invincible/<postać>-<id>/inputs/`,
  - „Generuj kartę · do ~$0.043”: jedno żądanie `images/edits`, 3 obrazy (portret, wklejony, wzór), 1536x1024,
    `background: opaque`, prompt z rolami; wynik zapisany w folderze postaci, flaga z wersją, druga karta = 2 wersje,
  - okno generowania: wiersz „Send character sheet” domyślnie zaznaczony („Character sheet · 1536×1024 · 80 KB →
    512×336 · ~672 tok”); Teraz wysłał 1 obraz (karta) z „Image 1 is a character reference sheet of the subject…”,
    podgląd wyniku otwarty i odrzucony (nic nie nałożone),
  - polskie napisy okna (PL).
- zrzuty: `dev/videos/char-ref/01…09*.jpg` (EN i PL; obraz karty to udawana odpowiedź, nie model).

## Niesprawdzone
- prawdziwy wynik modeli (czy trzymają układ wzoru, czy nie przenoszą postaci ze wzoru, jakość kart) — żadnego
  płatnego wywołania,
- prawdziwy upload na serwer (w testach udawany FilePicker), wklejanie ze schowka w prawdziwej przeglądarce,
- przeciąganie obrazu z innych okien Foundry na strefę (obsługiwane `{src}` / ścieżka w `text/plain`, nie testowane).
