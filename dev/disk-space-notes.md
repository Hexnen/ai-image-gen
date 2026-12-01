# Miejsce na dysku: kafle upscale i wycięcia (2026-12-01, D190-D196, D210-D216)

Zlecenie właściciela (zatwierdzone): kafle upscale zostawały na zawsze (~9 MB każdy, PNG bajty dostawcy), wycięcia
były bezstratnym PNG (1-1,7 MB). Testy: `node dev/test-disk-space.mjs` (22). Żywy test: `dev/upscale/tile-cleanup-live.mjs`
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
  kafli (rekord i tak znika, sklejenie nie jest już możliwe). ~~Zadanie niezakończone — kafle zostają zawsze, także po
  porzuceniu.~~ **Zmienione przez D210** (decyzja właściciela 2026-12-01).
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


## Porzucone zadania niezakończone (decyzja właściciela 2026-12-01, D210-D216)

Polecenie: kafle zadania **niezakończonego** (przerwane, z błędem, częściowe, w batchu) opróżniać od razu, gdy zadania nie
da się już wznowić: porzucone („Porzuć zadanie”) albo zastąpione nowym zadaniem dla tego samego celu. Zadanie sklejone,
ale nieużyte, trzyma kafle jak dotąd (bez zmian). Plus sprzątanie w tle starych folderów takich zadań.

**Jak rozstrzygamy „da się jeszcze wznowić”.** Każda droga wznowienia (runTiles, submitUpscaleBatch, stitchJob, wynik
batcha `applyUpscaleBatchItem`) zaczyna od stanu zadania we fladze dokumentu i działa tylko, gdy jego `jobId` się zgadza
(wynik batcha dla innego jobId = błąd trwały „zadanie zastąpione”, plik zostaje, nic go nie podpina). Więc: **zadanie da się
wznowić ⇔ jakiś stan upscale w świecie ma jego jobId.** Do tego zabezpieczenia na wyścigi i na to, czego ta przeglądarka nie widzi:

- **D210** Porzucenie / zastąpienie = nagrobki od razu, sklejone czy nie, **bez sprawdzania wyniku** (wynik WebP zostaje
  zawsze). `discardJob`: najpierw znika stan, potem `clearAbandonedTiles(st)`; `startJob`: nowy stan, znacznik, potem
  (w tle) `clearAbandonedTiles(old)`. Nie czyści, gdy: inny dokument TEGO świata nadal ma ten jobId (np. zduplikowany
  aktor kopiuje flagę → oba stany wskazują ten sam folder), folder nie jest `ai-image-gen/upscale/<cel>/<jobId>` z tym
  samym jobId, to nie MG. Kafle w batchu: czyszczone też (stan zniknął, wynik batcha i tak się nie podepnie); kafle, które
  batch dopisze później, zbiera sprzątanie w tle, gdy batch się skończy (D213). Potok postaci zastępuje zadanie bez pytania
  (`if (!prep.resumable) startJob`) — tak było i przed zmianą (stan i tak znikał), teraz dodatkowo kafle są opróżniane.
- **D211** Znacznik `job.json` w folderze zadania: `{v:1, kind:"upscale-job", jobId, world: game.world.id, uuid, flag,
  createdAt}` (bez sekretów). Powód: folder `ai-image-gen/upscale/<Dokument-nazwa>` jest **wspólny dla wszystkich światów**
  Data, a przeglądarka widzi tylko stany swojego świata — dokument o tej samej nazwie w innym świecie mógłby mieć tam
  zadanie do wznowienia. Znacznik pisany **po** zapisie stanu (folder ze znacznikiem zawsze ma już stan, który inna karta
  dostaje przez gniazdo przed odpowiedzią na browse tego folderu). Błąd zapisu znacznika nie zatrzymuje zadania; bez
  znacznika sprzątanie w tle go nie ruszy (natychmiastowe czyszczenie przy porzuceniu działa i tak). `job.json` nie jest
  kaflem (TILE_FILE_RE), nagrobek go nie dotyka; zostaje (147 B).
- **D212** `worldJobIds` patrzy teraz na: sceny, tokeny scen **i delty aktorów niepowiązanych tokenów (flagi + ich
  przedmioty)**, kafelki, aktorów **z posiadanymi przedmiotami**, przedmioty, makra; każdy klucz flag modułu ze stanem
  upscale (`upscaleJobIdsOf`). Wcześniej przedmiot posiadany przez aktora (menu AI portretu na arkuszu takiego przedmiotu)
  nie był widziany: sprzątanie w tle wzięłoby jego folder za sierotę (przy D192 tylko sklejony, teraz byłyby to zapłacone kafle).
- **D213** Sprzątanie w tle nie rusza zadania, do którego folderu batch tego świata może jeszcze zapisać kafel: rekord
  batcha nie w stanie końcowym (submitting / pending / cancelling / awaiting-pick) albo z `holdsRetry` („Ponów zapis”),
  z pozycją `meta.apply = moinens-ai-gen.upscale` (jobId z `meta.payload.jobId` albo z id pozycji `<jobId>-<idx>`).
  Takie foldery czeka następne otwarcie okna po końcu batcha.
- **D214** Sprzątanie w tle (`sweepTiles` → `sweepJobDirs`, przy otwarciu okna Upscale / kroku potoku, raz na folder na
  wczytanie strony, tylko MG), dla folderów zadań bez stanu w świecie i bez piszącego batcha:
  znacznik TEGO świata → nagrobki (porzucone, zastąpione, dokument usunięty; także niezakończone); znacznik innego świata,
  zepsuty, nieczytelny albo folder nie do przejrzenia → nic; **brak znacznika** (zadania sprzed D211) → tylko stara reguła
  D192 (jest plik wyniku), niezakończone bez znacznika zostają na zawsze (nie wiadomo, z którego świata są). Stany są
  sprawdzane jeszcze raz tuż przed każdym folderem (inna karta mogła w tym czasie zacząć / wznowić).
- **D215** Bieg zadania porzuconego w trakcie (w innym oknie, karcie albo przez innego MG): `runTiles` i Steppe sprawdzają
  przed każdym kaflem, czy stan celu to nadal ich jobId; jeśli nie — stop (nie płacą za dalsze kafle), na końcu
  `finishRun` opróżnia też kafle zapisane po porzuceniu (kafel w locie) i zwraca błąd `abandoned`
  (`AIIMG.Upscale.ErrAbandoned`, bez sklejania; potok: krok z błędem). Przy okazji naprawiony błąd: zapis statusu kafla
  szedł do BIEŻĄCEGO stanu bez sprawdzenia jobId — bieg porzuconego zadania wpisywał swoje kafle jako „gotowe” do nowego
  zadania (inne ustawienia, inny folder); teraz każda zmiana statusu kafla jest warunkowa (`onJob(jobId, …)`).
  Zadanie biegnące w innej karcie, które ma swój stan, nigdy nie jest czyszczone (jest w `worldJobIds`).
- **D216** Teksty: „Porzuć zadanie” (podpowiedź i pytanie) i „Zacząć nowy upscale?” mówią, że pliki kafli zostaną
  opróżnione i zadania nie da się potem wznowić (en, pl); nowy komunikat `ErrAbandoned`.

Znane granice (świadomie przyjęte, jak D194): kopia dokumentu w kompendium albo w innym świecie (eksport / import, kopia
całego świata) z tym samym jobId nie jest widziana — porzucenie w tym świecie opróżni kafle, które tamta kopia mogłaby
wznowić. Token / kafelek usunięty i przywrócony przez Ctrl+Z: jeśli w międzyczasie przeszło sprzątanie w tle (otwarcie okna
Upscale tego celu), jego kafle są już opróżnione.

### Żywy test (tor 2, świat `invincible`, `dev/upscale/tile-cleanup-live.mjs` phase3 / phase4, bez dostawcy)

Kafle = wejście workera (379 472 B), U8 przez zastępczy ComfyUI `dev/upscale/fake-comfy.mjs` (zwraca wysłany kafel po 2,5 s;
bez GPU, bez modelu, nic nie pobiera).

| przypadek | wynik |
|---|---|
| U1 niezakończone, „Porzuć” | kafel 379 472 → **70 B** od razu, stan usunięty, `job.json` = świat invincible, jobId |
| U2 niezakończone, zastąpione nowym zadaniem | kafel → **70 B** (w tle, < 2 s) |
| U3 ten sam stan także na drugim dokumencie (aktor) | po „Porzuć” kafel **zostaje** (still-recorded); po zdjęciu flagi z aktora sprzątanie → **70 B** |
| U4 znacznik innego świata, stan zdjęty | sprzątanie: **zostaje** |
| U5 folder bez znacznika (sprzed D211), niezakończony, bez stanu | sprzątanie: **zostaje** |
| U6 znacznik tego świata, stan zdjęty „po staremu” (np. usunięty dokument) | sprzątanie → **70 B** |
| U7 stan na przedmiocie posiadanym przez aktora | `worldJobIds` go widzi, sprzątanie: **zostaje** |
| U8 bieg Steppe (12 kafli), po 1. kaflu inne „okno” zaczyna nowe zadanie | bieg staje z `abandoned` po 2 kaflach (drugi był w locie), oba **70 B**, nowy stan nietknięty (statusy `p,p`, ścieżki puste) |
| E bieżące zadanie niezakończone | **zostaje** |

Testy: `node dev/test-disk-space.mjs` 14 → 22 (8 nowych: przed zmianą 8 FAIL, po 22 ok), `node dev/run-tests.mjs` 91/91,
free-identifiers 9 (bez zmian, żaden w upscale). Tor przywrócony: `lane-prep down` → 0 różnic; folder modułu toru 2 (kopia, nie
junction — `-aigen` odmawiał) na czas testu odsunięty i podmieniony na junction do żywego modułu, potem przywrócony.

## Pytania do właściciela

- ~~Kafle niedokończonego zadania porzuconego / zastąpionego: opróżniać?~~ **Rozstrzygnięte 2026-12-01: tak, od razu (D210-D216).**
- Nowe: niezakończone foldery bez znacznika (sprzed D211) zostają na zawsze — sprzątnąć ręcznie, jeśli trzeba.
- Nowe: potok postaci zastępuje niezakończone zadanie portretu bez pytania (np. w połowie płatny upscale): teraz jego kafle są
  opróżniane. Pytać przed zastąpieniem, gdy stare zadanie ma opłacone kafle?
- Zadanie sklejone, ale nigdy nieużyte („Użyj”) trzyma kafle do czasu nowego zadania / porzucenia. Wystarczy?
- Istniejące `scene-industrial-yard` w Data właściciela: sprząta się samo przy następnym otwarciu okna Upscale tej sceny
  (o ile rekord sceny jest „Użyty” lub zadanie nie ma już rekordu, a wynik istnieje). Nie ruszałem tych plików.
