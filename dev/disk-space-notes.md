# Miejsce na dysku: kafle upscale i wycięcia (2026-12-01, D190-D196)

Zlecenie właściciela (zatwierdzone): kafle upscale zostawały na zawsze (~9 MB każdy, PNG bajty dostawcy), wycięcia
były bezstratnym PNG (1-1,7 MB). Testy: `node dev/test-disk-space.mjs` (14). Żywy test: `dev/upscale/tile-cleanup-live.mjs`
(tor 2, świat `invincible`, bez dostawcy: „model tożsamości” = kafel wejściowy workera).

## Decyzje

- **D190** Foundry nie ma API do kasowania plików z przeglądarki (FilePicker: tylko browse / upload / createDirectory;
  serwer nie ma takiej trasy). Prawdziwe skasowanie jest niemożliwe bez dostępu do dysku. Uczciwa alternatywa:
  **nagrobek** — kafel nadpisany plikiem 1×1 px tej samej nazwy i tego samego typu (PNG 70 B, wzorzec TOMB z moinen-maps
  `net/stream.mjs`; WebP / JPEG z OffscreenCanvas), upload z `optimized: true` (local-media-optimizer go nie przerabia).
  Zostaje nazwa pliku i folder zadania, znikają megabajty. `save-image.mjs`: `tombstoneFile`, `tombBlob`, `fileBytes` (HEAD).
- **D190** Kiedy zadanie jest „zakończone”: gdy MG weźmie wynik (`useResult`, „Użyj jako mapy” / krok potoku). Do tego
  momentu kafle zostają, bo okno pozwala skleić ponownie z inną blokadą kolorów / wyrównaniem (darmowe, bez API).
  Przed nagrobkiem sprawdzane jest, że plik wyniku jest na serwerze (HEAD, większy niż nagrobek); inaczej nic.
- **D191** Rekord zadania zostaje (wynik, original, applied, paths, statusy) + `tilesCleared: true`, `tilesClearedAt`.
  Ścieżki kafli w rekordzie nie są usuwane (nic ich nie czyta poza sklejaniem); `stitchJob` odmawia przy `tilesCleared`
  (komunikat `AIIMG.Upscale.ErrTilesCleared`), okno chowa „Sklej” i pokazuje notkę `AIIMG.Upscale.TilesCleared`.
  „Przywróć oryginał” i ponowne „Użyj” działają dalej (potrzebują tylko pliku wyniku).
- **D191** Nowe zadanie zastępujące **sklejone** (startJob) i „Porzuć zadanie” na **sklejonym** = nagrobki dla jego
  kafli (rekord i tak znika, sklejenie nie jest już możliwe). Zadanie **niezakończone** (bez wyniku: przerwane, z błędem,
  kafle w batchu) — kafle zostają zawsze, także po porzuceniu (zapłacone; decyzja właściciela, patrz pytania).
- **D192** Stare zakończone zadania (sprzed D190, np. `Data/ai-image-gen/upscale/scene-industrial-yard/`: 73 MB):
  sprzątanie przy następnym otwarciu okna Upscale / kroku potoku dla tego celu (`prepareUpscale` → `sweepTiles`, w tle,
  raz na folder na wczytanie strony, tylko MG): (1) bieżący rekord celu zastosowany i z kaflami → nagrobki + `tilesCleared`;
  (2) foldery zadań w folderze upscale celu, których **żaden** rekord w świecie nie wskazuje (sceny + ich tokeny i
  kafelki, aktorzy, przedmioty, makra), a ich plik wyniku istnieje (`…-x<skala>-<8 znaków jobId>-<czas>.webp`) → nagrobki.
  Bez wyniku = nie ruszane. Nazwa obrazu tak długa, że slug (48 znaków) uciął id → zadanie uznane za niezakończone.
  Bez osobnego przycisku: wystarczy otworzyć okno Upscale tej sceny.
- **D193** Rekord wskazywany przez INNY dokument (ten sam slug nazwy = ten sam folder) nie jest czyszczony z cudzego
  okna: robi to dopiero jego własne okno (żeby `tilesCleared` trafiło do właściwego rekordu).
- **D194** Kompendia nie są przeszukiwane przy budowie listy rekordów (koszt); dokument z kompendium z zadaniem upscale
  sklejonym, ale nieużytym, którego nazwa daje ten sam folder co dokument świata, straciłby możliwość ponownego
  sklejenia. Uznane za pomijalne.
- **D195** Wycięcie zapisywane jako **WebP stratny, jakość 0,95** (Chromium: kolor stratny, kanał alfa kodowany
  bezstratnie). Fallback: bezstratny PNG, gdy przeglądarka nie zakoduje WebP (np. bok > 16383 px). Stare PNG działają
  bez zmian (wszystkie miejsca czytają plik przez Image / createImageBitmap / loadBitmap, żadne nie zakłada `.png`).
- **D196** Mapy głębi bez zmian: 16-bit PNG (`encodePng` colorType 0, bitDepth 16), `skipOptimize: true`.

## Pomiar wycięć (tor 2, Chromium panelu; 3 prawdziwe wycięcia ToonOut z `ai-image-gen/invincible/actor-superhero`, kopie)

Rozmiar (bajty) i błąd względem oryginalnego PNG (piksele prostej alfy z dekodera PNG modułu). Alfa porównana dwoma
dekoderami: przeglądarka (createImageBitmap → canvas) i Pillow 12 (niezależnie). „Widoczny” = kolor złożony na szarym
128 (to, co widać), 0-255, tylko piksele figury (alfa > 0).

| plik | PNG | WebP 1 (bezstratny) | WebP 0,95 | WebP 0,92 |
|---|---|---|---|---|
| allen-the-alien 1024×1536 | 1 820 909 | 1 255 716 (69 %) | 310 234 (17,0 %) | 288 884 (15,9 %) |
| atom-eve 1024×1024 | 1 082 000 | 779 326 (72 %) | 200 884 (18,6 %) | 177 846 (16,4 %) |
| cecil-stedman 1024×1536 | 1 350 294 | 900 264 (66,7 %) | 249 912 (18,5 %) | 217 896 (16,1 %) |

- Alfa: **max 0, średnio 0** we wszystkich wariantach (przeglądarka i Pillow).
- Widoczny kolor, 0,95: średnio 0,68-0,91, p99 4-5, p99,9 6-6,9, max 9,9-16,3; PSNR 45,4-47,1 dB.
  0,92: średnio 0,87-1,18, max 12,5-17,3. Bezstratny: max 1 (zaokrąglenie premultiplikacji canvasu = tyle samo,
  co ten sam PNG odczytany przez canvas).
- Okiem: zbliżenie 3× (włosy przy krawędzi, twarz) — różnicy nie widać.
- Kolor pod pikselami całkiem przezroczystymi nie jest zachowany (canvas 2D premultiplikuje) — nikt go nie czyta: TH
  wgrywa kolor premultiplikowany (depth-view.mjs), PIXI premultiplikuje, kompozycja tła i potok czytają przez canvas
  (tak samo jak PNG).
- Na żywo: `saveCutout` aktora testowego → `ai-image-gen/_cutout/…_cutout-….webp` 200 884 B (PNG 1 082 000), flaga
  `cutout.path` = .webp, `loadBitmap` → alfa identyczna (max 0), `applyToTalkingHeads` przyjęło, popiersie TH
  wyświetlone z przezroczystym tłem (zrzut ekranu).

## Żywy test kafli (tor 2)

Scena testowa, obraz 1460×980, kafle = wejście workera (3,5-4,7 MB PNG każdy), bez wywołań API:
- A: sklejone → kafle zostają (ponowne sklejenie działa) → „Użyj” → oba kafle 70 B (1×1 PNG na dysku), `tilesCleared`,
  sklejenie odmawia z komunikatem, Przywróć + ponowne Użyj działa.
- B: sklejone, nieużyte, zastąpione nowym zadaniem → 6 kafli 70 B.
- C: sklejone, rekord usunięty „po staremu” (unsetFlag) → po przeładowaniu i otwarciu (prepare) → 6 kafli 70 B.
- D: niezakończone, rekord usunięty → po sweepie kafel nadal 3 771 344 B. E: bieżące niezakończone → nietknięte.
- Porzuć na sklejonym → 6 kafli 70 B. Okno: brak „Sklej”, notka o opróżnionych kaflach, „Przywróć oryginał” jest.

## Pytania do właściciela

- Kafle **niedokończonego** zadania, które ktoś porzucił albo zastąpił nowym (rekord zniknął), nie mogą już być
  wznowione (nowe zadanie ma nowy folder), a i tak zostają na dysku. Czy też je opróżniać (np. starsze niż N dni)?
  Teraz: zostają (zgodnie z poleceniem).
- Zadanie sklejone, ale nigdy nieużyte („Użyj”) trzyma kafle do czasu nowego zadania / porzucenia. Wystarczy?
- Istniejące `scene-industrial-yard` w Data właściciela: sprząta się samo przy następnym otwarciu okna Upscale tej sceny
  (o ile rekord sceny jest „Użyty” lub zadanie nie ma już rekordu, a wynik istnieje). Nie ruszałem tych plików.
