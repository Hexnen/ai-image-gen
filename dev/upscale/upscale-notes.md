# Upscale (każdy obraz): decyzje tymczasowe i stan

2026-11-29. Wszystko poniżej to decyzje **tymczasowe** (do potwierdzenia przez właściciela). Żadne płatne zapytanie
nie poszło: jakość prawdziwego modelu nie jest sprawdzona.

## Zakres

- Pierwsze zlecenie: „upscale map. dzielimy na kwadraty i wysyłamy do modelu żeby poprawił jakość”.
- Zmiana zakresu (właściciel): „ten upscale daj do wszystkiego. czyli tak jak mamy obraz, głębia to dodaj zakładkę upscale”.
  Upscale działa dla każdego obrazu ai-gen: mapa sceny (tło poziomu), portret aktora, token (na planszy), przedmiot,
  makro, kafelek. Ma własną zakładkę **Upscale** obok „Obraz” i „Głębia” w edytorze typu.
- Mały obraz = jeden kafel (bez zakładek), ta sama ścieżka.

## Gdzie jest przycisk

- Arkusz (aktor / przedmiot / makro): pozycja „Upscale” w menu AI portretu (portrait-menu.mjs innego agenta, który
  zastąpił osobne przyciski różdżki / głębi / historii i sam podpiął `upscaleEnabled` + `UpscaleApp.open`). Upscale'uje `img`.
- HUD tokenu i HUD kafelka: przycisk w prawej kolumnie (`texture.src` tego tokenu / kafelka).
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
