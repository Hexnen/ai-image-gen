# Upscale na żywo: Industrial Yard (2026-11-29)

Tor 5 (http://localhost:30005), świat `invincible` (testowy), mapa `worlds/invincible/maps/industrial-yard.webp` 561×1000.
Na torze nie było sceny „Industrial Yard” ani pliku mapy: plik skopiowany z głównego Data, scena utworzona na czas testu
(561×1000, siatka 50, padding 0), potem usunięta razem z plikiem.

## 1. Bieg darmowy (atrapa modelu)

Atrapa: w karcie przeglądarki podmieniony `fetch` dla api.openai.com (kafel wraca 2048×2048 z przesunięciem 3 px,
kolorowym zabarwieniem i napisem „MOCK n”) i klucz-zaślepka tylko w pamięci (`configureVault`). Żadne zapytanie nie
wyszło do sieci. Ścieżka modułu poza tym prawdziwa: okno z narzędzi sceny, plan, koszt, executeGeneration, log, zapis
kafli, worker, zapis WebP, flaga, Użyj / Przywróć.

Działa:
- Okno „Upscale: Industrial Yard” z przycisku „Upscale mapy sceny”: plan „1122×2000 px (×2), 2 kafle (1×2), każdy 561 px
  oryginału, model zwraca 2048×2048, zakładka 70 px”, „Szacunek: 2 kafle × $0.080 = $0.160”, licznik miesiąca, brak Batch
  dla GPT Image 2.6 Flare z wyjaśnieniem (`window-plan-mock.jpg`).
- Postęp „0 z 2 kafli”, Stop, potem po komplecie automatyczne sklejenie: 0,5 s, 0,3 MB (`window-done-mock.jpg`).
- „Użyj jako mapy”: tło poziomu = wynik, tekstura 1122×2000, scena dalej 561×1000, siatka 50, padding 0.
- „Przywróć oryginał”: porównanie całego `scene.toObject()` przed / po: jedyne różnice to flaga zadania
  (`flags.moinens-ai-gen.upscale`, celowo zostaje do wznowienia) i `_stats.modifiedTime`. Scena poza tym identyczna.
- „Porzuć zadanie” (z pytaniem), Stop w trakcie (atrapa honorująca abort): kafle „w toku” wracają do kolejki, wydane 0,
  ponowne „Upscale” kontynuuje to samo zadanie (ten sam jobId), robi oba kafle i skleja.
- Log wywołań: każdy kafel osobno, `caller: upscale`, model gpt-image-2.6-flare, high, 2048×2048, images/edits, 1 obraz
  wejściowy, koszt szacowany $0.0679 / kafel (atrapa nie zwraca `usage`).

Jakość sklejenia (oceniona okiem, `mock-*.png`, `mock-full-side-by-side.jpg`, `mock-stitched-full.jpg`):
- Szew (wiersz ~878-1122 wyniku): niewidoczny, linie jezdni i krawędź kontenera ciągłe; detektor krawędzi bez skoku w pasie
  zakładki.
- Kolor: zabarwienie kafli (czerwone / niebieskie) całkowicie usunięte blokadą kolorów (różnica niskich częstotliwości
  vs oryginał 1-3 / 255; jedyne skoki to napisy MOCK).
- Przesunięcie 3 px atrapy: nie widać podwójnych linii (wyrównanie zadziałało).
- Napisy „MOCK 1/2” w wyniku są oczekiwane (detal od „modelu” przechodzi, tak ma być).

## 2. Bieg płatny: NIE wykonany

Na torze 5 nie ma żadnego klucza (świat toru bez magazynu kluczy, przeglądarka toru bez kopii klienta; sprawdzone tylko
jako tak/nie). Zgodnie z poleceniem klucza nie szukałem ani nie wpisywałem. Płatny bieg trzeba zrobić w Foundry
właściciela (port 30000), gdzie klucz jest.

Szacunek okna dla ×2, typ „Mapa sceny”, Teraz, konfiguracja świata toru (OpenAI GPT Image 2.6 Flare, high, R 2048):
**2 kafle × $0.080 = $0.160** (poniżej limitu 2,00 USD). W świecie właściciela typ może mieć inny model: odczytać
szacunek w oknie przed startem. Rzeczywisty koszt płatny: brak (nic nie wydano).

## Uwagi (nie błędy, decyzje do rozważenia)

- Mapa 561 px szerokości: kafel = 561 px oryginału, ale model zwraca 2048 px, z których po ×2 używane jest 1122 px.
  Płacimy za ~3,3× więcej pikseli wyjścia niż trafia do pliku. Przy małych mapach tańszy byłby mniejszy rozmiar
  zapytania (np. 1024 przy ×2) - do decyzji.
- Stop w trakcie: przerwane zapytanie trafia do wydatków dnia/miesiąca jako szacunek (generate-flow, celowo:
  dostawca może i tak policzyć), ale nie do „wydane” zadania. Licznik okna i limit się różnią o te kwoty.
- Porzucone zadanie zostawia kafle na dysku (Foundry nie kasuje plików) - zgodnie z notatkami.

## Błędy znalezione / poprawione

Brak realnych błędów modułu w tym teście; kod bez zmian.

## Sprzątanie

Na torze 5 przywrócone: `core.moduleConfiguration` (ai-image-gen znowu włączony, moinens-ai-gen wyłączony), usunięte
ustawienia świata i localStorage utworzone przy włączeniu modułu, flaga wydatków GM, log wywołań (same wpisy atrapy),
scena testowa i skopiowana mapa. Pliki wyników zostały: `FoundryVTT-5/Data/ai-image-gen/upscale/scene-industrial-yard/`.

## Nie sprawdzone

- Jakość prawdziwego modelu (szwy, kolory, przesunięcia przy realnym redrawie) i rzeczywisty koszt - brak klucza na torze.
- Batch (model typu nie ma Batch API).
- Okno u gracza / nie-MG.
