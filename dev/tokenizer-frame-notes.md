# Ramka Tokenizera na wygenerowanych tokenach + paralaksa pod ramką (2026-11-29)

Prośba właściciela: token z ai-gen wygląda jak portret; wrzucać go od razu w ramkę Tokenizera, zachowując paralaksę pod spodem, najlepiej z ramką powyżej.

## Czy się da: tak
- Tokenizer 5.0.3 ma publiczne API `game.modules.get("vtta-tokenizer").api.autoToken(actor, options)`: składa token swoimi ustawieniami (maska, ramka wg typu i nastawienia, przesunięcie, rozmiar, format) i zapisuje plik; `updateActor: false` = nic nie zapisuje w aktorze, zwraca ścieżkę.
- Ramka jest wtopiona w plik, więc sama mapa głębi tego pliku nie wystarczy. Paralaksa tokenu (filtr PIXI na meshu) dostaje trzy rzeczy z flagi: mapę głębi obrazu BEZ ramki czytaną przez układ Tokenizera (skala + przesunięcie, token uv -> uv obrazu), obraz bez ramki (to, co jest pod ramką) i alfę pliku ramki. Ramka jest składana z powrotem NAD przesuniętą postacią, nieruchoma (wzór: wejście = ramka·fa + obraz·(1 - fa), więc podmieniamy tylko obraz; miękki cień ramki zostaje).
- Osobna warstwa (osobny obiekt PIXI nad tokenem) odpadła: wszystko, co jest dzieckiem meshu, dostałoby ten sam filtr, a obiekt obok tokenu musiałby sam powtarzać widoczność, ukrycie, przezroczystość, sortowanie itd. Kompozycja w filtrze daje to samo bez tych kosztów; alfa wyjścia = alfa wejścia jak dotąd.

## Co zbudowane
- `scripts/parallax/token-frame-core.mjs` (czyste): układ Tokenizera (przepisany z jego kodu, sprawdzony testem z dosłownie przepisanymi krokami Tokenizera i na żywo), wybór ramki jak w Tokenizerze, flaga `tokenFrame`, kontrola na żywo.
- `scripts/parallax/token-frame.mjs`: ustawienie świata `tokenizerFrame` (domyślnie wł.), wywołanie `autoToken`, kontrola zgodności pliku z układem (średnia różnica kolorów poza ramką ≤ 0,06, min. 5% pikseli), flaga.
- `scripts/history.mjs` `applyTargets`: cele tokenu (prototyp + postawiony token) dostają plik z ramką + flagę w jednym update (historia/cofanie bez zmian), portret zawsze sam obraz. Jedno wywołanie Tokenizera na zastosowanie. Działa dla Teraz, partii i wyboru wersji (wszystkie idą przez `applyTargets`).
- `token-core.mjs`: wariant shadera `TOKEN_FS_FRAMED` (`#define FRAMED`); tokeny bez ramki dostają ten sam program co przedtem (czas kompilacji bez zmian).
- `token-parallax.mjs`: flaga -> mapa głębi obrazu bez ramki, tekstury obrazu i ramki (pamięć podręczna tekstur Foundry), program kompilowany i tekstury wgrywane przy wczytaniu widoku, nie w pierwszej klatce ruchu; przycisk HUD "Generuj głębię" na tokenie z ramką otwiera obraz bez ramki.

## Decyzje tymczasowe (do potwierdzenia przez właściciela)
1. Ustawienie `tokenizerFrame` domyślnie WŁĄCZONE (prośba brzmiała "od razu"). Bez Tokenizera nic się nie zmienia.
2. Plik z ramką trafia do folderu wygenerowanego obrazu (ai-image-gen/...), nie do folderu Tokenizera; nazwa Tokenizera + znacznik czasu (`<nazwa>.Token.<czas>.webp`), więc każde zastosowanie to nowy plik i Historia/Cofnij działają.
3. Gdy plik z ramką nie zgadza się z wyliczonym układem (np. inna wersja Tokenizera) albo Tokenizer zawiedzie: token dostaje SAM obraz (bez ramki), jedno ostrzeżenie na stronę + szczegóły w konsoli. Powód: przy błędzie wczytania Tokenizer potrafi po cichu złożyć domyślny token (mystery man).
4. Portret nigdy nie dostaje ramki (także przy celu "Oba").
5. Wybór ramki: domyślna ramka automatu Tokenizera (pc/npc wg typu, wrogi/neutralny wg nastawienia, albo ramka do barwienia). Ramka z innego źródła niż Data (S3, Forge) = depth i obraz pod ramką działają, ale ramka nie jest dorysowywana nad ruchem (porusza się razem z postacią).
6. Nieaktualna flaga (po cofnięciu albo innym obrazie) nie jest czyszczona, tylko ignorowana (porównanie ścieżki z bieżącym obrazem tokenu).

## Wydajność (lane 8, RTX 3070 Ti, ANGLE D3D11, panel ukryty: ticker pchany ręcznie)
- CPU na klatkę: bez zmian (ustawienie ramki raz przy wczytaniu; własny CPU filtra ok. 0,02-0,1 ms/klatkę jak przedtem).
- GPU: przebieg filtra tokenu z ramką ok. +0,1 ms wobec tokenu bez ramki przy tokenie ok. 512 px na ekranie (pomiar całej klatki, szum ±0,1 ms). Budżet 6,06 ms.
- Zimny start: kompilacja programu z ramką 90-135 ms (bez ramki 62-67 ms, jak przed zmianą: osobny program). Robiona przy wczytaniu widoku tokenu (wejście na scenę / nowy token), nie w pierwszej klatce przechylenia; wcześniej (kompilacja w pierwszym przebiegu) strażnik klatek raz wyłączył paralaksę ("slow", 8,7 ms średnio na 30 klatek) w ukrytym panelu.

## Niezweryfikowane
- Płynność w widocznej karcie przy 165 Hz (panel był ukryty; liczby GPU z timer query).
- Gracz (Test Gracz 1) oglądający token z ramką (flaga i pliki są czytelne dla wszystkich, ale nie oglądane na żywo).
- Ramki barwione (frame-tint), maski Tokenizera (`add-mask-default`), "crop", inne przesunięcia: tylko testy węzłowe (układ zgodny z przepisanym kodem Tokenizera); na żywo tylko domyślne ustawienia (400 px, -35, ramka npc).
- Prawdziwe generowanie (użyty gotowy obraz + prawdziwa mapa głębi Szarej Wampirzycy przycięta do kwadratu, 512 px).
- Kolor obrazu pod ramką nie dostaje odcienia tokenu (tint) Foundry: widać to tylko w paśmie cienia ramki przy zabarwionym tokenie.
- Eksmisja tekstur z pamięci podręcznej Foundry przy dużym zużyciu (filtr trzyma referencję do tekstury obrazu i ramki z tej pamięci).
