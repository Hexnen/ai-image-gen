# Tworzenie postaci od zera do popiersia: audyt UX i propozycja potoku (2026-11-30)

Pytanie właściciela: ile kliknięć trzeba, żeby zrobić naprawdę gotową postać: kartę, portret, token i popiersie Talking Heads
z paralaksą. Głębia i wycinanie mają iść same, jedno po drugim, po wygenerowaniu obrazu, za przełącznikiem. Do tego nowa
zakładka „Tło” i opcja generowania od razu na jednolitym kolorze kluczującym.

Zakres: invincible-plus-ultra (karta, kreator), moinens-ai-gen (obraz, głębia, wycinanie, token, paralaksa),
moinens-talking-heads (popiersie, miny), moinens-map-parallax (wysokość tokenu). Bez zmian w kodzie, bez commitów.

Metoda: impeccable (critique/audit: heurystyki Nielsena, obciążenie poznawcze, ścieżka emocjonalna). Launcher impeccable
nie jest zainstalowany, więc bez detektora; jedna sesja, bez sub-agentów (praca była mi zlecona jako jednemu agentowi).

---------------------------------------------------------------------------------------------------------------------

## 0. Jak to sprawdziłem (zweryfikowane / niezweryfikowane)

**Na żywo** (lane 1, `localhost:30001`, świat `invincible`, użytkownik `claude` = MG, UI po polsku, okno 1600×900,
jedna karta w panelu przeglądarki):
- Nowy aktor, kreator (losowo), portret (generacja „Teraz”), głębia (silnik przeglądarki do pytania o pobranie,
  potem silnik płatny), wycinanie ToonOut (prawdziwe, lokalne, na GPU), token (generacja „Teraz” + ramka Tokenizera),
  wystawienie popiersia w Talking Heads, okno min (bez uruchamiania), tablica Gotowość, ustawienia typu (Wycinanie, Obraz).
- **Pieniądze:** lane nie miał żadnych kluczy. Na czas testu ustawiłem fałszywy klucz OpenAI (`sk-uxflow-FAKE…`, zakres
  klienta), a w stronie działał strażnik fetch/XHR: każde żądanie poza `localhost` było przechwytywane. 3 żądania do
  `api.openai.com` (portret, głębia, token) dostały lokalną atrapę (obraz z folderu świata). **Nic nie wyszło z maszyny,
  nic nie zapłacone, nic nie pobrane** (pytanie o 669 MB modelu głębi odrzuciłem).
- Uwaga środowiskowa: na lane 1 foldery `moinens-ai-gen` i `moinens-talking-heads` to **stare prawdziwe kopie z 25.11**
  (bez wycinania, ze starym nagłówkiem karty), nie dowiązania. Na czas testu przeniosłem je na bok i dowiązałem żywe
  drzewa; po teście wszystko wróciło na miejsce (patrz §9). Pierwsza próba portretu poszła jeszcze na starej kopii,
  liczenie oparłem na drugiej, na żywym kodzie.

**Tylko z kodu** (oznaczone [kod]): kolejność głębia/wycięcie a głębia popiersia, mapa-paralaksa wysokości tokenu
(moduł nie jest zainstalowany na lane 1), uruchomienie min (partia), czasy płatnych wywołań (atrapa odpowiadała po 1,5 s).

Zrzuty: `dev/screenshots/ux-flow/` (800×450, zmniejszone z 1600×900).

---------------------------------------------------------------------------------------------------------------------

## 1. Obecna ścieżka krok po kroku (najkrótsza realna, „Teraz”)

Liczę: **K** = kliknięcia (przeciągnięcie = 1), **P** = pola do wpisania, **O** = okna i dialogi, które się otwierają,
**W** = czekanie, które blokuje dalszą pracę z tą postacią.

| # | Krok | Co dokładnie | K | P | O | W | Zrzut |
|---|------|--------------|---|---|---|---|-------|
| 1 | Nowy aktor | „Create Actor” → nazwa → „Create Actor” (typ domyślny OK; **folder domyślnie „Team bases”** = ostatnio użyty) | 2 | 1 | 1 | – | 01 |
| 2 | Karta: kreator, losowo | ikona kreatora w nagłówku → „Wylosuj bohatera” → „Przegląd” → „Zastosuj” → „Otwórz kartę” (kreator zostaje otwarty pod spodem: +1 na zamknięcie) | 6 | 0 | 1 | – | 03–07 |
| 3 | Portret | zakładka „Portret” (6. z 9 bocznych) → **niewidoczna do najechania** ikona 13 px w rogu portretu → „Generuj obraz” → „Teraz” (pierwszy raz; domyślnie „Partia”, do 24 h) → opis (na start tylko nazwa; dane z karty nie są brane) → „Generuj teraz” → czekanie → „Użyj tej” | 6 | 1 | 2 | 1 | 11–13 |
| 4 | Głębia | ikona → „Generuj głębię” → (silnik: przeglądarka albo „Model obrazu (płatny)”) → „Dodaj głębię” → dialog: 669 MB do pobrania **albo** płatne $0.019 → „Tak” → czekanie → (opcjonalnie „Wyrównaj do obrazu”) → zamknij | 6 (+1) | 0 | 2 | 1 | 14–17 |
| 5 | Wycięcie | ikona → „Wytnij tło” → „Wytnij” → **59 s** (ToonOut, GPU; w tym czasie wyłączyła się paralaksa portretów, toast) → „Zapisz” (od razu ustawia popiersie TH) → zamknij | 5 | 0 | 1 | 1 | 18–20 |
| 6 | Token | ikona → „Generuj obraz” → „Token” → „Teraz” (znowu: token ma własny zapamiętany tryb „Partia”) → zaznacz „Wyślij obecny obraz” (inaczej token z samego tekstu = inna osoba) → „Generuj teraz” → czekanie → „Użyj tej” (ramka Tokenizera dodaje się sama) | 7 | 0 | 2 | 1 | 22 |
| 7 | Paralaksa tokenu [kod] | przeciągnij aktora na scenę → PPM na tokenie → przycisk głębi w HUD → „Dodaj głębię” → „Tak” → zamknij; plus **raz na scenę**: konfiguracja sceny → zakładka → „Paralaksa tokenów” (domyślnie wyłączona na scenie) → zapisz | 6 (+4) | 0 | 2 | 1 | – |
| 8 | Popiersie TH na scenie | PPM na aktorze w katalogu → „Talking Heads: wystaw / zdejmij” | 2 | 0 | 0 | – | 20–21 |
| | **Razem bez min** | | **40** (+4 raz na scenę, +1 wyrównanie) | **2** | **11** | **5** | |
| 9 | Miny (opcjonalnie) [kod dla uruchomienia] | PPM → „Talking Heads: miny…” → „Generuj zaznaczone ($0.226)” → potwierdzenie; partia do 24 h; głębie min zamawiane same | +4 | 0 | +2 | +1 (godziny) | 23 |

Wysokość tokenu w moinens-map-parallax: domyślnie liczona sama z mapy, **0 kliknięć**; zakładka „Parallax” w konfiguracji
tokenu jest tylko do korekty [kod, moduł nie był na lane].

Decyzje, które MG musi podjąć po drodze, a które wymagają znajomości bebechów (to one bolą bardziej niż same kliknięcia):
1. „Teraz” czy „Partia” – osobno dla portretu i dla tokenu (każdy cel pamięta swój tryb).
2. Silnik głębi: przeglądarka (darmowa, ale 669 MB pobrania, licencja NC) czy model obrazu (płatny, „eksperymentalny”).
3. Kolejność: **głębia przed wycięciem**. Popiersie TH dostaje mapę głębi tylko wtedy, gdy istniała w chwili zapisu
   wycięcia (`applyToTalkingHeads` czyta indeks raz, przy zapisie) [kod]. Odwrotna kolejność = popiersie bez paralaksy,
   bez żadnego komunikatu.
4. Dla tokenu zaznaczyć „Wyślij obecny obraz”, a ten „obecny obraz” to **obecny obraz tokenu** (stary portret, 941×1672),
   nie nowy portret (zrzut 22).
5. „Wyrównaj do obrazu” – czy trzeba? (okno pokazuje „edge hit 80%” – liczba bez skali).
6. Paralaksa tokenów jest wyłączona na każdej scenie z osobna.
7. Ptaszek „Użyj jako popiersia w Talking Heads” (domyślnie włączony – dobrze).

Wniosek liczbowy: **ok. 40 kliknięć, 11 okien, 5 blokujących czekań i 7 decyzji technicznych** na jedną postać z
portretem, tokenem i popiersiem z paralaksą. Z minami ok. 44 i godzina–doba czekania.

---------------------------------------------------------------------------------------------------------------------

## 2. Tarcia (od najdroższych)

### T1. Brak łańcucha po wygenerowaniu obrazu (główna skarga właściciela)
Portret → głębia → wycięcie → token → głębia tokenu → popiersie to sześć osobnych wejść przez to samo menu, każde z własnym
oknem, przyciskiem startu i zamknięciem. Nic nie podpowiada następnego kroku. Tymczasem łańcuchy już istnieją w dwóch
miejscach: Talking Heads po wycięciu miny **sam zamawia głębię** („zamawiane zaraz po wycięciu i wpinane, gdy przyjdą”),
a tablica „Gotowość” ma silnik planów z jednym zatwierdzonym pułapem (`plan-engine.mjs`). Portret z ai-gen z tego nie
korzysta.

### T2. Kolejność ma znaczenie, a nikt o tym nie mówi
Głębia po wycięciu nie trafia do popiersia (T1/decyzja 3). Wycięcie ToonOut i maska głębi (`birefnet-lite`) to dwa
różne wycięcia tej samej postaci – właściciel już zdecydował „jedna maska ToonOut dla wycięcia i głębi” (pamięć TH,
2026-11-24), w kodzie tego jeszcze nie ma.

### T3. Wejście do generowania jest schowane
Na karcie plus-ultra jedyne wejście z karty to ikona 13 px, **przezroczysta do najechania myszą**, w rogu portretu na
6. zakładce bocznej (zrzut 11). W menu nagłówka karty („⋮”) nie ma pozycji AI-obrazu, choć decyzja 17 mówi, że jest.
Pozostaje katalog aktorów (PPM → „Generuj obraz AI”). Kreator po „Zastosuj” proponuje „Otwórz kartę”, „Wylosuj
kolejnego”, „Udostępnij na czacie” – ani słowa o portrecie (zrzut 06).

### T4. Dane z karty nie trafiają do opisu
Opis na start = sama nazwa („na start: nazwa”). Kreator właśnie wylosował rolę, moce, pochodzenie, osobowość; tablica
Gotowość ma już `sheetDescription()`, który składa opis z karty. MG przepisuje to ręcznie albo płaci za „Ulepsz opis z
Claude”.

### T5. Token jest drugą płatną generacją z pułapką referencji
Token domyślnie: albo zostaje stary/tymczasowy obraz (nowy portret NIE aktualizuje tokenu – na żywo: po drugim portrecie
token został przy pierwszym), albo trzeba drugiej płatnej generacji z ręcznym ptaszkiem referencji, który wysyła stary
obraz tokenu. Do tego głębia tokenu to trzecia płatna mapa (albo drugie pobranie modelu), choć token to w praktyce kadr
portretu.

### T6. Czekania blokują, okna się mnożą
Każdy krok czeka w swoim oknie (59 s ToonOut, płatna głębia, dwie generacje). Kreator zostaje otwarty pod kartą, okno
głębi trzeba zamykać. Pracownia zbiera partie i „Teraz”, ale nie wycięcia ani głębie portretu.

### T7. GPU: kroki lokalne gryzą się z renderowaniem
W trakcie ToonOut pojawił się toast „Paralaksa portretów chwilowo wyłączona na tym komputerze: jej rysowanie zajmowało
za dużo czasu w każdej klatce. Wróci po przeładowaniu strony” (zrzut 19). Czyli wycięcie psuje paralaksę do przeładowania.
ToonOut przy każdym wycięciu wczytuje model 451 MB (tekst w oknie). Łańcuch lokalnych kroków musi iść po kolei, z jednym
modelem w pamięci naraz.

### T8. Domyślne wartości nie pasują do „zrób postać teraz”
- Tryb „Partia” (do 24 h) domyślny dla portretu i osobno dla tokenu; pierwszy portret nowej postaci MG prawie zawsze chce
  zobaczyć od razu.
- Paralaksa tokenów wyłączona na scenie (flaga sceny), włączona w świecie.
- Na tablicy Gotowość kolumna „Głębia” = „wyłączona” (`depth.enabled` typu = false), a menu portretu i tak oferuje
  „Generuj głębię” – dwa różne znaczenia „wyłączona”.
- Nowy aktor nie pojawia się na tablicy Gotowość (źródło domyślne „Sceny”).
- Okno „Create Actor” bierze ostatnio użyty folder („Team bases”) – rdzeń Foundry, ale dla tego przepływu mylące.

### T9. MG musi znać bebechy
Okno głębi pokazuje ścieżkę pliku, `da2-large · fp16 · 518 px · maska: birefnet-lite · invincible.Actor.superhero`,
„edge hit 80%”; okno wycięcia pokazuje rozmiar modelu i ścieżkę `Data/ai-image-gen/_models/...`. Przydatne w trybie
zaawansowanym, szum w zwykłym przepływie.

### T10. Miny robią drugi, płatny „portret na kolorze”
Warsztat min uznaje wycięcie ToonOut za neutralną minę („gotowa”), ale i tak pisze „Nie ma jeszcze wzorca: pierwsze
uruchomienie zrobi go” – wzorzec to płatne przemalowanie portretu na cyjanie ($0.024 przy jakości high), z którego
dopiero powstają miny. Ten nowy wzorzec zastępuje potem neutralne popiersie. Czyli kto robi miny, płaci za wycięcie
dwa razy innymi drogami i dostaje dwa różne neutralne popiersia.

### Drobne błędy znalezione po drodze (do naprawy bez decyzji)
- B1. Kreator zmienia nazwę aktora („UX Flow Bohater” → „Captain Meta”), ale **nie nazwę prototypu tokenu**; Talking Heads
  wystawił popiersie pod starą nazwą (na żywo).
- B2. Okno tokenu: „Wyślij obecny obraz” wysyła obecny obraz tokenu zamiast aktualnego portretu (na żywo, T5).
- B3. Głębia po wycięciu nie trafia do popiersia TH (T2) [kod].
- B4. ToonOut wyłącza paralaksę portretów do przeładowania (T7, na żywo).
- B5. Brak pozycji AI w menu nagłówka karty plus-ultra (T3, na żywo).
- B6. Lane 1: stare kopie ai-gen/TH zamiast dowiązań (środowisko, nie moduł).

---------------------------------------------------------------------------------------------------------------------

## 3. Docelowy przepływ

### 3.1 Zasada
Jedno polecenie MG = jeden zatwierdzony koszt = cały łańcuch. Po „Użyj tej” (albo po przyjściu partii) potok sam robi:

```
obraz ─► wycięcie ─► głębia (z maską wycięcia) ─► wyrównanie ─► kompozyt z tłem ─► portret
                                                              └► token (kadr kompozytu + ramka) ─► głębia tokenu (kadr mapy)
           └────────────────────────────────────────────────────► popiersie TH (postać bez tła + jej głębia)
```

Kroki darmowe idą same. Kroki płatne idą same **tylko w kwocie, którą MG zatwierdził jednym przyciskiem** (cena na
przycisku obejmuje cały łańcuch). Nigdy więcej.

### 3.2 Gdzie są przełączniki [D1?]
- **Domyślne na typ obrazu**: nowa zakładka **„Potok”** w ustawieniach typu (obok Obraz / Głębia / Upscale / Karta
  postaci / Wycinanie / **Tło**): lista kroków z ptaszkami i metodą każdego (wycięcie: kolor kluczujący / ToonOut /
  OpenAI; głębia: przeglądarka / model obrazu; tło: tak/nie; token: kadr z portretu / osobna generacja / bez zmian;
  popiersie TH: tak/nie). Zakładki Głębia i Wycinanie zostają dla szczegółów.
- **Na jedno uruchomienie**: w oknie „Generuj obraz” jeden wiersz pod opisem:
  `Potem: ☑ wytnij · ☑ głębia · ☑ tło · ☑ token · ☑ popiersie   [szczegóły ▾]` z ceną dopisaną do przycisku.
  Zmiana tutaj nie zmienia ustawień typu (jak dziś „Więcej opcji”).
- **Przepisy tablicy Gotowość** dostają kolumny „Wycięcie” i „Tło”, żeby „Uzupełnij braki” robiło to samo hurtem.

Alternatywa [D1?]: bez nowej zakładki, przełącznik „Automatycznie po wygenerowaniu” na górze zakładek Wycinanie,
Głębia i Tło. Mniej nowego UI, ale łańcuch rozbity na trzy miejsca. Rekomenduję zakładkę „Potok” (jedno miejsce,
kolejność widoczna).

### 3.3 Przejście z kreatora
Ekran „Bohater został zastosowany” dostaje główny przycisk **„Dalej: portret, token i popiersie”**. Otwiera okno
generowania z:
- celem **„Portret + token”** (nowa wartość; „Oba” dziś = jeden kwadratowy obraz),
- opisem złożonym z karty (`sheetDescription` + rola, pochodzenie mocy, wygląd), do poprawienia,
- trybem **„Teraz”** dla pierwszego portretu nowej postaci [D2?],
- wierszem potoku z ustawień typu i łączną ceną.

Kreator zamyka się sam po tym przycisku.

### 3.4 Docelowe liczenie

| # | Krok | K | P | O | W |
|---|------|---|---|---|---|
| 1 | Nowy aktor (bez zmian; folder: brak/ostatni z tej ścieżki [D3?]) | 2 | 1 | 1 | – |
| 2 | Kreator: ikona → Wylosuj → Przegląd → Zastosuj | 4 | 0 | 1 | – |
| 3 | „Dalej: portret, token i popiersie” | 1 | 0 | 1 | – |
| 4 | „Generuj teraz · ~$0.026 (obraz $0.007 + głębia $0.019; reszta za darmo)” | 1 | 0 (opis gotowy) | – | – |
| 5 | Podgląd: „Użyj tej” → potok rusza sam, postęp w oknie i w Pracowni | 1 | 0 | 1 | 1 (nieblokujące) |
| 6 | Popiersie na scenę TH (bez zmian, albo przycisk „Wystaw” na końcu potoku) | 2 | 0 | 0 | – |
| | **Razem** | **11** | **1** | **4** | **1** |
| 7 | Miny (wzorzec = ten sam obraz na kolorze, patrz §5) | +4 | 0 | +2 | +1 |

**Przed → po: 40 → 11 kliknięć, 11 → 4 okna, 5 → 1 czekanie (nieblokujące), 7 → 0 decyzji technicznych w zwykłej
ścieżce** (wszystkie wybory metody siedzą w ustawieniach typu i w „szczegółach”).

Paralaksa tokenu na scenie: flaga sceny domyślnie dziedziczy z ustawienia świata [D4?] – wtedy +0 zamiast +4 na scenę.

### 3.5 Postęp i kolejka
- Okno podglądu po „Użyj tej” nie znika, tylko zamienia się w **listę kroków potoku** (✓ wycięcie 0,4 s · ⟳ głębia… ·
  ○ tło · ○ token · ○ popiersie), z „Zamknij – dokończy się w tle” i linkiem do Pracowni.
- Pracownia dostaje typ zadania „Potok” (jedna pozycja na postać, rozwijana na kroki), żeby wycięcia i głębie portretu
  nie były niewidzialne (T6).
- Kroki GPU (ToonOut, głębia w przeglądarce) idą **po kolei**, jeden model w pamięci, a paralaksa portretów/TH jest na
  ten czas **wstrzymana celowo** i wraca sama po kroku, zamiast toastu o wyłączeniu do przeładowania (B4).
- Partia: potok czeka na wynik partii i rusza sam, gdy przyjdzie (silnik planów już to umie). Plany żyją w przeglądarce
  MG (decyzja 2 z `ux-review/decisions.md`): zamknięta karta = potok czeka, Pracownia pokazuje „czeka na MG”.

### 3.6 Błędy i pieniądze
- **Cena z góry**: przycisk pokazuje sumę płatnych kroków i napis „reszta za darmo”. Krok darmowy ma etykietę „za
  darmo”, krok płatny nazwę modelu i kwotę (wzór: dialog płatnej głębi, zrzut 16, ale w oknie generowania, nie jako
  osobny modal).
- **Nigdy ponad zatwierdzone**: krok płatny, którego cena po przeliczeniu przekroczy zatwierdzoną o > 2% (reguła z
  decyzji 6), staje na „Do akceptacji”. Limity sprawdzane dla całego łańcucha przed startem (decyzja 7).
- **Ponów nigdy nie płaci sam** (decyzja 23). Płatny wynik, który nie przeszedł obróbki, zostaje zachowany i „Zapisz
  ponownie” go używa (mechanizm `recover` głębi już jest).
- **Utrata GPU** (WebGPU device lost, brak WebGPU, zabrakło pamięci): krok darmowy jest raz ponawiany po ponownym
  wczytaniu modelu; za drugim razem staje z „Ponów (za darmo)” i propozycją zamiany na metodę płatną **z ceną, tylko na
  klik MG**. Reszta łańcucha, która od tego kroku nie zależy, idzie dalej (np. token z kompozytu bez głębi).
- **Pierwsze pobranie modelu** (669 MB głębi) nigdy w potoku: jeśli modelu nie ma, potok pokazuje to w ustawieniach typu
  („Pobierz model głębi raz”) i do tego czasu krok głębi jest wyszarzony z powodem.
- Kolejność jest wymuszona przez potok, więc B3 znika. Niezależnie od potoku: zapis głębi powinien aktualizować
  popiersie TH, jeśli to popiersie jest wycięciem tego portretu (naprawa B3 dla ręcznej ścieżki).

---------------------------------------------------------------------------------------------------------------------

## 4. Zakładka „Tło” (nowa funkcja właściciela)

### 4.1 Co robi
Na typ obrazu (zakładka obok Wycinanie): MG wybiera teksturę tła (FilePicker), kadruje ją i skaluje w podglądzie o
proporcjach portretu tego typu (przeciąganie = przesunięcie, kółko/suwak = skala, przyciski „Wypełnij / Zmieść / Kafelki”).
Wycięta postać jest nakładana na to tło: wynik = **portret** i źródło **tokenu**. Edycje, miny i popiersie TH używają
postaci **bez tła**.

### 4.2 Dane (osobno, nic nie ginie)
- Ustawienia typu: `cfg.background = { src, fit: "cover"|"contain"|"tile", scale, x, y }` (+ opcjonalnie przyciemnienie /
  rozmycie tła [D5?]).
- Na dokumencie: `flags.moinens-ai-gen.figure` (oryginał + wycięcie + jego głębia), `.background` (kopia ustawień użytych
  przy tym kompozycie, żeby zmiana typu nie przerabiała starych postaci), `.composite` (plik kompozytu + jego głębia).
- `actor.img` = kompozyt. Historia wersji (już istnieje) obejmuje kompozyt jak każdy inny obraz.
- Zmiana tła później: przycisk „Złóż ponownie z tłem” w menu portretu – darmowy, bez nowego wywołania (postać i jej
  głębia już są).

### 4.3 Kto czego używa
| Odbiorca | Dostaje |
|----------|---------|
| Portret karty | kompozyt (tło + postać) |
| Token | kadr kompozytu (twarz/górna część po masce wycięcia) + ramka Tokenizera; albo postać na tle tokenu [D6?] |
| Popiersie TH | wycięcie bez tła + głębia postaci |
| Miny, edycje („Wyślij obecny obraz”) | postać bez tła, wysyłana jako referencja na kolorze kluczującym, nie jako RGBA [D7?] |
| Paralaksa portretu | kompozyt + mapa kompozytu |

Uwaga do D7: znany kaprys OpenAI – edycje z dwiema referencjami RGBA wracają przezroczyste (pamięć:
„multi-ref edits come back transparent”). Wysyłanie postaci spłaszczonej na kolor kluczujący omija to i od razu daje
obraz gotowy do chroma.

### 4.4 Głębia kompozytu
- Tło = płaska daleka płaszczyzna: stała wartość głębi (domyślnie 0 = najdalej; suwak „Odległość tła” w zakładce Tło
  [D8?]).
- Postać = jej własna mapa (z oryginału, maskowana alfą wycięcia), na brzegu miękkie przejście po alfie, żeby nie było
  „schodka” w paralaksie.
- Mapa kompozytu powstaje lokalnie, za darmo, bez nowego wywołania. Token: kadr tej samej mapy (ten sam kadr co obraz
  tokenu) – **głębia tokenu za darmo**, zamiast trzeciej płatnej mapy (T5).

---------------------------------------------------------------------------------------------------------------------

## 5. Generowanie od razu na kolorze kluczującym (pytanie właściciela)

Dziś: Talking Heads ma cały tor chroma (`expr/chroma.mjs`: 7 etapów, bez kadrowania, wykrywa brak tła i zwraca null;
prompt i stopka „TECHNICAL CONSTRAINT” w `expr/catalog.mjs`; kolory cyjan / magenta / zielony). Używa go tylko do
wzorca i min, po płatnym przemalowaniu. Portret w ai-gen tej opcji nie ma.

Propozycja: w zakładce Potok (albo Obraz) na typ: **„Generuj na kolorze kluczującym”** = dopisek do promptu (tło
jednolite, kolor typu, stopka zakazująca tego koloru na postaci) + chroma zaraz po wygenerowaniu. ToonOut jako zapas,
gdy chroma się nie uda.

### 5.1 Porównanie trzech dróg

| | A. Zwykły obraz → ToonOut | B. Obraz na kolorze → chroma | C. Model zwraca przezroczyste tło |
|---|---|---|---|
| Dostawcy | wszyscy | wszyscy (prompt) | **tylko OpenAI**: GPT Image 2.5 Flare/Sunburst (wg przewodnika OpenAI), 2.6 Flare/Sunburst oznaczone `transparent: true`, ale **niesprawdzone na żywo**; Gemini i OpenRouter: brak |
| Koszt wycięcia | $0 | $0 | $0 dodatkowo (ta sama generacja; PNG zamiast WebP = większy plik) |
| Czas wycięcia | ~59 s na tym PC (GPU, 451 MB wczytywane za każdym razem) | ułamek sekundy (CPU, czysty JS) | 0 (gotowe w odpowiedzi) |
| Jakość krawędzi | najlepsza z testowanych na włosach (test TH 24.11: ToonOut > BiRefNet; lite odrzucony) | dobra przy czystym tle; ryzyko **przebarwień koloru na włosach i półprzezroczystych krawędziach** (despill łagodzi, nie usuwa) | zależna od modelu; możliwe aureole i „zjedzone” cienkie elementy [nie mierzone] |
| Ryzyka | GPU (B4), brak WebGPU, pamięć | model **nie trzyma koloru** (gradient, winieta, cień na tle; częściej Gemini [W]); postać w kolorze klucza (cyjanowy bohater) – trzeba zmienić kolor na typ/postać; **płaskie, studyjne światło** | tylko jeden dostawca; czasem tło nie jest przezroczyste mimo prośby [W] |
| Wygląd z tłem | postać z oryginalnym tłem w świetle sceny; po wycięciu światło pasuje do starego tła | światło studyjne; kompozyt z teksturą może wyglądać „naklejony” | jak B, światło neutralne |
| Pasuje do min TH | nie (wzorzec i tak przemalowuje na kolor: $0.024) | **tak: ten obraz JEST wzorcem** (keyed + chroma, jak dziś), miny robią edycje z niego; bez osobnego przemalowania | częściowo (trzeba spłaszczyć na kolor do edycji) |

[W] = moje przypuszczenie, nie zmierzone tutaj.

### 5.2 Jak to łączy się z „Tłem”
Kompozyt i tak dostarcza tło, więc wada B („płaskie studyjne tło”) znika: tło kluczujące nigdy nie trafia do portretu.
Zostaje światło postaci. Łagodzenie: dopisek do promptu „lighting consistent with: <opis tła z zakładki Tło>” (pole
tekstowe przy teksturze) [D9?] i ewentualnie delikatne dopasowanie koloru postaci do tła przy składaniu [D10?].

### 5.3 Automatyczny wybór i zapas
Po generacji na kolorze: `chromaCutout` → jeśli zwróci null (pasy przy krawędziach nie są kolorem klucza) albo kontrola
jakości wycięcia (udział pikseli półprzezroczystych, przebarwienie w paśmie krawędzi) przekroczy próg → automatycznie
ToonOut na tym samym obrazie (darmowy, 59 s), a w podglądzie znaczek „wycięte ToonOut (kolor nie wyszedł czysto)”.
Nigdy płatna metoda bez kliknięcia.

### 5.4 Rekomendacja [D11?]
Domyślnie dla typów portretowych aktorów: **B (kolor kluczujący + chroma, zapas ToonOut)**. Powody: darmowe i
natychmiastowe u każdego dostawcy, ten sam tor co miny TH (jeden wzorzec zamiast dwóch, oszczędza przemalowanie przy
minach), a tło i tak daje zakładka Tło. C jako opcja dla typów OpenAI, gdy właściciel woli mniej kroków (po teście
na żywo 2.6). A zostaje dla obrazów już istniejących (wgrane portrety, stare postacie) i jako zapas.

Do potwierdzenia testem przed wdrożeniem domyślnym: 10 portretów w stylu świata × (B na Gemini, B na OpenAI, C na
OpenAI 2.5/2.6) z oceną włosów i krawędzi – płatny test, wymaga zgody właściciela.

---------------------------------------------------------------------------------------------------------------------

## 6. Heurystyki (skrót, 0–4)

| Heurystyka | Teraz | Uwagi |
|---|---|---|
| Widoczność stanu | 2 | koszt i postęp w każdym oknie osobno; brak obrazu całości postaci (co jest, czego brak) poza tablicą |
| Zgodność ze światem MG | 2 | „edge hit”, „fp16”, ścieżki plików, klucze typów w zwykłych oknach |
| Kontrola i wolność | 3 | historia, cofnij, podgląd przed użyciem, Ponów bez płacenia – mocne |
| Spójność | 2 | „wyłączona” głębia na tablicy vs dostępna w menu; „Oba” ≠ portret+token; tryb pamiętany osobno na cel |
| Zapobieganie błędom | 2 | kolejność głębia/wycięcie, ptaszek referencji tokenu – pułapki bez ostrzeżeń |
| Rozpoznawanie zamiast pamiętania | 1 | trzeba pamiętać kolejność 6 kroków i gdzie jest ukryta ikona |
| Elastyczność | 3 | tablica Gotowość + przepisy to dobra ścieżka dla ekspertów, ale nowa postać na niej nie widnieje |
| Estetyka / minimalizm | 2 | okna czytelne, ale dużo technicznego tekstu |
| Pomoc przy błędach | 3 | komunikaty po polsku, płatne ostrzeżenia z ceną |
| Pomoc / dokumentacja | 2 | podpowiedzi są, ale nie ma „co dalej” |

Ścieżka emocjonalna: szczyt = losowanie bohatera i pierwszy portret (szybko, efektownie); dołki = szukanie ikony,
pytanie o 669 MB, 59 s wycięcia z toastem o wyłączonej paralaksie, druga płatna generacja tokenu. Koniec (popiersie na
scenie) jest efektowny, ale dociera się do niego zmęczonym. Potok przenosi koniec bliżej szczytu.

---------------------------------------------------------------------------------------------------------------------

## 7. Decyzje dla właściciela [D?] (tymczasowe wybory w nawiasie)

1. **D1** Gdzie przełączniki potoku: nowa zakładka „Potok” na typ + wiersz w oknie generowania (rekomenduję), czy
   przełączniki rozrzucone po Wycinanie / Głębia / Tło?
2. **D2** Pierwszy portret nowej postaci zawsze „Teraz” (z podglądem), a dalsze wg zapamiętanego trybu? (tak)
3. **D3** Folder nowego aktora z tej ścieżki: brak folderu czy ostatni? (to rdzeń Foundry; tylko jeśli kreator tworzy
   aktora sam)
4. **D4** Paralaksa tokenów: nowa scena dziedziczy z ustawienia świata zamiast „wyłączona”? (tak)
5. **D5** Tło: tylko kadr/skala, czy też przyciemnienie i rozmycie? (kadr/skala + przyciemnienie)
6. **D6** Token: kadr kompozytu (darmowy, rekomenduję) czy osobna płatna generacja jako domyślna?
7. **D7** Referencja do edycji i min: postać spłaszczona na kolor kluczujący (rekomenduję) czy RGBA?
8. **D8** Odległość tła w głębi kompozytu: stała „najdalej” czy suwak? (suwak, domyślnie najdalej)
9. **D9** Pole „światło / opis tła” dopisywane do promptu przy generowaniu na kolorze? (tak)
10. **D10** Dopasowanie koloru postaci do tła przy składaniu? (nie na start)
11. **D11** Domyślna metoda wycięcia dla portretów: kolor kluczujący + chroma z zapasem ToonOut (rekomenduję),
    ToonOut, czy przezroczystość OpenAI?
12. **D12** Czy płatny test porównawczy z §5.4 (ok. 30 obrazów, rząd $0.3–1.5 zależnie od modeli) przed ustawieniem
    domyślnej metody?
13. **D13** Wystawić popiersie w TH automatycznie na końcu potoku, czy tylko przycisk „Wystaw”? (tylko przycisk – wystawienie
    widzą gracze)
14. **D14** Głębia w potoku: silnik przeglądarki (darmowy, licencja NC dla V2 Large, 669 MB raz) czy model obrazu
    (płatny, $0.007 w partii / $0.019 teraz)? Dziś zależy od typu.

---------------------------------------------------------------------------------------------------------------------

## 8. Kolejność wdrożenia (propozycja, bez kodu)

1. Błędy B1–B5 (bez decyzji).
2. Przejście z kreatora + opis z karty + cel „Portret + token” (T3, T4).
3. Potok: wycięcie → głębia → popiersie, po kolei, z listą kroków w podglądzie (T1, T2, T6, T7).
4. Zakładka Tło + kompozyt + głębia kompozytu + token z kadru (T5, §4).
5. Generowanie na kolorze kluczującym + zapas ToonOut + wzorzec TH z tego samego obrazu (§5, T10).
6. Kolumny Wycięcie/Tło w tablicy Gotowość i przepisach.

---------------------------------------------------------------------------------------------------------------------

## 9. Sprzątanie po teście (stan przywrócony)

- Lane 1 zatrzymany, `Config/options.json.lock` usunięty, slot i dzierżawa oddane, dowiązanie plus-ultra z powrotem na
  `C:\ipu-tactics`.
- Stare kopie `moinens-ai-gen` / `moinens-talking-heads` wróciły na miejsce w `FoundryVTT-1/Data/modules` (dowiązania
  testowe usunięte). Tymczasowy `Data/ai-image-gen/_models/toonout` (dowiązanie do modelu w głównym Data) usunięty.
- Aktor testowy usunięty, scena TH wyczyszczona (była pusta przed testem), fałszywy klucz usunięty, język klienta z
  powrotem `en`.
- Z logu wywołań lane (`_log/2026-11.json` i `.bak.json`) usunięte 4 wiersze z testu (kopie sprzed w scratchpadzie
  `uxflow-logbak`), żeby atrapy nie psuły wyuczonych cen.
- Zostały (lokalnie na lane, nieszkodliwe): pliki obrazów testu w `FoundryVTT-1/Data/ai-image-gen/invincible/actor-superhero/captain-meta-*`
  i `_candidates/depth/captain-meta-*`, oraz wpisy indeksu głębi w ustawieniu świata lane.
- Port 30000 nie był dotykany. Nic nie pobrano, nic nie zapłacono, kodu modułów nie zmieniano.

---------------------------------------------------------------------------------------------------------------------

## 10. Faza 1 – wdrożona (2026-11-30)

Zakres: B1–B5, potok wycięcie → głębia (z maską wycięcia) → token (kadr portretu, jego głębia = ten sam kadr mapy
portretu, D6) → popiersie TH (tylko obraz; wystawienie to przycisk, D13), zakładka „Potok” + wiersz „Potem:” w oknie
generowania (D1), przejście z kreatora z opisem z karty i „Teraz” dla pierwszego portretu (D2), D4 dla nowych scen,
ukrycie bebechów w zwykłych oknach. Szwy na później: kroki `background` i `keyColour` są w ustawieniach (zawsze
wyłączone i niewidoczne), krok tła wejdzie między głębię a token. Nic z §4/§5 nie zbudowane.

### 10.1 Błędy z audytu

| | Stan | Sprawdzone |
|---|---|---|
| B1 token bez nowej nazwy | kreator zmienia też `prototypeToken.name`, gdy był pusty albo równy starej nazwie aktora (część migawki, „Cofnij” go przywraca) [D18?] | na żywo: aktor i token „Password” |
| B2 „Wyślij obecny obraz” dla tokenu brał stary token | najpierw zawsze portret, potem tokeny [D17?] | test `test-current-ref` |
| B3 głębia po wycięciu nie trafiała do popiersia | po zapisie mapy (hook `moinensAiGen.depthSaved`) popiersie, którego obraz to wycięcie tego portretu, dostaje głębię | na żywo: `art.depth` ustawione po kroku głębi |
| B4 ToonOut wyłączał paralaksę portretów do przeładowania | kroki GPU biorą „blokadę GPU”; paralaksa portretów i tokenów czeka i wraca sama (strażnik klatek wyzerowany) | na żywo: brak toastu przy 51–53 s ToonOut; samo wstrzymanie/powrót paralaksy nieoglądane |
| B5 brak „Obraz AI” w menu ⋮ karty | jedna pozycja „Obraz AI” (decyzja 17) | na żywo, zrzut 26 |

### 10.2 Pomiar na żywo (lane 8, `claude` = MG, PL, 1600×900, atrapy OpenAI, ToonOut lokalnie)

Przejście 1 (ustawienia typu bez zmian: ToonOut + głębia w przeglądarce; modelu głębi nie ma w tej przeglądarce):

| # | Krok | K | P | O | W | Zrzut |
|---|------|---|---|---|---|-------|
| 1 | Nowy aktor (bez zmian w kodzie, nie przeklikany ponownie; liczba z audytu) | 2 | 1 | 1 | – | – |
| 2 | Kreator: ikona → „Wylosuj bohatera” → „Przegląd” → „Zastosuj” | 4 | 0 | 1 | – | – |
| 3 | „Dalej: portret, żeton i popiersie” (kreator zamyka się sam; „żeton” wg słownika plus-ultra, D28) | 1 | 0 | 1 | – | 27 |
| 4 | Okno generowania: opis z karty, „Teraz” już wybrane, wiersz „Potem:” → „Generuj teraz” | 1 | 0 | – | 1 (generacja) | 28 |
| 5 | Podgląd: „Użyj tej” → podgląd zamienia się w listę kroków; potok idzie sam (35 s, w tle) | 1 | 0 | 1 | – (nieblokujące) | 29–31 |
| 6 | „Wystaw w Talking Heads” na końcu listy kroków | 1 | 0 | 0 | – | 31–32 |
| | **Razem** | **10** (+1, jeśli MG zamyka listę kroków) | **1** | **4** | **1** | |

**Przed → po (zmierzone): 40 → 10 kliknięć (11 z zamknięciem listy), 11 → 4 okna, 5 → 1 czekanie, 7 → 0 decyzji
technicznych.** Głębia w tym przejściu: pominięta z powodem „Modelu głębi nie ma jeszcze w tej przeglądarce. Pobierz go
raz w oknie głębi…” (potok nigdy nic nie pobiera); token z kadru bez głębi, popiersie bez głębi.

Przejście 2 (głębia typu = model obrazu, płatna, atrapa): okno generowania pokazuje „Cena obejmuje: głębia $0.019;
reszta za darmo” i „Generuj teraz · do ~$0.026” (zrzut 33). Głębia ruszyła bez dodatkowego kliknięcia (mieści się w
zatwierdzonej kwocie), maska z wycięcia, token z kadrem mapy portretu, popiersie z głębią (zrzuty 34–36). Te same
kliknięcia co wyżej. Koszt w wierszu ($0.030) pochodzi ze zmyślonego `usage` atrapy, nie z cennika.

Zrzuty 26–37 w `dev/screenshots/ux-flow/` (26 menu ⋮, 37 zakładka „Potok”). Film (pokaz klatek z obu przejść, 33 s):
`dev/videos/pipeline/character-pipeline-walk.webm`.

### 10.3 Niezweryfikowane na żywo

- Krok głębi silnikiem przeglądarki w potoku (model nie był pobrany; pobierania nie robiłem), w tym maska wycięcia
  zamiast BiRefNet i powtórka po utracie GPU.
- Ścieżki błędów: utrata GPU → „Ponów (za darmo)” / płatna alternatywa, „Do akceptacji” (wycena wyższa niż
  zatwierdzona), „Zapisz ponownie” po płatnym kroku – tylko kod i testy czystych reguł.
- Wybór z partii (D16), wiersz „Potok” w Pracowni (zarejestrowany, nieoglądany), widok gracza, paralaksa tokenu
  na płótnie z nową mapą, wstrzymanie i powrót paralaksy portretu w trakcie kroku GPU (widać tylko brak toastu).

### 10.4 Znalezione przy teście, nie naprawione

- **ToonOut raz na wczytanie strony.** Po udanym wycięciu ONNX Runtime niszczy swoje urządzenie WebGPU (`lost.reason =
  "destroyed"`), a ToonOut traktuje to jak awarię: następne wycięcie w tej samej karcie chce F5. Potok pokazuje to
  poprawnie (krok wyłączony z powodem, potem przeładowanie albo płatna metoda), ale dwie postacie pod rząd = F5
  pomiędzy [D26?].
- Notatka kroku wycięcia mówi „Pobieram model”, choć to wczytanie lokalnych segmentów z `_models` (istniejący napis).
- Środowisko: pakiet `chargen-tables` plus-ultra nie otwiera się na lane'ach przez dowiązanie (LevelDB nie umie
  zmienić nazwy pliku przez junction; to samo w logu lane 20). Na teście folder modułu był prawdziwy, z dowiązaniami
  dzieci i własnym `packs`.

### 10.5 Nowe decyzje [D?] (wybór tymczasowy, wdrożony)

15. **D15** Zakładka „Potok” pokazuje metodę wycięcia i głębi tylko do odczytu, z „Zmień” prowadzącym do zakładek
    Wycinanie / Głębia (bez dublowania pól). Token: „Kadr z portretu” albo „Bez zmian”; osobna płatna generacja tokenu
    zostaje celem „Token” w oknie generowania.
16. **D16** Wybór z partii: darmowe kroki ruszają same, płatne czekają na klik (partia nie niesie zgody na cenę). Partie
    wstawiane same (bez podglądu) w fazie 1 potoku nie uruchamiają.
17. **D17** B2: portret idzie jako pierwszy obraz także przy generowaniu tokenu.
18. **D18** B1: nazwa tokenu zmienia się tylko, gdy była pusta albo równa starej nazwie aktora (ręcznie nadanej nie
    ruszamy).
19. **D19** „Portret + token” to portret + krok tokenu z kadru w potoku, nie nowy cel w oknie.
20. **D20** Postęp: osobne okno listy kroków otwierane w miejscu podglądu (podgląd się zamyka); zamknięcie nie
    zatrzymuje potoku, Pracownia ma swój wiersz.
21. **D21** Opis z karty po angielsku (to tekst promptu): imię, rola, moce (do 5), wygląd; plus-ultra składa go sam.
22. **D22** D4 tylko dla nowych scen (hook `preCreateScene`); istniejące sceny bez zmian; jawne `false` przy tworzeniu
    zostaje.
23. **D23** Jedna kolejka potoku na stronę: kroki idą po kolei także między postaciami (płatna głębia jednej może
    opóźnić ToonOut drugiej).
24. **D24** Głębia tokenu tylko wtedy, gdy krok głębi zrobił mapę w tym samym uruchomieniu (inaczej token bez głębi,
    z notatką).
25. **D25** Po utracie GPU darmowa powtórka wymaga przeładowania: automatyczna powtórka kończy się od razu i proponuje
    F5 albo płatną metodę na klik (nigdy sama).
26. **D26** ToonOut po udanym wycięciu wymaga F5 przed następnym (§10.4): zostawić (tak jest dziś) czy traktować
    `reason: "destroyed"` jako zwykłe zwolnienie i tworzyć urządzenie od nowa (do sprawdzenia na żywo)?
27. **D27** W potoku ostrzeżenie o niedopasowaniu mapy generatywnej nie wyskakuje jako trwały toast z IoU / px; mówi
    o nim notatka kroku, liczby są w „Szczegóły” (okno Głębia bez zmian).

### 10.6 Sprzątanie po teście

Lane 8 (lane 1 odrzucił dowiązania do głównego Data – tryb ścisły): serwer zatrzymany, `options.json.lock` brak, slot
oddany, `invincible-plus-ultra` z powrotem dowiązane do `C:\ipu-tactics`, dodane na czas testu dowiązania (TH,
`_models`) i folder atrapy usunięte, aktor testowy, pliki `password-*`, wpisy indeksu głębi i 5 wierszy logu wywołań
usunięte, ustawienia świata (moduły, typ obrazu, klucz, język) przywrócone. Został pusty folder `C:\ux-pipeline-ipu`
(narzędzie nie pozwala usunąć folderu w katalogu głównym dysku). Port 30000 nietknięty, nic nie pobrano, nic nie
zapłacono.
28. **D28** Przycisk kreatora w plus-ultra brzmi „Dalej: portret, żeton i popiersie”: słownik plus-ultra (A12) zakazuje „token” po polsku; w ai-gen zostaje „Token”. Zrzut 27 pokazuje jeszcze starą wersję.

---------------------------------------------------------------------------------------------------------------------

## 11. Faza 2 – Tło (wdrożona 2026-11-30)

Zakres: §4 (zakładka „Tło”, dane na dokumencie, kto czego używa, głębia kompozytu), D5 (kadr/skala + przyciemnienie),
D8 (suwak „Odległość tła”, domyślnie najdalej), D7 (referencja = postać spłaszczona na kolor kluczujący). D10 (dopasowanie
koloru) nie zrobione, zgodnie z wyborem „nie na start”.

### 11.1 Co jest

- **Zakładka „Tło”** (typy portretów aktorów, za „Wycinanie”): karta Tekstura (podgląd w proporcjach portretu,
  przeciąganie = przesunięcie, kółko = skala, strzałki i +/- z klawiatury, „Wybierz” = FilePicker, „Usuń teksturę”),
  karta Kadr (Wypełnij / Zmieść / Kafelki, skala, przesunięcia, przyciemnienie, „Wyzeruj”), karta Głębia (odległość
  tła). Zapis: `cfg.background = { src, fit, scale, x, y, dim, depth }`. Pusta tekstura = krok pominięty i niewidoczny.
- **Krok potoku „Tło”** między głębią a tokenem: postać (wycięcie tego uruchomienia) na teksturze → nowy plik
  `<nazwa>_composite-<id>.webp` obok wycięcia; mapa głębi kompozytu (tło = płaszczyzna, postać = własna mapa z miękkim
  brzegiem, nigdy za tłem) zapisana jak każda mapa (silnik `composite`, indeks głębi). Za darmo, ~1.3 s.
- **Flagi** `figure` (oryginał, wycięcie, głębia postaci), `background` (kopia ustawień użytych), `composite` (plik,
  mapa, czas, historia do 5 poprzednich kompozytów). Oryginał i wycięcie nigdy nie są nadpisywane (reguła w kodzie,
  test).
- **Kto czego używa:** portret = kompozyt, token = kadr kompozytu (głębia = kadr mapy kompozytu), popiersie TH =
  wycięcie + głębia postaci, „Wyślij obecny obraz” (miny, edycje) = postać spłaszczona na kolorze kluczującym (cyjan,
  magenta albo zieleń – ten, którego najmniej w postaci), miniatura w oknie generowania z dopiskiem.
- **„Złóż ponownie z tłem”** (menu portretu, `api.background.open(actor)`): to samo okno edytora, start od tła użytego
  przy ostatnim kompozycie, podgląd z prawdziwą postacią, „Tło typu” wczytuje ustawienia typu. „Złóż” = potok tylko z
  krokami Tło (+ Token, gdy typ robi token z kadru); za darmo, bez wywołania API.
- Pliki: `scripts/background/{background-core,background-flow,background-editor,background-app}.mjs`,
  `templates/{background-editor,background-app}.hbs`, `dev/test-background.mjs`; zmiany w potoku (`pipeline-core`,
  `pipeline-run`, `pipeline-app`, `entry`), `config-app`, `config-store`, `generate-dialog`, `depth/run`,
  `templates/config.hbs`, `styles/module.css`, 44 klucze w każdym języku (dopisane).

### 11.2 Pomiar na żywo (lane 8, `claude` = MG, PL, 1600×900, atrapy OpenAI, ToonOut lokalnie, głębia = model obrazu atrapa)

| Ścieżka | Kliknięcia | Uwagi |
|---|---|---|
| Ustawienie tła typu (raz) | 9: zakładka Tło, Wybierz, 2 foldery, plik, Zatwierdź, Kafelki, przeciągnięcie, Zapisz (+ suwaki wg gustu) | zrzuty 38–40 |
| Nowa postać z tłem | **10, jak w fazie 1** – krok Tło nie dodaje ani kliknięcia ani okna; cena w wierszu bez zmian (tło za darmo) | zrzuty 41–44 |
| Złóż ponownie z innym tłem | menu portretu → pozycja (2) + Wybierz/plik (4–5) + Złóż (1) | zrzuty 47–50; okno otwarte przez API, nie z menu |

Sprawdzone: `actor.img` = kompozyt (cegły za postacią, potem zmierzch), token = kadr kompozytu z ramką Tokenizera,
mapa kompozytu: tło 0 (najdalej) i 76 przy odległości 0.3 (= 0.3·255), miękki brzeg postaci (zrzut 45), popiersie TH
bez tła z głębią postaci (46), `art` TH nietknięte po ponownym złożeniu, historia kompozytu ma oba poprzednie pliki,
referencja D7 = PNG 1024 z cyjanowym tłem. Wywołania sieci: tylko atrapy `api.openai.com` przy generowaniu; ponowne
złożenie nie wysyła nic. Film: `dev/videos/pipeline/background-phase2-walk.webm` (pokaz 13 zrzutów, 29 s).

Naprawione w trakcie testu: „Wypełnij” z przesunięciem pokazywało czarny pas (przesunięcie z kafelków przeszło do
wypełnienia) – teraz przesunięcie w „Wypełnij” zatrzymuje się na brzegu tekstury, gdy tekstura pokrywa kadr (test);
`figure.at` = 0 dla postaci bez daty – dostaje czas kompozytu.

### 11.3 Niezweryfikowane na żywo

- Pozycja „Złóż ponownie z tłem” klikana z menu portretu (jest w `entriesFor`, ale „Obraz AI” z menu ⋮ karty nie
  otworzył mi menu portretu w tym arkuszu; okno otwierałem przez `api.background.open`).
- Miniatura postaci w oknie generowania (D7) i realna edycja z tą referencją (tylko API: blob PNG na cyjanie).
- „Zmieść” na żywo, ponowne złożenie z wycięcia ręcznego (bez potoku), krok Tło po błędzie wycięcia (powinien
  pominąć z „needsCutout”), widok gracza, paralaksa portretu/tokenu z mapą kompozytu na płótnie.

### 11.4 Nowe decyzje [D?] (wybór tymczasowy, wdrożony)

29. **D29** Zakładka Tło tylko dla typów portretów aktorów (inne typy jej nie widzą).
30. **D30** Kafelki w naturalnym rozmiarze tekstury w pikselach × skala (nie względem kadru).
31. **D31** „Zmieść”: czarne pasy tam, gdzie tekstura nie sięga; „Wypełnij” nie pozwala odsłonić brzegu (przesunięcie
    się zatrzymuje), chyba że skala < 1.
32. **D32** Promień miękkiego brzegu postaci w mapie głębi stały (0.6 % krótszego boku, min 2 px), bez suwaka.
33. **D33** Postać bez mapy głębi: kompozyt bez mapy (notatka kroku), nie płaska mapa z samym tłem.
34. **D34** Krok Tło domyślnie włączony, ale bez tekstury pominięty i ukryty wszędzie (wiersz, lista kroków, Pracownia).
35. **D35** „Złóż ponownie” robi też nowy token, gdy typ ma „Token: kadr z portretu”; popiersia nie rusza.
36. **D36** „Złóż ponownie” działa też dla portretu wyciętego ręcznie (flaga wycięcia z tym samym obrazem), nie tylko
    po potoku.
37. **D37** D7: kolor kluczujący wybierany sam (cyjan → magenta → zieleń, najmniej obecny w postaci).
38. **D38** D5 = tylko przyciemnienie (bez rozmycia).
39. **D39** Miny TH zostają przy kotwicy `art.base` (oryginał) – bez zmian w TH; `api.background.figureOf` wystawione,
    gdyby TH chciało postać.
40. **D40** Mapa głębi tokenu zapisana dla pliku kadru bez ramki (zachowanie fazy 1); indeks nie zna pliku z ramką
    Tokenizera (do sprawdzenia przy paralaksie tokenów).

### 11.5 Sprzątanie po teście

Lane 8: serwer zatrzymany, `options.json.lock` usunięty, slot oddany. Aktor testowy, pliki `tlo-test-*` /
`tlo_test.Token.*`, kandydat głębi, folder `_bgtest` (dwie tekstury proceduralne) i dodane dowiązania (TH, `_models`)
usunięte; log wywołań przywrócony z kopii; ustawienia świata ai-gen i TH (powstały w tym teście z migracji) usunięte,
`moduleConfiguration` bez ai-gen i TH, język `en`, klucz i wpisy ai-gen w localStorage karty usunięte. Port 30000
nietknięty, nic nie pobrano, nic nie zapłacono.

## 12. Faza 3 – kolor kluczujący (wdrożona 2026-11-30)

Zakres: §5 (generowanie od razu na kolorze kluczującym), D9 (opis światła sceny), D11 (domyślnie klucz + wycięcie
chroma, zapas ToonOut), D37 (kolor wybierany sam). D12 (płatny test porównawczy) **nie uruchomiony** – przygotowany
skrypt, niżej koszt.

### 12.1 Co jest

- **Potok, zakładka „Potok” typu:** nowy zestaw „Tło obrazu”: *Kolor kluczujący + wycięcie od razu* (domyślnie),
  *Przezroczyste tło z modelu* (tylko modele OpenAI, które to umieją; inne spadają na klucz, z ostrzeżeniem w
  zakładce), *Zwykły obraz* (jak dotąd). Wybór koloru: *Sam* / cyjan / magenta / zieleń. Zapis:
  `cfg.pipeline.genBg` (`key|transparent|none`) i `cfg.pipeline.keyColour` (`auto|cyan|magenta|green`).
- **Prompt:** przy kluczu do opisu dochodzi blok `--- BACKGROUND ---` (płaski kolor od brzegu do brzegu, bez cienia,
  głowa w kadrze), `LIGHTING` ze światłem sceny z zakładki Tło (D9; pole „Światło na postaci”, po angielsku, maks. 300
  znaków; puste = równe światło studyjne) i na końcu stopka `TECHNICAL CONSTRAINT` przeniesiona słowo w słowo z TH
  (`scripts/expr/catalog.mjs`). Sprawdzone na żywo: prompt ma wszystkie trzy części z cyjanem i tekstem światła.
- **Wycięcie:** `scripts/keycut/chroma.mjs` = kopia `chroma.mjs` z TH bajt w bajt (nagłówek VENDORED; test pilnuje
  zgodności z TH; TH nieruszone, nic nie importowane z TH w czasie działania). `keycut-core.mjs` dokłada kontrolę
  jakości: czy coś usunięto / czy coś zostało, nierówne tło (cień, winieta przy brzegach), kolor klucza na postaci
  (ciemniejszy odcień klucza wycięty daleko od brzegu = ubranie w kolorze klucza), przebarwienie brzegów (spill),
  za dużo półprzezroczystych pikseli. Gdy jakość nie przejdzie albo tła nie da się rozpoznać – **ToonOut sam**, w tym
  samym kroku, z notatką dlaczego. Przezroczyste tło z modelu: najpierw jego alfa, przy braku alfy ToonOut.
- **Kolor sam (D37/D43):** pierwszy z cyjan → magenta → zieleń, którego nie ma w opisie (słowa EN i PL: teal, turkus,
  różowy, fiolet, zielony…) i którego nie zapisano na postaci (`flags.moinens-ai-gen.keyAvoid`, ustawiane, gdy kontrola
  znajdzie kolor klucza na postaci; maks. 2, najnowszy pierwszy).
- **Krok „Tło” przy kluczu:** obraz na kolorze nigdy nie zostaje portretem. Z teksturą = kompozyt jak w fazie 2; bez
  tekstury = sama postać na przezroczystym tle jest „kompozytem” (WebP z alfą), token wycinany z niego (tryb
  `clear`, notatka „Bez tła: sama postać jest portretem”).
- **Lista kroków** pokazuje metodę: „Kolor kluczujący (cyjan) wycięty od razu, w tej przeglądarce.” / „Przezroczyste
  tło z modelu użyte bez zmian.” / „Wycięte ToonOut: kolor kluczujący nie wyszedł czysto (powód).”; w Szczegółach:
  `chroma-cyan · 210 ms · clear…, inner…, shaded…, spill…, junk…, soft…` albo `chroma: noKey · 39 ms → toonout · 56.6 s`.
  Wiersz „Potem:” w oknie generowania ma podpowiedź z kolorem; krok Tło w wierszu ukryty, gdy będzie „bez tła”.
- Pliki nowe: `scripts/keycut/{chroma,keycut-core,keycut-flow}.mjs`, `dev/test-keycut.mjs` (16 testów),
  `dev/keycut-compare.mjs` (D12). Zmienione: `pipeline/pipeline-core.mjs`, `pipeline/pipeline-run.mjs`,
  `background/background-core.mjs` (`light`), `background/background-flow.mjs` (`clear`), `generate-flow.mjs`,
  `generate-dialog.mjs`, `pick-app.mjs`, `config-app.mjs`, `templates/config.hbs`, `lang/{en,pl}.json` (+37 kluczy w
  każdym), `dev/test-pipeline.mjs`, `dev/test-background.mjs`. Wszystkie `dev/test-*.mjs` (80) przechodzą, w tym
  `test-lang-expand`.

### 12.2 Pomiar na żywo (lane 8, `claude` = MG, PL, 1600×900, atrapa OpenAI malująca postać na kolorze z promptu, ToonOut lokalnie)

| Ścieżka | Wynik |
|---|---|
| Nowa postać → ⋮ → „Obraz AI” → Generuj teraz → Użyj tej | wycięcie chroma 0.4 s (cyjan, 210 ms samego cięcia), Tło „clear” 0.4 s, Token 0.5 s, Popiersie; `actor.img` = WebP 1024×1536 z przezroczystym rogiem i kryjącą postacią, token = kadr; kliknięć tyle co w fazie 1 |
| Wymuszona porażka (atrapa maluje brązowy gradient zamiast koloru) | chroma `noKey` po 39 ms → ToonOut 57 s (pierwsze uruchomienie na stronie) → Tło clear, Token, Popiersie; notatka z powodem; `keyAvoid` nie ustawione (to nie kolor na postaci) |
| Tryb „Partia” | wiersz bez klucza (D42) |

Film: `dev/videos/pipeline/keycut-phase3-walk.webm` (pokaz 8 zrzutów, 24 s). Sieć: tylko atrapy `api.openai.com`.

**„Obraz AI” z menu ⋮ karty (pytanie z §11.3):** to nie błąd. Pozycja otwiera okno generowania (tak ją zrobiono w
`sheet-button.mjs`, zgodnie z decyzją 17 przeglądu UX: „jest też w menu nagłówka”), nie menu portretu. Na żywo:
kliknięcie otwiera „Generuj obraz” (zrzut zaraz po kliknięciu pokazał jeszcze menu – zrzuty na lane chwilę się
spóźniają; stąd mylne „nie otworzył” w fazie 2). Kod bez zmian (D48).

### 12.3 Niezweryfikowane

- Prawdziwe modele: czy Nano Banana / GPT Image naprawdę malują płaski kolor, jak często kontrola odrzuca, czy progi
  (D44) nie są za ostre/za łagodne – tylko obrazy syntetyczne (testy) i atrapa. To jest pytanie D12.
- Przezroczyste tło z modelu na żywo (GPT Image 2.5 / 2.6; 2.6 z przezroczystością tylko w katalogu, nie sprawdzone).
  `gpt-image-2` nie ma przezroczystości i nie ma go w katalogu modułu.
- Klucz + tekstura (kompozyt) w jednym przebiegu na żywo – ścieżka kompozytu ta sama co w fazie 2, sprawdzona tylko
  testami; na lane typ nie miał tekstury.
- Ustawienie `keyAvoid` po prawdziwym „kolor na postaci” i następny obraz w innym kolorze – tylko testy.
- Zakładka Potok: przy kroku Tło nadal stoi stara uwaga „Brak tekstury w zakładce Tło tego typu”, choć przy kluczu krok
  i tak działa (tryb bez tła) – kosmetyka, nie zmieniana.
- Pozycja „Złóż ponownie z tłem” klikana z menu portretu (ikona portretu na karcie) – dalej nie klikana na żywo.
- Widok gracza, Gemini/OpenRouter przez prawdziwe API.

### 12.4 D12 – płatny test porównawczy (uruchomiony 2026-11-30, 5 portretów × 3 drogi; wyniki i poprawki w §12.7)

`dev/keycut-compare.mjs`: 10 portretów (luźne włosy, cyjanowy kostium, poświata, peleryna, skrzydła…) × 4 drogi:
B-gemini (Nano Banana 2.1 na kluczu → chroma), B-openai26 (GPT Image 2.6 Flare medium na kluczu → chroma),
C-openai25 / C-openai26 (przezroczyste tło z modelu → alfa). Zapis bez strat do `ai-image-gen/_keycut-test/<data>/`,
raport `report.json` + `report.html` (obraz, wycięcie na szachownicy i na czerni, metryki, co spadłoby na ToonOut).
Uruchomienie z konsoli MG: `T.plan({typeKey})` (za darmo, tabela kosztu), potem `T.run({typeKey, yes: true})`.
**Koszt (szacunek z tabel modułu): ~0,136 $ na portret, ~1,36 $ za całość (≈0,82 $ przy jakości „low”).**

### 12.5 Nowe decyzje [D?] (wybór tymczasowy, wdrożony)

41. **D41** Klucz + brak tekstury w typie → portretem jest sama postać na przezroczystym tle (kompozyt „clear”);
    obraz na kolorze nigdy nie zostaje portretem.
42. **D42** Klucz tylko dla „Teraz”; „Partia” zawsze zwykły obraz (wyniki partii mogą wejść bez potoku).
43. **D43** Kolor sam: słowa koloru z nazwy i opisu (EN/PL) + flaga postaci `keyAvoid` (maks. 2) → pierwszy wolny z
    cyjan, magenta, zieleń.
44. **D44** Progi kontroli jakości tymczasowe, zmierzone tylko na obrazach syntetycznych; D12 je dostroi.
45. **D45** „Przezroczyste tło” dla modelu bez tej opcji → kolor kluczujący (ostrzeżenie w zakładce); kandydat z alfą
    cięty najpierw po alfie, ToonOut przy braku alfy.
46. **D46** Światło D9 jako osobne pole w zakładce Tło (po angielsku, maks. 300 znaków); trafia do promptu tylko przy
    kluczu.
47. **D47** Zapas zawsze ToonOut (lokalny, darmowy), nigdy automatycznie płatny; ponowienie kroku wycięcia przechodzi
    cały łańcuch od nowa (chroma → ToonOut).
48. **D48** „Obraz AI” w menu ⋮ karty zostaje skrótem do generatora (bez zmian); menu portretu = ikona portretu.
49. **D49** Popiersie/miny TH bez zmian (D39): kotwica = oryginał; obraz na kluczu nie jest dawany TH jako gotowy
    materiał.
50. **D50** Cięcie chroma w głównym wątku przeglądarki (~0,1–1 s dla 1024×1536), bez workera.

### 12.6 Sprzątanie po teście

Lane 8: serwer zatrzymany, `options.json.lock` usunięty, slot oddany. Aktor „Klucz Test” i jego pliki
(`klucz-test-*`, `klucz_test.Token.*`), folder atrapy `_p3mock`, dodane dowiązania (TH, `_models`) usunięte; dane
świata `invincible` i log wywołań przywrócone z kopii; klucz atrapy wyczyszczony, `moduleConfiguration` przywrócone,
język `en`, rozmiar widoku zresetowany, karta zamknięta. Port 30000 nietknięty, nic nie pobrano, nic nie zapłacono.

### 12.7 D12 – wyniki i poprawki (2026-11-30, bez nowych płatnych wywołań)

Test D12 (`FoundryVTT-20/Data/ai-image-gen/_keycut-test/2026-11-30-06-31/`, 0,23 $): 5 portretów × B-openai26 (GPT 2.6 na kluczu → chroma),
C-openai25, C-openai26 (tło „transparent”). B-gemini nie poszedł: brak klucza Gemini (skrypt pominął drogę po cichu).
Co wyszło: wszystkie 5 B przeszły stare progi, choć p5 (złota poświata) miał dwie kryjące jasnocyjanowe kieszenie
między palcami i białe drobinki poświaty z cyjanową obwódką, p2 cyjanowy klin przy skroni/policzku, p1 jasnoniebieskie
pasma w rudych włosach. Wszystkie 10 C: model namalował scenę (miasto) z alfą ~188–252 wszędzie, p1-C26 z łatą
prawdziwej przezroczystości za namalowanym tłem – stary kod złapał je jako `noAlpha`, ale tylko dlatego, że nic nie
było w pełni przezroczyste. Raport `report.html` nie zapisał się (upload Foundry nie przyjmuje .html).

Poprawki (`scripts/keycut/keycut-core.mjs`, test offline `dev/keycut-d12-rerun.mjs` + `dev/png-node.mjs`):
- **Nowa miara spill:** piksele widoczne (alfa ≥ 64) w odcieniu klucza (cos barwy z osią klucza ≥ 0,85, zabarwienie
  ≥ 0,12) w łatach (8-spójnych) sięgających 24 px od przezroczystego tła albo głębiej, gdy szczyt zabarwienia ≥ 0,2
  (kieszeń zamknięta przez postać); udział w powierzchni postaci. Test barwy trzyma granatowy/fioletowy kostium poza
  miarą (cos ~0,6). Stara miara (pierścień 2–8 px, półprzezroczyste liczone jako spill) dawała 0,075 dla czystych
  długich włosów p1 i 0,04 dla p2 – nie dało się postawić progu.
- **Naprawa lokalna przed ToonOut:** każda łata ≤ 0,1 % postaci (razem ≤ 0,5 %) jest „odmieszana” od klucza:
  zabarwienie kn = 1 − alfa, kolor F = (c − kn·K)/(1 − kn) – zero koloru klucza, jasna kieszeń w poświacie staje się
  miękkim, półprzezroczystym światłem; blady brzeg łaty (zabarwienie ≥ 0,03, cos ≥ 0,7) do 4 px dookoła idzie z nią.
  Większe = problem nie jest lokalny → ToonOut jak dotąd. Lista kroków: „…wycięty od razu, w tej przeglądarce;
  resztki koloru przy brzegu wyczyszczone (N px).”, w Szczegółach `chroma-cyan+repair` i metryki `spill0`, `fixed`.
- **Progi (D44 → D51):** SPILL_MAX 0,15 (pierścień) → **0,0003 udziału postaci PO naprawie** (przed naprawą: p1 0,00031,
  p2 0,00038, p5 0,00153 = widoczny spill; p3 0,00004, p4 0,00007 = czyste); SOFT_MAX 0,25 → **0,05** (D12: 0,002–0,016;
  syntetyczna obwódka pół-klucza 6 px = 0,13 → ToonOut jako „soft”). Kontrole tła i koloru na postaci czytają cięcie
  sprzed naprawy (naprawa celowo robi kieszenie półprzezroczyste).
- **alphaCut:** nowy powód `paintedBg` – więcej niż 10 % obrazu półprzezroczyste albo namalowane tło widoczne na > 10 %
  pasa lewego/prawego/górnego brzegu (także z łatą prawdziwej przezroczystości); `noAlpha` tylko dla obrazu w pełni
  kryjącego. D12: soft 0,52–0,998, brzeg 0,50–1 na wszystkich 10.
- **Prompt drogi „transparent”:** `withAlphaPrompt` – blok `--- BACKGROUND ---`: w pełni przezroczyste tło, odizolowana
  postać, bez sceny/miasta/nieba/podłogi/tła/cienia, „styl opisuje sposób malowania, NIE miejsce do pokazania” + światło
  D9. Idzie tylko przy biegu, w którym potok poprosił o przezroczystość (`cfg.alphaBg`), nie przy zwykłym ustawieniu
  typu. Tak samo w `keycut-compare.mjs` dla dróg C.
- **UI:** „Przezroczyste tło z modelu (mniej pewne)”, podpowiedź z wynikiem D12 (0/10), opcja przeniesiona na koniec
  listy; „Kolor kluczujący” z dopiskiem „Zalecane (domyślne)”.
- **keycut-compare.mjs:** raport `report.md` (tabela z obrazkami; `.txt` gdy .md odrzucone) zamiast `report.html`;
  droga bez klucza dostawcy: ostrzeżenie w `plan()`, `skipped` w `report.json`, wiersz „not run: no API key for …”.

Wynik ponownego przeliczenia 15 obrazów D12 (`node dev/keycut-d12-rerun.mjs --png`):

| obraz | D12 (stary kod) | sama chroma, nowe progi | po naprawie |
|---|---|---|---|
| p1 B | pass | spill (0,00031, pasma we włosach) | **naprawiony** |
| p2 B | pass | spill (0,00038, klin przy policzku) | **naprawiony** |
| p3 B | pass | pass | pass |
| p4 B | pass | pass | pass |
| p5 B | pass | spill (0,00153, kieszenie, poświata) | **naprawiony** |
| 10 × C | noAlpha | – | ToonOut: `paintedBg` |

Obejrzane (na czerni i szachownicy, `_rerun-p5-hand.png`, `_rerun-p5-pockets.png`, `_rerun-p2-temple.png`,
`_rerun-p2-sliver.png`, `_rerun-p1-hair.png` w folderze D12): kieszenie p5 z jasnego cyjanu → neutralne, miękkie
półprzezroczyste światło; klin p2 → beżowo-szary, bez cyjanu; pasma p1 → szare. Żaden piksel nie stracił więcej niż
połowy alfy, twarz/dłonie/kostiumy nietknięte (podgląd całych postaci przed/po). Zostaje: białe drobinki poświaty p5
są dalej kryjące (bez cyjanowej obwódki) – miękka alfa dla nich wymagałaby zgadywania, nie robione. Czas cięcia z
naprawą w node ~0,4–0,55 s na 1024×1536.

Niezweryfikowane: na żywo w Foundry (notatka kroku, upload `report.md`), droga „transparent” z nowym promptem (wymaga
płatnego testu), B-gemini (brak klucza), progi na większej próbie niż 5 obrazów (p1 leży tuż nad progiem).

### 12.8 Nowe decyzje [D?] (wybór tymczasowy, wdrożony)

51. **D51** Progi kontroli (zastępują D44): spill = udział łat w kolorze klucza po naprawie ≤ 0,0003; soft ≤ 0,05;
    reszta bez zmian. Kalibracja na 5 obrazach D12 – do ponownego sprawdzenia przy następnym teście.
52. **D52** Najpierw naprawa lokalna (odmieszanie łat od klucza), ToonOut dopiero gdy łaty za duże; lista kroków
    mówi, że naprawiono i ile pikseli.
53. **D53** Model zwrócił alfę, ale z namalowanym tłem → `paintedBg` → ToonOut.
54. **D54 (decyzja właściciela 2026-11-30)** Domyślnie dla każdego typu: generowanie na jednolitym kolorze
    kluczującym + wycięcie chroma (nowe i zmigrowane ustawienia: brak `genBg` = `key`). Przezroczyste tło z modelu
    jest wyraźnie gorsze (D12: 0/10) i zostaje tylko jako drugorzędna opcja oznaczona „mniej pewne”, na końcu listy.
    Jawnie zapisany wybór typu („none”/„transparent”) nie jest nadpisywany.
55. **D55** Droga „transparent” dostaje własny dopisek do promptu (odizolowana postać, nic za nią).

## 13. Decyzje właściciela (2026-11-30)
- Właściciel przyjął wszystkie tymczasowe decyzje D1–D55 tak, jak są wdrożone („zgadzam się”).
- Domyślnie zawsze generowanie na jednolitym kolorze kluczującym i wycinanie (D54); przezroczystość od modelu tylko jako opcja „mniej pewna”.

## 14. „Uruchom potok na obecnym portrecie” (wdrożone 2026-11-30)

Prośba właściciela: potok portretu dla postaci, która już ma obraz, bez kreatora i bez nowej generacji.

### 14.1 Co jest
- **Menu portretu** (ikona na portrecie karty): pozycja „Uruchom potok na obecnym portrecie” / „Run the pipeline on
  the current portrait” (kolejność 17, między „Karta postaci” a „Wytnij tło”). Widoczna tylko dla MG na aktorze, którego
  typ obrazu jest typem portretu (ta sama reguła co sam potok). Brak portretu / domyślna ikona / svg → pozycja
  wyszarzona z podpowiedzią „Ten aktor nie ma jeszcze portretu…”; portret wideo → wyszarzona z powodem. Menu portretu
  dostało ogólną obsługę `disabled: (doc) => klucz i18n` dla rejestrowanych pozycji (`aria-disabled`, podpowiedź,
  klik nic nie robi, menu zostaje otwarte).
- **Rozpoznanie źródła** (`scripts/pipeline/current-core.mjs`, czyste, `dev/test-pipeline-current.mjs`), w tej kolejności:
  1. figura tego portretu (`figureState` = `composite` lub `original`): **figura z flag jest użyta bez cięcia**;
     głębia i wycięcie należą do `figure.original`, nigdy do kompozytu (tło nie trafia do postaci);
  2. wycięcie dokładnie tego obrazu (flaga `cutout.src` = portret, np. ręczne „Wytnij tło”) → użyte;
  3. portret JEST plikiem wycięcia (`cutout.path` lub jego historia) → sam jest swoją figurą;
  4. znany sposób namalowania: nowa flaga `prep {src, kind, key}` (zapisywana teraz przy starcie potoku z „Użyj tej”
     dla obrazu na kluczu / z alfą) albo rekord wycięcia `chroma-<klucz>` / `alpha` tego obrazu → chroma / alfa;
  5. piksele (tylko gdy nic z powyższych): własna przezroczystość (`hasNativeAlpha`) → alfa; płaski kolor klucza na
     górnym brzegu i górnej połowie boków (≥ 80 %, tolerancja 48 na kanał; postać zwykle dotyka dołu) → chroma z tym
     kluczem; inaczej **zwykły obraz → ToonOut** (za darmo; lista kroków mówi „Zwykły obraz bez koloru kluczującego:
     wycięty ToonOut…”), albo metoda OpenAI z zakładki Wycinanie (płatna, z ceną).
- **Plan** = zwykły plan typu (przełączniki zakładki Potok; „Ruszaj po Użyj tej” nie dotyczy – to klik MG) z poprawkami
  `currentPlan`: wycięcie „reuse” (za darmo, bez modelu – działa nawet gdy ToonOut nie może), głębia „reuse”, gdy mapa
  dla obrazu źródłowego już jest (za darmo, nigdy ponowna płatna), Tło „keep”, gdy portret to bieżący kompozyt, a tło
  typu jest takie samo jak zapisane (bez `light`).
- **Cena z góry**: jeśli jakiś krok jest płatny, okno „Potok na obecnym portrecie” z listą kroków i cenami, przyciski
  „Uruchom · do ~$X” (zatwierdza cenę łańcucha jak główny przycisk generowania), „Tylko darmowe (płatne poczekają)”
  (domyślny; płatne stają na „Do akceptacji”), „Anuluj”. Same darmowe kroki → start od razu, lista kroków (okno potoku)
  otwiera się sama. Ponowienia płatnych nigdy same (bez zmian w regułach).
- **API**: `api.pipeline.current(actor, {approved = {}, ask = false, open = true})` (bez `ask` płatne czekają na klik,
  chyba że `approved` je pokrywa), `api.pipeline.currentPlan(actor)` (co by zrobił; nic nie uruchamia).
- Pliki: nowe `scripts/pipeline/current-core.mjs`, `dev/test-pipeline-current.mjs` (23 testy); zmienione
  `pipeline/pipeline-run.mjs` (`currentPreview`, `runCurrent`, tryby reuse/keep, rekord `prep`, rekord `pipelineLast`),
  `pipeline/entry.mjs` (pozycja menu + API), `portrait-menu.mjs`, `portrait-menu-core.mjs` (`disabled`),
  `styles/module.css` (wyszarzenie), `lang/{en,pl}.json` (+28 kluczy), `README.md`. Wszystkie `dev/test-*.mjs` (81)
  przechodzą.

### 14.2 Pomiar na żywo (lane 20, świat `invincible`, `claude` = MG, EN, 800×600, bez płatnych wywołań)

| Przypadek | Wynik |
|---|---|
| Outcome (kompozyt z prawdziwego biegu, obraz na cyjanie) – klik w menu portretu | źródło „composite”, plan cały za darmo, bez okna ceny; Wycięcie „Użyta istniejąca wycięta postać” 0,1 s (kompozytu nie cięto), Głębia „Użyta istniejąca mapa głębi” 0,1 s, Tło „bez zmian: obecny kompozyt zostaje” (`actor.img` i rekord `composite` bez zmian), Token nowy kadr 0,7 s z głębią (kadr mapy kompozytu), Popiersie z głębią |
| Outcome drugi raz | Token „Pominięte: token jest już kadrem tego portretu”, żadnych nowych plików ani wpisów historii |
| Cofnięcie tokenu (Historia: przywróć wersję 0) | wrócił poprzedni token `outcome.Token.mx34y7xf.webp` |
| Aktor testowy z portretem = oryginał Outcome na cyjanie, bez flag | piksele → „key” (cyjan); chroma 254 ms (z naprawą), głębia „reuse”, nowy kompozyt z teksturą, token, popiersie; drugi bieg: źródło „composite” + „keep”, token „upToDate”, historia portretu 1 wpis |
| Aktor testowy z portretem = kompozyt Outcome (zwykły obraz z tłem), wywołany kliknięciem w menu | „plain” → **ToonOut zadziałał** (model jest w `FoundryVTT-20/Data/ai-image-gen/_models/toonout`), ok. 50 s, potem głębia reuse, Tło, Token, Popiersie; Historia → przywróć: portret wrócił, następny plan widzi go jako „original” (wycięcie reuse, bez drugiego ToonOut) |
| Aktor bez portretu (ikona systemu) | pozycja wyszarzona, podpowiedź widoczna, klik nic nie robi |
| Allen the Alien (portret z głównego Data, na lane 20 pliku nie ma) | wycięcie i token „nie da się zdekodować obrazu” (zatrzymane, nic nie zapisane); głębia wtedy bez zapasu – poprawione po teście (D63b) |

Pierwsza wersja wykrywania klucza z pikseli (cały obwód) nie poznała oryginału Outcome na cyjanie (postać dotyka dołu i
boków) – poprawione na górny brzeg + górną połowę boków, sprawdzone na żywo i testem.

Sprzątanie: aktorzy testowi `ZZ Pipe *` i ich pliki usunięte, flaga `pipelineLast` z Outcome zdjęta; Outcome ma nowy plik
tokenu `outcome.Token.mx39po12.webp` (+ kadr głębi) w historii tokenu (wpis „restore”), token = poprzedni. Wpisy indeksu
głębi wskazujące na usunięte pliki testowe zostały (świat testowy). Serwer zatrzymany, `options.json.lock` usunięty,
slot oddany. Port 30000 nietknięty, nic nie pobrano, nic nie zapłacono.

### 14.3 Niezweryfikowane
- Okno ceny (płatny krok: OpenAI w Wycinaniu albo głębia „model obrazu” bez istniejącej mapy) – tylko kod; na lane
  wszystkie plany były darmowe, płatnego nic nie uruchamiałem.
- Zapas głębi po nieczytelnej mapie z indeksu (D63b) i notatka „wycięty ToonOut” na żywo (dopisane po teście; testy +
  `node --check`, strona przeładowana po notatce tylko do testu menu).
- Ścieżka „alpha” (portret z własną przezroczystością, np. grafiki systemu w lane 20 rozpoznane jako „alpha”) i „figure”
  na żywo; widok PL; widok gracza (pozycja i tak tylko dla MG).
- Wycięcie „reuse”, gdy plik postaci zniknął – kończy się błędem z prośbą o nowe „Wytnij tło” (bez zapasu).

### 14.4 Nowe decyzje [D?] (wybór tymczasowy, wdrożony)

56. **D56** Pozycja w menu portretu tylko dla MG (jak cały potok i „Złóż ponownie z tłem”); właściciel-gracz jej nie widzi.
57. **D57** Nowa flaga aktora `prep {src, kind, key}` zapisywana przy starcie potoku z obrazu na kluczu / z alfą, żeby
    późniejsze „obecny portret” wiedziało, jak go ciąć (np. gdy wcześniejsze cięcie się nie udało).
58. **D58** Lista kroków mówi od razu, czym jest portret i czym będzie cięty (notatka kroku Wycięcie w stanie „Czeka”;
    po ToonOut na zwykłym obrazie notatka „wycięty ToonOut”).
59. **D59** Istniejąca figura (kompozyt, oryginał, wycięcie tego obrazu, sam plik wycięcia) jest używana bez cięcia, także
    gdy metoda typu jest płatna albo ToonOut niedostępny. Nowe cięcie = ręczne „Wytnij tło”, potem ten potok.
60. **D60** Istniejąca mapa głębi obrazu źródłowego jest używana (za darmo); nowa = okno głębi, potem ten potok. Mapa
    starsza, liczona bez maski wycięcia, też jest używana.
61. **D61** Portret = bieżący kompozyt i tło typu takie samo → kompozyt zostaje (bez identycznej kopii i wpisu
    historii); inne tło albo starszy kompozyt z historii → nowy kompozyt jak „Złóż ponownie”.
62. **D62** Token: gdy token aktora jest nadal kadrem z ostatniego biegu tego samego portretu (flaga `pipelineLast`,
    zapisywana teraz przez każdy krok tokenu), krok jest pomijany „bez zmian”; inaczej nowy kadr z wpisem w historii
    tokenu, jak w zwykłym potoku (cofanie przez Historię).
63. **D63** Głębia tokenu w biegu „obecny portret” bierze też istniejącą mapę dokładnie tego portretu (np. mapę
    zachowanego kompozytu), nie tylko mapę zrobioną w tym biegu (rozszerza D24 tylko dla tej akcji).
    **D63b** Mapa z indeksu, której nie da się wczytać → krok głębi idzie jak dla obrazu bez mapy (płatny silnik staje
    na „Do akceptacji”, brak modelu = pominięte, nic nie pobierane).
64. **D64** Jeden bieg na aktora naraz: drugi klik, gdy potok tej postaci trwa, otwiera trwający bieg.
65. **D65** Okno ceny tylko, gdy któryś krok jest płatny; domyślny przycisk to „Tylko darmowe” (bezpieczniejszy), cena
    całego łańcucha na przycisku „Uruchom”.
66. **D66** Rozpoznanie koloru klucza z pikseli tylko dla obrazów bez żadnych rekordów; próg 80 % górnego brzegu i
    górnej połowy boków. Obrazy z alfą (np. grafiki systemu) idą drogą „alpha” i dostają kompozyt / „bez tła”.

Otwarte pytania (do właściciela, bez blokowania):
- Czy „obecny portret” ma mieć opcję „licz głębię od nowa” / „wytnij od nowa” w oknie (dziś: osobne okna Głębia / Wytnij tło)?
- Czy pozycja powinna być też dla właściciela-gracza (wymagałoby przekazania biegu MG przez relay)?
- ~~Grafiki systemu z alfą (D66) dostają tło z zakładki Tło?~~ Właściciel 2026-11-30: tak, dostają tło (D66 przyjęte).
