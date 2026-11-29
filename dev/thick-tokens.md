# Grube tokeny („żetony”) — 2026-11-29

Prośba właściciela: „Czy tokeny mogą nie być płaskie? Tylko jak żetony. Weź pod uwagę, że mamy paralaksę już na portretach w
środku, ale może cały token może być grubszy.”

## Podejście (wybrane po prototypie)

Porównane na prototypie CPU (ten sam algorytm co shader, prawdziwy token z ramką Tokenizera i kwadratowy portret na mapie
industrial-yard; arkusz w `dev/videos/thick-tokens/prototype.jpg`):

- **A (wybrane): jeden przebieg z sylwetki tokenu.** Pod tokenem jeden czworokąt; shader „maszeruje” sylwetkę alfy tokenu
  wzdłuż wektora krawędzi D (od górnej ścianki do dolnej). Piksel jest na boku, jeśli sylwetka przesunięta o D·s go przykrywa
  (s ∈ [0, 1]); pierwsze s to wysokość na boku, kolor z obrzeża sylwetki (metal ramki Tokenizera, brzeg kwadratowego obrazka),
  przyciemniony, cieniowanie jak walec (ścianki zwrócone do widza jaśniejsze) i cienka jasna faza przy górze. Pod spodem miękki
  cień (9 próbek sylwetki) w miejscu dolnej ścianki plus mały uskok w prawo-dół. Czyta się jak prawdziwy żeton (kamienny bok
  przy ramce, „blok” przy kwadracie).
- B (odrzucone): stos przyciemnionych kopii obrazka. Bok wygląda jak czarny plastik, schodki przy grubszym boku, nadrysowanie
  K× całej powierzchni tokenu, bez cieniowania od normalnej.
- Filtr na samym tokenie (rozszerzenie filtra ai-gen): odrzucone, bo bok wychodzi POZA sylwetkę tokenu, a filtr ai-gen celowo
  zostawia alfę bez zmian (pustka/ERASE, trafienia myszą, zaznaczenie); poza tym tokeny bez mapy głębi nie mają żadnego filtra.

## Co jest zbudowane

- Moduł-właściciel: **moinens-ai-gen** (`scripts/parallax/token-coin-core.mjs` czyste reguły + GLSL, `token-coin.mjs` strona
  Foundry; podpięte w `token-parallax.mjs`). moinens-map-parallax dostał tylko nowe pole API `tokenLean(token)` (miękkie
  połączenie: żaden moduł nie wymaga drugiego).
- W grupie primary jedna warstwa (zwykły `PIXI.Container`) na każdą wysokość (elevation) tokenów, posortowana tuż POD tokenami
  tej wysokości (ta sama wysokość i warstwa sortowania, najniższe `sort`): najpierw wszystkie boki i cienie, potem tokeny.
  Sąsiednie tokeny: górna ścianka bliższego tokenu zakrywa bok dalszego, jak na stole.
- Rysowanie własnym małym batch rendererem (PIXI 7 BatchRenderer z dodatkowym blokiem na wierzchołek): 1 wywołanie rysowania
  na 4 różne obrazki tokenów, bez filtra, bez tekstury pośredniej. Obrazek tokenu, jego filtry (pochylenie ai-gen, ramka),
  przebieg pustki i obszar klikania bez zmian.
- Wszystko czytane w czasie renderu z macierzy świata siatki tokenu: sztywne przesunięcie map-parallax, uniesienie moinen-maps,
  obrót, lustro i skala tekstury wchodzą same.
- Wektor kamery V (koło jednostkowe, ekran): `moinens-map-parallax api.tokenLean(token)` gdy ten moduł działa (bok po stronie
  środka ekranu, jak ściany na mapie), w przeciwnym razie własne wygładzone pochylenie ai-gen tego tokenu (tylko tokeny z mapą
  głębi i włączoną paralaksą tokenów na scenie), inaczej 0. D = T·(REST − V), T = grubość × krótszy bok tokenu na ekranie,
  REST = (0; 0,55): w spoczynku bok widać u dołu (lekki widok „z południa”, jak zdjęcie żetonu na stole).
- Program shadera linkowany w tle (KHR_parallel_shader_compile, wzór gl-warm z map-parallax) zanim pierwszy żeton się narysuje;
  potem wszystkie żetony wchodzą łagodnie (0,4 s).
- Pomijane: dynamiczny pierścień tokenu (sylwetka nie jest z tekstury), niewidzialne tokeny (filtr niewidzialności Foundry),
  ukryte / nierenderowane siatki, tokeny z grubością < 0,75 px na ekranie, czworokąty poza ekranem.
- Ustawienia: świat **„Grube tokeny”** (`tokenThickness`: wył. / cienkie 4,5 % / średnie 7 % / grube 10 %, domyślnie średnie),
  klient **„Płaskie tokeny u mnie”** (`tokenThicknessOff`). Teksty en + pl.
- API do sprawdzeń: `game.modules.get("moinens-ai-gen").api.parallax.tokens.coins` → `status()`, `setHold(on)`,
  `setOverride({x, y} | null)`, `resetStats()`.

## Decyzje tymczasowe (czekają na właściciela)

1. **Wygląd A** (bok z koloru obrzeża + cieniowanie walca + miękki cień), nie stos kopii.
2. **Domyślnie włączone, średnie (7 % krótszego boku)** we wszystkich światach z ai-gen; gracz może wyłączyć u siebie.
3. **Bok w spoczynku u dołu** (REST 0,55·T): bez tego token w środku ekranu wyglądałby płasko. Kamera map-parallax dokłada
   do tego wychylenie (do 1·T), więc u dołu ekranu bok prawie znika, u góry jest najgrubszy.
4. **Wychylenie znormalizowane, nie fizyczne**: prawdziwa grubość żetonu (0,07 pola) przy modelu wysokości map-parallax dałaby
   bok ~1 px. Bierzemy kierunek i względną siłę pochylenia mapy (0 w środku, 1 przy limicie) razy T.
5. **Gdy działa map-parallax, wygrywa jej kamera**; pochylenie ai-gen (obrazek w środku) wtedy nie rusza boku.
6. **Tokeny bez mapy głębi bez map-parallax**: stoją w spoczynku (nie liczymy dla nich pochylenia z kursora/kamery).
7. **Kolejność rysowania**: wszystkie boki danej wysokości pod wszystkimi tokenami tej wysokości (tani, jeden batch).
   Nakładające się tokeny na tej samej wysokości: bok górnego nie przykryje dolnego tokenu (rzadkie, fizycznie i tak zasłonięte).
8. **Pierścień dynamiczny Foundry pominięty** (v1).
9. **Cień z lewej-góry światła** (stały uskok w prawo-dół), nie od światła z kursora map-parallax.
10. Drugi widoczny przełącznik klienta w ustawieniach ai-gen (test W5-F pozwala teraz na dwa: wyłączniki efektów paralaksy i
    grubych tokenów).

## Weryfikacja

Testy: `dev/test-token-coin.mjs` 9/9; wszystkie `dev/test-*.mjs` ai-gen przechodzą (test-migrate-id dopuszcza teraz drugie widoczne ustawienie klienta `tokenThicknessOff`); map-parallax `node dev/run-tests.mjs` przechodzi (nowy test „lean unit”).

Na żywo (lane 8, świat invincible, chrome-headless-shell, ANGLE D3D11, RTX 3070 Ti, 1600x900):
- MG: żetony gotowe, shader linkowany w tle (KHR_parallel_shader_compile) 354–383 ms, bez zacięcia klatki; wzór klatek przy zimnym wczytaniu taki sam z żetonami i bez.
- Gracz Test Gracz 1: żetony widoczne i gotowe (link w tle 713 ms), ta sama grubość na scenie The Warehouse.
- Kierunek boku z Map Parallax: boki ku środkowi ekranu, idą z kamerą. Z samym pochyleniem ai-gen (Map Parallax odłączony) bok idzie za effLook tokenu z głębią; token bez głębi stoi w pozycji spoczynkowej (bok w dół).
- Wydajność (dodatek samych żetonów): 30 tokenów GPU med 0,049 / p95 0,083 ms, CPU 0,03 ms; 100 tokenów GPU med 0,100 / p95 0,148 ms, CPU 0,09 ms. Budżet 6,06 ms.
- Film: `dev/videos/thick-tokens/thick-tokens.webm` + `thick-tokens_strip.jpg` (ramka Tokenizera i kwadrat, z głębią i bez, kamera Map Parallax, płaskie vs grube, zbliżenie, samo pochylenie ai-gen).

Niesprawdzone: 165 Hz na prawdziwym monitorze (mierzone w headless), GTX 1080, Firefox/Safari; nakładające się tokeny (cień/bok jednego na drugim w tej samej warstwie elewacji); tokeny z dynamicznym pierścieniem v14 są pomijane (zostają płaskie).
