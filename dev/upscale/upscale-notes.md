# Upscale (każdy obraz): decyzje tymczasowe i stan

2026-11-29. Wszystko poniżej to decyzje **tymczasowe** (do potwierdzenia przez właściciela). Żadne płatne zapytanie
nie poszło: jakość prawdziwego modelu nie jest sprawdzona.

## P21 (2026-12-02): Steppe w przeglądarce, ComfyUI usunięty

Właściciel 2026-12-01: „Zapomnij o Comfy. Ma działać bez”. Steppe działa teraz w przeglądarce MG (ONNX Runtime Web z
transformers.js 4.3.2, WebGPU, fp16) jako jedyny silnik; wszystko o ComfyUI niżej to **historia** (silnik, ustawienie
`comfyUrl`, silnik głębi „comfyui”, `fake-comfy.mjs`, `steppe-e2e.mjs` usunięte).

- Model: własny eksport ONNX (`steppe-browser/export_onnx.py --dynamic`) z wag już na tym PC; zasób `steppe` w
  `assets.json` (od 2026-12-02 źródło „url”: publiczne repo HF `moinen/steppe-flux2-onnx-web`, przypięty commit e185bfa1, 555 MB, sha256; MG potwierdza pobranie, gracze nigdy). Kopia w `Data/ai-image-gen/_models/steppe` zostaje na dysku, loader jej nie używa (D282).
- Kafel modelu 512 px wyjścia: ×2 = 256 px źródła (1 przejście), ×3/×4 = 128 px (2 przejścia, ten sam seed).
  Kafle planu dopełniane do kafla modelu powtórzeniem krawędzi (worker `tile` z `pad`), przycinane przy sklejaniu.
- Bieg: `withGpu` (blokada między kartami) + `withGpuHold` (pauza paralaksy), sesje otwierane raz na bieg, zwalniane na
  końcu; utrata urządzenia / zepsuty runtime / zły model zatrzymują bieg; potok nigdy nie pobiera (`noDownload`).
- Stare zadania ComfyUI (R 2048) nie są wznawiane (okno zaczyna nowe), ale ich wynik nadal skleja się z dopełnieniem 16.
- Pomiary, jakość względem ComfyUI (PSNR 47-49 dB na tych samych kaflach) i kadry: `steppe-browser/` (wyniki w `results/`).
- Żywy test (tor 20, `steppe-live.mjs`): wyniki w `steppe-live-p21/live-report.json` i zrzutach obok.
  L0 gotowość (model z serwera, 554 687 142 B), brak pola ComfyUI i ustawienia `comfyUrl`, silniki głębi browser/generative;
  L1 okno, portret 941×1672 ×2: 40 kafli, 45 s z pierwszym wczytaniem modelu, „Użyj” i „Przywróć” działają;
  L2 mapa 1080×1920 ×2: 45 kafli w 39,4 s (0,80 s/kafel, pierwszy 2,9 s), sklejanie 2,4 s, scena bez zmian, job.json jest;
  L3 ×4 (170 kafli, 2 przejścia): przerwane po 3, wznowione 167, komplet; L4 potok upscale + token: 39 s + 2,6 s.
  Szczyt VRAM całej karty 3,6-3,8 GB (baza 1,2 GB; strona Foundry sama ~1,5 GB). Strażnik dostawców: 0 trafień.
- Poprawka z testu: PNG kafla koduje worker (op „png”); w stronie `convertToBlob` czekał na klatkę (1-4 s na kafel,
  headless rysuje ~1 kl./s), w workerze 11 ms.

## Steppe: lokalny, darmowy upscale (2026-12-01, decyzje tymczasowe) — HISTORIA (silnik ComfyUI, usunięty w P21)

Zlecenie właściciela: „dodaj upscale steppe do pipelinu”. Steppe (ComfyUI-Steppe, model `steppe_flux_2_200M_1step`,
VAE `flux2-vae`) działa w ComfyUI na komputerze MG. Wszystko poniżej oznaczone **[T]** to decyzja tymczasowa do potwierdzenia.

### Jak to wpięte

- **Silnik Upscale „steppe”** obok OpenAI / Gemini / OpenRouter: w zakładce Upscale typu (lista „Dostawca”: „Steppe
  (lokalnie, ComfyUI)”) i w samym oknie Upscale (nowa lista **Silnik**: „Jak w zakładce Upscale (…)”, „Steppe: lokalnie,
  za darmo” albo — gdy typ już ma Steppe — „Model obrazu (…), płatny”). Działa wszędzie, gdzie jest Upscale: mapa sceny,
  portret, token (HUD i prototyp), przedmiot, makro, kafelek. **[T]** domyślnym silnikiem typów zostaje model obrazu; Steppe
  trzeba wybrać (w zakładce albo jednorazowo w oknie).
- **Kafle, nie cały obraz [T].** Steppe to jeszcze jeden „model” istniejącej ścieżki kafli: każdy kafel idzie w SWOJEJ
  rozdzielczości (dopełniony do wielokrotności 16 px powtórzeniem krawędzi; ComfyUI inaczej obcina — sprawdzone: 941×1672
  wracało jako 1856×3328), wraca ×2 (jeden przebieg) albo ×4 (dwa przebiegi łańcuchem); składanie odcina dopełnienie,
  wyrównuje, trzyma kolory oryginału (VAE lekko przesuwa kolor i kształt — blokada kolorów i wyrównanie to naprawiają)
  i miesza zakładki. Powód: cały obraz 2160×3840 → 4320×7680 rano zabił ComfyUI (patrz niżej).
  - Bok kafla: wynik ≤ 2048 px → kafel źródła 1024 px przy ×2, 512 px przy ×3/×4. Kafel nie musi być kwadratem (krótszy
    bok obrazu = jeden kafel na całą długość). ×3 = dwa przebiegi (×4) i składanie zmniejsza do ×3.
  - VAE zwykły (nie kafelkowy) **[T]**: kafel ≤ 2048 px dekoduje się w całości; kafelkowe kodowanie+dekodowanie kosztowało
    ~4 s więcej na kafel (9,2–10,4 s vs 5,3–5,9 s na kafel 1024 px, zmierzone), a szczyt VRAM i tak < 4,5 GB.
  - Ostrość `hff` w zakładce Upscale (domyślnie 0,9 = domyślna Steppe) **[T]**; zmiana hff = nowe zadanie.
  - Kafle po kolei (jedna karta), ziarno = numer kafla + 1 (wznowienie daje to samo). Pliki kafli i wynik WebP 0,92 jak
    dotąd w `ai-image-gen/upscale/<Dokument>/<jobId>/`; „Użyj tego obrazu” / „Przywróć oryginał” bez zmian.
  - Batch: niedostępny dla Steppe (nie ma sensu). Koszt: 0, bez budżetu, limitów i wpisów w dzienniku wywołań **[T]**.
  - Na czas biegu strona trzyma `gpuHold` (paralaksa portretów/tokenów pauzuje, ten sam GPU); po biegu moduł woła
    `POST /free` (ComfyUI zwalnia modele i VRAM dla Foundry) **[T]**.
- **Potok postaci: nowy krok „Powiększenie” jako PIERWSZY [T]** (przed wycięciem): portret staje się powiększonym obrazem
  przez to samo zadanie Upscale (więc „Przywróć oryginał” w oknie Upscale cofa), a wycięcie, głębia, tło, token
  i popiersie robią się już z większego obrazu. Ustawienia (skala, najdłuższy bok, hff, kolory, wyrównanie) z zakładki
  Upscale typu, ale silnik w potoku to ZAWSZE Steppe (nigdy płatny model). **[T]** domyślnie włączony (zakładka „Potok”,
  wiersz „Powiększenie”, i jednorazowy wiersz w oknie generowania). Nigdy nie zatrzymuje łańcucha:
  - ComfyUI nie odpowiada / brak węzłów / modelu / VAE → krok pominięty z powodem (`steppeDown` …), reszta idzie;
  - portret już blisko najdłuższego boku (zysk < ×1,25) → `bigEnough`; portret już jest tym powiększeniem → `upscaled`;
  - „Uruchom potok na obecnym portrecie”, gdy potok używa istniejącej postaci albo mapy głębi tego portretu → `reuse`
    (nowy plik nie pasowałby do nich); zwykły obraz bez nich jest powiększany.
  - Zapis D57 (`prep`, obraz na kolorze kluczującym) idzie za nowym plikiem portretu.
- **Kto i gdzie:** tylko MG (okno i potok już były tylko dla MG). Przeglądarka MG łączy się z ComfyUI NA SWOIM komputerze:
  adres w ustawieniu klienta `comfyUrl` (domyślnie `http://127.0.0.1:8188`, przyjmowany tylko adres pętli zwrotnej;
  edycja w zakładce Upscale typu po wybraniu Steppe — nie w „Ustawieniach”, bo tam gracze widzą ustawienia klienta).
  MG na innym komputerze bez ComfyUI → komunikat „ComfyUI nie odpowiada pod …” z poleceniem startu; nic się nie psuje.
  ComfyUI musi być uruchomiony z CORS: `comfy launch --background -- --enable-cors-header`.
- **Nic nie jest pobierane:** moduł startuje bieg tylko, gdy `GET /models/latent_upscale_models` i `/models/vae` pokazują
  pliki na dysku (węzeł ładujący sam ściąga brakujące modele z Hugging Face — tego unikamy). Uwaga: węzeł pakietu przy
  każdym ładowaniu robi `HEAD` do huggingface.co po config.json (widać w logu ComfyUI; to nie pobieranie modelu).
  Kto chce zero ruchu: `HF_HUB_OFFLINE=1` w środowisku ComfyUI (niesprawdzone).

### Pomiary (RTX 3070 Ti 8 GB, 16 GB RAM; ścieżka modułu: plan → worker „tile” → ComfyUI → worker „stitch”)

Narzędzie: `node dev/upscale/steppe-e2e.mjs <in> <out> [przypadki]` (prywatny headless Chrome, prawdziwy ComfyUI,
nvidia-smi co 200 ms, zestaw roboczy procesu python ComfyUI co ~250 ms). Bazowe VRAM ≈ 1,05 GB (pulpit, inne programy).
Pierwszy kafel każdego przypadku jest „zimny” (ładowanie modeli po `/free`).

| przypadek | wynik | kafle | Steppe (suma kafli) | sklejanie | razem | szczyt VRAM (całej karty) | dodane przez Steppe | GPU śr./maks. | szczyt RAM ComfyUI (baza ~0,7 GB) | VRAM po biegu → po `/free` |
|---|---|---|---|---|---|---|---|---|---|---|
| portret 941×1672 ×2 | 1882×3344 | 2 (1×2), 1 przebieg | 13,3 s (7,2 / 6,1) | 1,6 s | **15,0 s** | 3,87 GB | ~2,8 GB | 31 % / 100 % | 1,73 GB | 1,25 → 1,06 GB |
| portret ×4 | 3764×6688 | 8 (2×4), 2 przebiegi | 45,0 s (4,1–8,1 / kafel) | 10,8 s | **55,9 s** | 4,39 GB | ~3,3 GB | 43 % / 100 % | 1,79 GB | 1,60 → 1,05 GB |
| mapa 1080×1920 ×2 | 2160×3840 | 4 (2×2), 1 | 29,8 s (6,1–10,2) | 3,1 s | **33,2 s** | 4,06 GB | ~3,0 GB | 38 % / 100 % | 1,63 GB | 1,24 → 1,05 GB |
| mapa 1080×1920 ×4 | 4320×7680 | 15 (3×5), 2 | 72,4 s (4,1–7,1) | 12,1 s | **84,7 s** | 4,41 GB | ~3,4 GB | 53 % / 100 % | 1,79 GB | 1,59 → 1,04 GB |
| mapa 2160×3840 ×2 | 4320×7680 | 15 (3×5), 1 | 62,1 s (4,0–5,1) | 12,5 s | **75,1 s** | 4,40 GB | ~3,4 GB | 55 % / 100 % | 1,42 GB | 1,59 → 1,04 GB |

- Obciążenie: ComfyUI dokłada ~2,8–3,4 GB VRAM w szczycie (karta 8 GB: zostaje ~3,6 GB dla Foundry i reszty) i
  ~0,7–1,1 GB RAM do swojego procesu; GPU pracuje zrywami (średnio 30–55 %, szczyty 100 %), między kaflami stoi
  (wysyłka PNG, odczyt wyniku, zapis).
- Po biegu bez `/free` ComfyUI trzyma ~0,2–0,55 GB VRAM (modele w pamięci); moduł po każdym biegu woła `POST /free`
  i VRAM wraca do bazy (zmierzone: 1,04–1,06 GB).
- Czasy kafli wolniejsze niż w porannym benchmarku całego obrazu (tam portret ×2 7–9 s w jednym kawałku): każdy kafel
  to osobny graf (kodowanie VAE, przebieg, dekodowanie, PNG tam i z powrotem). Za to rozmiar nie ma sufitu VRAM.
- Wygląd (obrazy niżej): ostrzej niż Lanczos, krawędzie i drobny detal wyraźne; Steppe dodaje ziarno/fakturę na gładkich
  płaszczyznach (asfalt, skóra). Szwów kafli nie widać (blokada kolorów: średnia poprawka 0,8–2,6 / 255; wyrównanie nie
  musiało przesuwać żadnego kafla).

### Czemu ComfyUI padł rano

Log `ComfyUI/user/comfyui_8188.log`: przy DRUGIM biegu całego obrazu 2160×3840 → 4320×7680 (po udanym pierwszym, 71 s)
proces skończył się `Fatal Python error: Aborted` w `ComfyUI-Steppe/steppe/flux_transformer.py:349 from_residual`
(float32 całego latentu wyniku, alokator `cudaMallocAsync`). To natywne przerwanie przy alokacji, nie wyjątek OOM.
Maszyna miała wtedy ~1,3 GB wolnego RAM z 16 GB. Wniosek **[T]**: nigdy cały duży obraz naraz — kafle ≤ 2048 px.

### Obrazy (dev/upscale/)

- `steppe-portrait-before-after.jpg`: twarz, Lanczos vs Steppe ×2 i ×4 (przez kafle i sklejanie modułu).
- `steppe-map-before-after.jpg`: mapa 1080 ×2 (środek, zakładka kafli) i 2160 → 4320×7680.
- `steppe-map-seam-corner.jpg`: róg czterech kafli mapy 4320×7680 w powiększeniu.
- `steppe-portrait-x2-whole.jpg`, `steppe-map2160-x2-whole.jpg`: całe wyniki (zmniejszone).
- `steppe-live/`: zrzuty z żywego testu na torze (okno, zakładki, potok).

### Testy

- `node dev/test-steppe.mjs` (11): hff, przebiegi, bok kafla, dopełnienie 16 px i jego przycięcie, graf (1/2 przebiegi,
  zwykły/kafelkowy VAE, wynik w temp), werdykt gotowości (brak serwera / węzłów / modelu / VAE), wynik `/history`, plan
  Steppe w upscale-core (kafel nie-kwadratowy, ×3/×4), stan zadania z hff, krok potoku (pierwszy, darmowy, powody,
  `reuse` przy obecnym portrecie), klient ComfyUI na atrapie fetch (upload, kolejka, odpytywanie, `/view`, błąd, brak
  serwera, przerwanie zdejmuje graf z kolejki).
- `dev/test-pipeline.mjs` zaktualizowany (nowy krok w STEPS, ustawieniach i przełącznikach).

### Żywy test na torze 20 (2026-12-01, `dev/upscale/steppe-live.mjs`, GM w headless Chrome, świat `invincible`)

Uruchomienie: `STEPPE_IN=<katalog z map1080.png> node dev/upscale/steppe-live.mjs <out> --port 30020` przy torze postawionym
przez `lane-prep.ps1 up -agent steppe -lane 20 -aigen <drzewo>`. Wynik i zrzuty: `dev/upscale/steppe-live/` (`live-report.json`).

| sprawdzenie | wynik |
|---|---|
| L1 okno Upscale na portrecie aktora (941×1672) | lista silników „Jak w zakładce Upscale (OpenAI)” / „Steppe: lokalnie, za darmo”; po wyborze Steppe: 2 kafle, 1 przebieg, start aktywny; bieg 25,4 s; „Użyj” → `img` = 1882×3344; „Przywróć” → oryginał |
| L2 mapa sceny 1080×1920 (tło poziomu) | 4 kafle 2×2, kafle 6,0–6,7 s (27,5 s), sklejanie 3,5 s → 2160×3840; użyte i przywrócone; wymiary sceny i siatka bez zmian |
| L3 potok postaci: powiększenie + token | powiększenie „done” (14,2 s, portret 1882×3344, flaga upscale ustawiona), token wycięty z powiększonego portretu (1882×1882 → 400×400) |
| L4 ComfyUI nie odpowiada (adres na zamkniętym porcie) | krok powiększenia pominięty z powodem `steppeDown` i podpowiedzią, token i tak zrobiony z oryginału |
| L5 edytor typu | zakładka Upscale: dostawca Steppe, status „gotowy”, adres ComfyUI, hff; karta promptu ukryta; wiersz „Powiększenie” w zakładce potoku |

- Pierwsze podejście padło na 404: ten tor zapisuje wgrane PNG jako `.webp` (`portrait-1.webp`); skrypt bierze teraz ścieżkę
  zwróconą przez upload. To był błąd testu, nie modułu.
- Zestaw toru `node dev-shared/harness/run.mjs aigen --agent steppe`: bieg `aigen-2026-12-01T13-31-07` 6/7 (B2 „zamrożona karta
  w trakcie batcha”: dwa przedmioty zastosowane dwa razy; kod batcha nie był zmieniany), powtórka `aigen-2026-12-01T13-34-51`
  **7/7**. Wcześniejszy bieg innego agenta `13-01-14` też 7/7, więc B2 wygląda na niestabilny test czasowy (do obserwacji).
- Klatki/s karty Foundry podczas biegu: **nie dało się sensownie zmierzyć**. Headless Chrome bez akceleracji (ostrzeżenie Foundry)
  rysuje 3–6 kl./s już przed biegiem (5 próbek: 14, 11, 3, 3, 3) i tyle samo w trakcie (20 próbek: min 3, śr. 4,9, maks. 6).
  Spadku przez Steppe nie widać, ale to nie jest pomiar zwykłej karty z GPU; do sprawdzenia w prawdziwej przeglądarce.

### Do potwierdzenia przez właściciela

1. Krok „Powiększenie” domyślnie włączony w potoku i stoi pierwszy (przed wycięciem).
2. Skala / najdłuższy bok potoku = te z zakładki Upscale typu (domyślnie ×2, 4096 px); portret 1024×1536 → 2048×3072.
3. hff 0,9 (ostro, z ziarnem) czy łagodniej (np. 0,6–0,7) dla portretów.
4. Domyślny silnik zakładki Upscale nadal płatny model; Steppe z wyboru.
5. `POST /free` po każdym biegu (VRAM wraca do Foundry, ale następny bieg ładuje modele od nowa: +1–3 s na pierwszy kafel).

## Zakres

- Pierwsze zlecenie: „upscale map. dzielimy na kwadraty i wysyłamy do modelu żeby poprawił jakość”.
- Zmiana zakresu (właściciel): „ten upscale daj do wszystkiego. czyli tak jak mamy obraz, głębia to dodaj zakładkę upscale”.
  Upscale działa dla każdego obrazu ai-gen: mapa sceny (tło poziomu), portret aktora, token (na planszy), przedmiot,
  makro, kafelek. Ma własną zakładkę **Upscale** obok „Obraz” i „Głębia” w edytorze typu.
- Mały obraz = jeden kafel (bez zakładek), ta sama ścieżka.

## Gdzie jest przycisk

- Arkusz (aktor / przedmiot / makro): pozycja „Upscale” w menu AI portretu (portrait-menu.mjs innego agenta, który
  zastąpił osobne przyciski różdżki / głębi / historii i sam podpiął `upscaleEnabled` + `UpscaleApp.open`). Upscale'uje `img`.
- HUD kafelka: przycisk w prawej kolumnie (`texture.src` tego kafelka). HUD tokenu: przycisk usunięty 2026-12-06 (prośba właściciela); token przez `api.upscale.open({ doc, field })`.
- Narzędzia sceny (pasek ai-gen): „Upscale mapy sceny” = tło oglądanego poziomu.
- Prototyp tokenu aktora: tylko przez API (`api.upscale.open({doc: actor, field: "prototypeToken.texture.src"})`); flaga `upscaleToken`.
- Przycisk widać, gdy typ ma w zakładce Upscale „Pokaż przycisk Upscale” (domyślnie **włączone**) i obraz jest
  prawdziwym plikiem (nie SVG z `icons/svg`, nie film). Tylko MG.

## Zakładka Upscale (cfg.upscale, zapis razem z typem)

- Dostawca / model / jakość / rozmiar Gemini: puste = „jak w zakładce Obraz”.
- Powiększenie ×2/×3/×4, najdłuższy bok (4096…16383), zachowaj kolory, wyrównaj kafle, wyślij też cały obraz,
  wskazówka, szablon promptu (`{description}` = wskazówka + zdanie o obrazie kontekstu).
- Szacunek ceny jednego kafla dla wybranego modelu (ten sam, co mnoży okno).
- Domyślnie: ×2, 4096 px, kolory i wyrównanie włączone, kontekst wyłączony. Typ „Mapa sceny” (rejestrowany przez
  moduł, grupa „Upscale”): 8192 px i prompt o mapie bitewnej z góry.
- Referencje typu NIE są wysyłane (upscale ma trzymać obraz, nie styl; nie płacić za nie przy każdym kaflu).

## Kafle i szwy

- Rozmiar zapytania R: OpenAI 2048, Gemini wg rozdzielczości (domyślnie 2K = 2048), OpenRouter 1024.
- Kafel źródła T = floor(R / skala), nie większy niż krótszy bok obrazu; kwadratowy. Układ równy na osi.
- Zakładka O = max(min(16, T/4), round(12,5% T)).
- Mieszanie: wagi smoothstep, suma = 1 w każdym pikselu (partition of unity), składanie pasami Float32.
- Blokada kolorów: niska częstotliwość z oryginału (średnie w siatce komórek ~32 px wyniku, korekta ≤ 96), od modelu
  tylko detal. Usuwa różne zabarwienie kafli.
- Wyrównanie: szukanie przesunięcia (SAD, zgrubnie ¼ potem dokładnie, ±2% boku), przyjęte tylko gdy błąd spada < 0,97×.
- Wynik modelu o innych proporcjach: środek przycięty do kwadratu. Przezroczysty wynik: pod spodem oryginał.
- Obraz z przezroczystością (token, kafelek): model dostaje go na szarym #808080, wynik przycięty alfą oryginału.
- Obraz kontekstu (opcja): cały obraz 768 px z czerwoną ramką kafla. Domyślnie wyłączony: dwa obrazy wejściowe
  w edycji OpenAI potrafią wrócić z przezroczystym tłem (znany problem), i to droższe wejście.

## Rozmiary, plik, siatka

- Wynik WebP 0,92, limit WebP 16383 px na bok, limit 160 MP; ostrzeżenie > 8192 px (starsze / zintegrowane GPU)
  i powyżej MAX_TEXTURE_SIZE tej przeglądarki. Zysk < ×1,25 = odmowa (np. mapa już blisko limitu).
- Pliki: `ai-image-gen/upscale/<Dokument-nazwa>/<jobId>/t-RR-CC.png` (kafle) i plik wyniku obok.
- Obraz NIE jest podmieniany sam: po sklejeniu przycisk „Użyj tego obrazu” / „Użyj jako mapy”; „Przywróć oryginał”
  jednym kliknięciem (oryginał zapisany we fladze zadania).
- Scena: zmienia się tylko `level.background.src`; wymiary sceny, siatka, padding bez zmian (siatka się nie przesuwa).
  Token / kafelek: tylko `texture.src`, rozmiar na planszy bez zmian.

## Koszt, postęp, wznawianie, batch

- 2026-12-01 D190-D194: kafle zadania zakończonego (wynik użyty / zadanie sklejone zastąpione lub porzucone) są
  zastępowane nagrobkami 1×1 px (Foundry nie kasuje plików). D210-D216: także kafle zadania niezakończonego, gdy zostało
  porzucone / zastąpione (nie da się go już wznowić); znacznik `job.json` (świat) dla sprzątania w tle. Szczegóły: `dev/disk-space-notes.md`.

- **Wzór**: `razem = liczba kafli × estimateInfo(cfg R×R, obrazy wejściowe = 1 kafel (+1 kontekst), tryb).limit` —
  ten sam szacunek, którego używają limity wydatków. Okno pokazuje to przed startem (i „Zostało: …” przy wznowieniu),
  z licznikiem portfela i blokadą, gdy przekroczyłoby limit.
- Teraz (Fast): po 2 kafle naraz przez wspólny `executeGeneration` (budżet, limity, dziennik wywołań, koszt, spend).
  Zatrzymaj = przerwanie bieżących. Brak klucza / limit zatrzymuje cały bieg; błąd jednego kafla = kafel „błąd”,
  reszta idzie. Po komplecie Fast skleja automatycznie.
- Wznawianie: stan we fladze dokumentu (statusy, ścieżki, wydane; bez promptu, tylko jego hash; bez kluczy). Kafle
  zapisane od razu pod stałymi nazwami; „Kontynuuj” robi tylko brakujące / błędne. Zmiana ustawień, pliku, pola albo
  promptu = nowe zadanie (pytanie przed porzuceniem gotowych kafli).
- Batch (OpenAI 2.5 / Gemini, pół ceny): wysyła brakujące kafle jednym batchem; wyniki zapisywane przez obsługę
  batcha, powiadomienie, gdy komplet; sklejanie ręcznie w oknie.

## Wydajność (mock, ta maszyna, przeglądarka panelu Claude)

Mapa `the-clone-job.webp` 5102×6650:

| wynik | kafle | sklejanie | kodowanie WebP | razem | bufory workera | długie zadania głównego wątku |
|---|---|---|---|---|---|---|
| 6285×8192 (×1,23, odmowa w UI: zysk < 1,25; test techniczny) | 20 (4×5) | 9,7 s | 11,3 s | 21 s | ~392 MB | jedno 71 ms |
| 9428×12288 (×1,85) | 42 (6×7) | 33,9 s | 36,0 s | 70 s | ~711 MB | jedno 60 ms |
| token 400 → 1600 (×4, alfa) | 1 | 0,24 s | 0,46 s | 0,7 s | ~68 MB | brak |

Cała praca na pikselach jest w module workerze (OffscreenCanvas); główny wątek nie zamarza (pojedyncze ~60-70 ms
to przekazanie bloba, nie sklejanie). Wycinanie kafli do wysłania: ~1,3 s na kafel 2048 (PNG), też w workerze.

## Obrazy (dev/upscale/)

- `map-seam-structure.png`: róg 4 kafli na krawędzi zbiornika: oryginał / naiwnie (twarde cięcie, bez kolorów, bez
  wyrównania: widać kolorowe prostokąty i przesunięte linie) / moduł (bez widocznych szwów).
- `map12k-seam-compare.png`: róg 4 kafli, bicubic vs wynik 12k.
- `map-stitched-preview.jpg`, `map12k-stitched-preview.jpg`: całe sklejone wyniki (napisy „MOCK n” = znaczniki
  atrapy modelu, każdy kafel zabarwiony i przesunięty o 3 px; zabarwienia i przesunięć nie widać).
- `token-before-after.png`: token z alfą, jeden kafel, kontur zachowany.
- `raw/*.json`: plany i pomiary.

## Testy

- `node dev/test-upscale-core.mjs`: 18 testów (wagi = 1 wszędzie, szwy: twarde 13,3 → mieszanie 0,7 → + kolory 0,0,
  wyrównanie, pas pamięci, plan, koszt, stan zadania, ustawienia zakładki, pole/prompt = nowe zadanie).
- Wszystkie `dev/test-*.mjs` przechodzą poza `test-lang-expand` (brak `AIIMG.PortraitMenu.Button`, plik innego agenta).

## Nie sprawdzone

- Jakość prawdziwego modelu (wymaga płatnego zapytania): czy model trzyma kompozycję kafla, jak często przesuwa,
  czy prompt wystarcza.
- Żywy test w Foundry (okno, zakładka, przyciski, flagi, Użyj/Przywróć): nie zrobiony — w chwili testu działało już
  6 serwerów Foundry innych agentów (limit 2), a wolny tor 3 nie ma modułu. Worker i sklejanie sprawdzone w
  przeglądarce poza Foundry (te same pliki modułu).
- Batch end-to-end.

## Okno stoi na „Czytam obraz…” (2026-12-01, D200)

- **D200** Przyczyna: okna odświeżały się po pracy asynchronicznej przez `if (this.rendered) this.render()`. W
  ApplicationV2 `rendered` jest `false` przez cały czas budowania renderu (stan NONE podczas `_prepareContext`,
  RENDERING podczas wczytywania szablonu; RENDERED dopiero gdy HTML jest w oknie). `UpscaleApp` zaczyna `#prepare()`
  w konstruktorze; gdy kończy się po tym, jak pierwszy render przeczytał kontekst (`preparing`), a przed jego końcem,
  odświeżenie było pomijane i okno zostawało na spinnerze, aż coś innego je przerysowało. To samo dotyczy każdego
  renderu w locie (np. `onProgress` → `render()`, a zaraz potem `finally`). Poprawka: `rerender(app)` w
  `scripts/ui-kit/util.mjs` = zwykłe `app.render()`: render() czeka w semaforze za renderem w locie, a bez `force` nic
  nie robi dla okna jeszcze nieotwartego, z błędem albo zamkniętego — więc jest i poprawne, i bezpieczne (nie otwiera
  zamkniętego okna). Bez opóźnień, bez ponownych sprawdzeń w `_onRender`.
- Zamienione (ten sam wzorzec): upscale-app (prepare, hook flagi, finally ×2), cutout-app (sprawdzenie ToonOut i
  rozmiar obrazu w konstruktorze, finally ×2), config-app (sonda Steppe i `planFor` onChange wołane w trakcie
  `_prepareContext`), generate-dialog (`planFor` onChange), depth-app (finally ×2), charref-app, pipeline-app,
  board-app (×2), batch-app (zegar), tile-app i parallax-app (miały już łatkę w `_onRender`; tile: łatka usunięta,
  parallax: zostaje jako siatka bezpieczeństwa dla `#setContent` bez renderu).
- Nie ruszone: `scripts/shared/assets/assets-app.mjs:140` (`finally { … if (this.rendered) await this.render(); }`):
  kopia synchronizowana z `dev-shared/moinen-assets` (MANIFEST), poprawka należy do źródła. Ryzyko małe (przed pracą
  jest `await this.render()`), ale to ten sam wzorzec.
- Test: `node dev/test-render-race.mjs` (prawdziwy `UpscaleApp` na wiernej kopii cyklu renderu Foundry v14, przepływ
  obrazu podmieniony w `dev/fixtures/render-race/`; plus sprawdzenie, że w `scripts/` nie ma już strażnika
  `rendered` przed `render()`). Przed: 2 ok / 4 FAIL; po: 6 ok.
- Na żywo (tor 1, świat invincible): przed (drzewo HEAD) z opóźnieniem 300 ms w `_renderHTML` (symulacja wolnego
  szablonu) prepare kończy się w stanie RENDERING (30-75 ms), jest jeden render z `preparing` i okno stoi na
  „Reading the image…” (2 aktorów). Po: drugi render z `preparing: false`, okno pokazuje plik, wymiary, plan i koszt.
  Bez opóźnienia na tym PC wyścig nie wystąpił (prepare 60-200 ms dłużej niż pierwszy render).
