# Menu na portrecie (2026-11-29)

Jedno wejście AI na arkuszach (Actor, Item, Macro): ikonka różdżki na portrecie otwiera małe menu:
Generuj obraz, Upscale, Generuj głębię, Pokaż paralaksę, Historia. Każda pozycja pokazuje się na tych samych
zasadach co dawne osobne przyciski (wszystko tylko dla MG).

## Co usunięto
- osobne przyciski przy portrecie: głębia, historia, paralaksa (i przycisk Upscale, który dodawał agent Upscale),
- widoczna ikonka obrazka w pasku tytułu arkusza,
- „Generuj obraz AI” i „Generuj głębię (portret)” w menu trzech kropek (także przyciski nagłówka arkuszy v1).

Zostały (to nie arkusz): przycisk w HUD tokena, „Generuj obraz” w menu kontekstowym katalogów, przycisk „Otwórz w kreatorze”
(robot) w nagłówku arkusza — to kreator postaci, nie obraz.

## Błąd „wjeżdżania” ikonki
Przyczyna: rdzeń Foundry ma `button { transition: 0.5s }` (wszystkie właściwości). Ikonka była ustawiana przez `left/top`
liczone z `getBoundingClientRect`, więc każda zmiana pozycji animowała się przez pół sekundy od lewego górnego rogu.
Do tego prostokąty są po transformacjach: przy otwieraniu okna i przy paralaksie portretu plus-ultra (`translate + scale(1.07)`
na obrazku) pozycja zmieniała się klatka po klatce. Poprawka: pozycja liczona z `offsetLeft/offsetTop` (piksele układu,
bez transformacji), przejście tylko dla `opacity` i kolorów, ikonka niewidoczna, dopóki nie dostanie miejsca.

## Widoczność
- myszka nad portretem (sprawdzane po pozycji kursora, więc nakładki na obrazku nie przeszkadzają) albo nad ikonką,
- fokus z klawiatury (`:focus-visible`), otwarte menu,
- ekrany dotykowe (`hover: none`): zawsze widoczna.
Menu: strzałki, Home/End, Escape (fokus wraca na ikonkę), Tab zamyka. Menu jest popoverem (warstwa górna), kolory jak
menu kontekstowe rdzenia (jasny wariant przy jasnym motywie).

## Decyzje tymczasowe (do potwierdzenia)
1. „Generuj głębię”: na arkuszach postaci zawsze (jak dawna pozycja w menu trzech kropek), na innych tylko gdy typ ma
   włączoną głębię (jak dawny przycisk). Stara zasada z obu miejsc zachowana.
2. Arkusz bez znalezionego portretu: ta sama ikonka z menu w pasku tytułu (jedyna droga do akcji). Nie widziałem
   na żywo takiego arkusza.
3. Ikonka w prawym dolnym rogu portretu (jak wcześniej), 26 px.
4. Dymek ikonki: „Obraz AI”.
5. Klucze `AIIMG.PortraitParallax.Generate`, `AIIMG.GenUi.HeaderShort`, `AIIMG.DepthRun.Button`, `AIIMG.Sheet.Generate` zostały
   w plikach językowych (używane w innych miejscach albo w testach).
6. Inne moduły / części modułu mogą dodać pozycję: `api.portraitMenu.register({ id, order, icon, label, visible, run })`
   (kolejność: obraz 10, upscale 20, głębia 30, paralaksa 40, historia 50).

## Sprawdzone
- testy node: `dev/test-portrait-menu.mjs` (13) + cała reszta `dev/test-*.mjs`,
- na żywo, linia 2, świat invincible, arkusz plus-ultra: ikonka pojawia się w miejscu (bez ruchu), każda z 5 pozycji otwiera
  swoje okno, klawiatura działa, menu trzech kropek bez naszych pozycji, arkusz przedmiotu ma ikonkę; Test Gracz 1 nie
  widzi ikonki ani pozycji (jak dotąd),
- film: `dev/videos/portrait-menu/portrait-menu.webm` + `portrait-menu-strip.jpg`.

## Niesprawdzone
- dotyk na prawdziwym urządzeniu, arkusze v1 (np. stonetop), okna odłączone (detached), jasny motyw menu,
- arkusz bez portretu (wariant w pasku tytułu).
