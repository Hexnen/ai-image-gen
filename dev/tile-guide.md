# AI Tile: niebieski szkic-wskazówka + przycinanie do czerwonej ramki (2026-11-27)

Prośba właściciela: (1) przy rysowaniu kafelka opcja rysowania na niebiesko (np. „jako tako drzwi”), którą model ma
potraktować jako wskazówkę razem z opisem; do promptu automatycznie dochodzi zdanie o tym; z przełącznikiem.
(2) Wynik przychodzi jako cały duży obraz z marginesem (otoczenie wysłane dla kontekstu), a ten margines ląduje
w kafelku; przycinać do czerwonej ramki, z przełącznikiem. Nic nie jest zacommitowane (commit robi orkiestrator).

## Co się działo przed zmianą (sprawdzone na żywo, lane 1, ZZ-ultra, test seam, zero zapytań)

Komentarz w kodzie mówił prawdę tylko częściowo: `tileRaster` wycina zaznaczenie, ALE od W9 domyślnie włączone
„Powiększ kafelek o zmiany poza obrysem” (`expand: true`) porównuje wynik z wysłanym obrazem i powiększa prostokąt
kafelka o wszystko, co model zmienił poza ramką. Prawdziwy model zawsze przerysowuje cały obraz (przesunięcie o kilka
px, inna barwa), więc analiza widzi „zmiany” wszędzie i kafelek rośnie prawie do całego wysłanego otoczenia.
Pomiar (zaznaczenie 800×600 przy 3000,5000, otoczenie 2× = 1600×1200):
- „wierny” wynik (mapa bez zmian poza ramką): kafelek 800×600, bez powiększenia;
- ten sam wynik przesunięty o 3 px (jak robią modele): kafelek **1359×1096** (lewo +159, góra +300 = do brzegu
  otoczenia, prawo +400 = do brzegu, dół +196); z lekką zmianą barwy 1359×1109.

Gdzie ten powiększony obraz trafia: podgląd na mapie w oknie wersji (pomarańczowa ramka na prawie całe otoczenie,
zrzut `01-before-shifted-result-grows.jpg`), plik kafelka w `ai-image-gen/tiles/<scena>/` (rozmiar powiększonego
prostokąta) i dokument Tile (x/y/width/height powiększone). Nie trafia nigdzie indziej: log wywołań nie przechowuje
obrazów, historia/„Cofnij” modułu nie obejmuje kafelków (kafelek ma tylko cofanie Foundry na warstwie Tiles),
Pracownia pokazuje kafelek tylko jako zadanie. Partia (Batch) nigdy nie powiększała (zawsze cięła do zaznaczenia).
„Margines, który leci do reference” = otoczenie wysyłane modelowi jako kontekst; to ono wracało w kafelku.

## Co zmienione (pliki)

- `scripts/tile/tile-core.mjs` (czyste):
  - opcje okna: `crop` (domyślnie WŁ., zastępuje klucz W9 `expand`, stare zapisy `expand` ignorowane, bo właściciel
    zmienił domyślne), `guide` (domyślnie WŁ.), `brush` (`s`/`m`/`l`);
  - `GUIDE_COLOR` (#0000ff), `GUIDE_BRUSHES` (4/10/22 px ekranu), limity szkicu, `GUIDE_PROMPT` (angielskie zdanie);
  - `DEFAULT_TILE_PROMPT` ma `{guide}` zaraz po zdaniu z opisem; poprzedni domyślny (W9) dopisany do
    `LEGACY_TILE_PROMPTS`, więc zapisany niezmieniony szablon przechodzi na nowy; własny szablon bez `{guide}` dostaje
    zdanie na końcu (`renderTilePrompt`); bez szkicu prompt jest słowo w słowo taki jak w W9;
  - kreski: `normalizeStrokes`, `strokeTouchesRect`, `strokesIn`, `guideUsed`, `translateStrokes`, `strokesToImage`;
    przycięcie: `tileRectFor`.
- `scripts/tile/tile-draw.mjs`: w pasku HUD tryby „Prostokąt / Szkic” (Szkic dopiero przy gotowym prostokącie),
  grubość pędzla (3 kropki, zapamiętana), „Cofnij ostatnią kreskę”, „Wyczyść szkic”. LPM w trybie Szkic rysuje
  niebieskie kreski w px sceny, widoczne tylko w prostokącie (maska); kreska cała poza prostokątem nie zostaje;
  przesunięcie prostokąta przesuwa szkic. Bez nowych skrótów klawiszowych (brak konfliktu z Foundry). Pasek ma teraz
  dwa rzędy (przyciski, pod nimi podpowiedź). Poprawka z testu na żywo: klik na mapie zdejmuje fokus z przycisku HUD,
  inaczej Enter po „Cofnij” cofał kolejną kreskę zamiast przejść dalej.
- `scripts/tile/tile-image.mjs`: `outlinedImage(..., guide)` rysuje kreski (przycięte do zaznaczenia) pod czerwonym
  obrysem; `drawStrokes`.
- `scripts/tile/tile-flow.mjs`: zadanie trzyma wycinek (`capture`), `composeSend` składa obraz (obrys + szkic przy
  `guide`), `setJobGuide` (przełącznik / nowe kreski bez ponownego renderu), prompt z `GUIDE_PROMPT` tylko gdy szkic
  idzie; `processCandidate(job, blob, {crop})` zawsze mierzy zmiany (W9), prostokąt z `tileRectFor`;
  `setCandidateCrop` przelicza ten sam wynik z/bez przycięcia (pamięć obu wersji, bez nowego zapytania).
- `scripts/tile/tile-app.mjs` + `templates/tile-dialog.hbs`: wiersz szkicu pod podglądem: przełącznik „Użyj niebieskiego
  szkicu jako wskazówki” (zapamiętany; wyłączony, gdy brak kresek), stan („Kreski: N, wysyłane z obrazem” /
  „niewysyłane” / „Bez szkicu…”), „Narysuj szkic” / „Popraw szkic” (powrót na mapę w trybie Szkic, prostokąt, kreski
  i OPIS zostają; „Zmień prostokąt” też zachowuje teraz opis), gumka „Wyczyść szkic”. Stary checkbox W9 „Powiększ
  kafelek…” usunięty z tego okna.
- `scripts/tile/tile-app.mjs` + `templates/tile-review.hbs`: w oknie wersji checkbox „Przytnij do czerwonej ramki”
  (Teraz; zapamiętany); przełączenie przelicza wszystkie wersje z tych samych wyników, podgląd na mapie i plik idą
  za wyborem; przy przycięciu karta pokazuje „Zmiany poza ramką” (podpowiedź: odznacz, żeby je objąć), bez przycięcia
  jak dotąd „Powiększony: w×h px”. „Powtórz” używa bieżącego wyboru.
- `styles/module.css`: wiersz szkicu, próbka koloru, tryby/kropki pędzla w HUD (niebieskie wyróżnienie trybu Szkic),
  checkbox przycięcia; HUD w dwóch rzędach.
- `lang/en.json`, `lang/pl.json`: 25 nowych kluczy (oba języki), zmienione `Tile.Hint.rect`, `Tile.ExpandedHint`;
  usunięte nieużywane `Tile.Expand`, `Tile.ExpandHint`.
- Testy: nowy `dev/test-ai-tile-guide.mjs` (10: kreski, przecięcia, przełącznik, skalowanie na obraz, minimalna
  grubość, `tileRectFor`, prompt z/bez szkicu i z własnym szablonem, migracja szablonu W9, ten sam prompt + jeden
  obraz u OpenAI/Gemini/OpenRouter z atrapą fetch i fałszywymi kluczami); zaktualizowane `test-ai-tile-core.mjs`
  (opcje) i `test-ai-tile-requests.mjs` (kontrakty: obraz z wycinka + szkic, crop, okno wersji, klucze lang, brak
  nowych skrótów). Wszystkie 61 `node dev/test-*.mjs`: exit 0.

## Prompt (angielski, ten sam dla wszystkich dostawców)

Wstawiany zaraz po „Edit ONLY the area inside the red rectangle: {description}.”:
> Inside the red rectangle the user drew a rough sketch with solid pure-blue lines. The blue lines are not part of the
> map: treat them as a guide to the shape, position, size and direction of what to create there, together with the
> description, and draw it as a real part of the map in its own art style. Do not copy the lines literally and do not
> leave any blue sketch lines in the result.

Wszyscy trzej dostawcy dostają ten sam jeden obraz (Teraz: `editImage`, Batch: jedyny ref) i ten sam tekst, więc
nie ma nic zależnego od dostawcy.

## Sprawdzone na żywo (lane 1, `http://127.0.0.11:30001`, MG „claude”, świat invincible, scena ZZ-ultra)

Bez płatnych zapytań: fałszywy klucz tylko w pamięci karty (`configureVault`), każdy fetch do openai / googleapis /
openrouter / anthropic blokowany (lista zablokowanych na końcu pusta = nic nawet nie próbowało wyjść), wyniki modelu
z test seamu `tileTestHooks.execute` (mapa przerysowana z przesunięciem 3 px + namalowane drzwi).
- Rysowanie prawdziwą myszą: prostokąt, tryb Szkic, drzwi z 3 kresek + klamka (kropka), kreska poza prostokątem
  odrzucona (4 kreski zostały), maska na mapie (`02-map-sketch-door.jpg`).
- Okno (EN): podgląd z niebieskimi drzwiami i czerwoną ramką, stan „Strokes: 4, sent with the picture”
  (`03-dialog-sketch-en.jpg`). Obraz zapytania zapisany i obejrzany: `04-request-image-sketch.png` (1600×1200: mapa,
  niebieskie drzwi + klamka tylko w ramce, czerwona ramka), prompt: `04-request-prompt-sketch.txt`.
- Przełącznik szkicu wył.: 0 niebieskich pikseli na obrazie, prompt bez „blue”, zapisane `guide: false`, tekst
  „not sent”; wł. z powrotem: szkic wraca.
- Generuj: seam dostał dokładnie `job.sendBlob` (ten obraz), 1 wersję, 0 dodatkowych refów, prompt ze zdaniem.
  Okno wersji, przycięcie WŁ. (domyślnie): kandydat 800×600 = zaznaczenie, plik 800×600, karta „Changes outside the
  frame” (analiza dałaby 1155×905) (`05-review-crop-on.jpg`). Odznaczenie: 1155×905, podgląd na mapie i sprite
  1155×905, „Expanded: 1155×905 px”, zapisane `crop: false` (`06-review-crop-off-grows.jpg`). Zaznaczenie z powrotem:
  800×600. „Again”: druga wersja też przycięta.
- Akceptuj: Tile 800×600 w miejscu zaznaczenia (x/y 3400,5300 = środek, kotwica 0,5), ukryty, plik webp 800×600 —
  obejrzany (`07-saved-tile-cropped.jpg`: tylko obszar ramki, drzwi, miękka krawędź). Historia Foundry: wpis
  „create”; `canvas.tiles.undoHistory()` usunął kafelek, okno pokazało „The pasted tile is no longer on its scene”.
- Okno po polsku (`core.language` = pl na czas testu, potem z powrotem en): okno ze szkicem (`08-dialog-sketch-pl.jpg`),
  „Popraw szkic” -> mapa w trybie Szkic z 4 kreskami (`09-map-sketch-edit-pl.jpg`), pędzel „Gruby” zapamiętany
  (`brush: "l"` po przeładowaniu), Cofnij kreskę, nowa gruba kreska (próg), Enter -> okno z opisem zachowanym
  i 5 kreskami (`10-dialog-edited-sketch-pl.jpg`); „Wyczyść szkic” -> 0 kresek, checkbox wyłączony, prompt bez szkicu,
  przycisk „Narysuj szkic”; okno wersji PL z „Przytnij do czerwonej ramki” (`11-review-crop-pl.jpg`).
- Po teście: kafelek cofnięty, plik testowy z lane skasowany, karta zamknięta, serwer lane 1 zatrzymany, lease i slot
  oddane. Zapis `tileOptions` w kopii świata na lane 1 został `{crop: true, guide: true, brush: "l"}` (świat testowy).

## Tylko testami / NIESPRAWDZONE

- Prawdziwy model (płatny): czy modele faktycznie kierują się niebieskim szkicem i usuwają kreski (gpt-image, Gemini,
  OpenRouter) — nie sprawdzone; zdanie jest napisane ogólnie, ale skuteczność nieznana. Szkic na mapie w niebieskich
  tonach (ta scena) jest nadal czytelny dla oka, czy dla modelu — nieznane.
- Gemini / OpenRouter: tylko node (atrapa fetch: ten sam prompt i jeden obraz); na żywo tylko typ OpenAI.
- Batch ze szkicem: tylko kontrakt źródła (ref = ten sam `sendBlob`, ten sam prompt); nie wysyłałem partii.
- Batch a przycinanie: partia nadal ZAWSZE tnie do ramki (jak przed zmianą); przełącznika tam nie ma (wynik partii
  jest od razu zapisany, a analiza zmian potrzebuje wysłanego obrazu, którego rekord nie trzyma).
- Widok gracza bez zmian (szkic i przełączniki są tylko w oknach MG); nie oglądany.
- Uboczne (nie moje, bez zmian): po przeładowaniu karty w ukrytym panelu wycinek raz wyszedł metodą „tło + kafelki
  z plików” zamiast renderu płótna (render wyglądał na pusty) — zachowanie awaryjne z W7, działało poprawnie.

## Decyzje tymczasowe (do potwierdzenia przez właściciela)

1. Przycinanie domyślnie WŁ. (prośba: „przycinajmy”), przełącznik w oknie wersji, nie w oknie promptu: tam widać
   wynik, a przełączenie nic nie kosztuje (te same wyniki). Stary checkbox „Powiększ kafelek…” zniknął z okna promptu
   (to ten sam wybór, odwrócony). Zapisane `expand` ze starszych ustawień nie przenosi się.
2. Szkic rysowany na mapie (w kroku rysowania prostokąta, jak w prośbie), nie na podglądzie w oknie; w oknie tylko
   przełącznik, stan, „Popraw szkic”, gumka.
3. Kolor czysty niebieski #0000ff (zdanie w prompcie mówi „pure-blue”), kreski tylko w ramce (poza nią przycinane).
4. Grubości pędzla w px ekranu (4/10/22), więc kreska wygląda tak samo przy każdym zoomie; na obrazie najmniej 2 px.
5. Przełącznik szkicu domyślnie WŁ. i zapamiętany; bez kresek nie ma czego wysłać (checkbox nieaktywny).
6. Szkic nie jest zapisywany na stałe (żyje w oknie i przy powrocie na mapę); nowy kafelek zaczyna bez szkicu.
