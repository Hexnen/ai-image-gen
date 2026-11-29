# Przełącznik sceny „Paralaksa głębi na tokenach”: miejsce + podgląd na żywo (2026-11-29)

Prośba właściciela: ustawienia sceny ze wszystkich modułów mają być uporządkowane i jak najbardziej „live”. Wzory:
moinens-map-parallax `scripts/scene-config.mjs` (zakładka „Paralaksa”, koniec `dev/light.md`) i sketch-reveal
`dev/scene-tab.md`.

## Decyzja (tymczasowa, do potwierdzenia przez właściciela)

Pole wyjechało z zakładki „Podstawowe”. Miejsce zależy od tego, czy moinens-map-parallax jest aktywny:

1. **map-parallax aktywny** → zestaw pól „Głębia tokenów (AI Gen)” na końcu jego zakładki „Paralaksa” (id `mmpx`). Jedno
   miejsce na wszystko, co dotyczy głębi/paralaksy na scenie; nie dokładamy drugiej zakładki do i tak długiego rzędu.
   Bez wstępu (zakładka ma swój), tylko legenda, pole, podpowiedź i linia „Teraz”.
2. **map-parallax nieaktywny** → własna zakładka ai-gen „Głębia tokenów” (id `aigen-tokens`, ikona warstw) na końcu rzędu:
   wpis w `SceneConfig.TABS.sheet.tabs` + pusta część `SceneConfig.PARTS["aigen-tokens"]` (`templates/scene-tab.hbs`,
   stopka zostaje ostatnia), dodawane w `init` (z `registerTokenParallax`). Zawartość: legenda, krótki wstęp, pole, linia.
3. **arkusz sceny bez systemu zakładek** (inna klasa arkusza) albo zakładka `mmpx` zniknęła/zmieniła id → stara droga:
   koniec pierwszej zakładki.

Wybór: `sceneFieldPlace` w `token-core.mjs` (czysta funkcja, testy). Nasze pole wstawiane w `queueMicrotask` po wszystkich
hookach renderu, więc w zakładce `mmpx` ląduje ZA treścią map-parallax niezależnie od kolejności hooków modułów. Nie
dotyka DOM-u ani słuchaczy map-parallax: jego podgląd słucha tylko swojego `.mmpx-scene`, nasz tylko swojego pola.
Gracz-właściciel sceny pola nie dostaje (tylko MG; zakładkę `mmpx` dla graczy usuwa map-parallax, naszą własną
usuwamy w hooku renderu tak samo).

Zapis bez zmian: ta sama nazwa `flags.moinens-ai-gen.tokenParallax`, zapisuje zwykły „Zapisz” okna sceny.

## Co jest na żywo

| Ustawienie | Podgląd | Jak |
|---|---|---|
| Paralaksa głębi na tokenach (scena) | na żywo, tylko u tego MG, tylko scena na planszy | `scenePreview {id, on}`; `sceneOn()` czyta `sceneOnShown(zapisane, podgląd, id)`; zmiana pola → `refreshTokens()` (tokeny z mapą głębi od razu dostają / tracą efekt). Nic nie jest zapisywane ani wysyłane. |
| Zamknięcie bez zapisu | przywraca zapisane | `closeSceneConfig` → `setScenePreview(scene, null)`; świeży render z zapisanej sceny też czyści podgląd |
| Linia „Teraz” | na żywo | `sceneNowKey`: najpierw dlaczego na tym komputerze nic nie widać (ustawienie modułu wyłączone / chwilowo wyłączone przez za wolne klatki / systemowe ograniczenie ruchu), potem co daje pole; „nie ma czego podglądać”, gdy scena nie jest na planszy; dopisek „Jeszcze niezapisane.” |

Koszt: podgląd nie dodaje nic do pętli klatek (`sceneOn` jak wcześniej czyta flagę sceny przy `refreshToken`/`attach`,
plus jedno porównanie id); żadnego `settings.get` na klatkę.

Pozostałe ustawienia paralaksy tokenów (siła, co ją porusza, światło/kurz) to ustawienia ŚWIATA modułu, nie sceny — zostają
w ustawieniach modułu.

## Dla map-parallax (nie edytowane tutaj; inny agent pracuje w tym module)

- Integracja nie wymaga zmian w map-parallax: szukamy `.tab[data-tab="mmpx"]` i doklejamy `fieldset.aiimg-scene-tokens`.
  Jeśli map-parallax zmieni id zakładki, pole spadnie do „Podstawowe” (nie zginie) — wtedy wystarczy zmienić `HOST_TAB`
  w `token-parallax.mjs`.
- Do rozważenia po ich stronie: podpowiedź „Kafle i tokeny” (`MMPX.Scene.OthersHint`) mówi o tokenach jadących z
  paralaksą mapy; nasze pole (własne pochylenie obrazka tokenu z jego mapy głębi) ląduje tuż pod nią, więc ewentualnie
  jedno zdanie, że niżej jest przełącznik głębi samych tokenów z ai-gen. Opcjonalnie stały punkt zaczepienia (np. pusty
  `<div class="mmpx-slot-tokens">` albo hook `mmpx.sceneTab`), żeby kolejność nie zależała od mikrozadania.

## Testy

- `dev/test-token-parallax.mjs`: nowe `scene config: place, live preview value, now line` (czyste funkcje) i
  `scene config wiring` (brak własnej zakładki przy aktywnym map-parallax, stopka ostatnia, czyszczenie na zamknięciu,
  podgląd nic nie zapisuje, szablon zakładki); klucze `AIIMG.TokenParallax.Scene.*` en+pl. Wszystkie `dev/test-*.mjs` przechodzą.

## Niezweryfikowane

Na żywo nie sprawdzone (2026-11-29): na maszynie działał już Foundry właściciela (port 30000), a dozwolony jest tylko jeden
serwer, więc linii testowej nie uruchomiono. Do sprawdzenia: wygląd w zakładce `mmpx` i we własnej zakładce (en+pl),
podgląd na tokenie z mapą głębi, zamknięcie bez zapisu, Zapisz, gracz-właściciel sceny (zakładka usunięta).

## Sprawdzone na żywo (2026-11-29, linia 8, świat invincible, sztuczna mapa głębi na tokenie Atom Eve)

- Bez map-parallax: własna zakładka „Głębia tokenów” / „Token depth” (en+pl). Z map-parallax: zestaw pól na końcu zakładki
  `mmpx`, własnej zakładki brak. Zrzuty: `dev/videos/scene-tab/`.
- Podgląd: zaznaczenie od razu włącza paralaksę tokenu, odznaczenie wyłącza; linia „Teraz” z „Jeszcze niezapisane.”;
  zamknięcie bez zapisu przywraca zapisany stan (oba kierunki); Zapisz zapisuje flagę. Tak samo w zakładce `mmpx`.
- Gracz-właściciel sceny (Test Gracz 1): ani zakładki, ani pola — z map-parallax i bez.
- Poprawione: długa etykieta po polsku zawijała się z wysokością wiersza pola (32 px) → `line-height: 1.3` w `styles/parallax.css`.
- Uwaga (nie nasze): w niezacommitowanej wersji map-parallax `lang/*.json` mają klucz `MMPX.Depth.Ramp` i jednocześnie
  `MMPX.Depth.Ramp.*`, więc `expandObject` odrzuca cały plik i zakładka „Paralaksa” pokazuje surowe klucze MMPX.*.
