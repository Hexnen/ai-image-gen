# Decyzje czekające na właściciela (fazy 2–4, stan 2026-11-26)

Każda jest już wdrożona tymczasowo i da się ją odwrócić. Źródła: phase2-*.md, phase3-*.md, phase4-*.md, proposal.md.

## A. Ważne (pieniądze, dane, sposób pracy)
1. **Jeden limit główny = miesięczny.** Dzienny, na zapytanie i rozmiar partii są pod „Dodatkowe limity”. Limit TH na uruchomienie został jako osobny (Zaawansowane, domyślnie 1, 0 = wyłączony).
2. **Plany żyją w przeglądarce MG, który je uruchomił** (żeby gracze nie widzieli opisów i żeby nigdy nie zapłacić dwa razy). Karta musi być otwarta; drugi MG ani inna przeglądarka planu nie widzi.
3. **Opisy postaci wpisane przez MG** też są tylko w tej przeglądarce (nie idą za MG na inny komputer).
4. **Anulowane / przerwane „Teraz”**: szacunek zostaje zarezerwowany w limitach (dostawca może policzyć), ale Pracownia i Log nie liczą go jako wydatku.
5. **Log liczy jako wydatek** także obrazy wycenione z cennika (nie tylko dokładne koszty).
6. **Pułap planu**: etap wstrzymany „Do akceptacji”, który znów się mieści, rusza sam; blokada limitem zawsze czeka na MG. Głębia: pytanie, gdy cena > 2% ponad zatwierdzoną (ai-gen i TH).
7. **Plan sprawdza limity z góry** dla całości; jeśli się nie mieści, nic nie startuje.
8. **Sloty partii**: plan czeka na wolne sloty zamiast się wywalić; 1 slot zawsze wolny.
9. **Token bez portretu jest blokowany** (nie robi się z samego tekstu).

## B. Jakość i przepisy
10. **Poziomy jakości** (zmieniają tylko model + jakość, nigdy dostawcy):
    OpenAI Szkic 2.5 Flare/low, Najlepsza 2.6 Sunburst/high; Gemini flash-lite 1K / 3 Pro 2K; OpenRouter gemini-3.1-flash-lite / gpt-image-2.6-sunburst. Dobra = model typu, medium (głębia zostaje na Twoim niskim).
    Uwaga: na Gemini i OpenRouter Szkic kosztuje prawie tyle co Dobra – edytor to pokazuje.
11. **Domyślnie „Własne”** (ustawienia typu), dopóki nie wybierzesz poziomu.
12. **W TH poziom zmienia tylko jakość, nie model.**
13. **Przepis domyślny**: bez przypisania na typ postaci wiersz bierze „NPC – pełny”; wyzwania, pojazdy itp. biorą „Rzecz (bez twarzy)”. Twoje przypisanie zawsze wygrywa.
14. **Wybór wersji w planie**: domyślnie „czekaj na wybór” (podgląd); opcja „Bierz pierwszą wersję” dla puszczania i odchodzenia.
15. **Szablony startowe promptów** są po angielsku, jak dotychczasowe.

## C. Nazwy i wygląd
16. Batch po polsku = **„partia”**. Okno = **„Pracownia”** (ang. „Studio”). Ręczne ustawienia w „Więcej opcji” = **„Ręczne”**.
17. **Ikona w nagłówku karty = obrazek**, nie różdżka (różdżka to Pixel VFX). Jest też w menu nagłówka.
18. **Ceny przy każdym wyborze** (poziom, kiedy), nie tylko na przycisku. Budżet w hubie w centach; dokładne koszty w logu i podglądzie.
19. **Licznik na przycisku Pracowni** = tylko partie czekające na Ciebie (błędy TH go nie podbijają, żeby nie wisiał).
20. **Historia w Pracowni** = ostatnie 7 dni (max 150); starsze w „Log wywołań”. Błąd „Teraz” wisi w Błędach 24 h albo do udanej powtórki.
21. **Tablica zaznacza tylko braki** (brak, nieaktualne, błąd); przerabianie gotowego obrazu tylko w edytorze.

## D. Zachowanie
22. „Zastosuj do grupy” zapisuje od razu (po potwierdzeniu z listą zmian); „Kopiuj z typu” zmienia tylko szkic.
23. „Ponów” nigdy nie płaci sam – zawsze otwiera okno z ceną.
24. Stare okno „Lista partii” zostaje za „⋯” (na jedną wersję).
25. Zapamiętane wybory zapisują się przy starcie generowania; opisy też przy zamknięciu.

## Nie zdecydowane wcześniej
- Pokazywać złotówki obok $? (na razie nie)

## Nowe po bugfixach (2026-11-26)
26. **Opisy i prompty partii** są teraz tylko w przeglądarce MG, który wysłał (gracze nie widzą; drugi MG też nie).
27. **Log wywołań** (`Data/ai-image-gen/_log/*.json`) nadal zawiera prompty i opisy, a Foundry serwuje pliki z Data każdemu, kto zna adres. **Zdecydowane 2026-11-26: usunąć z pliku** — wdrożone (dev/ux-review/decision27.md); prompty tylko w przeglądarce MG, stare wpisy migrowane przy starcie świata.
28. Trwałe powiadomienia znikają po 45 s.
