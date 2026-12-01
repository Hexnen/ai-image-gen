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
  (`if (!prep.resumable) startJob`) — tak było i przed zmianą (stan i tak znikał), teraz dodatkowo kafle są opróżniane. Od D220 potok pyta, gdy stare zadanie ma opłacone kafle.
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

### Potok postaci pyta przed zastąpieniem opłaconych kafli (D220-D226, decyzja właściciela 2026-12-01)

Właściciel: potok ma zapytać MG, zanim zastąpi niezakończone zadanie Upscale z opłaconymi kaflami; bez opłaconych kafli
nic się nie zmienia.

- **D220** „Opłacone kafle” (`paidTilesOf`, upscale-core): zadanie **niezakończone** (bez wyniku, kafle nie opróżnione)
  płatnego silnika, kafle gotowe **albo wysłane w batchu**. Sklejone (wynik zostaje: nic opłaconego nie ginie), Steppe
  (kafle za darmo) i same błędy = 0 → potok zastępuje jak dotąd, bez pytania. Okno Upscale nie zmienione (nadal pyta o
  każde gotowe kafle, `NewJobBody`).
- **D221** Wybory MG (`upscaleReplaceVerdict`, pipeline-core; przyciski w liście kroków): **„Dokończ stare zadanie”**
  — tylko gdy potok to umie: stare zadanie jest z TEGO obrazu (`old.src === prep.src`), jego batch się skończył i koszt
  reszty da się oszacować (`resumeInfo`, jak „Kontynuuj” w oknie: własny silnik zadania). Bez kafli do zrobienia =
  „(za darmo)”: tylko sklejenie + „Użyj”. Z płatnymi kaflami do zrobienia kliknięcie pyta jeszcze raz z ceną
  (DialogV2 jak każdy płatny krok potoku), potem płaci w granicy zatwierdzonej kwoty (+2 %; droższe = pytanie znowu).
  **„Zastąp (opróżnij kafle: n)”** — nowe zadanie Steppe, stare kafle na nagrobki (D210), przycisk mówi to wprost, bez
  drugiego okna. **„Pomiń powiększenie”** — krok pominięty (`keptJob`), stare zadanie nietknięte, reszta łańcucha idzie
  z obecnym portretem. Wybór dotyczy tylko zadania, o które pytano (jobId) i jest zużywany raz: ponowienie po błędzie
  albo zmienione zadanie = pytanie od nowa, nigdy płatne wznowienie bez kliknięcia.
- **D222** Inny obraz (typowo: „Użyj tej” dało nowy portret) → wznowienie w potoku niemożliwe (podniosłoby stary
  portret): notatka „Tamto zadanie jest z innego obrazu, więc potok go nie dokończy.”; zostają Zastąp / Pomiń. Batch
  starego zadania jeszcze trwa → to samo z „Batch tamtego zadania jeszcze trwa…” (zastąpienie odrzuci jego wyniki).
- **D223** Jak to pasuje do potoku: **żadnego okna z samego kroku** (batch, tło, API). Krok staje w stanie „Do akceptacji”
  (ten sam co płatny krok ponad kwotą; Pracownia: wiersz „approve”, opis = notatka), **dalsze kroki czekają** (wszystkie
  pracują na obrazie, o którym decyzja), pętla `execute` kończy się, kolejka idzie dalej (nic nie wisi). Jedno
  powiadomienie na wstrzymanie: „{nazwa}: potok czeka na decyzję o poprzednim zadaniu Upscale.” Decyzja
  (`decideUpscale`) wraca krok do „czeka” i uruchamia resztę łańcucha. „Zatrzymaj” kończy wstrzymany bieg (krok i reszta:
  pominięte, `finished`). Nowy bieg tego samego aktora (np. kolejny wybór z batcha) przerywa wstrzymany starszy bieg —
  ten pytał o poprzedni obraz — i sam pyta od nowa. Kolejne wybory z batcha = jedno wstrzymanie na bieg, nigdy pętla okien.
- **D224** Kolejność bez zmian: ComfyUI nie odpowiada / portret już duży / już powiększony → krok pominięty jak dotąd, nic
  nie jest zastępowane, więc i pytania nie ma.
- **D225** Dokończone stare zadanie: notatka „Dokończono poprzednie zadanie Upscale: W×H (×s)…”, koszt tego biegu
  (różnica `spent`) w kolumnie ceny i „Wydano”; „Przywróć oryginał” w oknie Upscale działa jak zawsze.
- **D226** Teksty (pl, en): `AIIMG.Pipe.UpAsk.*` (Note, Batch, otherPicture, batchBusy, Resume, ResumeFree, Replace, Skip,
  Notice, PaidBody), `AIIMG.Pipe.Why.keptJob`, `AIIMG.Pipe.Note.upResumed`, `AIIMG.Pipe.UpResumeTiles`. Liczby w nawiasie
  („opłacone kafle (2, $0,080)”), żeby nie odmieniać.

Testy: `node dev/test-pipeline-upscale-ask.mjs` (6): przed zmianą 0 ok / 6 FAIL, po 6 ok. `node dev/run-tests.mjs`: 92
pliki, wszystkie moje i dotychczasowe ok poza `test-parallax-core.mjs` (dekodowanie png16: równoległe zmiany innego
agenta w `scripts/img/png.mjs` / `scripts/depth/post.mjs`, nie ruszane tutaj). free-identifiers 9 (bez zmian).

Żywy test (tor 1, świat invincible, GM „claude” w headless Chrome przez `dev/upscale/pipeline-ask-run.mjs` →
`pipeline-ask-live.mjs`; zastępczy ComfyUI `fake-comfy.mjs`; „płatne” zadanie = zadanie OpenAI z kaflami-wejściami
workera, `spent` 0,04/kafel; strażnik fetch: 0 trafień do dostawców; dziennik wywołań 28 → 28):

| przypadek | wynik |
|---|---|
| A stare płatne (1/2 kafle) na starym portrecie, nowy portret z batcha | upscale „approve”, token „wait”, bieg nie skończony, Pracownia „approve”, **0 okien**, 1 powiadomienie; przyciski: Zastąp / Pomiń (bez „Dokończ”: inny obraz), notatka z „innego obrazu”; kafel 423 277 B zostaje |
| B „Pomiń powiększenie” | upscale `skip:keptJob`, token zrobiony, stare zadanie i kafel nietknięte |
| C nowszy bieg tego aktora przy wstrzymanym; potem „Zastąp” | starszy przerwany (i zdjęty z listy); nowy pyta; po „Zastąp” nowe zadanie Steppe, powiększenie 1200×1600, token, stary kafel → **70 B** |
| D ten sam obraz, stare płatne z kompletem kafli (bez sklejenia) | „Dokończ (za darmo)”: to samo zadanie sklejone i użyte (`img` = wynik), **0 nowych wywołań** |
| E ten sam obraz, 1 płatny kafel do zrobienia | pytanie z ceną: „…paid tiles (1), about $0.068…”; „Nie” → nadal „approve”, zadanie i kafel nietknięte |
| F „Zatrzymaj” wstrzymany bieg | upscale i token `skip:cancelled`, `finished`, stare zadanie nietknięte |
| G stare zadanie Steppe (kafle za darmo) | bez pytania i powiadomienia, zastąpione, kafel → 70 B (jak przed zmianą) |

Tor przywrócony: `lane-prep down` → 105 plików, 0 różnic; zwykła kopia modułu toru 1 na czas testu odsunięta i
zastąpiona junction do żywego modułu, potem przywrócona. Pliki testowe w Data toru 1 (`ai-image-gen/_tests/pipe-ask`,
`ai-image-gen/upscale/actor-aigen-pipe-ask`) zostały (poza światem, jak w poprzednich testach). Język klienta toru: en
(teksty pl sprawdzone tylko testem kluczy).

Niesprawdzone: płatne dokończenie z prawdziwym dostawcą (po „Tak”) — nie wysłano żadnego płatnego zapytania; okno
potoku po polsku na żywo; zachowanie przy dwóch kartach MG naraz (wstrzymany bieg żyje tylko w pamięci strony, jak
każdy bieg potoku: przeładowanie strony go gubi, stare zadanie zostaje nietknięte).

## Pytania do właściciela

- ~~Kafle niedokończonego zadania porzuconego / zastąpionego: opróżniać?~~ **Rozstrzygnięte 2026-12-01: tak, od razu (D210-D216).**
- Nowe: niezakończone foldery bez znacznika (sprzed D211) zostają na zawsze — sprzątnąć ręcznie, jeśli trzeba.
- ~~Potok: pytać przed zastąpieniem opłaconych kafli?~~ **Rozstrzygnięte 2026-12-01: tak (D220-D226).** Było: potok postaci zastępuje niezakończone zadanie portretu bez pytania (np. w połowie płatny upscale): teraz jego kafle są
  opróżniane. Pytać przed zastąpieniem, gdy stare zadanie ma opłacone kafle?
- Zadanie sklejone, ale nigdy nieużyte („Użyj”) trzyma kafle do czasu nowego zadania / porzucenia. Wystarczy?
- Istniejące `scene-industrial-yard` w Data właściciela: sprząta się samo przy następnym otwarciu okna Upscale tej sceny
  (o ile rekord sceny jest „Użyty” lub zadanie nie ma już rekordu, a wynik istnieje). Nie ruszałem tych plików.


## Mapy głębi 12-bit + filtr Up i sprzątanie opłaconych obrazów głębi (decyzje właściciela 2026-12-01, D230-D239)

Polecenie: (1) mapy głębi zapisywać z precyzją 12 bitów w tym samym 16-bitowym szarym PNG (zaokrąglenie „replicate”, wartości
nadal 0..65535, dekoder i sidecar bez zmian) z filtrem PNG „Up” zamiast Paeth (pomiar `dev/depth-format/REPORT.md`: -51,7 %,
błąd poniżej precyzji RGBA16F); (2) opróżniać pozostawione opłacone obrazy głębi w `ai-image-gen/_candidates/depth`, gdy nic
już ich nie użyje. Ta sekcja zastępuje D196 („mapy głębi bez zmian”) w części o precyzji i filtrze.

### Format (D230-D234)

- **D230** `encodeDepthPng16` (post.mjs): `quantizeDepth16(toUint16(D), DEPTH_BITS = 12)` = `round(round(v·4095/65535)·65535/4095)`
  (0 → 0, 4095 → 65535; idempotentne: ponowny zapis mapy 12-bit nic nie zmienia), filtr `DEPTH_PNG_FILTER = PNG_FILTER.up`.
  Kontener bez zmian: szary, 16 bit, `d = gray / 65535`, `skipOptimize: true`. Loader bez zmian: `bits` liczy z kontenera (16),
  więc mapa 12-bit nie dostaje 8-bitowego „de-quantize”. Stare 16-bitowe mapy czytane dokładnie jak dotąd (dekoder nietknięty).
  Opcje `{bits, filter}` (5. argument): `{bits: 16, filter: 4}` = bajt w bajt pliki sprzed D230 (test, skrypt pomiaru).
- **D231** `encodeDepthRG16` (format „png-rg16”, zapisywany przez runDepth / realign) to też zapisana mapa głębi → te same
  12 bitów + Up (wzór shadera i maska w B bez zmian). Pomiar na 6 mapach (bez maski): 8035 → 3867 KiB (-52 %).
- **D232** Bez zmian: `encodeGray8` (plik maski / podgląd, 8 bit, Paeth), wycięcia (`cutout-flow`, RGBA 8 bit), Talking Heads
  (`post.encodePng` RGB / RGBA): `encodePng` bez trzeciego argumentu pisze te same bajty co przed D230 (test ze skrótami SHA-256
  wyjścia kodu z a33d43d).
- **D233** Wszystkie zapisy map w ai-gen idą przez te dwie funkcje: `runDepth` (przeglądarka / generatywny / „Zapisz ponownie”),
  `realignDepth`, `saveDerivedDepth` (crop tokena, kompozyt tła) — wszystkie dostają D230. **moinens-map-parallax: własny zapis
  „bake” (`png16.mjs encodePng16`, filtr Sub, mapa z edycjami MG) zostaje bez zmian**: inny moduł z własną umową („mapa ładuje się
  dokładnie z wysokościami, które MG namalował”, 16 bit); render map-parallax i tak jest 8-bitowy (R8). Pytanie niżej. Mapy ai-gen,
  które map-parallax czyta (przez canvas, 8 bit), nic nie tracą.
- **D234** `encodePng({…}, deflate, { filter = PNG_FILTER.paeth })` w `scripts/img/png.mjs` (filtry 0-4, inny → błąd), eksport
  `PNG_FILTER` (też z post.mjs). Plik jest kopiowany bajt w bajt do moinens-map-parallax (`scripts/vendor/aigen-img/png.mjs`):
  zsynchronizowany `node dev/sync-aigen-img.mjs` (MANIFEST.json z nowym sha256), `--check` OK, testy map-parallax (16 plików) OK.
  `dev/depth-format/measure.mjs` przypięty do starego kodowania (`{bits: 16, filter: 4}`), żeby pomiar dalej się odtwarzał.

Sprawdzenie (`node dev/depth-format/verify-d230.mjs`, nowy domyślny koder na 6 prawdziwych mapach): 7272 → **3512 KiB (-51,7 %)**,
dokładnie wiersz „12-bit replicate + filter 2 / CompressionStream” z pomiaru; na mapę -50,5 … -52,5 %; błąd 16-bit max 8, średnio
3,95-3,98; 4096 poziomów; filtr 2 w każdym wierszu; przez potok modułu (prepareDepth): portret wnętrze max 0,015 px @0,5 / 0,030 @1,0,
pełna rozdzielczość 0,005-0,007 / 0,009-0,013 px, „any-pixel” 1,84 px (pojedyncze piksele krawędzi; jak w REPORT).

### Opłacone obrazy głębi `_candidates/depth` (D235-D239)

Kto czyta taki obraz (`<stem>.<run>.<ext>`, zapisany przez `keep` w runDepth PRZED post-processingiem):
(a) „Zapisz ponownie” (`runDepth({recover})`) po błędzie po płatnym wywołaniu — wtedy żadna mapa z niego nie powstała, żaden sidecar
go nie wskazuje; oferta żyje tylko w pamięci (okno głębi, krok potoku); (b) „Dopasuj do obrazu” (`realignDepth`) mapy generatywnej
**niewypaczonej**, która go wskazuje (sidecar `candidate`, inaczej nazwa runu). Mapa wypaczona (przy generowaniu albo przez
wcześniejsze dopasowanie) startuje z zapisanej mapy, nie z obrazu.

- **D235 Reguła** (`scripts/depth/candidates.mjs`, czysta): obraz jest opróżniany (nagrobek `tombstoneFile`, jak kafle upscale), gdy
  **(1)** sidecar zapisanej mapy wskazuje go dokładnie (`candidate` = ta ścieżka: mapa z niego istnieje, więc (a) już nie zajdzie)
  **i (2)** aktywna mapa obrazu NIE jest niewypaczoną wersją generatywną zrobioną z niego (ten sam test co w realign: `activeNeeds`).
  Zostaje: obraz nieznany indeksowi głębi tego świata (stem → klucz z `depthIndex.entries()`; dwa klucze o tym samym stemie → żaden),
  obraz bez zapisanej mapy (nieudany płatny run: „Zapisz ponownie” / `api.depth.run({recover})` dalej działa), obraz aktywnej
  niewypaczonej wersji, plik już będący nagrobkiem (≤ 1024 B, ta sama granica co `TOMB_MAX_BYTES` upscale; test pilnuje równości).
  Tylko pliki bezpośrednio w `_candidates/depth` (nigdy `_candidates/<batchId>`, nigdy surowe obrazy Talking Heads z batcha).
- **D236 Odporność**: `liveCandidateFor` (realign) pomija nagrobki (HEAD ≤ 1024 B), a obraz zdekodowany jako ≤ 4 px (serwer nie
  podał rozmiaru) też jest nagrobkiem → źródłem jest zapisana mapa (jak przy obrazie, którego nie ma), bez błędu „The stored picture
  could not be read.” i bez płaskiej mapy z 1×1. „Zapisz ponownie” z opróżnionym obrazem: najnowsza zapisana mapa, której sidecar go
  wskazuje, znów staje się mapą obrazu (`index.remember`, hook `depthSaved`, bez nowego pliku, koszt 0, nota `recoveredSavedMap`);
  brak takiej mapy → błąd `candidateEmptied` z jasnym komunikatem.
- **D237 Od razu**: po każdym zapisie `runDepth` (każdy silnik, także „Zapisz ponownie”) i po zapisanym `realignDepth` — sprzątanie
  obrazów TEGO klucza (`sweepDepthCandidates({keys:[key]})`, nigdy nie przerywa runu). Skutki: run generatywny wypaczony przy
  generowaniu → jego obraz od razu opróżniony; niewypaczony → zostaje (można go jeszcze dopasować); dopasowanie z obrazu → nowa,
  wypaczona wersja aktywna → obraz opróżniony; nowy run (płatny albo przeglądarka) zastępuje aktywną niewypaczoną → stary obraz opróżniony.
- **D238 Sprzątanie w tle** (obrazy już na dysku): przy pierwszym otwarciu okna „Dodaj głębię” na wczytanie strony
  (`sweepDepthCandidatesOnce`, tylko MG, w tle) cały folder; ręcznie `game.modules.get("moinens-ai-gen").api.depth.sweepCandidates({keys?})`.
  Przed każdym nagrobkiem aktywna mapa sprawdzana jeszcze raz.
- **D239 Znane granice** (świadomie, jak D194): wersja nieaktywna może zostać ręcznie przywrócona (`api.depthMaps.remember`) albo
  dopasowana jawnie (`api.depth.realign({depthPath})`) — wtedy dopasowanie startuje z zapisanej mapy (D236), jak dla mapy wypaczonej,
  nie z surowego obrazu. Folder `_candidates/depth` jest wspólny dla światów Data, a indeks jest per świat: obraz tej samej ścieżki
  w innym świecie, gdzie aktywna jest nadal niewypaczona wersja z tego obrazu, traci tylko lepsze źródło dopasowania (działa z mapy).
  Obraz, którego klucza nie ma w indeksie tego świata, nie jest ruszany.

Testy: `node dev/test-depth-format.mjs` (7; przed zmianą 5 FAIL / 2 ok — te 2 pilnują „bez zmian”: domyślny Paeth i pliki sprzed
D230; po zmianie 7 ok), `node dev/test-depth-candidates.mjs` (10; przed 9 FAIL / 1 ok — „Zapisz ponownie” z prawdziwym obrazem działa
jak dawniej; po 10 ok). Zmienione oczekiwania istniejących testów: `test-depth-post` (wartości 12-bit, czytnik zna filtr Up),
`test-parallax-core` (dekoder: 12-bit i jawne 16-bit), `test-disk-space` (wzorzec źródła D196 → `deflate, { filter }`).

### Żywy test (tor 1, świat `invincible`, bez wywołań API, bez pobierania modeli)

Model przeglądarkowy nie był w cache toru (pobrania nie wywołano), więc mapy pisane przez moduł powstały z zapisanych map. Kopie
prawdziwych plików z `dev/depth-format/in` (allen: wersja niewypaczona mx2d2xf3 + jej dopasowana, wypaczona mx2fj412; cecil:
niewypaczona mx2fbpds; oba opłacone obrazy) wgrane do Data toru; indeks: allen → mx2fj412, cecil → mx2fbpds.

| krok | wynik |
|---|---|
| `api.depth.sweepCandidates()` | obraz allen 1 038 020 → **70 B** („used”), cecil **zostaje** („active-unwarped”), obcy obraz toru (captain-meta) zostaje |
| `api.depth.realign` starej wersji allen (obraz już nagrobkiem) | **bez błędu**, `from: "map"`, nowa wersja 675 444 B (oryginał 1 445 394): 16 bit szary, filtr 2 w każdym wierszu, 4096 poziomów, 0 próbek poza siatką 12-bit, aktywna, `api.depthMaps.load` → bits 16 |
| `api.depth.run({recover})` z opróżnionym obrazem allen | **bez błędu**, nota `recoveredSavedMap`, mapa = najnowsza wersja z tego obrazu, koszt 0, nic nowego nie zapisane |
| stara 16-bitowa mapa (cecil browser, 57 301 poziomów) | ładuje się jak dotąd (różnica tylko float32, 3e-8) |
| cecil: aktywna → mapa przeglądarkowa, sprzątanie klucza | obraz cecil → **70 B**; realign tej wersji → `from: "map"`, bez błędu |
| portret paralaksy (arkusz aktora z obrazem allen, zakładka Portret) | mapa 12-bit wczytana (`depthBytes` 675 444, ready), widok rysuje się i przesuwa przy patrzeniu w lewo / w prawo, okiem bez artefaktów (zrzuty z panelu, mała rozdzielczość); A/B tej samej głębi 12-bit (crop, 679 071 B) vs 16-bit (1 429 207 B) przy look (1, 0,5): średnio 0,03/255 na kanał, 0,16 % próbek > 2 (krawędź sylwetki; animowany kurz / oddech mógł się też różnić między klatkami) |

Tor przywrócony: `lane-prep down` → „restore verified: 105 files, 0 differences”; 18 plików testu usunięte z Data toru; folder modułu
toru 1 (kopia, nie junction) na czas testu odsunięty i podmieniony na junction do żywego modułu, potem przywrócony; slot oddany.

### Pytania do właściciela (D230-D239)

- map-parallax „bake” (mapa z edycjami MG, `png16.mjs`, filtr Sub, pełne 16 bit): też 12 bit + Up? Oszczędność podobna (~50 %),
  ale bake obiecuje dokładnie namalowane wysokości; render map-parallax jest 8-bitowy, więc różnicy nie byłoby widać. Na razie bez zmian.
- Sprzątanie `_candidates/depth` w tle rusza przy otwarciu okna „Dodaj głębię” (jak upscale przy oknie Upscale). Także przy starcie
  świata MG? Dwa obecne pliki właściciela (allen, cecil; ~2 MB) sprzątną się przy pierwszym otwarciu okna głębi: allen, jeśli jego
  aktywna mapa to wersja wypaczona; cecil tylko gdy aktywna nie jest jego niewypaczoną wersją. Nie ruszałem tych plików.
- Brakujące teksty (lang edytuje inny agent): `AIIMG.DepthRun.Note.recoveredSavedMap` i `AIIMG.DepthRun.Err.candidateEmptied`
  (propozycje w raporcie). Bez nich okno pokazuje klucz noty / angielski komunikat błędu.
