# Fala 5: notatki wykonawców

Każdy wykonawca dopisuje własną sekcję (przeczytaj plik tuż przed zapisem).

## W5-B: szum harnessu i walidatora (próba na sucho, rundy 5 i 6)

Pliki: `scripts/build/harness.mjs`, `scripts/systems/invincible/validate.mjs`, `snapshot.mjs`; testy `dev/test-harness.mjs` (+4), `dev/test-build-validate-invincible.mjs` (+3, 2 asercje zmienione), `dev/test-build-snapshot.mjs` (+2, 1 asercja zmieniona), `dev/test-build-ops.mjs` (1 asercja zmieniona). `harness-defaults.mjs`, `build-settings.mjs`, `proposal.mjs`, writer, wendor bez zmian. Teksty prefiksu nietknięte (lista niżej).

### Weryfikacja w kodzie (przed zmianą)
- 1 potwierdzone: `harness.mjs` (przed zmianą ok. :596-637) kończył turę na partii samych przyjętych `submit_*` bez patrzenia na ostrzeżenia; wynik szedł do `heldToolResults`, więc model widział `talent.occ.list` / `talent.role.shift` (dry6 wiadomość 5) dopiero w następnej wiadomości MG, a system[0] mówi „fix them in the same submission” i odradza `dryRun` przed submitem.
- 2 potwierdzone: `validate.mjs:417` dodawał `rank.defaulted` jako ostrzeżenie przy każdym submicie bohatera bez rangi z szuflady/flagi (dry5-bat: 3 razy w jednej próbie); writer (`writer.mjs` W3-2) przenosił je potem do ostrzeżeń wyniku Apply.
- 3 potwierdzone: `costLabel` (`validate.mjs`) mówił tylko `pays for a level of "X"` (W3-6 `limitReading`), także gdy moc ma poziom ORAZ boost (dry5-fire: Fire Control Major + Firestarter + Destructive Flames). Liczba slotów była dobra; brakowało, co zostaje opłacone slotem.
- 4 potwierdzone: `snapshot.mjs buildLines` daje `FLAG undo runs=N last=<runId>`; każdy Apply zmienia tę linię, więc `nextSheetBlock` wysyłał ją w każdym `sheet_update` (dry5-fire 6). `lineDelta` pokazywał brak wartości jako `-` (`resources 2 -> -`, dry5-fire 7), a `-` jest też prawdziwą wartością na karcie (`src=-`, `lvl=-`).
- 5 potwierdzone: linia VALID zawsze liczy obecny (stary) build pod rangą/profilem z szuflady; po zmianie rangi błędy starego bohatera (`attr.over`, `slots.over`, `power.level.massive`, dry6 4) stoją bez słowa wyjaśnienia.
- 6 tylko weryfikacja (plik writera należy do innego agenta, bez zmian): (a) `message` wyniku Apply używa `doc.name` PO fazie aktora (`writer.mjs` faza `actor` przed złożeniem `message`), więc nowa nazwa: OK. (b) `ops[]` aktora: nowa nazwa (W3-2, `writer.mjs` ok. :731-733): OK. (c) `ops[]` `addItem`: nazwa z danych nowego przedmiotu (`data.name`, z notatką): OK. (d) `ops[]` `updateItem` NIE jest kompletne: plan bierze `name: it.name` (`writer.mjs` ok. :564, także `p.updates`/`exec.updates`/`p.swaps` :647-659) = nazwa PRZED zmianą, choć `changes` zawiera `name` (notatka przez `withNote`, :609; zmiana nazwy gearu, :613; zamiana poziomu z notatką). To jest obserwacja dry5-dd 3 („ops list reports the old name … after the change”). Poprawka dla właściciela writera: `name` = `changes.find(c => c.path === "name")?.to ?? it.name` w `pl`/`p.updates` (dziennik undo może zostać przy starej nazwie, jak W3-A-5). (e) `created[]` NIE jest w kolejności op: zapis idzie fazami `CREATE_PHASES` (źródła, moce, boosty/limity, talenty/wady, gear), w fazie w kolejności op; `created.push` w pętli faz (`writer.mjs` ok. :1008-1013). Wiarygodne mapowanie op -> przedmiot to `idMap` (i `ops[].itemId`), nie indeks w `created`. Kolejność kolekcji aktora = kolejność faz (dry5-sp 13: moce alfabetycznie w bloku karty to sortowanie czytnika `orderItems`, nie zapisu).

### Co zmienione
- W5-B-1 (tymczasowo, do decyzji): runda poprawki. Gdy partia samych przyjętych submitów niosłaby turę do końca (W3-4), ale wynik ma co najmniej jedno ostrzeżenie DO POPRAWY, harness NIE kończy tury: dopisuje wyniki do historii i wysyła jeszcze jedno żądanie (zdarzenie `fix-round { ids }`, `TurnSummary.fixRound: true`, `turn.fixRound` w zapisie tury). W tej rundzie każda partia z prawdziwym submitem kończy turę bez względu na wynik (przyjęty: nowa propozycja pending; z ostrzeżeniami: koniec; odrzucony: koniec, wcześniejsza przyjęta propozycja zostaje pending, wynik błędu czeka w `heldToolResults`). Najwyżej jedna runda na wiadomość MG. Odpowiedź tekstem w rundzie = `reason: "done"` z tym tekstem. Dodatkowe żądanie liczy się do limitów (żądania, koszt, czas, narzędzia); gdy limit żądań albo narzędzi jest już osiągnięty, rundy nie ma (koniec na submicie jak dotąd). `endTurnOnSubmit` wyłączone: bez zmian (stare dodatkowe żądanie, bez `fixRound`). Dry run nigdy nie uruchamia rundy.
- „Do poprawy” (`validate.mjs` `isActionableWarning`, `actionableWarnings(name, res)`, wystawione w grupie walidatora, więc `pack.actionableWarnings` przez `Object.assign` w `pack.mjs`): ostrzeżenie (nie info) z niepustą podpowiedzią, kod spoza `QUIET_CODES` i spoza `NO_FIX_WARNINGS` (`rank.defaulted`, `rank.differs`, `slots.over`, `remove.handEdited`, `note.cut`, `npc.threat`, `field.sensitive`, `baseline.tolerated`, `budget.delta`, `gear.cost`, `effect.filled`), podpowiedź nie zaczyna się od „Nothing to fix/do”, „Information only”, „Fine if”, „In-play:”. Wynik odrzucony albo dry run: zawsze pusto. Harness bez `pack.actionableWarnings`: ogólna reguła (podpowiedź niepusta i nie „nothing to …/information only/fine if”).
- W5-B-2: `rank.defaulted` jest INFO, gdy ranga domyślna i nic nie koliduje; ostrzeżeniem zostaje tylko, gdy wynik jest odrzucony (błąd może wynikać z rangi domyślnej) albo propozycja podaje inną rangę (`rank.differs`). Decyzja w `finish` walidatora (jedno miejsce dla wszystkich warstw). Komunikat i podpowiedź bez zmian. Skutek: udany Apply bez rangi nie ma już `rank.defaulted` w ostrzeżeniach wyniku (writer przenosi tylko ostrzeżenia); odrzucony nadal ma.
- W5-B-3: etykieta limitu w podsumowaniu (i `budget.perOp[].label`) wg czytnika, oba fakty, gdy moc ma poziom i boost: `add limit "Destructive Flames" cost: pays for the level Major of "Fire Control" (no slot for it; slots 2/3); the boost "Firestarter" stays paid by a slot +2 pts`. Massive i wyżej: `pays for a level (Massive) of "X"`; kilka boostów: `the boosts "A", "B" stay paid by slots`. Bez boostu i na Basic: tekst W3-6 bez zmian. Funkcja `limitPays` (eksport, test czysty).
- W5-B-4: `sheet_update` nie niesie linii `FLAG undo` (zbiór `GM_ONLY_KEYS`): zmiana tylko tej linii = `<sheet_unchanged/>`, zmiana razem z innymi = aktualizacja bez niej; `held` zostaje tym, co ma model (stara linia FLAG), pełny blok (pierwszy, `supersedes`, po 8 diffach, dryf) nadal ją pokazuje. `FLAG pu` (ranga plus-ultra) idzie jak dotąd. Progi (25 %, 1500 tok, 8 diffów) i `supersedes` bez zmian. W `(changed: ...)` brak wartości po nowej stronie = `removed` (`resources 2 -> removed`), po starej = `none` (`resources none -> 4`).
- W5-B-5: gdy ranga albo profil w linii ACTOR różni się od tej, którą ma model, a nowa linia VALID ma `errors=` lub `warns=`, pod linią VALID stoi wcięta notatka `  (rank changed global -> teen: VALID checks the existing build against the new setting)` (profil: `profile changed creation -> in-play`; oba naraz po przecinku). W aktualizacji pod `~ VALID` (po `(changed: ...)`), w pełnym bloku pod `VALID`. Notatka nie jest linią karty: `held`, złożenie i `parseSheet` (pomija wcięte linie) bez zmian; przy kolejnej wiadomości pod tą samą rangą znika.

### Wybory (zachowanie tymczasowe)
| # | Pytanie | Wybór |
|---|---------|-------|
| W5-B-a | Co to ostrzeżenie „do poprawy” | Reguła pakietu (`actionableWarnings`): podpowiedź prosi o zmianę, kod spoza listy „sprawa MG / zamierzone”. `talent.role.shift` liczy się (podpowiedź warunkowa, ale dry6 pokazał realny błąd roli); `remove.handEdited` nie (MG widzi w podglądzie). |
| W5-B-b | Runda poprawki: co kończy turę | Każda partia z prawdziwym submitem (także odrzuconym, także z innym narzędziem); partia bez submitu (np. `get_entries`, dry run) toczy się dalej w limitach. |
| W5-B-c | Limity przy rundzie | Dodatkowe żądanie jest zwykłym żądaniem (liczone wszędzie). Rundy nie ma, gdy limit żądań lub narzędzi już osiągnięty (żeby tura nie kończyła się `cap` mimo przyjętej propozycji). Limit kosztu sprawdzany dopiero przy żądaniu (może dać `cap: cost`; propozycja zostaje pending). |
| W5-B-d | `rank.defaulted`: kiedy ostrzeżenie | Walidator NIE widzi wiadomości MG (pakiet dostaje tylko wejście narzędzia), więc „nie da się dopasować wiadomości do rangi” przybliżone przez: propozycja podaje inną rangę (`rank.differs`) albo wynik odrzucony. Dopasowanie słów rangi w wiadomości MG wymagałoby nowego kanału harness -> walidator (odrzucone: model już ma regułę „inna ranga = zapytaj”). |
| W5-B-e | Linia `FLAG undo` w pełnym bloku | Zostaje (zakres zadania: tylko `sheet_update`). Alternatywa: usunąć ją z karty modelu całkiem (oszczędność ~10 tok na pełny blok); decyzja właściciela. |
| W5-B-f | Słowa dla braku wartości | `removed` (nowa strona) i `none` (stara strona). |
| W5-B-g | Kiedy notatka o zmianie rangi | Tylko gdy VALID ma `errors=`/`warns=` (bez problemów nic nie myli); porównanie słowa rangi (bez `(drawer)`/`(default)`), więc `global(default)` -> `global(drawer)` nie daje notatki. |

### Texts for W5-T (nie zmienione tutaj)
- W5-B-T1 (ważne, sprzeczność z kodem) `harness-prompt.mjs:23-24` (system[0]): „never resubmit only because of a warning” i „You see its result at the start of the GM's next message” kłócą się z rundą poprawki. Sens nowego zdania: „ok:true with a warning that asks for a fix: you get the result at once (one fix step): send ONE corrected submission, or end with one sentence why the warning stays; a submission in that step ends your turn whatever its result. Without such warnings you see the result at the start of the GM's next message.” Testy `dev/test-prompt-texts.mjs:212-214` sprawdzają obecne zdania: zmienić razem z tekstem.
- W5-B-T2 `TOOL_DESC.submit_proposal` (`validate.mjs`): „ok:true ends your turn” -> sens „ok:true ends your turn (warnings to fix: after one more step)”; `dev/test-prompt-texts.mjs:164` sprawdza „ok:true ends your turn” (zostaje prawdziwe jako początek zdania). `dryRun ... never before a submit` może zostać (runda poprawki zastępuje potrzebę dry runu).
- W5-B-T3 skrót/system[0] (ranga): `rank.defaulted` przychodzi teraz w `info` („Nothing to do …”), w `warnings` tylko przy odrzuceniu albo innej randze w propozycji; jeśli tekst gdzieś mówi o „warning rank.defaulted”, zmienić na info.
- W5-B-T4 `harness-prompt.mjs` (blok `sheet_update`): wcięta notatka pod VALID `(rank changed a -> b: VALID checks the existing build against the new setting)` opisuje stan, nie jest linią do złożenia i nie jest winą ostatniej propozycji; `(changed: x -> removed)` / `none -> y`.
- W5-B-T5 skrót (limity, opcjonalnie): podsumowanie mówi, co limit opłaca, także „the boost Y stays paid by a slot”; cytować je w rationale (obecne zdanie „the summary says it” już wystarcza).

### Testy
- `test-harness` 40 (+4 W5-B-1: bez ostrzeżenia / tylko ciche / bez podpowiedzi -> koniec po 1 żądaniu; ostrzeżenie do poprawy -> dokładnie 1 dodatkowe żądanie, model widzi wynik od razu, drugi submit z ostrzeżeniami kończy turę, nowa propozycja pending, wynik czeka w held, historia poprawna, następna wiadomość MG działa; odpowiedź tekstem = `done`; odrzucony submit w rundzie kończy turę, pending = pierwsza; ustawienie wyłączone = stare zachowanie; `maxRequests: 1` / `maxToolCalls: 1` -> bez rundy; reguła pakietu wygrywa w obie strony; dry run nigdy).
- `test-build-validate-invincible` 54 (+3: W5-B-2 info / odrzucenie -> ostrzeżenie raz / inna ranga -> oba ostrzeżenia / ranga wybrana -> nic, także w wyniku narzędzia; W5-B-3 etykieta i linia podsumowania na prawdziwej projekcji + czyste przypadki Massive / kilka boostów / Basic / bez boostu; W5-B-1 `actionableWarnings`/`isActionableWarning`/`NO_FIX_WARNINGS`, grupa wystawia funkcję, czysta budowa bez rangi = 0. Zmienione: P1-G i W3-7 czytają `rank.defaulted` z `info`).
- `test-build-snapshot` 37 (+2: W5-B-4 FLAG undo: sama zmiana = unchanged, z inną zmianą = update bez FLAG, pełny blok ją ma, `FLAG pu` idzie, `removed`/`none`; W5-B-5 notatka po zmianie rangi (update) i profilu (pełny blok), brak przy tej samej randze i na pierwszym bloku, `held` = świeża karta, `parseSheet` pomija wcięcia. Zmieniona asercja W4-B-6: `-> removed`).
- `test-build-ops` 41 (asercja P1-F/P1-G: udany Apply bez rangi nie ma `rank.defaulted` w ostrzeżeniach; odrzucony nadal ma).
- Wszystkie `dev/test-*.mjs` zielone w żywym folderze (z cudzymi niezacommitowanymi zmianami writera i szuflady): ops 41, snapshot 37, validate 54, catalog 25, drawer-model 9, dry-relay 13, dry-transport 12, enhance 22, harness 40, migrate-id 18, packs 23, prompt-texts 22, transport 27, vendor load 9, vendor-sync ALL OK (wendor bajt w bajt).

### Niezweryfikowane
- Bez toru i bez prawdziwego modelu: czy model w rundzie poprawki rzeczywiście poprawia (a nie pisze tekstu), ile kosztuje dodatkowe żądanie (szacunek: ~1 odczyt cache + wynik submitu, rząd 0,005-0,01 USD przy cenach z próby 5), zachowanie prawdziwego API przy wyniku z ostrzeżeniami w środku tury (ten sam kształt co przed W3-4, więc bez ryzyka formatu).
- Szuflada T7 nie pokazuje jeszcze `fix-round` ani `fixRound` (nowe zdarzenie/pole; render to sprawa T7).
- Punkt 6d (nazwa `updateItem` w `ops[]`) zostaje do poprawki w writerze (inny agent).

## W5-A: writer i Undo (próba na sucho, runda 6: jedna rozmowa, sześciu bohaterów na jednym aktorze)

Pliki: `scripts/systems/invincible/writer.mjs`, `writer-group.mjs`, `undo.mjs`, `replace.mjs` (tylko `talentOrder` w wyniku `toOps`), test `dev/test-build-ops.mjs` (+11). Walidator, `proposal.mjs`, teksty prefiksu, wendor bez zmian. Commit `c632b47` (kod + testy).

### Weryfikacja przed zmianą (dry6-multi)
- 1 potwierdzone: `plan.build` (W3-3) wymagał, żeby żaden przedmiot tworzenia nie przetrwał przebiegu. Replace „zmień go w X” zachowuje choć jeden (tu: źródło Freak accident, Compelling, Mutation), więc build = false i zostaje tylko przycięcie w dół: `STORED health 6 resolve 5` przy max 14/7 (wiadomość 4), 6/11 (5-6).
- 2 potwierdzone: `revert` odtwarzał usunięte przedmioty `createEmbeddedDocuments(keepId)` NA KOŃCU kolekcji, zamiana poziomu (delete + create) też przesuwa moc na koniec; dziennik nie znał kolejności. Bieg `mcOZl9j2q53tpEtI` (op: usuń Compelling, dodaj Compelling, Strike major -> basic, usuń Mind Control): po Undo te same id, ale kolejność `[..., Menacing, ..., Mind Control, Compelling, Strike]` (`items-after-undo.json`), więc Menacing = hero, Compelling = occupation, odwrotnie niż `snapshot-5.txt`.
- 3 potwierdzone: replace zachowuje dopasowane talenty w miejscu, nowe trafiają na koniec; kolejność listy `talents` modelu nie wpływała na wynik (dry6 5: [Menacing, Compelling] dało Compelling = hero).
- W5-B 6d (z sekcji W5-B): potwierdzone, `pl.name` / `p.updates[].name` = nazwa sprzed zmiany notatki / nazwy gearu.

### Co zmienione
- W5-A-1 (tymczasowo): KAŻDY replace w profilu creation to budowa: po fazie aktora bieżące Health/Resolve = max (także gdy przebieg usuwa stare przedmioty). Tryb ops: reguła W3-3 bez zmian (pusty / wyczyszczony aktor + dodania). In-play: nigdy (O25). Wpis dziennika `_vitals` (Undo przywraca), `result.vitals`, linia w `message` („New build: current Health 6 -> 14, Resolve 5 -> 7 (max).”), w planie info `vitals.build` z tekstem „Replace in the creation profile is a build: ...”. Wartość jawnie zapisana przez op (allowVitals) nadal wygrywa.
- W5-A-2: każdy przebieg zapisuje `Run.order` = id przedmiotów aktora w kolejności kolekcji PRZED przebiegiem. Undo całego przebiegu (albo wszystkiego, co z niego zostało) i wycofanie po błędzie (rollback) stawiają KAŻDY przedmiot z powrotem na jego miejscu; Undo per przedmiot stawia tylko odtwarzane przedmioty (usunięte, stare dokumenty poziomu) obok ich dawnego poprzednika, resztę zostawia. Mechanizm (czysty, `undo.mjs`): `restoreTarget(current, order, pending, full)` -> docelowa kolejność; `movePlan(current, target)` -> najdłuższy prefiks celu, który już stoi w tej kolejności, zostaje, reszta jest tworzona na nowo (keepId, bieżące źródło, ten sam `_id`) w docelowej kolejności: JEDNO usunięcie i JEDNO utworzenie (`placeItems`), także dla odtwarzanych przedmiotów (nie są już tworzone wcześniej osobno). `createKeep`: jedna ponowna próba dla brakujących, potem błąd z nazwami. Odcisk (`fingerprint`) pomija `_stats` i `sort`, więc dryf innych przebiegów po takim odtworzeniu = brak (test). Przebiegi zapisane przed W5-A (bez `order`): Undo jak dawniej (odtworzone na końcu).
- W5-A-3: replace zapisuje kolejność talentów z propozycji. Plan: talenty po fazach (zachowane w miejscu + nowe na końcu) vs kolejność z propozycji (`talentOrderOf`: `srcItems`/`src` konwertera walidatora po ścieżce `proposal.talents[i]`, albo `talentOrder` z `replace.mjs`); talenty od pierwszej pozycji nie na miejscu są po fazie usunięć tworzone na nowo (keepId, to samo źródło, te same id) w kolejności propozycji (faza `order`). Deterministyczne (`movePlan`). Talenty, których propozycja nie wymienia (odznaczone usunięcie), idą za nimi w swojej kolejności. Tryb ops: nigdy (model układa sam przez usuń + dodaj).
  - Plan: `reorders [{ id|null, opId|null, name, from, to, roleChange }]`, `counts.reorder`, info `talent.order`, projekcja w zapisanej kolejności. `roleChange` = ZACHOWANY talent zmienia rolę (hero/occupation/extra) -> `plan.destructive`, Apply wymaga `confirmed: true`, zwięzły wynik `confirm` ma wpis `{ opId: "_order", action: "reorder", name, itemId, from, to }`. Odtworzenie bez zmiany roli (albo nowy talent odtworzony drugi raz) nie trafia na listę potwierdzeń.
  - Apply: wpis dziennika `{ opId: "_order", kind: "order", itemId: null, type: "talent", name: "talent order", ids }` (źródła tylko w pamięci na wypadek rollbacku, w dzienniku `before: null`); Undo przebiegu przywraca kolejność przez `Run.order`. Wynik: `reordered [{ itemId, name, from?, to? }]` (też w zwięzłym), zwięzły `reorders`, linia w `message` („Talents in the proposal's order ("Compelling" hero -> occupation; same ids).”).
  - Ostrzeżenie walidatora `talent.role.shift` jest w trybie replace pomijane w wyniku Apply (rzutowanie walidatora trzyma zachowane talenty w miejscu, więc opisuje przesunięcie, które już nie nastąpi). Wynik `submit_proposal` (walidator) nadal je ma: patrz W5-A-V1.
- W5-B 6d: op `updateItem` / zamiana poziomu w `ops[]` i `p.updates` nosi nową nazwę (`changes.name.to`), jak op aktora (W3-2). `p.swaps[].name` i dziennik zostają przy nazwie sprzed zmiany (W3-A-5).

### Wybory (zachowanie tymczasowe)
| # | Pytanie | Zachowanie tymczasowe |
|---|---------|------------------------|
| W5-A-a | Kiedy replace jest budową | Zawsze w profilu creation (także bez usunięć i gdy nic się nie zmienia: wtedy Health/Resolve idą na max). Tryb ops bez zmian (W3-3). In-play nigdy (O25). |
| W5-A-b | Undo per przedmiot a kolejność | Tylko odtwarzane przedmioty wracają na miejsce (obok dawnego poprzednika); reszta przebiegu (np. przestawione talenty) zostaje. Undo reszty przebiegu = pełna kolejność sprzed przebiegu. |
| W5-A-c | Undo starszego przebiegu (nie ostatniego) | Pełna kolejność sprzed TEGO przebiegu dla przedmiotów, które wtedy były; późniejsze przedmioty za nimi w obecnej kolejności. Dryf jak dotąd pyta o potwierdzenie. |
| W5-A-d | Jak zmieniać kolejność w v14 | Usunięcie + utworzenie z keepId (to samo źródło i id), minimalny ogon (`movePlan`). Innej drogi niż kolejność tworzenia nie ma: v14 trzyma listę id w rodzicu w kolejności zapisu (W2-3); `sort` nie ma wpływu na rolę. Skutek uboczny: dziennik plus-ultra (scribe) widzi `item.remove` + `item.add` dla odtworzonych przedmiotów (jak przy dotychczasowym Undo usunięć i zamianach poziomu). |
| W5-A-e | Replace: kolejność talentów z propozycji | Wdrożone (nie za ryzykowne: ta sama operacja co Undo usunięć, id i źródła bez zmian, rollback odtwarza brakujące). Zachowany talent zmieniający rolę = potwierdzenie MG (jak usunięcie). |
| W5-A-f | Lista potwierdzeń | Tylko odtworzenia ZACHOWANEGO talentu ze zmianą roli; id nigdy się nie zmienia. Inne odtworzenia: tylko w `reorders`/`reordered` i w info planu. |
| W5-A-g | (4) `markProposal` po Undo | Zostaje W7-1: szuflada woła `markProposal(id, "pending")` (zapis cofnięty, propozycję można zastosować znowu); bez czwartego stanu. Kod bez zmian. |

### Dla agenta walidatora (kod, nie tekst prefiksu)
- W5-A-V1 (ważne): `validate.mjs` `talentShifts` w trybie replace porównuje rolę z rzutowania `proposal.mjs project` (zachowane talenty w miejscu, nowe na końcu) z kolejnością listy; writer od W5-A-3 zapisuje kolejność listy, więc w replace przesunięcia nie ma. Do zmiany: w replace `talentShifts` -> `[]` (albo rzutowanie talentów w kolejności propozycji). Bez tego wynik `submit_proposal` nadal ma fałszywe `talent.role.shift`, a od W5-B-1 to ostrzeżenie „do poprawy”, więc wywołuje zbędną rundę poprawki. Tryb ops: bez zmian (tam przesunięcie jest prawdziwe).
- W5-A-V2 (opcjonalnie): `applyConfirm` (W3-10) mógłby wymieniać `reorder talent "X" hero -> occupation` dla zachowanego talentu zmieniającego rolę (writer potwierdza go przy Apply). Model nic z tym nie robi, więc niski priorytet.
- W5-A-V3 (szuflada T7): zwięzły wynik ma nowe pola `reorders`, `reordered` i akcję `reorder` w `confirm` (z `from`/`to`); okno potwierdzenia powinno ją pokazać („Quick Wits: hero -> occupation”).

### Texts for W5-T (nie zmienione tutaj)
- W5-A-T1 `rules-digest.mjs:53` (skrót, talenty): „A new talent is always added last, so replacing the hero or occupation talent shifts roles (warning talent.role.shift)” jest prawdą tylko w ops. Sens: „replace: the talents list order IS the result (the builder re-orders kept talents); ops: a new talent is added last, so removing the hero or occupation talent shifts roles (warning talent.role.shift)”.
- W5-A-T2 `validate.mjs:168` (`talent.role.shift` hint): „remove and re-add the talents that must come after the new one” zostaje dla ops; w replace po W5-A-V1 ostrzeżenia nie będzie. Jeśli V1 zostawi je w replace, hint powinien mówić „in replace the list order is the result: just order the list”.
- W5-A-T3 `proposal.mjs:97` (`PROPOSAL_GUIDE`, replace): „talents [{ref, note}] (hero talent first, then the occupation talent, then extras)”: dopisać „this order is written as is (kept talents are re-ordered)”.
- W5-A-T4 skrót/`PROPOSAL_GUIDE` (budowa, rozszerza W3-A-T1): „a build sets current Health/Resolve to max” -> „a replace in the creation profile (and a build from an empty sheet) sets current Health/Resolve to max by itself; ops edits and in-play never touch them unless the GM asks”.
- W5-A-T5 (opcjonalnie) `applyConfirmNote`/system[0]: przy Apply MG potwierdza też zmianę roli zachowanego talentu (replace); nic do zrobienia dla modelu.

### Testy
- `test-build-ops` 52 (+11): czyste `restoreTarget`/`movePlan`/`talentOrderOf`; Undo usuń + dodaj talent bohatera (przypadek dry6) przywraca id, kolejność, źródła i role, z `serverOrder` i bez; Undo zamiany poziomu (Iron Hide) wraca moc na miejsce, starszy przebieg czysty, dryf nadal wykrywany; Undo per przedmiot (usunięty talent zawodu wraca na miejsce, reszta zostaje; potem reszta przebiegu = pełna kolejność); rollback po błędzie w fazie aktora = kolejność sprzed przebiegu; przebieg bez `order` nadal cofalny; replace z odwróconą listą talentów (tylko kolejność, bez op): plan `reorders`, potwierdzenie, Apply, te same id i źródła, wpis `_order` bez źródeł, powtórny plan bez odtworzeń, Undo; przypadek dry6 przez grupę writera (nowy talent bohatera + zachowany, usunięcie): kolejność propozycji, `talent.role.shift` pominięte, inne ostrzeżenia zostają, `confirm` bez wpisu reorder przy tej samej roli, Health z 3 na max, Undo; ops nigdy nie przestawia, `replace.mjs` daje `talentOrder`; W5-A-1 replace z usunięciem -> max, Undo, in-play i edycja ops bez zmian; W5-B 6d nazwy. Kontrola mutacją: bez przywracania kolejności 6 nowych testów pada, bez fazy `order` 2.
- Reszta `dev/test-*.mjs` zielona w żywym folderze: snapshot, validate 54, catalog 25, drawer-model 9, dry-relay 13, dry-transport 12, enhance 22, harness 40, migrate-id 18, packs 23, prompt-texts 22, transport 27, vendor load 9, vendor-sync ALL OK.

### Na żywo (tor 8, kod: żywy folder MOD po commicie `c632b47`; świat przywrócony, slot oddany)
- Odtworzenie rundy 6 na nowym aktorze ZZ-W5A-replay (Health/Resolve startowo 2/2): prawdziwe wejścia `input` z `dry6-multi/saved/apply-1..6.json` (rationale skrócone), `pack.apply(..., { rank, profile, confirmed: true })`; w biegu 6 (ops) id z `snapshot-5.txt` przemapowane po nazwie i typie.
- Witalność (W5-A-1): po każdym replace Health/Resolve = max: 10/10 8/8, 7/7 7/7, 6/6 5/5, 14/14 7/7 (dry6: 6/14 5/7), 11/11 7/7 (dry6: 6/11); linia „New build: current ...” w `message` każdego replace. Bieg 6 (ops): bez zmian (O25).
- Kolejność z propozycji (W5-A-3): bieg 5 (wampir, [Menacing nowy, Compelling zachowany], Mighty usunięty) dał Menacing = hero, Compelling = occupation (dry6: odwrotnie); `reordered` = Compelling (rola occupation -> occupation, więc bez wpisu w `confirm`); `talent.role.shift` nie było w ostrzeżeniach wyniku (zostało `talent.occ.list`).
- Undo biegu 6 (usuń + dodaj Compelling, zamiana poziomu Strike, usunięcie Mind Control): te same id w tej samej kolejności co przed biegiem, tekst `pack.snapshot` identyczny z tym sprzed biegu (diff pusty, także `fp`), role Menacing hero / Compelling occupation, undoStatus czysty (następny bieg 5 bez dryfu).
- Undo biegu 5 (replace z odtworzeniem talentu): kolejność = `Run.order` biegu 5, All Might z Mighty hero / Compelling occupation, Health 14/14; po przeładowaniu strony te same id w tej samej kolejności i identyczny tekst karty (`role=hero`/`role=occupation`).
- Replace samą zmianą kolejności talentów ([Compelling, Mighty]): bez `confirmed` -> `needsConfirm`, `confirm` = `{ action: "reorder", name: "Mighty", from: "hero", to: "occupation" }`, nic nie zapisane; z `confirmed` -> 0 op, Compelling hero / Mighty occupation, te same id; Undo -> poprzednia kolejność.
- Niezweryfikowane: szuflada T7 (render `reorder` w oknie potwierdzenia, `reorders`/`reordered`); prawdziwy model po zmianie (W5-A-V1 i teksty W5-T jeszcze nie wdrożone, więc wynik `submit_proposal` w replace nadal może mieć fałszywe `talent.role.shift` i rundę poprawki W5-B-1); Undo per przedmiot i rollback tylko w node (mock); dziennik plus-ultra przy odtworzeniach (`item.remove`/`item.add`) nie oglądany; serwer bez keepId (tylko mock).

## W5-T7: szuflada MG (czat z AI przy karcie postaci)

### Pliki
- `scripts/build/drawer-app.mjs` (ApplicationV2 bez ramki, części tab/head/log/card/composer, dokowanie, akcje), `scripts/build/drawer-model.mjs` (czysta logika, testy w node), `templates/builder-drawer.hbs`, `styles/builder-drawer.css` (dopisany do `module.json`), klucze `MAIG.Drawer.*` w `lang/en.json` i `lang/pl.json` (103, tylko dopisane), dynamiczny import w `scripts/module.mjs` (tylko MG), test `dev/test-drawer-model.mjs` (9), zrzuty `dev/screenshots/01..08`.
- Harness i pakiet systemu bez zmian (żadna luka API nie wymagała poprawki).

### Wybory
| id | Temat | Wybór |
|---|---|---|
| W5-T7-1 | Karta po Cofnij | `markProposal(id,"pending")` nie przywraca `pendingProposal` w harnessie; szuflada liczy kartę z najnowszego stanu propozycji `pending` i bierze wejście z transkryptu (`cardProposal` z flagą `restored`). Bez zmian w harnessie. |
| W5-T7-2 | Apply | Opcje do `pack.apply` = `effectiveOptions(session.options, domyślna ranga)`; `expect` z `pack.plan` tej samej propozycji (cache po `proposalId|rank|profile`, unieważniany hookami aktora/przedmiotów). `needsConfirm` -> DialogV2 z listą `confirm` (Usuń/Zamień) -> drugie wywołanie z `confirmed:true` -> `markProposal(applied,{runId})`. |
| W5-T7-3 | Odświeżanie karty | Szuflada czeka 250 ms po zapisie; gdy arkusz sam się nie przerysował, wywołuje `render()` na otwartych arkuszach aktora (`lastWriteStats.forced`). W próbie nie było potrzebne (forced 0 przy Apply, edycji i Cofnij). |
| W5-T7-4 | Dokowanie | Prawa krawędź arkusza, top = arkusz + 38 px (pod nagłówkiem); za mało miejsca po prawej -> lewa strona (`flip`), dalej za mało -> panel min 300 px przyciśnięty do ekranu. ResizeObserver + MutationObserver na style/klasie arkusza; zminimalizowany arkusz chowa szufladę. Zamknięcie arkusza zamyka szufladę (sesja zostaje w pamięci). |
| W5-T7-5 | Przycisk | Kontrolka nagłówka `fa-robot` przed copyUuid/close (`aria-pressed`) + wpis w menu trzech kropek; tylko MG, tylko aktor obsługiwany przez pakiet i z prawem zapisu. Sesja w pamięci z kartą pending -> po otwarciu arkusza zwinięta zakładka z kropką. |
| W5-T7-6 | Wygląd | Tryb Operate: jasny papier / ciemny wariant pod `body.theme-dark`, pasek tytułu w niebieskim arkusza (#3465a3 / ciemny #3a6fb5), żółty systemu #ffe72a tylko na fokus, zaznaczenie i kropkę; Roboto, bez gradientów, bez wielkich liter w etykietach; Stop pełny czerwony. Nazwy rang tylko po angielsku. |
| W5-T7-7 | Licznik | Pod polem: koszt rozmowy, tokeny, cache %; w turze `Żądanie n/12 · narzędzia n/40 · $x z $0.500` (limity z `harness.settings()`), bursztyn blisko limitu. Skróty klawiszy chowane w turze (jedna linia). |
| W5-T7-8 | Runda poprawki (W5-B-1) | Zdarzenie `fix-round` daje w bloku „AI pracuje” linię „Sprawdza uwagi: jeden krok poprawki”. Niezweryfikowane na żywo (dodane po próbie). |
| W5-T7-9 | Wąskie okno | Siatka opcji `minmax(0, …)`: przy panelu 300 px selekty się zwężają zamiast wypychać „Zasady” poza szufladę (znalezione na zrzucie 08, poprawione). |
| W5-T7-10 | Zamknięcie arkusza | Hook `closeApplicationV2` od razu wyjmuje szufladę z mapy (jej zamknięcie trwa do ~2,5 s z animacją arkusza). |

### Próba na żywo (tor 8, świat przywrócony, slot oddany; relay na sucho, odpowiedzi z `dry5-sp`)
- Apply budowy Spider-Mana (9 przedmiotów) przy otwartym arkuszu: arkusz przerysował się sam 8 razy (render hook), 0 wymuszeń; DOM 0 -> 9 przedmiotów, imiona, atrybuty (Walka 6, Zwinność 8…), Zdrowie 10, Determinacja 7, Resources 2 (efekt Hard Times) od razu. 14 zdarzeń dokumentów.
- Edycja (zawód -> Investigator, usuń Knowledgeable z dialogiem potwierdzenia, dodaj Investigator, notatka Targeted -> Kraven the Hunter): 9 renderów, 0 wymuszeń; DOM pokazuje Investigator i Kravena, Knowledgeable zniknął, pole zawodu = Investigator.
- Cofnij: 8 renderów, 0 wymuszeń; wróciły Knowledgeable, Targeted (Norman Osborn), zawód Student; karta propozycji wróciła jako pending (W5-T7-1). Bez dryfu, więc dialog dryfu nie testowany na żywo.
- Nic nie wymagało ponownego otwarcia arkusza. `lastWriteStats.ms` przy edycji (8,9 s) liczy też czas otwartego dialogu.

### Niezweryfikowane
- Prawdziwy model i prawdziwy klucz (tylko relay na sucho); banery „brak klucza” i „limit budżetu” tylko w testach/modelu, nie na zrzucie.
- Dialog dryfu przy Cofnij (`confirmDrift`) i `stale`/`busy`/`rolledBack` z apply; linia `fix-round`; szybkie ponowne otwarcie arkusza w trakcie zamykania po poprawce W5-T7-10 (sprawdzone tylko, że szufladę da się otworzyć).
- Jasny motyw na żywo (świat toru ma ciemny); czytnik ekranu.
- Komunikat po Apply (`message` z pakietu) jest po angielsku.

## W5-C: walidator po W5-A, akcja `reorder`, szuflada T7 (W5-A-V1..V3, W5-B-6)

Pliki: `scripts/systems/invincible/validate.mjs`, `scripts/build/drawer-model.mjs`, `scripts/build/drawer-app.mjs`, `templates/builder-drawer.hbs`, `lang/en.json` + `lang/pl.json` (13 kluczy, tylko dopisane); testy `dev/test-build-validate-invincible.mjs` (+2), `dev/test-build-ops.mjs` (+2), `dev/test-build-snapshot.mjs` (1 asercja zmieniona), `dev/test-drawer-model.mjs` (+4, lista kluczy dynamicznych). Writer, harness, teksty prefiksu, wendor bez zmian. `styles/builder-drawer.css` ma cudze niezacommitowane zmiany: nie ruszane.

### Co zmienione
- W5-A-V1: `talentShifts` (eksport) w trybie replace zwraca `[]` (writer zapisuje kolejność listy), więc wynik `submit_proposal` replace nie niesie fałszywego `talent.role.shift` i nie wywołuje rundy poprawki W5-B-1. Tryb ops bez zmian (ostrzeżenie zostaje).
- W5-A-V1 (rozszerzone, ta sama przyczyna): rzutowanie walidatora w replace dostaje kolejność zapisu (`talentOrderPlan`: te same kroki co writer, `talentOrderOf` z `writer.mjs` + `movePlan` z `undo.mjs`; przenoszone talenty na koniec w kolejności propozycji), więc reguły czytają role po zapisie. Bez tego zostawało fałszywe `talent.occ.list` (też ostrzeżenie „do poprawy”): w przypadku dry6 [nowy talent bohatera, zachowany talent zawodu] rzutowanie czytało zachowany jako talent bohatera, nowy jako talent zawodu (test; mutacja bez przestawienia pada).
- W5-A-V2: `applyConfirm` (`applyConfirmList(proj, reorders)`) wymienia `reorder talent "X" hero -> occupation` dla zachowanego talentu, który writer odtwarza w innej roli (te same przypadki co `plan.reorders[].roleChange`; test porównuje walidator z writerem na 5 listach). Odtworzenia bez zmiany roli i nowe talenty: nie. Przesunięcie roli wynikające tylko z usunięcia (bez odtworzenia) też nie (jak writer: potwierdzane jest usunięcie).
- W5-A-V3 / szuflada: okno potwierdzenia Apply przez `confirmItems` (remove/swap/reorder; „Przestaw talent Quick Wits: talent bohatera → talent zawodu”); karta: zwinięta sekcja „Kolejność talentów (n)” z `plan.reorders` podglądu `pack.plan` (`reorderRows`: zmiana roli pogrubiona, „zostaje jako …”, „nowy, …”); lista potwierdzeń karty = `applyConfirm` walidatora (z `reorder`, po angielsku jak pozostałe wpisy); baner po Apply: najpierw `vitals` („Nowa budowa: bieżące Zdrowie 6 → 14, Determinacja 5 → 7 (max).”) i `reordered`, potem ostrzeżenia, najwyżej 6 linii (`applyResultLines`).
- W5-B-6 (weryfikacja po W5-A): `ops[]` zwięzłego wyniku ma nową nazwę dla `updateItem` (notatka, nazwa gearu) i dla zamiany poziomu z notatką (nowy test na `conciseApplyResult`: nazwa op = nazwa przedmiotu na karcie po zapisie). `confirm` (`swap`) i dziennik undo zostają przy nazwie sprzed zmiany (W3-A-5, zamierzone). `message` i op aktora: nowa nazwa (jak w W5-B). Punkt 6 zamknięty.

### Wybory (zachowanie tymczasowe)
| # | Pytanie | Wybór |
|---|---------|-------|
| W5-C-a | V1: `[]` czy rzutowanie w kolejności propozycji | Oba: `talentShifts` = `[]` w replace i rzutowanie w kolejności zapisu (inaczej role talentów w regułach, np. `talent.occ.list`, błędne). |
| W5-C-b | `budget.perOp` w replace | Bez zmian: etykiety per op („hero talent (free)” / „extra talent -1 pt”) liczone w kolejności op, nie zapisu; suma i `budget.after` zgodne (liczba darmowych talentów ta sama). Może mylić przy przestawieniu; do decyzji. |
| W5-C-c | Język wpisów karty „Potwierdzisz to przy zastosowaniu” | Zostają angielskie stringi walidatora (jak dotąd `remove` / `level swap`); okno dialogowe Apply jest lokalizowane. |
| W5-C-d | Baner po Apply | `message` pakietu (EN, zawiera też witalność i kolejność) zostaje nagłówkiem; lokalizowane linie pod nim powtarzają te fakty. |

### Texts for W5-T (nie zmienione tutaj)
- W5-C-T1 `APPLY_CONFIRM_NOTE` (`validate.mjs`, wynik submitu): „(removals and level swaps)” -> „(removals, level swaps and kept talents moved to another role)”. Test W3-10 sprawdza `/the GM confirms these at Apply/i` (zostaje prawdą).
- W5-C-T2 `TOOL_DESC.submit_proposal`: „(applyConfirm: the removals and level swaps the GM confirms at Apply)” -> dopisać „and kept talents a replace moves to another role”; `dev/test-prompt-texts.mjs:251` sprawdza obecne zdanie: zmienić razem.
- W5-C-T3 (= W5-A-T1, nadal potrzebne) `rules-digest.mjs:53`: „a new talent is always added last … (warning talent.role.shift)” prawdziwe tylko w ops; w replace kolejność listy = wynik, `talent.role.shift` w replace już nie przychodzi.
- W5-C-T4 (= W5-A-T3) `PROPOSAL_GUIDE` replace `talents`: dopisać sens „this order is written as is (kept talents are re-ordered; the GM confirms a kept talent changing role)”.
- W5-A-T2 (podpowiedź `talent.role.shift`) nieaktualne: ostrzeżenie jest już tylko w ops, gdzie obecna podpowiedź pasuje.

### Testy
- `test-build-validate-invincible` 56 (+2: V1/V2 przez `submit_proposal`: odwrócona lista = brak shiftu, `applyConfirm` z `reorder`, brak rundy poprawki wg `actionableWarnings`; ta sama kolejność = nic; przypadek dry6 = usunięcie + reorder; nowy talent zawodu = tylko usunięcie; czyste helpery; ops zachowuje shift. Kolejność zapisu w regułach: `talent.occ.list` tylko gdy zapisana kolejność naprawdę jest zła; mutacja sprawdzona).
- `test-build-ops` 54 (+2: walidator vs writer na 5 listach talentów, `reorder` = `plan.reorders` z `roleChange`, co najmniej 2 przypadki ze zmianą roli; nazwa op zamiany poziomu z notatką w `conciseApplyResult`).
- `test-build-snapshot` 37 (asercja W2-3 replace: brak shiftu przy odwróconej liście).
- `test-drawer-model` 13 (+4: `confirmItems` z prawdziwym pl.json, `reorderRows`, `applyResultLines` z limitem, szablon/aplikacja używają funkcji modelu; klucze dynamiczne `Confirm.reorder`, `Role.*`, `Result.health/resolve` w kontroli en/pl).
- Wszystkie `dev/test-*.mjs` zielone: ops 54, snapshot 37, validate 56, catalog 25, drawer-model 13, dry-relay 13, dry-transport 12, enhance 22, harness 40, migrate-id 18, packs 23, prompt-texts 22, transport 27, vendor load 9, vendor-sync ALL OK.

### Niezweryfikowane
- Bez toru: render szuflady (sekcja „Kolejność talentów”, dialog z `reorder`, linie banera) nie oglądany na żywo; tylko model w node i `node --check`.
- Prawdziwy model: czy po V1 runda poprawki przestaje się włączać w replace (powinna: oba fałszywe ostrzeżenia znikają).
- Zgodność walidatora z writerem sprawdzona na atrapie (`hero()` + `convW5`) i fiksturze `typicalHero`; nie na prawdziwym katalogu (np. talenty z notatką / odmiany Knowledgeable dopasowane przez `srcItems`).

## W5-D: szuflada przylega do arkusza (bez szczeliny)

### Przyczyna
- Nie cień ani ramka arkusza: `sheet.getBoundingClientRect()` jest dokładny, `dockGeometry` daje `left = rect.right` (szczelina w geometrii 0 px).
- Szczelina była w CSS: siatka szuflady ma kolumnę zakładki 32 px (`DOCK.tab`), a powierzchnia panelu (`::before`) i wszystkie części poza zakładką stały tylko w kolumnie 2. Pod zakładką (wysoka ~100 px, z marginesem 14 px) kolumna 1 była przezroczysta, więc między arkuszem a panelem prześwitywała mapa (zrzut 05).

### Poprawka (tylko `styles/builder-drawer.css`, bez zmian w JS/modelu/hbs)
- Otwarta szuflada: `::before` na `grid-column: 1 / -1`, obszary `log`/`card`/`composer` na całą szerokość (`"log log"` itd., też dla `flip`).
- Otwarta zakładka staje się krawędzią panelu obok nagłówka: `align-self: stretch`, bez marginesu, ramki, zaokrąglenia i cienia (niebieski pasek przy niebieskim pasku tytułu); hover = `--maig-accent-hover`.
- Zwinięta zakładka (sama, z kropką propozycji) bez zmian: i tak stała przy krawędzi arkusza.

### Próba na żywo (tor 8, kod z żywego folderu, świat przywrócony, slot oddany; bez relay, bez klucza)
- Viewport 1400x850, aktor `ZZ-AIGEN-flush` (usunięty), pomiar `getBoundingClientRect`:
  - prawa strona: arkusz right 820, szuflada left 820, zakładka left 820, log left 820 -> szczelina 0 px (`dev/screenshots/09-flush-right.png`);
  - lewa strona (`flip`): arkusz left 600, szuflada right 600, zakładka right 600, log right 600 -> 0 px (`10-flush-left.png`);
  - po przesunięciu i zmianie rozmiaru (`setPosition`) 0 px; minimalizacja chowa szufladę, przywrócenie: 0 px;
  - wąsko (po obu stronach po 330 px): panel min 300 + zakładka 32 = 332 px, przyciśnięty do ekranu -> nachodzi 2 px na arkusz (bez szczeliny; zachowanie `dockGeometry` bez zmian); arkusz przy prawej krawędzi -> `flip`, szczelina 0 px.
- Testy: wszystkie `dev/test-*.mjs` zielone (drawer-model 13).

### Niezweryfikowane
- Jasny motyw (świat toru ma ciemny); przeciąganie rogu arkusza myszą (sprawdzone `setPosition`, ten sam obserwator).

## W5-E: bez zakładki z boku, tylko przycisk w nagłówku arkusza

Polecenie właściciela: „I nie chcę metki z boku karty, tylko u góry obok innych buttonów w nagłówku”.

### Co zmienione
- `templates/builder-drawer.hbs`: część `tab` usunięta. `drawer-app.mjs`: `PARTS.tab`, akcja `toggle` i wszystkie rendery części `tab` usunięte; nowe `setOpen(open)`, `keepAlive`, `working`, `syncHeaderState(sheet)`; `toggleFor` i przycisk X w pasku tytułu idą przez `setOpen`.
- Zamknięta szuflada nic nie pokazuje z boku: `dock()` ukrywa ją (`hidden`) gdy `!isOpen`, CSS `.maig-drawer:not(.open) { display: none }`. Zamknięta z propozycją lub w trakcie tury/zapisu zostaje (ukryta, subskrybuje sesję) i aktualizuje przycisk; bez tego od razu wypada z mapy i zamyka się bez animacji (`close({animate:false})`).
- Przycisk `fa-robot` w nagłówku przejął stan zakładki: `aria-pressed` = otwarta (żółta ikona jak dotąd), klasa `has-pending` = żółta kropka (propozycja czeka), `is-working` = niebieska pulsująca kropka (tura AI albo zapis trwa; bez animacji przy `prefers-reduced-motion`); podpowiedź i `aria-label`: „Kreator AI” / „Kreator AI: propozycja czeka” / „Kreator AI: pracuje…” (`headerButtonState` w modelu).
- Nieprzeczytane: pominięte (zakładka tego nie miała; tura bez propozycji kończy się i tak w otwartej rozmowie).
- Panel przylega do arkusza bez kolumny zakładki: `DOCK` bez `tab`, `dockGeometry(rect, view)` (bez parametru `open`), szerokość = panel; wąsko panel = całe wolne miejsce (min 300). Siatka szuflady jedna kolumna, `::before` bez krawędzi po stronie arkusza (wynik W5-D zachowany).
- X w pasku tytułu zostaje (zamyka, fokus wraca na przycisk w nagłówku). Wpis w menu trzech kropek bez zmian.
- Klucze: usunięte `MAIG.Drawer.Tab`, `MAIG.Drawer.TabPending`; dodane `MAIG.Drawer.OpenPending`, `MAIG.Drawer.OpenWorking` (en/pl). CSS zakładki (`.maig-tab*`, obszary `tab`) usunięty.
- Przy okazji: nowa szuflada otwierana z `open:false` (sesja w pamięci z propozycją) startowała otwarta (`isOpen` w konstruktorze = true); teraz konstruktor daje `false`, `openFor` otwiera tylko z `open:true`. Sesja w pamięci w trakcie tury (`busy`) też dostaje ukrytą szufladę przy renderze arkusza.

### Testy
- `test-drawer-model` 15 (+2: `headerButtonState`; brak zakładki w hbs/app/css i kluczy `Tab*`; `dockGeometry` przepisany: brak `DOCK.tab`, krawędź = krawędź arkusza z obu stron, 330/330 = panel 330 bez nachodzenia, dokładnie 420 po prawej zostaje po prawej).
- Wszystkie `dev/test-*.mjs` zielone: ops 54, snapshot OK, validate 56, catalog 25, drawer-model 15, dry-relay 13, dry-transport 12, enhance 22, harness 40, migrate-id 18, packs 23, prompt-texts 22, transport 27, vendor load 9, vendor-sync ALL OK.

### Próba na żywo (tor 8, kod z żywego folderu, relay na sucho, świat przywrócony, slot oddany)
- Viewport 1400x850, aktor `ZZ-AIGEN-headerbtn` (usunięty). Zamknięta: 0 elementów `.maig-drawer`, przycisk przed copyUuid, podpowiedź „Kreator AI” (`dev/screenshots/11-header-button-closed.png`).
- Klik przycisku: szuflada otwarta, części head/log/card/composer, brak `.maig-tab`, `aria-pressed=true`, fokus w polu wiadomości (`12-header-button-open.png`). `getBoundingClientRect`: prawa strona arkusz right 820 = szuflada left 820 = head/log left 820 (0 px); lewa (`flip`, arkusz left 600): szuflada right 600 (0 px); wąsko (arkusz 330..1070): panel 330 px, 1070..1400, bez nachodzenia; minimalizacja chowa, przywrócenie 0 px.
- W trakcie tury X: szuflada zostaje ukryta (`display:none`), przycisk `is-working`, podpowiedź „Kreator AI: pracuje…”, fokus na przycisku; po turze bez propozycji kropka znika.
- Propozycja zaakceptowana przy zamkniętej szufladzie (tura `submitted`; „model” na sucho: imię cywilne w profilu W grze, po dwóch odrzuconych próbach zmiany zawodu przez `talent.occ.missing`): przycisk `has-pending`, żółta kropka `rgb(255,231,42)`, podpowiedź/`aria-label` „Kreator AI: propozycja czeka” (`13-header-badge-pending.png`, pod spodem powiększony nagłówek). Otwarcie pokazuje kartę, ponowne zamknięcie trzyma kropkę, Odrzuć ją zdejmuje.
- Znalezione i poprawione na żywo: zamknięcie bez propozycji czekało na animację `close()` (~1-2,5 s), w tym czasie drawer był w mapie i następny klik trafiał w zamykaną aplikację (klik nie otwierał). Teraz ukrycie i wyjęcie z mapy od razu + `close({animate:false})`; 4 szybkie kliknięcia co 400 ms: otwarte/zamknięte/otwarte/zamknięte, zawsze 0 lub 1 element.

### Niezweryfikowane
- Jasny motyw; czytnik ekranu (stan tylko przez `aria-label`/`aria-pressed`); wpis w menu trzech kropek po zmianie (ta sama funkcja `toggleFor`); zrzuty mają niską rozdzielczość (panel przeglądarki ~800 px, viewport skalowany; 13 w 800x485).
- Sesja zaczęta z kodu (`openSession`+`send`) przy braku szuflady nie zapala `is-working`, dopóki arkusz się nie przerysuje (w UI tura zawsze startuje z szuflady).

## W5-G: poprawki bug hunt 1 (harness, transport, narzędzie propozycji)

Pliki: `scripts/build/harness.mjs`, `scripts/anthropic/transport.mjs`, `scripts/anthropic/request.mjs`, `scripts/systems/invincible/validate.mjs` (tylko `strict` narzędzia propozycji); testy `dev/test-harness.mjs` (+8, 3 asercje zmienione), `dev/test-transport.mjs` (+3), `dev/test-build-validate-invincible.mjs` (1 asercja zmieniona). Szuflada, szablony, css, lang, `settings*.mjs`, teksty prefiksu: bez zmian (W5-F / W5-T). Każde B najpierw odtworzone skryptem repro z `bughunt-1.md` (wszystkie potwierdzone), po poprawce te same skrypty dają wynik poprawny.

### Co zmienione
- B1 (TYMCZASOWO, decyzja właściciela po pierwszym prawdziwym żądaniu): `validate.mjs` `PROPOSAL_TOOL_STRICT = false` (stała wewnętrzna, bez ustawienia); `submit_proposal` idzie BEZ klucza `strict`. Powód: lokalny skill claude-api wymienia tylko nieobsługiwane słowa kluczowe strict, a limitów złożoności gramatyki (opcjonalne parametry / unie na żądanie) nie potwierdza ani nie wyklucza; sieci Anthropic (docs) nie wolno było użyć. `submit_proposal` ma 126 opcjonalnych właściwości, więc przy limicie rzędu 24 KAŻDE żądanie dostałoby 400. Wejście i tak sprawdza lokalnie L0 `checkShape` (ten sam schemat, `additionalProperties:false`) + `normalize`. Cztery narzędzia odczytu (razem 6 opcjonalnych, 0 unii) zostają `strict: true`. Zmiana bajtów narzędzi = jeden ponowny zapis cache prefiksu. Włączenie: stała na `true` + asercja w `test-build-validate-invincible.mjs`.
- B2: odpowiedź bez treści (`content: []` albo same bloki thinking / pusty tekst, bez `tool_use`) NIGDY nie trafia do historii (`isEmptyAnswer`, eksport). Tura: `reason` `done` (albo `max_tokens`/`context` wg stop), `ok: true`, `emptyReply: true`, `text: ""`. Historia kończy się wtedy wiadomością użytkownika (wyniki narzędzi albo wiadomość MG); następna wiadomość MG idzie po niej (API scala). Dodatkowo `checkMessages` (`request.mjs`) odmawia lokalnie wiadomości z pustą treścią (`RequestBuildError messages.N: empty content`, zamiast płatnego 400) - stary rekord z pustą wiadomością dostaje błąd `request` za darmo.
- B3: `transport.mjs finish`: `toolUses` liczone z `historyContent` (po regule echa fallbacku), więc narzędzie sprzed bloku `fallback` nie jest uruchamiane i nie dostaje osieroconego `tool_result`.
- B4: wiadomość MG trafia do historii dopiero razem z PIERWSZĄ odpowiedzią modelu (`commitGm`, jeden zapis z odpowiedzią). Tura bez żadnej odpowiedzi (odmowa, błąd transportu po ponowieniach 401/429/529/sieć, limit kosztu, limit modułu, Stop/zegar przed odpowiedzią, błąd wewnętrzny) nie dopisuje nic: `heldToolResults`, stan znaczników propozycji (`reported`) i stan karty (`record.sheet`, `snapshotFingerprint`) wracają do stanu sprzed tury, więc następna wiadomość niesie je poprawnie i bez duplikatów. `TurnSummary.unsent` = tekst MG; `transcript()` pokazuje go jako `{ role: "gm", unsent: true, reason }` (wpis osi `gm-unsent`, przed komunikatem tury), a w trakcie pierwszego żądania jako `{ role: "gm", pending: true }`. Odmowa przy pierwszym żądaniu już nie „zatruwa” rozmowy, ponowione 529 nie dubluje prośby, kolejne próby przy limicie nie dopisują wiadomości. Odmowa / błąd w środku tury (po już zapisanej wiadomości MG i wynikach narzędzi) bez zmian: historia kończy się wynikami, następna wiadomość MG się z nimi scala.
- B4 koszt pierwszego żądania + B8: `#estimate` liczy wg tego, co prawdopodobnie jest w cache: prefiks (narzędzia + system) po stawce odczytu, gdy jego odcisk był użyty (żądanie albo pre-warm, `warmMap`) w czasie TTL prefiksu (minus 1 min), inaczej po stawce zapisu 1 h / 5 min z ustawienia; już wysłana historia po stawce odczytu tylko, gdy ostatnie żądanie (`record.lastRequestAt`, nowe pole) było < 5 min (minus 15 s) temu, inaczej po stawce zapisu 5 min; nowa część po stawce zapisu 5 min; plus 4000 tok wyjścia. Komunikat `cap.cost` ma w `data` także `estimate`.
- B5: `openSession` trzyma obietnicę w locie per klucz (dwa równoległe otwarcia = ten sam obiekt). `#persist`: łańcuch zapisów zawsze idzie dalej (błąd zwracany tylko bieżącemu wywołaniu). `send` nigdy nie odrzuca: odmowa zapisu (`history-edit`) = `reason: "error"`, `error.kind: "history-edit"`. `markProposal` nigdy nie odrzuca: stan ustawiony w pamięci, przy nieudanym zapisie `{ ok: true, saved: false }` + jedno ostrzeżenie `storage`; po udanym Apply karta nie zostaje „pending”, `lastRunId` ustawione.
- B6 (strona harnessu): przy `retry` transportu harness emituje ponownie `request-start` z tym samym numerem i `retry: true, attempt, discardPartial`; obecna szuflada już czyści `#live.text`/`toolName` na `request-start`, więc sklejanie tekstu znika bez zmiany szuflady.
- B7: `retryDelay(..., { kind })`: 429 bez czytelnego `retry-after` ponawiane po 10 s i 20 s (`RATE_LIMIT_BASE_MS`, z jitterem, w zegarze tury, Stop działa w trakcie); z `retry-after` i inne rodzaje bez zmian.
- B9 (część): tekst „Not run: the previous turn stopped (X)” bierze powód tury, która zostawiła narzędzia bez odpowiedzi (`record.unansweredReason`; przy dopisaniu wiadomości z `tool_use` = `interrupted`, w `finally` = powód tury), a nie ostatniej zapisanej tury (stare rekordy: jak dotąd).

### Dla W5-F (szuflada; nie zmieniane tutaj)
- W5-G-D1 (B4): `TurnSummary.unsent` (string) = wiadomość NIE została wysłana do historii: włożyć tekst z powrotem do pola wiadomości (jeśli puste), żeby MG mógł ją poprawić / wysłać ponownie. Pozycja transkryptu `{ role: "gm", unsent: true }`: obecnie renderowana jak zwykła wiadomość MG; proponowany styl „nie wysłano” (np. przygaszona + mała etykieta) - klucz lang do dodania. `{ role: "gm", pending: true }` w trakcie pierwszego żądania (zwykły render wystarczy).
- W5-G-D2 (B2): `TurnSummary.emptyReply` bez `proposal`: pokazać krótkie „AI zakończyło bez odpowiedzi” (klucz lang), inaczej MG nie widzi nic.
- W5-G-D3 (B5): `#onApply` może zostawić obecny kod (`markProposal` już nie odrzuca); opcjonalnie przy `saved === false` dopisać do banera ostrzeżenie „stan zapisany tylko w tej karcie przeglądarki”.
- W5-G-D4 (B6): opcjonalnie obsłużyć wprost `stream` z `type: "retry"` (np. „ponawiam…” w bloku AI pracuje); czyszczenie tekstu działa już przez `request-start`.
- W5-G-D5 (B9c, `build-settings.mjs`): model to dowolny tekst, a `effort` domyślnie `medium`; np. `claude-haiku-4-5` z `output_config.effort` = 400 przy każdym żądaniu. Lista wyboru znanych modeli albo walidacja id.
- W5-G-D6 (B4): `cap.cost` ma `data.estimate`; tekst `MAIG.Build.Cap.cost` mówi tylko „wydane ${spent}” (przy blokadzie przed pierwszym żądaniem „wydane 0.0000” myli): dodać „szacunek następnego kroku ${estimate}”.

### Teksty prefiksu (W5-T; nie zmieniane tutaj)
- W5-B-T1 nadal otwarte i teraz pilniejsze: system[0] „ends your turn: write nothing after it” prowokuje pustą odpowiedź w rundzie poprawki / partii z innym narzędziem. Po B2 pusta odpowiedź nie psuje już historii (tura `done`, `emptyReply`), ale MG nie dostaje słowa; tekst W5-B-T1 (w rundzie poprawki: jedna poprawiona propozycja albo JEDNO zdanie, nigdy pusto) nadal potrzebny.
- W5-G-T1 (B1): jeśli `TOOL_DESC.submit_proposal` / przewodnik gdzieś mówi, że schemat jest wymuszany przez API (strict), to przy `PROPOSAL_TOOL_STRICT = false` jest to nieprawdą; błędy kształtu przychodzą teraz z L0 jako zwykłe błędy wyniku (`shape.*`). Nie znalazłem takiego zdania, sprawdzić przy przebiegu W5-T.

### Wybory (zachowanie tymczasowe)
| # | Pytanie | Wybór |
|---|---------|-------|
| W5-G-a | B1 strict na `submit_proposal` | WYŁĄCZONE stałą wewnętrzną (limit złożoności niepotwierdzony; L0 sprawdza). Właściciel: jedno prawdziwe żądanie z `PROPOSAL_TOOL_STRICT = true`; bez 400 = można włączyć (lepsza poprawność argumentów), z 400 = zostaje wyłączone. |
| W5-G-b | Domyślny limit 0,50 USD na wiadomość przy Fable | Bez zmiany wartości (sprawa właściciela). Po nowym szacunku: przy ciepłym prefiksie (pre-warm przy otwarciu szuflady, domyślnie włączony) pierwsza wiadomość Fable 5.2 to ok. 0,18 USD, Fable 5.1 ok. 0,22 USD (mieści się). Przy ZIMNYM prefiksie (pre-warm wyłączony / nieudany / > 1 h) nadal ponad limit: Fable 5.2 ok. 0,52, Fable 5.1 ok. 0,65 (prefiks ~21,4k tok po stawce zapisu 1 h + 4000 tok wyjścia) -> `cap.cost` bez żądania, ale teraz nic nie jest dopisywane do historii, a komunikat ma szacunek. Sonnet 5.5 zimny ok. 0,13, Opus 5.5 ok. 0,26. Opcje dla właściciela: limit 0,75 przy Fable / pomijanie limitu na wiadomość dla pierwszego żądania / zostawić. |
| W5-G-c | Co zrobić z wiadomością MG bez odpowiedzi | Nie dopisywać; tekst w `unsent` + pozycja transkryptu `unsent`. Odmowa w środku tury: bez zmian (wiadomość MG już ma odpowiedzi). |
| W5-G-d | Pusta pierwsza odpowiedź | Wiadomość MG zostaje zapisana (model odpowiedział), pusta odpowiedź nie; historia kończy się `user`. |
| W5-G-e | B7 opóźnienie 429 bez `retry-after` | 10 s, potem 20 s (2 ponowienia, jak dotąd); niezweryfikowane, czy przeglądarka widzi `retry-after` z api.anthropic.com. |
| W5-G-f | B9a (zegar blokady writera, podwójny zapis flagi) | NIE zmienione: porównanie zegarów dwóch klientów nie ma oczywiście poprawnej lokalnej poprawki (czas serwera Foundry wymagałby zmiany wzorca plus-ultra A1), a podwójny zapis flagi to cena blokady międzyklientowej. Do decyzji właściciela writera. |

### Testy
- `test-harness` 48 (+8: B2 pusta odpowiedź / same thinking, B3 fallback w harnessie, B4 odmowa / 529 / limit kosztu / limit modułu / held + znacznik + karta, B4 `pending` w transkrypcie, B5 równoległe otwarcie / łańcuch / `send` i `markProposal` bez odrzucenia, B6 `request-start` przy retry, B8 szacunek zimny / ciepły / wygasły / po pre-warm, B9 powód „Not run”. Zmienione: Stop w strumieniu, odmowa, W3-4 held przy `cap.wall` - wiadomość MG bez odpowiedzi nie jest już historią).
- `test-transport` 30 (+3: B3 `toolUses` po echu fallbacku, B7 opóźnienia 429, B2 pusta treść odrzucana lokalnie). `test-build-validate-invincible` 56 (asercja B1: brak `strict`).
- Wszystkie `dev/test-*.mjs` zielone w żywym folderze (z niezacommitowanymi zmianami W5-F): ops 54, snapshot 37, validate 56, catalog 25, drawer-model 15, dry-relay 13, dry-transport 12, enhance 22, harness 48, migrate-id 19, packs 24, prompt-texts 22, transport 30, vendor load 9, vendor-sync ALL OK.
- Repro z bug huntu po poprawce: R1 `user,assistant,user,user` (bez pustej), R2 odmowa nie wraca w żądaniu, R3/R3b 0 zapisanych wiadomości, R4 „Build Atom Eve” raz, R5 ten sam obiekt i `send`/`setOptions` bez odrzucenia, fallback: brak osieroconych `tool_result`, 429: opóźnienia [10000, 20000], klucz nadal bez wycieku.

### Niezweryfikowane
- Bez prawdziwego API i bez toru: czy limit złożoności strict istnieje (B1), czy API przyjmuje wiadomość MG po wiadomości `user` z wynikami (scalanie; zachowanie udokumentowane, nie sprawdzone tutaj), czy `retry-after` jest czytelny w przeglądarce (B7), wygląd pozycji `unsent`/`pending` w szufladzie (render W5-F).

## W5-F: poprawki z `dev/archive/bughunt-2.md` (wszystkie M + tanie L)

Kod: HEAD `0b737d5` + ta zmiana. Nie ruszane: `module.json` (URL-e repo = decyzja właściciela, #12), teksty prefiksu, harness
(równolegle W5-G innego agenta, commit `5454be8`: nie moje pliki).

### Co zmienione
- **#1 klucze API (M)**: `apiKey.openai|gemini|openrouter|anthropic` i `build.prewarm` mają `config: false` (v14 pokazuje
  graczom ustawienia CLIENT; `restricted` działa tylko dla WORLD). Nowe okno `scripts/keys-app.mjs` + `templates/keys.hbs`:
  menu ustawień `moinens-ai-gen.keys` z `restricted: true` (gracz go nie widzi), `_canRender` = tylko MG (druga blokada),
  pola `type="password"` (`autocomplete="off"`, ignorowane przez menedżery haseł) z przyciskiem pokaż/ukryj (`aria-pressed`),
  checkbox pre-warm, zapis tylko zmienionych wartości. Przechowywanie bez zmian (`localStorage` `moinens-ai-gen.apiKey.*`),
  więc zapisane klucze i migracja ze starego id działają (`dev/test-migrate-id.mjs` 19/19, nowy test: każde ustawienie
  client ma `config:false`). `api.openKeys()` (MG); linki „Otwórz ustawienia” w szufladzie, przy różdżce i w szufladzie testu
  otwierają to okno. Nazwa klucza Anthropic: „(różdżka opisu i kreator AI)”. README i owner-readiness zaktualizowane.
  Uwaga: `localStorage` dalej czyta każdy, kto ma dostęp do tego profilu przeglądarki (napisane w oknie).
- **#2 (M)**: `#send` pamięta tekst do zdarzenia `user-message`; odmowa przed turą (brak klucza/pakietu, limit, pełna
  historia) albo błąd przed zapisaniem wiadomości oddaje tekst do pola (przed tym, co MG zdążył dopisać).
- **#3 (M)**: `<details data-key>` (`tools-<i>`, `ops-<id>`, `reorders-<id>`, `info-<id>`); stan zbierany zdarzeniem `toggle`
  (capture na stałym korzeniu), przywracany w `_onRender`; czyszczony przy nowej rozmowie.
- **#4 (M)**: część `composer` nie jest renderowana przy zmianach stanu: `#syncComposer` w miejscu przełącza wyślij/stop
  (oba przyciski w szablonie, `hidden`), `disabled`, `is-busy` i linię zużycia. Pełny render (otwarcie) przenosi kursor,
  zaznaczenie, wysokość, przewinięcie i fokus (`_preSyncPartState` / `_syncPartState`).
- **#5 (L), decyzja**: motyw szuflady idzie za ARKUSZEM, nie za interfejsem: arkusz z `theme-dark` -> ciemna, każdy inny
  (także arkusz bez motywu, jak zawsze papierowe Invincible) -> jasna. `dock()` ustawia `theme-dark`/`theme-light`; CSS ma
  ciemne tokeny tylko na `.maig-drawer.theme-dark` (bez `body.theme-dark`).
- **#6 / #14 (L)**: `openFor` w try/catch: błąd `ready()`/renderu -> szuflada wyjęta z mapy, zamknięta, jedno powiadomienie
  `MAIG.Drawer.OpenFailed`; nieudana obietnica `ready()` nie jest zapamiętywana; klik w nagłówku i w menu łapie odrzucenia.
  Po `await ready()`: arkusz zamknięty albo inna szuflada w mapie -> nic nie renderuje.
- **#7 (L)**: `dockGeometry`: szuflada przy dole okna przesuwa się w górę (min. 160 px, nigdy poza oknem), arkusz nad górną
  krawędzią -> `top` 0; testy w `test-drawer-model.mjs`.
- **#8 / #9 (L)**: id z prefiksem id aplikacji (`<appId>-title|keys|card-title`); `<aside aria-labelledby>` -> tytuł;
  `aria-live` przeniesione z wymienianej części logu na stały, ukryty `role=status` (zapowiada tylko nowe wiersze AI,
  komunikaty i statusy, jako tekst); Esc w szufladzie zamyka tylko szufladę (nie arkusz) i wraca fokusem do przycisku.
- **#10 (L)**: obietnica „przed ready” była nieosiągalna; teraz prawdziwa: `startBuildRegistry` woła hook
  `moinensAiGen.registerPacks` (`{ registerSystemPack, contractVersion }`, MG, raz, tuż przed `load()`); pakiet z tego hooka
  wygrywa z dołączonym, później tylko wypełnia system bez aktywnego pakietu. Kontrakt w `registry.mjs`, README i komentarz
  przy `aiImageGen.ready` (`api.build` przychodzi później: `moinensAiGen.harnessReady` / `packReady`). Test w `test-packs.mjs` (24/24).
- **#11 (L)**: `build`, `build-prewarm` w filtrach logu + etykiety en/pl. **#13 (L)**: wpis w menu trzech kropek mówi
  „Zamknij kreator AI”, gdy szuflada jest otwarta.

### Testy
- `dev/test-*.mjs` na `e4cff2c` (po W5-G `5454be8` innego agenta): wszystkie zielone (harness 48, transport 30, packs 24,
  migrate-id 19, drawer-model 15, ...). W trakcie pracy harness miał chwilowo 37/40 przez niedokończone zmiany W5-G.

### Próba na żywo (tor 20, slot `bh2fix`, własna karta, świat przywrócony `lane20.ps1 restore` bez potoku, slot oddany)
- Moduł był wyłączony w świecie toru: włączony na czas testu (świat potem przywrócony).
- MG: w Konfiguruj ustawienia brak pól kluczy i pre-warm, jest przycisk „Edit API keys”; okno: 4 pola `password`, oko
  przełącza `text`/`password`, zapis fałszywej wartości testowej OpenAI i pre-warm, ponowne otwarcie maskowane, potem
  wyczyszczone (klucz Anthropic nigdy nie ustawiony: zero ruchu do Anthropic).
- Szuflada przy papierowym arkuszu na ciemnym interfejsie: `theme-light`; arkusz z `themed theme-dark` -> `theme-dark`.
- Symulowana tura (zdarzenia sesji `state`, `turn-start`, `request-*`, `tool-start`, `turn-end`): ten sam węzeł textarea,
  fokus, kursor 3, wysokość 120 px zachowane; stop/wyślij przełączone; linia zużycia „Request 1/12 · tools 1/40 · …”.
  Pełny render: nowy węzeł, zaznaczenie 2-4, fokus i wysokość przeniesione.
- `<details>` (wiersz narzędzi i karta wstrzyknięte przez podmieniony `_prepareContext`, potem przywrócony): otwarte
  narzędzia, zwinięte operacje, otwarte info przetrwały 8 renderów logu i render karty.
- Wysłanie bez klucza: tekst wrócił do pola, w transkrypcie tylko `notice`, zapowiedź w `role=status`.
- Esc w polu: szuflada zamknięta, arkusz otwarty, fokus na przycisku. Menu trzech kropek: `Open` / `MenuClose`.
- Błąd `openSession` (podmieniony): powiadomienie, brak szuflady w mapie i DOM, `aria-pressed=false`, 0 nieobsłużonych
  odrzuceń; po przywróceniu następny klik otwiera.
- Log wywołań: opcje `build`, `build-prewarm` z etykietami. Konsola: brak błędów modułu (poza zasymulowanym).
- Test Gracz 1: brak kategorii Moinens AI Gen w ustawieniach, brak pól `password`, brak menu, `api` bez `openKeys`;
  ręczny import `ApiKeysApp` + render -> nie renderuje się. Uwaga poboczna: `sketch-reveal` ma ten sam błąd (gracz widzi
  „OpenRouter API key (light detection)” w ustawieniach), poza zakresem.

### Niezweryfikowane
- Prawdziwa tura (zdarzenia symulowane), IME na żywo (kod nie tworzy textarea w trakcie tury), czytnik ekranu,
  PL interfejs na żywo, szuflada przy dolnej krawędzi na żywo (Foundry sam przycina pozycję arkusza; pokrywa test węzła),
  dwie szuflady naraz (id z prefiksem tylko z kodu), hook `registerPacks` z prawdziwym modułem zewnętrznym.

## W5-T: przebieg po tekstach prefiksu (po W5-A/B/C/G)

Pliki: `scripts/build/harness-prompt.mjs` (system[0], `HARNESS_RULES_VERSION` 6), `scripts/systems/invincible/rules-digest.mjs`
(`DIGEST_VERSION` 6, wchodzi w fingerprint pakietu `prompt.mjs`), `proposal.mjs` (tylko `PROPOSAL_GUIDE`), `validate.mjs` (tylko
`TOOL_DESC.submit_proposal`, `APPLY_CONFIRM_NOTE`, podpowiedź `power.level.massive`); test `dev/test-prompt-texts.mjs` (+2, 9
asercji zmienionych). Kod (harness, walidator, writer, `prompt.mjs`, układ cache), indeks katalogu i wendor bez zmian. Bez toru,
bez sieci. Każdy punkt najpierw sprawdzony w kodzie (miejsca w tabeli).

### Tabela: punkt -> zastosowane / nie
| Punkt | Wynik | Co / dlaczego (sprawdzone w kodzie) |
|---|---|---|
| W5-B-T1 sprzeczność system[0] z rundą poprawki | zastosowane | `harness.mjs:713-726`: przyjęty submit sam kończy turę, chyba że ostrzeżenie „do poprawy” (`isActionableWarning`) -> jeden krok poprawki, w nim każdy submit kończy turę. Usunięte „never resubmit only because of a warning” i „write nothing after it”; nowe: wynik od razu = ostrzeżenie do poprawy, JEDNA poprawiona propozycja albo jedno zdanie, czemu zostaje. |
| B2 / W5-G (pusta odpowiedź) | zastosowane | `harness.mjs:684` `isEmptyAnswer` -> `emptyReply`, MG nie dostaje słowa: „Whenever you answer after a tool result, write words, never an empty reply.” |
| W5-B-T2 opis submit | zastosowane | „ok:true ends your turn (with a warning to fix: after one fix step)”. |
| W5-B-T3 `rank.defaulted` = info | nie (nic nieaktualnego) | `validate.mjs` `finish`: info przy randze domyślnej; prefiks nigdzie nie nazywa go ostrzeżeniem (nowa asercja: kod nie występuje w prefiksie). Skrót mówi tylko „(default) means nobody chose it”. |
| W5-B-T4 notatka pod VALID po zmianie rangi, `removed`/`none` | zastosowane (uogólnione) | `snapshot.mjs:446-454` (wcięta linia w nawiasie). system[0]: „indented lines in brackets (e.g. "(changed: ...)" under a "~" line) ... only describe, they are not sheet lines” obejmuje notatkę VALID; `removed`/`none` same się tłumaczą, bez zdania. |
| W5-B-T5 / forma podsumowania limitu (poziom + boost) | nie | `validate.mjs limitPays` (W5-B-3) mówi, co limit opłaca i który boost zostaje na slocie; skrót już ma „the summary says it”. Zdanie by tylko powtarzało. |
| W5-A-T1 / W5-C-T3 kolejność talentów w skrócie | zastosowane | `talentShifts` w replace = `[]` (W5-C), writer zapisuje kolejność listy (W5-A-3): „Replace writes the talents list in its order; in ops a new talent is added last, so replacing ... shifts roles (warning talent.role.shift)”. |
| W5-A-T2 podpowiedź `talent.role.shift` | nie (nieaktualne) | Ostrzeżenie jest już tylko w ops (W5-C), gdzie obecna podpowiedź pasuje. |
| W5-A-T3 / W5-C-T4 przewodnik replace `talents` | zastosowane | „(hero talent first, then the occupation talent, then extras; written in this order, kept talents are moved)”. Potwierdzenie zmiany roli: w opisie submit (applyConfirm), nie powtarzane. |
| W5-A-T4 replace w creation = budowa, witalność max | zastosowane | `writer.mjs:790` `p.build` = creation i (replace albo pusty/wyczyszczony aktor + dodania): „a replace in the creation profile or a build on an empty sheet sets Health/Resolve to max itself”. |
| W5-A-T5 / W5-C-T1 / W5-C-T2 potwierdzenie przestawienia | zastosowane (opis submit + `APPLY_CONFIRM_NOTE`) | `applyConfirmList` (`validate.mjs:685`) daje `reorder talent "X" a -> b`. Opis submit: „the removals, level swaps and kept talents moved to another role that the GM confirms at Apply”; notatka wyniku tak samo. system[0] („confirms removals and level swaps”) zostaje: niepełne, ale prawdziwe, i agnostyczne (bez słowa „talent”). |
| W5-G-T1 strict w tekstach | nie (nic do zmiany) | Prefiks nigdzie nie twierdzi, że API wymusza schemat (sprawdzone: opis submit, przewodnik, skrót). |
| Konflikt „inna wartość z szuflady” vs „wykonalne częściowo” | zastosowane: szuflada wygrywa | Kod: `rank.differs` („Ask the GM to set the rank in the drawer; do not rebalance”), `attr.cap` in-play („ask them to change the rank in the drawer”). system[0]: „needs another value, even for one part, call no tools ... ask”; częściowe tylko „for another reason”. |
| Talent bohatera wymagany (też w creation) | zastosowane | `rules.mjs:216` `talent.hero.missing` = błąd w każdym profilu (in-play: nowy błąd blokuje): „one hero talent + one occupation talent, both required in every profile”. |
| Treść notatki można wymyślić | zastosowane | „note = the choice ..., only for a real choice (no decorative notes; when the GM named none, invent one that fits)”. |
| Co podnosi obrażenia / slugfest kości vs obrażenia | zastosowane | System `base-actor.mjs:86-87`: `slugfest.damage` = ceil(STR/2) + efekty obrażeń; `actor-sheet.mjs:720-740`: rzut Fighting, premie `slugfest.bonus` idą do rzutu; `slugfest.max` = ceil(STR/2) + premia. Skrót: „Slugfest attacks roll Fighting; their damage (PREPARED slugfestDamage) = half of strength rounded up + damage effects (e.g. Strike); slugfest bonus effects add to the roll only; a weapon has its own damage.” Zastąpiło „Slugfest = half of strength rounded up”. |
| Twierdzenie o Monstrous | zastosowane | `power.level.monstrous` i `power.level.massive` są w `STRUCTURAL` (`validate.mjs:41-44`): nowe zawsze blokują, także in-play. „New heroes start at most at Major ...” -> „Hero powers in every profile: at most Major; Massive only at Cosmic Champion; Monstrous never”. Podpowiedź `power.level.massive` mówiła „ask the GM about the rank / the in-play profile” (in-play tego nie dopuszcza): teraz „Massive needs the cosmic rank, which only the GM sets in the drawer (the in-play profile does not allow it either)”. NPC bez zmian (dowolny poziom wpisu, `npc.threat` info). |
| Długi (Targeted / Hard Times, brak wady „dług”) | zastosowane | Lista wad paczki (`invincible-plus-ultra/scripts/i18n/item-ids.mjs`): brak wady długu. Skrót: „A trait with no drawback of its own (e.g. debts): take the nearest (money trouble: Hard Times; someone after the hero: Targeted) and say so in the rationale.” |
| Notatka Signature Item | zastosowane | `attributeFromNote` (`proposal.mjs:572`) bierze notatkę z dokładnie jednym atrybutem wśród innych słów, więc nazwa przedmiotu może zostać: „put one attribute in the note (it may name the item too: "Shield, Fighting")”. |
| Pole Reduced Sense | zastosowane (ogólnie) | Reduced Sense to LIMIT; boost/limit nie ma notatki (`proposal.mjs:610` `bad("note")` = błąd). Przewodnik: „boost/limit: powerItemId or powerOpId, no note (its choice, e.g. a sense, goes in choiceNotes)”. |
| Semantyka `dryRun` | zastosowane (jedno słowo) | `toolResult` dry runu nie ma `proposalId` ani `applyConfirm` (test W3-14), więc „same result” -> „same checks”. Reszta zdania prawdziwa (`harness` `isSubmitCall`: nie pending, tura trwa, poza limitami błędnych). Runda poprawki nie zmienia dry runu (nigdy jej nie włącza). |
| Kolumna „base upgrades” | zastosowane | `rules.mjs:9` / `upgrades.over` („team-base upgrades”): nagłówek tabeli rang „team-base upgrades”. |
| `rank.defaulted` cicha informacja | nie (= W5-B-T3) | Jak wyżej. |
| Notatka pod VALID po zmianie rangi | zastosowane (= W5-B-T4) | Jak wyżej. |
| Lista talentów replace = kolejność wyniku; reorder wymaga potwierdzenia | zastosowane (= W5-A-T1/T3, W5-C-T1/T2) | Jak wyżej. |
| Wiadomość MG niewysłana (`unsent`, B4) | nie | Model nigdy jej nie widzi (nie trafia do historii); to sprawa szuflady (W5-G-D1), nie prefiksu. |

### Rozmiar (znaki / tokeny est. = ceil(znaki/3,5) na blok)
| Blok | Przed (HEAD 11c0a83) | Po |
|---|---|---|
| system[0] | 3 869 / 1 106 | 4 180 / 1 195 |
| system[1] skrót | 6 963 / 1 990 | 7 348 / 2 100 |
| tools (JSON, 5) | 14 165 / 4 048 | 14 504 / 4 144 |
| razem bez indeksu | 24 997 / 7 144 | 26 032 / 7 439 (sufit testu 7 500) |
| system[2] indeks | 49 771 / 14 221 (bez zmian; liczba z W4-T) | bez zmian |
| cały prefiks | ~74 768 / ~21 365 | ~75 803 / ~21 660 (+1 035 zn., ~+295 tok, +1,4 %) |

Przyrost: runda poprawki (+~310 w system[0]), obrażenia slugfest, najbliższa wada, oba talenty wymagane (+~385 w skrócie), boost/limit bez notatki, wymyślona notatka, Signature Item, kolejność talentów, budowa w replace, applyConfirm (+~340 w narzędziach). Usunięte: „never resubmit ...”, „write nothing after it”, „Slugfest = half of strength”. Spec 9.2: 16-23k tok całego prefiksu, nadal w zakresie. Prefiks zmienia się raz (nowy fingerprint: `DIGEST_VERSION` 6 + inne bajty system[0]/narzędzi w `prefixFingerprint`); między wywołaniami bajt w bajt stały (test w procesie i w dwóch świeżych procesach).

### Wybory (zachowanie tymczasowe)
| # | Pytanie | Wybór |
|---|---|---|
| W5-T-a | Szuflada vs częściowe | Szuflada wygrywa (zgodnie z podpowiedziami `rank.differs` i `attr.cap`): część wymagająca innej rangi/profilu = pytanie bez narzędzi; częściowe tylko z innego powodu (reguła zabrania przy każdym ustawieniu, MG kazał zostawić, karta nie ma czego zmienić). |
| W5-T-b | Jak model rozpoznaje krok poprawki | Po tym, że wynik submitu przyszedł od razu (bez wiadomości MG); system[0] nie wymienia kodów „do poprawy” (lista żyje w walidatorze). |
| W5-T-c | system[0] o potwierdzeniu przestawienia | Bez zmian (agnostyczne, test pilnuje braku „talent”); pełna lista w opisie submit i w `applyConfirmNote`. |
| W5-T-d | Długi | Przykład w skrócie (Hard Times / Targeted) zamiast osobnej reguły mapowania; nazwy z katalogu, bez tekstu książki. |
| W5-T-e | Reduced Sense | Reguła ogólna (boost/limit bez notatki, wybór w choiceNotes) zamiast zdania o jednym limicie. |

### Testy
- `test-prompt-texts` 24 (+2 W5-T: runda poprawki i brak pustej odpowiedzi w system[0], opis submit, wersje 6/6, system[0] bez „talent”; skrót: poziomy w każdym profilu + podpowiedź `power.level.massive`, obrażenia slugfest, najbliższa wada, `team-base upgrades`; przewodnik: wymyślona notatka, boost/limit bez notatki (zgodne z `bad("note")` w `proposal.mjs`), kolejność talentów; `APPLY_CONFIRM_NOTE`; `rank.defaulted` nigdzie w prefiksie. Zmienione asercje: dryRun „same checks”, kolejność talentów, ostrzeżenia/koniec tury, applyConfirm, notatka z atrybutem (2), witalność w budowie, linie opisowe `sheet_update`, szuflada „even for one part” / częściowe „for another reason”, talenty wymagane, boost/limit).
- Wszystkie `dev/test-*.mjs` zielone: ops 54, snapshot 37, validate 56, catalog 25, drawer-model 15, dry-relay 13, dry-transport 12, enhance 22, harness 48, migrate-id 19, packs 24, prompt-texts 24, transport 30, vendor load 9, vendor-sync ALL OK (wendor bajt w bajt).

### Niezweryfikowane
- Prawdziwy model z nowymi zdaniami (runda poprawki: czy poprawia albo pisze jedno zdanie, a nie pustą odpowiedź; pytanie o rangę przy prośbie częściowej; długi; obrażenia).
- Rozmiar indeksu na torze (bez zmian w kodzie indeksu, więc liczba z W4-T); prawdziwe tokeny (`count_tokens`).
- Dane paczki (lista wad, Reduced Sense jako limit, Signature Item jako moc) czytane z `invincible-plus-ultra/scripts/i18n/item-ids.mjs`, nie z paczek na żywo.

## W6: poprawki z próby na sucho, runda 7 (D1, R1-R6)

Pliki: `scripts/build/harness.mjs`, `harness-prompt.mjs` (`HARNESS_RULES_VERSION` 7), `drawer-model.mjs`, `drawer-app.mjs`, `builder-api.mjs` (komentarz), `scripts/systems/invincible/rules-digest.mjs` (`DIGEST_VERSION` 7), `validate.mjs` (tylko `costLabel`), `undo.mjs`, `writer.mjs` (tylko dryf Undo), `lang/en.json` + `lang/pl.json` (1 klucz dopisany); testy `test-harness` (+1, 1 asercja dopisana), `test-drawer-model` (+1), `test-build-ops` (+1), `test-build-validate-invincible` (3 asercje zmienione, 2 dopisane), `test-prompt-texts` (4 asercje zmienione, 2 dopisane); `dev/dry-run/round-messages.md` (nowy) + odnośnik w `round3/4/5-6/7-cases.md`. Wendor bez zmian. Bez toru, bez sieci, bez klucza.

### Tabela: punkt -> poprawione / nie
| Punkt | Wynik | Co / dlaczego (sprawdzone w kodzie) |
|---|---|---|
| D1 Undo -> `markProposal(id,"pending")` bez `pendingProposal` | poprawione (harness) | Potwierdzone: `markProposal` (`harness.mjs`) zerował `record.pendingProposal` przy applied/discarded i nigdy go nie odtwarzał; szuflada obchodziła to `cardProposal` z transkryptu (W5-T7-1), ale API / zastępca (dry7-multi `undo-6.json`: `pendingAfterUndo: null`) nie miał czego zastosować. Teraz applied/discarded odkłada obiekt propozycji na półkę `record.shelvedProposals` (najwyżej `MAX_SHELVED_PROPOSALS` = 5, najstarsze wypadają); `pending` tej propozycji przywraca ją jako `pendingProposal` (`restored: true`, te same `input`/`summary`/`toolUseId`), o ile w międzyczasie nie czeka nowsza propozycja (ta zostaje). Semantyka applied/discarded bez zmian (nadal czyszczą). Szuflada: `#onUndo` bez zmian (woła `markProposal(applied.id, "pending")`), `cardProposal` przenosi flagę `restored` z obiektu harnessu (styl `is-restored` jak dotąd); fallback z transkryptu zostaje dla rekordów sprzed W6 (bez półki). |
| R1 kolizja reguł szuflada vs częściowe (dry7-nc 0002) | poprawione (tekst) | Wg tymczasowej reguły właściciela (szuflada wygrywa), bez „even for one part”: „A request that needs another value: if all of it depends on that value, call no tools: ask in one sentence for the drawer change; if the GM also asks for changes that do not need it ("only change X", "leave the rest"), submit only those and ask for the value in one rationale sentence.” Zdanie o częściowym „for another reason” bez zmian. `HARNESS_RULES_VERSION` 7. |
| R2 wolny slot w budżecie | poprawione (skrót) | Wzór sprawdzony: `vendor/chargen/rules.mjs budget()` = punkty rangi + `SLOT_VALUE` (2) x (sloty rangi - użyte) - ...; skrót podawał tylko wzór. Dopisane: „An unused slot counts (+2 points) even when no power is planned for it.” `DIGEST_VERSION` 7 (nowy fingerprint pakietu). |
| R3 „+2 pts” po zdaniu o boście | poprawione (`costLabel`) | Etykieta dodanego limitu: `...; the boost "Y" stays paid by a slot; the limit returns +2 pts` (także bez boostu: `pays for a level of "X" (no slot for it; slots 3/4); the limit returns +2 pts`). `limitPays` bez zmian; usunięcie limitu („limit gone: ... -2 pts”) bez zmian. |
| R4 etykieta dryfu „edited” po późniejszym przebiegu | poprawione (tanie i poprawne) | `undo.mjs laterTouches(journal, run)`: przedmioty, które PÓŹNIEJSZE przebiegi w dzienniku (wpisy nie cofnięte) zmieniły (`update`/`swap`/`remove`), i ścieżki aktora, które zapisały; `driftOf(..., later)` dodaje `laterRun: runId` do dryfu `edited`/`missing`/`field` na nich. Writer: `undoStatus` (dryf bieżącego przebiegu) i `undo` (komunikat `Targeted: edited by a later builder run`). Szuflada: `M.driftKey(d)` -> klucz `MAIG.Drawer.Undo.drift.later` („{name} (zmienione przez późniejszy zapis kreatora AI)”). Ręczna edycja bez późniejszego przebiegu: nadal „edytowane”. `describeRun().ops[].drift` (lista `why`) bez zmian. |
| R5 moce w replace nie w kolejności propozycji | nie (tymczasowo, zapisane) | Mechanizm W5-A-3 (usuń + utwórz z keepId, `movePlan`) dałoby się rozszerzyć na moce, ale kolejność mocy nie ma znaczenia mechanicznego (role mają tylko talenty; czytnik karty sortuje moce sam, W5-B 6e), a odtwarzanie mocy przy każdym replace to dodatkowe `item.remove`/`item.add` (dziennik plus-ultra, hooki systemu przy usuwaniu mocy z boostami/limitami) dla czysto kosmetycznej zmiany. Zamiana poziomu nadal przesuwa moc na koniec kolekcji (te same id). Do decyzji właściciela, jeśli kolejność mocy na arkuszu ma znaczenie. |
| R6 dosłowne wiadomości MG | zrobione | `dev/dry-run/round-messages.md`: sześć przypadków z wartościami szuflady (Spider-Man + pytanie o jedno źródło, Daredevil x3, Nightcrawler x3, All Might x3, ogień/unik/długi, „coś w stylu Batmana ale nie Batman”); odnośnik dopisany w `round3-cases.md`, `round4-cases.md`, `round5-6-cases.md`, `round7-cases.md`. |

### Wybory (zachowanie tymczasowe)
| # | Pytanie | Wybór |
|---|---|---|
| W6-a | D1: gdzie poprawka | Harness (źródło prawdy dla szuflady i API). Półka zamiast przeszukiwania historii: id propozycji pochodzi z wyniku walidatora, nie z `tool_use`, więc odczyt z wiadomości byłby kruchy. |
| W6-b | D1: Undo starszego przebiegu, gdy czeka nowsza propozycja | Nowsza zostaje `pendingProposal`; stara dostaje tylko stan `pending` (znacznik dla modelu jak dotąd). Szuflada i tak cofa tylko przebieg z `lastRunId`. |
| W6-c | R1: gdy MG nie wymienił osobnych zmian | Cała wiadomość zależy od wartości szuflady = bez narzędzi, jedno zdanie. Część niezależna jest zgłaszana tylko, gdy MG wprost o nią prosi. |
| W6-d | R4: późniejszy przebieg ORAZ ręczna edycja tego samego przedmiotu | Etykieta „późniejszy zapis kreatora” (rozdzielenie wymagałoby porównania z `after` późniejszego przebiegu; prawdziwe, choć niepełne). |
| W6-e | R5 | Bez zmian (patrz tabela). |

### Rozmiar prefiksu (znaki / tokeny est. = ceil(znaki/3,5) na blok)
| Blok | Przed (W5-T) | Po |
|---|---|---|
| system[0] | 4 180 / 1 195 | 4 321 / 1 235 |
| system[1] skrót | 7 348 / 2 100 | 7 420 / 2 120 |
| tools | 14 504 / 4 144 | 14 504 / 4 144 |
| razem bez indeksu | 26 032 / 7 439 | 26 245 / 7 499 (sufit testu 7 500: zapasu 1 tok) |
| cały prefiks | ~75 803 / ~21 660 | ~76 016 / ~21 720 |

Uwaga: sufit 7 500 jest prawie wyczerpany; następny przebieg tekstów musi coś skrócić albo właściciel podnosi sufit.

### Testy
- `test-harness` 49 (+1 W6-D1: Apply -> pending = `pendingProposal` z tym samym wejściem i `restored`, zapisane w magazynie, ponowny Apply, nowsza propozycja wygrywa, nieznane id, półka ograniczona do 5; dopisana asercja w teście discarded -> pending).
- `test-drawer-model` 16 (+1 `driftKey`; `cardProposal` przenosi `restored`; klucz `Undo.drift.later` w kontroli en/pl).
- `test-build-ops` 55 (+1 W6-R4: zamiana poziomu w późniejszym przebiegu -> `laterRun`, ręczna edycja bez, komunikat, po cofnięciu późniejszego przebiegu czysto, czysty `laterTouches`).
- `test-build-validate-invincible` 56 (etykiety limitu `; the limit returns +2 pts`, brak „slot +2 pts”).
- `test-prompt-texts` 24 (R1 nowe zdanie, brak „even for one part”, R2 zdanie o wolnym slocie, wersje 7/7, sufit 7 499 < 7 500).
- Wszystkie `dev/test-*.mjs` zielone: ops 55, snapshot 37, validate 56, catalog 25, drawer-model 16, dry-relay 13, dry-transport 12, enhance 22, harness 49, migrate-id 19, packs 24, prompt-texts 24, transport 30, vendor load 9, vendor-sync ALL OK (wendor bajt w bajt).

### Niezweryfikowane
- Bez toru: szuflada po Undo (karta z `pendingProposal` harnessu, ponowny Apply) i okno dryfu z „zmienione przez późniejszy zapis kreatora AI” tylko w node.
- Prawdziwy model z nowym zdaniem R1 (czy przy „reszty nie ruszaj” zgłasza część niezależną i pyta o rangę jednym zdaniem).

## W6-B: klucz API ze znakiem spoza ISO-8859-1 („Failed to read the 'headers' property … non ISO-8859-1 code point”)

### Przyczyna
- Jedyny nagłówek z wartością spoza kodu modułu to klucz. `scripts/anthropic/request.mjs` `finishRequest` (było l. 187) robił tylko `String(apiKey).trim()` i wkładał wynik do `x-api-key`; `trim()` zdejmuje NBSP/BOM/`\n` tylko na brzegach, a NIE zdejmuje znaków zero-width (U+200B…) ani niczego w środku. Klucz wklejony z czatu / innej aplikacji z takim znakiem (albo z „…”, „—”, cudzysłowem drukarskim) trafiał do `fetch`, który rzuca TypeError.
- `scripts/anthropic/transport.mjs` (l. 181-183) zamieniał ten TypeError na `network` (ponawiany 2x) — stąd „Zapytanie się nie udało (network): …” w szufladzie.
- Pozostałe nagłówki (`content-type`, `anthropic-version`, `anthropic-dangerous-direct-browser-access`, `anthropic-beta`, OpenRouter `X-Title`, nagłówki uploadu Gemini) to stałe ASCII; model i tekst MG idą tylko w treści JSON. Ten sam problem z kluczem miały ścieżki obrazków (OpenAI/OpenRouter `Authorization`, Gemini `x-goog-api-key`) i różdżka opisu.
- Który dokładnie znak był w kluczu właściciela: niewiadome (klucza nie czytamy). NBSP sam nie wywołałby tego błędu (U+00A0 mieści się w Latin-1), więc to był znak > U+00FF.

### Poprawka
- Nowy czysty moduł `scripts/key-check.mjs`: `normalizeApiKey` (usuwa wszystkie białe znaki, w tym NBSP/U+202F/U+2028, znaki sterujące C0/C1, miękki dywiz, zero-width/bidi/word-joiner, BOM), `checkApiKey` → `{ key, ok }` (ok = tylko widoczne ASCII), `requireUsableKey` / `ApiKeyError` (kind `bad-key`, komunikat PL „Klucz API zawiera znak spoza ASCII (np. wielokropek lub twarda spacja) — wklej go ponownie”, nigdy z kluczem), `assertHeadersSafe` (każdy nagłówek = drukowalne ASCII).
- Zapis: okno kluczy (`keys-app.mjs`) normalizuje każde pole; klucz z widocznym znakiem spoza ASCII NIE jest zapisany, pole dostaje `aria-invalid`, okno zostaje otwarte z błędem PL (nazwa pola, bez wartości); zapisany wcześniej zły klucz jest oznaczony pod polem przy otwarciu.
- Odczyt: `getKey` (settings.mjs) i `enhanceKey` normalizują przy każdym odczycie (stare klucze z niewidocznymi znakami działają bez ponownego zapisu).
- Przed żądaniem: harness `send` → powód `bad-key` + komunikat błędu PL (`MAIG.Build.BadKey`), pre-warm → `skipped: "bad-key"`; `buildMessagesRequest` rzuca `ApiKeyError`, sprawdza `anthropic-beta` (ASCII, bez przecinków) i wszystkie nagłówki; `streamMessage` sprawdza nagłówki przed fetch → `TransportError("bad-key")`, nieponawiany; różdżka → `EnhanceError("bad-key")` z tekstem z lang; obrazki (`providers/index.generate`, batch submit) → `ApiKeyError`; poller batchy traktuje zły klucz jak brak. Szuflada pokazuje baner przy złym kluczu (`AIIMG.Keys.NonAscii`).

### Testy
- Nowy `dev/test-key-check.mjs` (8): czysty klucz bez zmian; NBSP / zero-width / BOM / `\n` / CRLF / word joiner → `sk-ant-TEST-0000` i wysłany; „…”, „—”, cudzysłów drukarski, „Ś” → odmowa z komunikatem PL, zero wywołań fetch (stub rzuca jak przeglądarka przy nie-Latin-1), klucz nigdy w tekście błędu; transport, różdżka i dostawcy obrazków; nagłówki zawsze ASCII przy polskim tekście MG.
- `test-harness` 50 (+1 W6-B: brudny klucz wysłany znormalizowany; „…”/„—” → `bad-key`, poziom error, 0 fetch, pre-warm `bad-key`).
- Wszystkie `dev/test-*.mjs` zielone: ops 55, snapshot 37, validate 56, catalog 25, drawer-model 16, dry-relay 13, dry-transport 12, enhance 22, harness 50, key-check 8, migrate-id 19, packs 24, prompt-texts 24, transport 30, vendor load 9, vendor-sync 22.

### Niezweryfikowane
- Prawdziwy fetch do API z prawdziwym kluczem (zakaz). Okno kluczy, baner szuflady i powiadomienie tylko w kodzie / node, bez Foundry.

## W6-C: dwuakapitowe bio + zaszyty domyślny setting (klasyczne USA, „chyba że MG powie inaczej”)

Polecenie właściciela (2026-11-18): «niech też pisze 2 akapitowe bio. domyślny zaszyty setting to klasyczne usa. ale z zaszytych "chyba że user powie inaczej"».

### Gdzie siedzi bio
- Pole systemu: `system.biography` aktora (HTML; superhero i npc). Czytnik (`reader.mjs` TEXT_FIELDS) już je czytał, arkusz modelu pokazuje `TEXT biography` (snapshot, cięte do 1500 znaków). Nowego pola nie ma.
- Model pisze zwykły tekst w `texts.biography` (updateActor `set.texts` i replace `proposal.texts`; schemat ma pole w obu miejscach). Akapit = niepusta linia.
- Writer (`writer.mjs` ACTOR_PATHS `system.biography`, kind `html`): tekst -> `<p>` na akapit (escapowane, enrichery rozbrojone, `toParagraphs`), zastępuje pole; to samo bio jeszcze raz = brak zmiany (`sameBio`, porównanie jako tekst); puste = nigdy nie czyści (`actor.blank`); `biographyAppend` + bio w jednej operacji = `op.conflict`. Przepisanie niepustego bio idzie do `plan.overwrites` (MG widzi). Undo przywraca stare bio bajt w bajt (wpis `actor` dziennika, bez zmian w undo.mjs).
- Konwersje replace: `proposal.mjs replaceToOps` (używana przy podglądzie i zapisie) i zapasowa `replace.mjs toOps` (kształt płaski) porównują bio jako tekst.
- Nowy czysty moduł `scripts/systems/invincible/bio.mjs`: `BIO_PARAGRAPHS = 2`, `bioParagraphs`, `bioFlat`, `bioHtml`, `sameBio`, `copiedRun` (10 kolejnych słów wspólnych z własnym tekstem wpisu katalogu = skopiowane; zbiór liczony raz na katalog, WeakMap).

### Walidacja (`validate.mjs bioIssues`, oba rodzaje aktorów)
- `bio.missing`: replace (każdy profil) albo budowa ops na arkuszu bez elementów tworzenia (profil creation), a wynik nie ma bio. OSTRZEŻENIE z możliwością poprawy, nie błąd: runda poprawki harnessu (W5-B-1) prosi model o bio, a MG i tak dostaje budowę, gdy model nie poprawi. Powód: błąd blokowałby całą budowę z powodu tekstu fabularnego (i łamał 12 starszych testów replace). Do decyzji właściciela, jeśli ma być twardy błąd (jedna linia: `acc.warnings` -> `acc.errors` dla replace).
- `bio.paragraphs`: zapisane bio ma != 2 akapitów -> ostrzeżenie do poprawy.
- `bio.copied`: przebieg 10 słów z tekstu wpisu katalogu (opisy przedmiotów, sekcje archetypów/zawodów z księgi) -> BŁĄD. Strony `read_rules` nie są w katalogu, więc tekst przepisany wyłącznie z nich nie jest wykrywany (niezweryfikowane / niepokryte).
- `bio.rewrite`: edycja ops przepisuje niepuste bio -> ostrzeżenie dla MG, w `NO_FIX_WARNINGS` (bez rundy poprawki: tylko MG wie, czy prosił).
- Podgląd w szufladzie: walidator dopisuje do podsumowania MG linie `¶ <akapit>`; `summaryRows` pokazuje je jako linie „extra” karty (bez zmian w szablonie i drawer-app). Kopia dla modelu (`toolResult`) te linie wycina (model je napisał; oszczędność tokenów), zostaje `act1: actor …, biography`.

### Tekst promptu (HARNESS_RULES_VERSION 7 -> 8)
- Nowe reguły system[0] (dalej bez nazw systemu):
  - „Setting: classic comic-book USA (its cities, institutions, era) for names, places, history and origins, unless the GM says otherwise; then follow the GM, never ask.”
  - „A character you build or create gets a biography: exactly two paragraphs in your own words (no rule text). On an existing character change it only when asked or a change makes it false (minimally; the rationale says so).”
  - lista wolnych tekstów w języku MG: „(descriptions, biography, personality words, notes)”.
- Przewodnik: `texts {…, team, teamBase, biography}`. DIGEST_VERSION bez zmian (digest nietknięty).
- Sufit prefiksu (bez indeksu katalogu): przed 7 499 (margines 1), po 7 487 (margines 13); sufit 7 500 NIE podniesiony. Miejsce zrobione przez: puste `"required":[]` pomijane w schematach (8 x 14 znaków; `checkShape` czyta `required ?? []`, strict na submit wyłączony), krótsze opisy `read_document` / `read_rules` / `get_entries` / `search_catalog` (bez zmian sensu, przypięte frazy zostały), „search only when it is not enough” tylko w `search_catalog`, bez przykładu „Flight at Major” w opisie submit, krótsze zdanie o dokumencie w system[0].

### Testy
- `test-prompt-texts` 25 (+1 W6-C: reguła USA z klauzulą „unless the GM says otherwise … never ask”, bio dwuakapitowe, bez „invincible|talent” w system[0], `texts.biography` w schemacie updateActor i replace, brak pustych `required`; wersja 8; sufit 7 487 < 7 500).
- `test-build-validate-invincible` 59 (+3: bio.missing przy replace / budowie ops / NPC, możliwe do poprawy; 2 akapity bez ostrzeżeń, `¶` w podsumowaniu MG i nie w wyniku modelu; 1 i 3 akapity -> bio.paragraphs; tekst katalogu -> bio.copied; edycja bez bio nie rusza bio, przepisanie -> bio.rewrite bez rundy poprawki; replace z tym samym bio = brak zmiany). Zmienione: test schematu (puste `required` pominięte), W5-B-1 (budowa bez bio ma `bio.missing`, z bio brak).
- `test-build-ops` 58 (+3: zapis 2 x `<p>` escapowane i rozbrojone, overwrite w planie, Undo przywraca stare bio bajt w bajt; edycja innego pola nie rusza bio, to samo bio = noop, puste nie czyści, konflikt z biographyAppend; replace.mjs zapisuje bio i pomija to samo).
- `test-drawer-model` 16 (linie `¶` = extra, nie operacje).
- Wszystkie `dev/test-*.mjs` zielone: ops 58, snapshot (exit 0), validate 59, catalog 25, drawer-model 16, dry-relay 13, dry-transport 12, enhance 22, harness 50, image-cost 24, key-check 8, migrate-id 19, packs 24, prompt-texts 25, transport 30, vendor load 9, vendor-sync ALL OK.

### Niezweryfikowane
- Prawdziwy model: czy pisze bio po polsku przy polskim MG, dokładnie 2 akapity, w realiach klasycznego komiksowego USA, i czy przy „akcja w Tokio” / „Polska lat 80.” idzie za MG bez pytania; czy w edycjach nie rusza bio. Do następnej rundy próbnej (przypadki budowy z rund 4-7 + jedna budowa z innym settingiem w wiadomości MG + jedna edycja bez wzmianki o bio).
- Szuflada w Foundry (linie `¶` na karcie, Apply/Undo bio) tylko w node.


## W6-D: reference images shrunk before sending + token/cost estimates (refs and output)

Owner: «w ustawieniach obrazków referencyjnych … konwertować do maks 512, a jeśli mniejsze niż 512 to do jeszcze niższego progu, jakoś mądrze, i pokazywać rozmiar» + «tak samo przy generowaniu obrazków». Input: the owner's cost summary for gpt-image-2.6 (third-party figures, NOT verified by us).

Files: `scripts/image-cost.mjs` (pure maths, no Foundry), `scripts/ref-convert.mjs` (thin canvas wrapper + UI text), wiring in `generate-flow.mjs` (`sendableRefs`, used by Fast, Test drawer, API and Batch), `config-store.mjs` (fields), `config-app.mjs` + `templates/config.hbs` (Reference images card, model-card estimate, size-chip tooltips), `generate-dialog.mjs` + `templates/generate.hbs` (per-extra-ref rows, estimate row), `settings.mjs` (3 world settings), `call-log.mjs` + `log-app.mjs` (real vs estimate), `styles/module.css`, `lang/en.json` + `lang/pl.json`. Tests: `dev/test-image-cost.mjs` (24), `dev/test-ref-convert.mjs` (6, stubbed canvas).

Rules (OpenAI gpt-image, also `openai/*` via OpenRouter):
- Purpose → tier: max 512, detail 384 (default), style 304, color 208. Per type (Reference images card) with a per-image override (select on each row; stored as `refPurposes: [{path, purpose}]`, an array because paths contain dots). Extra refs in the generate dialog get their own select (this run only).
- Max long side per type (`refMaxEdge`, default 512), snapped to the ladder 512/384/304/208, so nothing in 513–1023 can be sent.
- Target = min(purpose tier, max, largest tier ≤ source long side rounded UP to 16). So a source smaller than the tier drops to the next lower tier (450 → 384, 350 → 304), 300 → 304 and 200 → 208 (stretch < 1 tile, same tiles billed), a source ≤ 192 px is not resized at all (no upscale).
- Short side: nearest multiple of 16 (not "round up": ≤ 8 px aspect error instead of ≤ 15 px, never a half-empty tile either way), never above the source's own tile count.
- Aspect wider than 3:1: flagged in the row ("padding is billed"); not cropped.
- Encoding: WebP q 0.9, alpha KEPT (no flatten on white: the module makes transparent-background images and a cut-out is meaningful). If nothing needs resizing and WebP is not smaller, the original bytes go. A conversion failure never blocks a run: original sent, console warning, token sum becomes unknown.
- Gemini and Google via OpenRouter: unchanged behaviour (original bytes) except a conservative cap of 1536 px long side; no token estimate (only the sizes are shown).
- Billing estimate of what is sent (`openaiInputTokens`): long ≤512 as is, 513–1023 → 512, ≥1024 → half; tiles ceil(/16); short side padded to ≥ long/3; cap 1536 tokens (shrunk tile by tile). Reproduces the summary: 512→1024, 384→576, 304→361, 208→169, ≥1248→1521 (seen 624), 4 strips 512x128 → 1408.
- Output estimate (`outputTokens`): table per family, square (1024²) and wide (1536x1024 = 1024x1536) columns, log-interpolated between 1:1 and 3:2, wider = 3:2, >2.4 Mpx grows to 1.9× at 4K (as before), auto = high, partial images +100 each (module uses none). gpt-image-2.6 = owner's section 4. gpt-image-2.5 = catalogue square (`OPENAI_25_TOKENS`, the existing cautious upper bound) + wide low/medium/high from the summary's 2.5 row (170/357/1383); 2.5 wide xhigh/max unknown → = square.
- Request: OpenAI Fast is one request with n → refs billed once, output ×n; OpenRouter/Batch → refs per image; Batch half rates.
- Cheaper-frame hint: only for a (near-)square choice, compares 1536x1024 / 1024x1536 at the same quality, shows % and USD saved; never changes the size.
- World settings (config, GM): `est.imageInPrice` 8, `est.imageOutPrice` 30, `est.outputTokens` (JSON overrides, invalid JSON ignored). They affect the displayed estimates only, NOT the budget limits or the real cost from usage.
- Log: new field `estTokens {refs, out}`; `tokens` also keeps `img` (usage.input_tokens_details.image_tokens). Log details show "Reference tokens (real / estimate)" and "Output tokens (real / estimate)".

Not changed on purpose: the existing Fast/Batch estimate and the budget limits still count each reference as 1536 tokens and 1024² output (cautious). So the old "Fast ~$x" number can be higher than the new breakdown line; both are shown.

Doubts in the owner's summary: (1) the module's catalogue has only gpt-image-2.5 Flare/Sunburst, no 2.6 — the 2.6 table is dormant until a 2.6 model id is added (owner decision; ids unverified); (2) "624 px → 1521 tok" means 624 SEEN (≥1248 sent); 624 SENT is in the 513–1023 trap and costs 1024 (the tests pin both); (3) "2.6 Flare ~4× dearer than 2.5 at low/medium" vs the module's 2.5 square low 196 tok — consistent, but every figure is third-party; (4) "1536x1024 ~20% cheaper" is only from the two measured columns; nothing in between was measured, interpolation is ours; (5) cached input price and the 1–16 refs limit are unconfirmed; (6) the 2.5 square numbers in the catalogue (upper bound) and the summary's 2.5 1536x1024 numbers come from different testers.

Verified: pure maths (node tests), wrapper wiring with stubbed canvas, template compile/render with Foundry's own Handlebars and fake contexts, all dev/test-*.mjs green, node --check. NOT verified: rendering/layout in a live Foundry (dark/light, narrow widths, focus return), real canvas WebP output sizes, real provider usage numbers vs these estimates, Gemini/OpenRouter behaviour with the 1536 cap.


## W6-E: brak biografii na życzenie MG (ostrzeżenie, bez rundy poprawki)

Decyzja właściciela (2026-11-18): «brak biografii to może być ostrzeżenie. w ostrzeżeniu można napisać że jeśli user poprosił o brak biografii można zignorować».

- `bio.missing` (validate.mjs) zostaje ostrzeżeniem; jego tekst (widzi go model i MG, komunikaty walidatora są tylko po angielsku, bez lang/) mówi: „If the GM asked for no biography, ignore this warning.”
- Mechanizm: model, którego MG poprosił o brak bio, wysyła `texts.biography: ""` (replace albo updateActor w budowie ops; same spacje też). Wtedy `bio.missing` ma `params.declined`, komunikat „left empty on purpose”, podpowiedź „Nothing to fix…” -> NIE do poprawy (reguła `NO_FIX_HINT`), brak rundy poprawki, brak dodatkowego żądania. Pole pominięte = zapomniane bio: ostrzeżenie dalej do poprawy (runda poprawki jak w W6-C), a podpowiedź mówi, że gdy MG prosił o brak bio, nie wysyłać ponownie, tylko odpowiedzieć jednym zdaniem.
- Dlaczego tak, a nie „zawsze nie do poprawy”: siatka bezpieczeństwa W6-C (model zapomniał bio -> jedna prośba) zostaje, a prośba MG nie kosztuje żądania, gdy model zastosuje regułę. Gdy model jej nie zastosuje (pominie pole), koszt to jedna runda poprawki z jednozdaniową odpowiedzią (jak dotąd).
- Pusty tekst nic nie zapisuje: replace pomija pusty bio, writer nigdy nie czyści bio pustym tekstem (W6-C), `bio.paragraphs` nie odpala.
- system[0] (HARNESS_RULES_VERSION 9): „…gets a biography unless the GM asks for none (then send ""): exactly two paragraphs…”; dla miejsca w prefiksie „only when asked” -> „only if asked” i „several reasonable choices” -> „several choices”. Prefiks statyczny 7496 / sufit 7500 (był 7487; zapas 3 tokeny, sufit bez zmian).
- Testy: `test-build-validate-invincible` 60 (+1 W6-E: tekst z klauzulą, bio "" i "  " w replace oraz "" w budowie ops -> to samo ostrzeżenie, nic do poprawy, brak bio.paragraphs; podgląd MG ma ten tekst), `test-harness` 51 (+1: budowa „bez biografii” z prawdziwą regułą pakietu = 1 żądanie, brak `fixRound`; zapomniane bio = runda poprawki, model widzi klauzulę), `test-prompt-texts` 25 (wersja 9, nowe brzmienie; przywrócona asercja `DIGEST_VERSION` 7, która przypadkiem wpadła do komentarza). Wszystkie dev/test-*.mjs zielone.
- Niezweryfikowane: czy prawdziwy model przy „bez biografii” wysyła `""`, a nie pomija pola (wtedy jedna runda poprawki); do następnej rundy próbnej.


## W6-F: GPT Image 2.6 (Flare, Sunburst) i 2.6 Flare jako domyślny

Prośba właściciela (2026-11-18): «dodaj obsługę 2.6 i ustaw na domyślne». Źródło kosztów: podsumowanie właściciela (Downloads/podsumowanie_gpt-image-2.6_koszty.txt).

- Zweryfikowane w źródłach pierwotnych (2026-11-18, czytane przez WebFetch, bez wywołań API):
  - id `gpt-image-2.6-flare` i `gpt-image-2.6-sunburst`: strony modeli OpenAI https://developers.openai.com/api/docs/models/gpt-image-2.6-flare.md i https://developers.openai.com/api/docs/models/gpt-image-2.6-sunburst.md ("Default snapshot"); stawki $5 tekst / $8 obraz in / $30 obraz out za 1M (cached $1,25 / $2); generations i edits: tak; Batch (`v1/batch`): NIE; Responses: nie.
  - przewodnik https://developers.openai.com/api/docs/guides/image-generation : 2.6 ma jakości low/medium/high/xhigh/max/auto (domyślnie auto), rozmiary jak 2.5 (×16, 1:3–3:1, krawędź ≤ 3840, 655 360–8 294 400 px), dopisek „> 2560x1440 eksperymentalne” dotyczy tylko 2.5; nowe: `complexity` (low/medium/high, pominięte = high), `output_format: "svg"` (tylko generations, n=1), `output_format: "gif"` (frame_count 2–16, frame_duration_ms), partial images +100 tok. wyjścia.
  - OpenRouter: `openai/gpt-image-2.6-flare` i `-sunburst` są na liście GET https://openrouter.ai/api/v1/images/models.
- Niezweryfikowane: przezroczyste tło dla 2.6 (zdanie w przewodniku jest ogólne, nie w sekcji 2.6; przełącznik włączony jak dla 2.5), limit 16 referencji (reseller each::labs), tokeny wyjścia (pomiary osób trzecich z podsumowania), liczenie referencji (algorytm z forum dla gpt-image-2). Id nie wymagały ustawienia „edytowalne id”, bo są potwierdzone na stronach OpenAI.
- Domyślny: `gpt-image-2.6-flare` (pierwszy wpis katalogu = defaultModelId = DEFAULT_CONFIG.model = zmiana dostawcy = zamiennik wycofanych modeli GPT Image). Dlaczego Flare: OpenAI opisuje Flare jako „fast, high-quality everyday”, Sunburst jako precyzyjną edycję; cena tokenu ta sama; podsumowanie właściciela liczy na Flare. OpenRouter: pierwszy model bez zmian (Nano Banana 2.1).
- Istniejące zapisy: bez migracji, bo setConfig zawsze zapisuje wybrany model; tylko typy bez zapisu (i wycofane modele GPT Image 1/1.5/2) dostają 2.6 Flare. Wersja modułu bez zmian.
- Batch: `batch: false` w katalogu dla 2.6; `supportsBatchFor` / `noBatchReason` (providers/index.mjs) w getConfig, setConfig, edytorze (zmiana modelu/dostawcy -> Teraz), dialogu generowania (podpowiedź „brak Batch dla 2.6”) i submitBatch (odmowa przed wysyłką). Komunikaty: AIIMG.Config.NoBatchModel, BatchFallbackModel, Gen.NoBatchModelTip, ModelNote.noBatch (pl/en).
- Koszty: OPENAI_26_TOKENS (models.mjs) = kolumna square tabeli 2.6 w image-cost.mjs (jedno źródło); `openaiOutputTokens(model, …)` wybiera tabelę wg rodziny w szacunku limitów (batch/cost.mjs) i w cenie awaryjnej bez usage (openaiPriceFloor z modelem). Wcześniej 2.6 liczyłby się tabelą 2.5 (low 196 zamiast 824 tok., ok. 4× za mało).
- Notki modeli (pl/en): 2.6 Flare „domyślny, najnowszy, szybszy”, 2.6 Sunburst „najnowszy, dokładniejszy”, 2.5 Flare „szybszy; przy low/medium ok. 4× tańszy niż 2.6”. Podpowiedź rozmiaru: „GPT Image 2.5: powyżej 2560x1440 eksperymentalne”.
- Nie zrobione (świadomie): `complexity` (brak tabel kosztu per complexity; wysyłamy bez niego = high), SVG i GIF (nowy typ pliku na wyjściu, inne zapisywanie i podgląd), partial images (strumień; tylko koszt +100 tok. jest w image-cost), cache wejścia (tylko Responses API, 2.6 tam nie ma).
- Testy: nowy `dev/test-model-catalog.mjs` (8: kolejność i domyślny, batch per model, możliwości 2.6, getConfig/setConfig/zamiennik z atrapą game), `test-image-cost` 28 (+4 W6-F). Wszystkie dev/test-*.mjs zielone, node --check zmienionych plików.
- Niezweryfikowane na żywo: okno w Foundry (notki, wyszarzony Batch, podpowiedź), prawdziwe żądanie do 2.6 (pola, przezroczystość, usage vs szacunek).


## W6-G: zakładki w oknie ustawień (Obraz / Głębia) + zapis ustawień głębi

Prośba właściciela (2026-11-18): «w ustawieniach ai gen dodaj zakładki. to co jest teraz, np w superbohater daj pod tabem obrazek, i dodaj drugi tab głębia. i tam osobny wybór modelu jakości itd». Sama funkcja głębi (liczenie mapy, okno z paralaksą) NIE jest zbudowana; to tylko UI + zapis.

- Zakładki (templates/config.hbs, scripts/config-app.mjs): pod nagłówkiem typu `role=tablist` z dwoma `role=tab` (`aiimg-tab-image`, `aiimg-tab-depth`, `aria-controls`, `aria-selected`, roving `tabindex`), panele `role=tabpanel` z `aria-labelledby`. Ręcznie (nie `static TABS` Foundry): jedna część szablonu, szkic re-renderuje się często, a ARIA i klawiatura miały być pełne. Klik / Lewo / Prawo (zawijanie) / Home / End przełączają bez re-renderu (automatyczna aktywacja). Oba panele są zawsze w formularzu (ukryte atrybutem `hidden`), więc Zapisz i Resetuj w stopce obejmują oba. Ostatnia zakładka w `activeTab` instancji (okno jest singletonem): trzyma się przy zmianie typu, zamknięciu i otwarciu, do przeładowania strony. Fokus: `_preRender` zapamiętuje fokus na zakładce, `_onRender` go oddaje; zmiana silnika/modelu oddaje fokus na zaznaczone radio. Na zakładce Głębia znacznik „wł.” gdy głębia włączona (aktualizowany na żywo). Wąskie okno: rząd zakładek przewija się w bok (`overflow-x: auto`), karty jak dotąd przechodzą w jedną kolumnę (`@container`). Kolory z motywu Foundry / `currentColor` / półprzezroczystej szarości, jak W6-D.
- Panel Obraz: dotychczasowa zawartość bez zmian (W6-D referencje i szacunki, W6-F reguły 2.6/batch nietknięte; render potwierdza wszystkie karty).
- Panel Głębia: baner „nie zbudowane, zapisuje się, nic nie zmienia”, każda karta z tagiem „wkrótce”. Karty: włącz dla typu; silnik (przeglądarka WebGPU / lokalny ComfyUI) z informacją o WebGPU w tej przeglądarce, „V2 Small bez WebGPU” albo adres ComfyUI; model jako lista radio z id (i plikiem), rozmiarem do pobrania per precyzja, licencją, szybkością „(szacunek, niezmierzone)”, notką, tagami domyślny/eksperymentalny i linkiem do karty modelu; precyzja (niedostępne wyszarzone); rozmiar przetwarzania z poziomem jakości; maska postaci + model maski; obróbka (normalizacja percentylami, latające piksele, powiększanie sterowane obrazem, przyciąganie krawędzi, poszerzenie obrysu px, wygładzenie px, gamma 0,7–0,9 domyślnie 0,8); plik (PNG 16 bit szary / 16 bit w R+G, maska razem); okno paralaksy (siła, kołysanie, światło, rim, pył).
- Nowy czysty moduł `scripts/depth-settings.mjs` (bez globali Foundry): katalog `DEPTH_MODELS` / `MASK_MODELS` z dev/depth-model-research.md (DA2 Large `onnx-community/depth-anything-v2-large` CC BY-NC 4.0 fp16 669 / q4f16 235 / fp32 1340 MB; DA2 Small Apache-2.0 49,6 / 19,1 / 99,1 MB; DA3 Mono-Large ONNX `Jens-Duttke/Depth-Anything-3-MONO-ONNX` eksperymentalny, fp16 688 / q4f16 352 MB, tylko rozmiary 252/364/518/728/1036; DA3 Mono-Large ComfyUI `depth-anything/DA3MONO-LARGE` plik `depth_anything_3_mono_large.safetensors`, rozmiary ~700/~1400 MB to NASZ szacunek; BiRefNet_lite MIT fp16 115 / fp32 224 MB; ToonOut MIT eksperymentalny, rozmiar nieznany). Klasy szybkości to szacunek [W] z researchu. `depthDefaults`, `normalizeDepth` (idempotentne, odrzuca nieznane klucze, model musi pasować do silnika, precyzja i rozdzielczość muszą istnieć w modelu, liczby przycięte do zakresu i kroku, wyjście nigdy stratne, adres ComfyUI tylko loopback bez ścieżki), `depthFromForm` (płaskie pola `depth.*` z FormDataExtended; brak pola = poprzednia wartość; tylko własne klucze schematu, bez `__proto__`).
- Schemat `cfg.depth` (v 1), zapis per typ w tym samym `imageTypes` co obraz: `{ v, enabled:false, engine:"browser"|"comfyui", model:"da2-large"|"da2-small"|"da3-mono-large-onnx"|"da3-mono-large", precision:"fp16"|"q4f16"|"fp32", resolution:<px z listy modelu>, fallback:true, comfyUrl:"http://127.0.0.1:8188", mask:{enabled:true, model:"birefnet-lite"|"toonout"}, post:{normalize:true, lowPct:1, highPct:99, flyingPixels:true, guided:true, edgeSnap:1, dilatePx:3, smoothPx:3, gamma:0.8}, output:{format:"png16"|"png-rg16", maskChannel:true}, parallax:{strength:0.5, sway:0.3, light:true, rim:true, dust:false} }`. Domyślny model: V2 Large gdy `navigator.gpu`, inaczej V2 Small (decyduje tylko o typach bez zapisu; `depthEnv()` w config-store). getConfig zawsze daje znormalizowane `depth` (stare zapisy: domyślne, bez migracji); setConfig normalizuje, a wywołanie bez `depth` (starsze ścieżki) zachowuje zapisane.
- Nic nie czyta jeszcze tych ustawień; przyszła implementacja ma czytać `getConfig(key).depth` i traktować schemat jako stały (zmiana = podbicie `DEPTH_SCHEMA` + migracja w `normalizeDepth`).
- Testy: nowy `dev/test-depth-settings.mjs` (13: katalog vs tekst researchu, poprawność wpisów, domyślne z/bez WebGPU, normalizacja i idempotentność, zakresy, bezstratność, ComfyUI loopback, scalanie formularza i ochrona przed `__proto__`, formatowanie rozmiarów). Wszystkie `dev/test-*.mjs` przechodzą (exit 0); `node --check` zmienionych skryptów OK; lang en/pl poprawny JSON (+73 klucze każdy).
- Sprawdzone poza repo (skrypt w scratchpadzie, nie w commicie): prawdziwe `ImageConfigApp._prepareContext` z atrapami Foundry + `templates/config.hbs` skompilowany Handlebarsem z instalacji Foundry: en/pl, zakładka obraz/głębia, bez WebGPU (model V2 Small), gracz (31 pól głębi wyłączonych), zapis ComfyUI; brak brakujących kluczy, 1 panel ukryty, 1 `aria-selected=true`; wyrenderowane pola `depth.*` czytane jak FormDataExtended i podane do `depthFromForm` dają z powrotem zapisaną wartość (2 przypadki).
- Niezweryfikowane: okno na żywo w Foundry (wygląd zakładek w ciemnym i jasnym motywie, wąskie okno, klawiatura i fokus w prawdziwym DOM, `_preRender` w v14, szuflada testu przy przełączaniu). Liczby szybkości i rozmiary ComfyUI to szacunki z researchu.


## W6-H: klucze API w świecie, tylko dla MG (zamiast tylko w przeglądarce)

Prośba właściciela (2026-11-18): «ma być wszędzie ... przy każdym logowaniu w innej przeglądarce musze wszystko ustawiać?» oraz «czy 1 usunie klucze moje wpisane? mam je tylko tam» (=> kopie w przeglądarce NIGDY nie są kasowane ani nadpisywane).

- Dochodzenie (źródła Foundry v14 build 363, tylko odczyt, pliki zminifikowane = jedna linia, więc podaję funkcje):
  - `dist/packages/world.mjs`, `World.#g` (handler gniazda "world"): dane świata dla KAŻDEGO użytkownika to `db.User/Actor/Cards/ChatMessage/Combat/Folder/Item/JournalEntry/Macro/Playlist/RollTable/Scene/Setting.dump()` bez filtra uprawnień; `dist/database/backend/server-document.mjs` `dump()` = wszystkie rekordy. Jedyny filtr: `User.dump` usuwa `password`/`passwordSalt` (`dist/database/documents/user.mjs`). Ustawienia (także scope "user") i flagi dokumentów z ownership NONE trafiają więc do graczy.
  - `dist/database/backend/server-backend.mjs`: każda zmiana dokumentu idzie `e.broadcast.emit("modifyDocument")` do pozostałych gniazd; `_getDocuments` nie sprawdza uprawnień, a `server-compendium.mjs` pilnuje tylko create/update/delete, więc gracz pobierze przez gniazdo dowolny dokument kompendium (a indeks z dowolnymi polami poza hasłem). Żaden dokument ani ustawienie nie jest „tylko dla MG”.
  - Tym, co serwer naprawdę ukrywa: PRYWATNY katalog magazynu "data". `dist/files/local.mjs` `getFiles`: katalog prywatny = błąd „does not exist or is not accessible” dla `!isAdmin`, a prywatne podkatalogi są pomijane w liście; `isAdmin` = rola ASSISTANT+ ustawiana przez serwer (`dist/files/files.mjs` `#r`). Pliki z Data serwuje `express.static` (`dist/server/express.mjs`) każdemu, kto zna dokładny adres; dlatego nazwa katalogu ma 128 losowych bitów (adres-klucz).
- Wybrany magazyn: `worlds/<świat>/moinens-ai-gen-keys-<32 hex>/keys.svg` w katalogu oznaczonym jako prywatny (`FilePicker.configurePath(..., {private:true})`). Treść: SVG 1x1 z komentarzem `moinens-ai-gen-keys:<base64 JSON {v:1, keys}>` (to NIE jest szyfrowanie). Dlaczego .svg: serwer nie pozwala nadpisać pliku nie-mediów (json/txt; `local.mjs` `upload`), a klient nie ma kasowania plików, więc json zostawiałby stary plik z kluczami przy każdym zapisie; SVG to typ mediów, nadpisywany w miejscu (jeden plik). Zapis tylko po sprawdzeniu, że katalog jest na liście `privateDirs`; po zapisie odczyt i porównanie. Katalog, który stracił oznaczenie prywatnego, jest oznaczany ponownie (ostrzeżenie dla MG).
- Kod: nowy `scripts/key-store.mjs` (rdzeń z adapterem: locate/load/save, kodowanie, adapter Foundry przez FilePicker + fetch no-store), nowy `scripts/key-vault.mjs` (pamięć podręczna, migracja, konflikty, zapis z okna, ping gniazda bez wartości), `scripts/settings.mjs` (`getKey` = `normalizeApiKey(vaultKey(p))`, dwa nowe ustawienia klienta `keyStore.migrated`, `keyStore.followStore`), `scripts/module.mjs` (ready, MG, po migracji starego id: `listenVault(); await initVault()`), `scripts/keys-app.mjs` + `templates/keys.hbs` (wartości z vaulta, zapis do świata, linia o przechowywaniu, uwaga o konflikcie i błędzie magazynu), `scripts/enhance/ui.mjs` (`enhanceKey` przez `getKey`), `module.json` (`"socket": true`, wersja bez zmian), lang pl/en (+9 kluczy `AIIMG.KeyStore.*`, teksty okna kluczy już nie mówią „ta przeglądarka”).
- Reguły (`key-vault.mjs`):
  - Gracz: `vaultKey` = "" zawsze, magazyn nigdy nie jest czytany; api modułu dla gracza jak dotąd bez `getKey`.
  - Migracja (MG, raz na przeglądarkę): klucze klienta, których brakuje w świecie, są kopiowane (znormalizowane, W6-B), odczytane z powrotem i porównane; dopiero wtedy flaga `keyStore.migrated`. Kopie w localStorage ZOSTAJĄ, nic ich nie kasuje ani nie nadpisuje (także później). Błąd odczytu lub zapisu: dalej działa kopia klienta, powiadomienie, flaga nieustawiona = ponowna próba przy następnym wczytaniu.
  - Konflikt (świat ma inny klucz niż ta przeglądarka): świat NIE jest nadpisywany, ta przeglądarka używa swojej kopii, okno kluczy pokazuje uwagę przy polu (bez wartości). Zapis okna z tej przeglądarki zapisuje pokazane wartości w świecie i od tej chwili ta przeglądarka idzie za światem dla tych dostawców (`keyStore.followStore`), również gdy klucz wyczyszczono (stara kopia klienta zostaje, ale nie jest używana).
  - Pusty magazyn: działa kopia klienta. Inni MG odświeżają klucze po pingu gniazda (działa po restarcie serwera, bo `socket` w module.json) i przy otwarciu okna kluczy.
  - Nic nie loguje wartości; błędy mówią o krokach i ścieżkach.
- Ryzyka:
  - Każdy z dostępem do plików serwera, folderu świata, kopii zapasowej świata (Foundry backups zipują folder świata) lub logu serwera (nazwa katalogu jest w linii „keys.svg saved to ...”) może odczytać klucze. Eksport świata/kopia folderu niesie klucze dalej.
  - Kto pozna nazwę katalogu (np. zrzut ekranu FilePickera MG), pobierze plik zwykłym GET-em. Użytkownik z FILES_BROWSE (domyślnie TRUSTED) może wołać `configurePath` (serwer nie sprawdza tam roli), ale tylko na ścieżce, którą zna.
  - Odinstalowanie modułu nie usuwa katalogu ani wpisu `private` w Config/storage.json; usunięcie świata usuwa plik. Magazyn S3 nieobsługiwany (zawsze źródło "data").
  - Potrzebne uprawnienia MG: FILES_BROWSE i FILES_UPLOAD (MG ma; Asystent domyślnie też).
- Testy: nowy `dev/test-key-store.mjs` (14: kodowanie bez klucza jawnym tekstem, 128 bitów, katalog prywatny niewidoczny dla nie-admina, brak zapisu do nieprywatnego katalogu, nadpisanie w miejscu, ponowne oznaczenie prywatności, migracja z odczytem i porównaniem + kopie klienta nietknięte, nieudana migracja + kopie nietknięte + ponowienie, magazyn nieczytelny, konflikt, zapis okna, błąd zapisu bez wartości, gracz, normalizacja `getKey`). Wszystkie `dev/test-*.mjs` exit 0; `node --check` zmienionych skryptów OK.
- Na żywo (lane 8, świat invincible, fałszywe klucze `sk-TEST-0000`, `sk-ant-TEST-0000`, `AIzaTEST-0000`; potem restore): MG z kluczami w localStorage -> migracja „done”, katalog prywatny utworzony, plik bez klucza jawnym tekstem, kopie klienta nietknięte; zapis przez okno kluczy (gemini) -> świat, kopia klienta pusta jak była; „nowa przeglądarka” (wyczyszczone localStorage modułu) -> wszystkie trzy klucze ze świata. Test Gracz 1 (PLAYER, na czas testu z FILES_BROWSE): brak `TEST-0000`, fragmentu nazwy katalogu i prefiksu w `game.data`, ustawieniach świata, ustawieniach modułu, localStorage, journal/macros/users/folders/tables, `game.socket` get wszystkich Setting (189); `api` gracza bez `getKey`; `vaultKey`/`settings.getKey` = ""; `reloadVault` = false; browse `worlds/invincible` nie pokazuje katalogu (także wildcard), browse znanej ścieżki (także z podrobionym `isAdmin`) = błąd; bezpośredni GET znanego adresu = 200 (adres-klucz, zgodnie z oczekiwaniem).
- Niezweryfikowane na żywo: teksty pl/en w oknie (serwer lane nie wczytał języków modułu włączonego bez restartu: klucze pokazały się surowo), ping gniazda między dwoma MG (wymaga restartu serwera po dodaniu `socket`), konflikt w prawdziwym oknie (tylko test węzłowy), Asystent jako MG.

## W6-J: kolizja kluczy w lang/*.json (cały plik języka się nie wczytywał)

- Objaw (na żywo u właściciela, Foundry v14): `Unable to parse localization file modules/moinens-ai-gen/lang/en.json. Cannot create property 'browser' on string 'Engine'`; cały plik języka odpada, przyciski modułu znikają albo pokazują surowe klucze. Prawdopodobnie to samo, co w W6-H zapisano jako "serwer lane nie wczytał języków modułu".
- Przyczyna: Foundry rozwija klucze z kropkami (`foundry.utils.expandObject`); klucz będący jednocześnie tekstem i rodzicem innych kluczy się wywraca. Wprowadzone w W6-G (f4a8537).
- Wszystkie kolizje (skrypt rozwijający wszystkie klucze, w obu językach, innych plików lang nie ma): `AIIMG.Depth.Engine` (dzieci `.browser`, `.comfyui`, teraz też `.generative`) i `AIIMG.Depth.Format` (dzieci `.png16`, `.png-rg16`). Nic więcej.
- Zmiana nazw (dzieci bez zmian, bo kod buduje je dynamicznie `AIIMG.Depth.Engine.${id}` / `AIIMG.Depth.Format.${id}`):
  - `AIIMG.Depth.Engine` -> `AIIMG.Depth.EngineLabel` (en.json, pl.json, templates/config.hbs, templates/depth.hbs)
  - `AIIMG.Depth.Format` -> `AIIMG.Depth.FormatLabel` (en.json, pl.json, templates/config.hbs)
  - W scripts/ nie było literalnych użyć tych dwóch kluczy.
- Stały test `dev/test-lang-expand.mjs [katalogModułu]`: rozwija każdy lang/*.json jak Foundry (tekst pod ścieżką użytą później jako obiekt albo obiekt nadpisany tekstem = błąd) i sprawdza, czy każdy literalny klucz `AIIMG.*` z `game.i18n.localize/format("...")`, aliasów `L(...)`/`F(...)`/`L.localize(...)` w scripts/ oraz `{{localize "..."}}` w templates/ istnieje w en.json i pl.json (klucze z `${...}` są pomijane jako dynamiczne).
  - Na zacommitowanym HEAD (9044122, `git archive` do katalogu tymczasowego): FAIL, 8 kolizji (4 na język). Po poprawce: PASS (650 wpisów na język, 300 literalnych kluczy, 0 brakujących).
  - Niezależnie: prawdziwa funkcja `expandObject` z instalacji Foundry (`resources/app/common/utils/helpers.mjs`) na plikach HEAD rzuca dokładnie ten sam błąd co na żywo (`... on string 'Engine'` / `'Silnik'`), na poprawionych plikach przechodzi.
- Wszystkie 22 testy dev/test-*.mjs przechodzą (stan roboczy razem z niezacommitowaną pracą agenta głębi).
- Nie commitowane (pliki zawierają też niezacommitowane zmiany agenta głębi): lang/en.json, lang/pl.json, templates/config.hbs, templates/depth.hbs (nieśledzony). Zmiana nazw leży w drzewie roboczym i wejdzie do historii razem z ich commitem.
- Niezweryfikowane na żywo (port 30000 nietykalny; serwer lane nie był potrzebny, dowodem jest test węzłowy + prawdziwy `expandObject`).

## W6-I: „Dodaj głębię” (krok 2: mapa głębi w przeglądarce MG + silnik generatywny, eksperymentalny)

Zakres: tylko mapa głębi (bez shadera/okna paralaksy). Przycisk na wygenerowanych obrazach i na dowolnym obrazie wybranym przez MG, respektuje `cfg.depth` danego typu.

### Pliki
- `vendor/transformers/`: `@huggingface/transformers` 4.3.2 (`dist/transformers.min.js`, w środku ORT JS 1.31.0-dev.20260914) + `ort-wasm-simd-threaded.asyncify.{mjs,wasm}` z `onnxruntime-web`; `LICENSE` (Apache-2.0), `LICENSE-onnxruntime.txt` (MIT), `VENDOR.md` (źródła + sha256). `ATTRIBUTION.md`: biblioteki + licencje modeli (DA2 Large CC BY-NC 4.0, DA2 Small Apache-2.0, BiRefNet_lite-ONNX MIT).
- `scripts/depth/post.mjs` (czyste): postprocessing wg badań §7.2 w kolejności: normalizacja percentylowa → wypełnianie „latających pikseli” (Sobel + BFS) → filtr prowadzony (He, luminancja, r = clamp(2·scale, 2, 8), eps 1e-3) → przyciąganie do maski (sufit tła, wygładzone pole tła, dylatacja postaci, mieszanie edgeSnap) → wygładzanie wnętrz klas → gamma. Własny bezstratny enkoder PNG (Paeth + CompressionStream deflate): 16-bit szary albo RG16 (R = starszy, G = młodszy bajt, B = maska). `depthPathsFor` (obok źródła; URL, `..` i foldery systemowe → `${DATA_ROOT}/_depth`).
- `scripts/depth/plan.mjs` (czyste): model/urządzenie/precyzja + rezerwy, pliki HF. `engine.mjs` (przeglądarka): ładowanie biblioteki z WASM lokalnie (nigdy jsDelivr), sonda WebGPU, cache, potoki. `generative.mjs` (czyste + wstrzykiwane zależności), `run.mjs` (cały przebieg + zapis przez FilePicker.upload + sidecar `_depth.json`), `depth-app.mjs` + `templates/depth.hbs` (okno), `entry.mjs` (przycisk + `api.depth`).
- Zmienione: `depth-settings.mjs` (schemat v2: silnik `generative` + `gen`; stare zapisy ważne), `sheet-button.mjs`, `config-app.mjs`, `templates/config.hbs` (przycisk „Wypróbuj”; „wkrótce” zdjęte z kart Główne/Silnik/Maska/Postproces/Wyjście; zostaje przy ComfyUI i Paralaksie), `styles/module.css`, `lang/*.json` (80 kluczy).
- Testy: `dev/test-depth-post.mjs` (23), `dev/test-depth-gen.mjs` (7), `dev/test-depth-settings.mjs` (14).

### Użycie
Przycisk z warstwami obok różdżki na arkuszu (gdy głębia włączona w ustawieniach typu) albo „Wypróbuj” w zakładce Głębia ustawień, albo `game.modules.get("moinens-ai-gen").api.depth.open(path)`. Okno: wybór obrazu, silnik (przeglądarka / generatywny), Uruchom; podgląd przed/po/maska/porównanie, czasy, użyty model, notatki i błędy. Przy pierwszym użyciu okno pokazuje rozmiar plików modeli i pyta MG o zgodę; rezerwowy model, którego nie ma w cache, też wymaga osobnej zgody.

### Pomiary na żywo (lane 8, panel przeglądarki Claude, Chrome 152, RTX 3070 Ti)
- WebGPU: dostępne (nvidia/ampere, shader-f16, bezpieczny kontekst). `maxStorageBuffersPerShaderStage` = 16.
- DA2 Large q4f16 webgpu, obraz 941×1672, rozdzielczość modelu 518: ładowanie modelu (pobranie 235 MB + kompilacja) 38,9 s; inferencja 1,8 s; postproces 1,8 s; PNG 279 ms; odczyt 77 ms; upload 30 ms; razem ~67 s (z pobraniem). Zapis: `portret_depth.png` 1,3 MB + `.json`.
- Maska BiRefNet_lite-ONNX: NIE działa na tej karcie. WebGPU: „Too many storage buffers in shader. Current: 17, Max is 16”. WASM fp32: `std::bad_alloc`. Model ma STAŁE wejście 1024² (512 → „invalid dimensions … Expected: 1024”). Obie porażki psują runtime ONNX strony do przeładowania (potem padały też Large, Small webgpu i Small wasm). Decyzja: maska tylko na adapterze z ≥ 17 buforami; inaczej pomijana z góry (notatka `maskUnsupported`, bez pobierania), mapa powstaje bez niej. `runtimeBroken` zatrzymuje łańcuch rezerw i prosi o przeładowanie.
- Incydent (naprawiony): po zatrutym runtime rezerwy pobrały bez pytania Small fp16 (49,6 MB) i fp32 (99 MB). Teraz rezerwa spoza cache wymaga zgody, a zatruty runtime przerywa łańcuch.
- Cache Storage panelu przeglądarki gubił wpisy między przeładowaniami (na koniec pusty; `storage.persisted` = false); w panelu modele pobierały się ponownie. Przyczyna nieznana; w zwykłym Chrome/Electron niezweryfikowane.
- Upload na lane: „User [] does not have permission to upload files”: wspólne ciasteczko sesji localhost nadpisały inne agenty. Obejście tylko w teście (ponowny /join przed /upload w stronie), bez zmian w module.

### Wygląd mapy (ocena wzrokowa, zrzuty tylko w scratchpad)
Kolejność głębi poprawna, czyste rozdzielenie postaci od tła. Ale dużo bardziej miękka niż referencja właściciela: twarz płaska, prawie bez rysów; kosmyki włosów rozmyte w miękkie halo. Prawdopodobne przyczyny: q4f16, 518 px, filtr prowadzony + wygładzanie bez maski. Porównanie surowe vs postproces nie zostało zrobione (zatruty runtime). Do sprawdzenia: fp16, wyższa rozdzielczość, słabsze wygładzanie.

### Silnik generatywny (eksperymentalny)
Obraz źródłowy jako referencja do dostawców modułu (OpenAI 2.6/2.5, Gemini, OpenRouter) przez `executeGeneration` (klucze przez `getKey`), prompt mapy głębi (ustawialny, max 2000 znaków). Rozmiar dopasowany do proporcji źródła (`fitSizeFor`), referencja wg W6-D (`purposes ["max"]`), koszt z matematyki kosztów obrazu. ZAWSZE szacunek + potwierdzenie przed każdym płatnym wywołaniem (tylko `=== true` przepuszcza), nigdy automatycznie, nigdy batch. Wynik przechodzi przez ten sam postproces i zapis; okno pozwala porównać obok wyniku lokalnego. Żadne prawdziwe płatne wywołanie nie zostało wykonane: test z podmienionym fetch przez prawdziwych dostawców (kształt żądania OpenAI `/v1/images/edits`, hosty Gemini/OpenRouter, szacunek, wymagane potwierdzenie, błędy).

### Sieć
Silnik przeglądarkowy łączy się tylko z `https://huggingface.co/` (pliki modeli). Biblioteka i WASM z modułu. Test statyczny w `test-depth-post.mjs` sprawdza, że kod `scripts/depth/` nie ma innych hostów ani wywołań API generacji poza ścieżką generatywną.

### Zweryfikowane / niezweryfikowane
- Zweryfikowane: wszystkie dev/test-*.mjs zielone + `node --check`; na żywo: WebGPU, Large q4f16 i czasy, zapis PNG + JSON, porażki maski (WebGPU i WASM) i stałe wejście 1024.
- Niezweryfikowane na żywo: maska na karcie z ≥ 17 buforami; fp16 Large; Small wasm na maszynie bez WebGPU; okno po zmianie `maskUnsupported` (tylko testy); silnik generatywny (zero płatnych wywołań); Electron/Foundry desktop.
- Lane 8 przywrócony, slot oddany, kopia obrazu testowego usunięta.

## W6-K: opłacony obraz z batcha zgubiony przy zapisie (bmwmhy7ex69dz) + ponowienie zapisu

- Objaw (2026-11-18, test właściciela, port 30000): 6 batchy gpt-image-2.5-flare dla `Actor.MtdKqGDKpG16VsbN`. Pięć zapisał klient „Gamemaster” o 19:13:22-42 UTC. Szósty (`bmwmhy7ex69dz`, remote `batch_6afdf83bcb0881909388e97a77b7b968`) skończył jako `done, applied 0, failed: "Upload failed ... (gave up after 3 attempts)"`, koszt 0.009104 naliczony. Później tak samo `bmwmi9bekxtrx` i `bmwmi9cx5wgq7`; `bmwmi9e1z6a5u`, `bmwmi9fewlz0m`, `bmwmi9gkz175x`, `bmwmi9ht8641n` wtedy jeszcze pending.
- Przyczyna (dowody, tylko odczyt):
  - Historia rekordu w `worlds/invincible/data/settings/000277.log` (slot `batch.17`): dzierżawę brał użytkownik `3dzfyqQ1n98OkCwE` (= „claude”, rola 4) o 19:15:34.4, 19:15:40.3 i 19:16:04.4; nieudane próby zapisane o 19:15:36.9 (attempts 1), 19:15:43.3 (2), 19:16:06.9 (3 -> done). Trzy próby w 32 s, bo każde sprawdzenie (Sprawdź teraz/przeładowanie) liczyło się jako próba.
  - `Logs/debug.2026-11-18.log` (czas lokalny UTC+1): `Created client session ...` dokładnie o 20:15:36, 20:15:43, 20:16:06, czyli w chwilach tych trzech wgrań, i żadnej linii `... saved to ai-image-gen/...` dla szóstego. Serwer tworzy sesję (`dist/sessions.mjs` getOrCreate) tylko dla żądania HTTP bez ważnego ciasteczka `session`; `dist/server/views/upload.mjs` dla takiego żądania zwraca HTTP 200 z `{error: "User [] does not have permission to upload files."}`. Orkiestrator potwierdził w konsoli karty 30000 dokładnie ten tekst przy każdym nieudanym wgraniu, a awarie zaczęły się, gdy zalogowała się karta serwera lane `localhost:30008`: ciasteczko sesji Foundry jest per host (bez portu), więc karta lane nadpisała sesję karty 30000. Gniazdo (ustawienia, createDirectory, browse) działało dalej, padały tylko żądania HTTP (upload).
  - To artefakt środowiska, nie wyścig modułu: pięć równoległych wyników tego samego aktora zapisało się poprawnie, nazwy plików są unikalne (`<slug>-<base36 czasu><3 losowe>`), test 6 wyników naraz przechodzi.
  - Defekty modułu, przez które skończyło się utratą: (1) `FilePicker.upload` połyka powód (`false`/`{}`), a moduł pisał tylko „Upload failed ... (gave up after 3 attempts)”; (2) błąd sesji traktowany jak przejściowy i ponawiany 3 razy bez odstępu; (3) po zakończeniu `done` `checkOpenAI` kasował u OpenAI także plik WYNIKÓW (`output_file_id`), więc nieudany zapis = obraz nie do odzyskania; (4) `call-log.mjs uploadText` ignorował wynik wgrania, więc wpis logu dla nieudanej pozycji zginął po cichu (dlatego w `_log/2026-11.json` nie ma `batch-result` dla bmwmhy7ex69dz); (5) dzierżawa ingestu była per użytkownik, nie per karta (dwie karty tego samego MG mogły ingestować razem).
- Poprawka:
  - `save-image.mjs uploadOrThrow`: dalej idzie przez `FilePicker.upload` (owijki innych modułów zostają), ale na czas wywołania przechwytuje (i nadal pokazuje) tekst z `ui.notifications.error`, który Foundry dostaje z serwera. `UploadError.reason`: `session` (tekst `User [] ...`: jasny komunikat „przeładuj stronę / zaloguj się ponownie”, plus raz na wczytanie strony stałe ostrzeżenie), `permission`, `refused` (cytat serwera), `network`, `unknown`. Bez sondy HTTP: żądanie bez sesji samo ustawia nowe ciasteczko i mogłoby wylogować inną kartę. Używane przez zapis obrazów, referencji i logu.
  - `ingest.mjs`: błąd `session`/`permission` kończy pozycję od razu (bez 3 ślepych prób); inne błędy zapisu mają odstępy (`ingestTuning.retryDelaysMs` 60 s, 180 s; szybkie ponowne sprawdzenie nie liczy się jako próba). Nieudany zapis to wpis `failed` z `stage: "save", retry: true, cost, reason, path?`; rekord ma `retryable: N` i `remote` (OpenAI `outputFileId/errorFileId`, Gemini `responsesFile`).
  - `openai.mjs`: przy `retryable` kasowane są tylko pliki wejściowe (prompty, referencje); plik wyników zostaje u OpenAI (30 dni) do udanego ponowienia.
  - `record.mjs`: właściciel dzierżawy = `userId:losowyIdKarty` (`leaseOwnerId`).
  - `call-log.mjs`: odrzucony zapis logu rzuca -> plik zostaje „brudny” i jest ponawiany co 30 s.
  - Nowe `scripts/batch/retry.mjs` `retryBatchSave(batchId, {apiKey?, apply = true})`, wystawione jako `api.retryBatchSave` i `api.batch.retryBatchSave`: tylko GET u dostawcy (status batcha + plik wyników; Gemini: plik odpowiedzi), żadnego POST do endpointu obrazów, koszt nie jest księgowany drugi raz. Zapisuje i podpina pozycje z `retry: true` (oraz stare rekordy sprzed W6-K rozpoznane po „Upload failed / gave up after N attempts”), usuwa je z `failed`, `applied` +1, wpis logu `batch-result` (jeśli go nie było, z prawdziwym kosztem) albo `batch-retry` z kosztem 0. `apply: false` zapisuje tylko plik do `_candidates/<batchId>-recovered/` (obraz dokumentu bez zmian, ścieżka w `recovered`). Blokady: w karcie (drugie wywołanie odrzucone synchronicznie) i w rekordzie (`retrying`, 3 min, sprawdzenie po `tuning.verifyMs`). Wynik u dostawcy zniknął (404/410): pozycja dostaje `retry: false` i błąd „cannot be recovered” (stan prawdziwy, bez przycisku). Gdy nic już nie czeka: plik wyników OpenAI jest kasowany.
  - Okno batchy: status „Done” + „N failed” (pełne błędy w podpowiedzi) + „N paid image(s) not saved: retry available” i przycisk Retry save (ikona strzałki). Teksty mają angielski zapas w kodzie (`tx`), klucze `AIIMG.Batches.Retry*` dopisane do lang/en.json i lang/pl.json.
- Testy: nowy `dev/test-batch-retry.mjs` (11): klasyfikacja tekstu serwera; `uploadOrThrow` cytuje serwer, zostawia powiadomienie Foundry i przywraca `ui.notifications.error`; sesja utracona w ingeście -> jedna próba, `done` + `retry: true` + `retryable 1`, koszt raz, plik wyników NIE skasowany, pliki wejściowe skasowane; ponowienie -> tylko GET/DELETE, zapis + podpięcie raz, koszt bez zmian, plik wyników skasowany, drugie ponowienie nic nie robi; błąd przejściowy z odstępem i „gave up after 3 attempts; retry available”, potem ponowienie; stary rekord (bez flagi i bez `remote`); wynik skasowany u dostawcy -> „cannot be recovered”, `retry: false`; `apply: false`; dwa ponowienia naraz -> jedno podpięcie; 6 wyników tego samego aktora naraz (wgrania nakładają się) -> 6 unikalnych plików, 6 podpięć, 0 błędów; odrzucony zapis logu ponowiony po powrocie sesji. Wszystkie 25 `dev/test-*.mjs` exit 0 (razem z niezacommitowanymi testami agenta głębi); `node --check` zmienionych plików OK.
- Odzyskanie (właściciel): karta 30000 przeładowana (nowy kod + świeża sesja); karty serwerów lane otwierać jako `127.0.0.1:3000x`, nie `localhost:3000x` (inny host = osobne ciasteczko). Potem okno batchy -> Retry save przy `bmwmhy7ex69dz`, `bmwmi9bekxtrx`, `bmwmi9cx5wgq7`, albo w konsoli `await game.modules.get("moinens-ai-gen").api.retryBatchSave("bmwmhy7ex69dz")` (z `{apply: false}`, żeby nie podmieniać obecnego portretu). Tylko odczyt u OpenAI, bez nowej generacji i kosztu. UWAGA: stary kod kasował plik wyników przy zakończeniu `done`, więc te trzy prawdopodobnie zwrócą „cannot be recovered” (wtedy obraz jest naprawdę stracony; rekord pokaże to wprost). Cztery batche jeszcze pending ingestowane nowym kodem nie stracą wyniku: przy błędzie zapisu plik wyników zostaje i działa Retry save.
- Niezweryfikowane na żywo: przycisk w oknie, prawdziwy GET u OpenAI dla tych rekordów (bez klucza i bez wywołań API), przechwycenie powiadomienia w prawdziwym Foundry (test węzłowy odtwarza kontrakt `FilePicker.upload` v14 z `client/applications/apps/file-picker.mjs`). Nie commitowane: lang/en.json, lang/pl.json (zawierają niezacommitowane zmiany agenta głębi); kod działa bez nich dzięki zapasowym tekstom.

## W6-L: okno portretu z paralaksą (krok 3) + porównanie map głębi

Decyzja właściciela: krok 3 = okno portretu; użyć go do porównania map głębi tego samego portretu (Flare vs lokalny Depth Anything vs mapa referencyjna właściciela). Integracja z PIXI (tokeny/scena) to PÓŹNIEJSZY krok, nie budowana.

### Pliki
- `scripts/parallax/parallax-core.mjs` (czyste, testowane w Node): dekoder PNG (typy kolorów 0/2/3/4/6, 1-16 bit, filtry 0-4, Adam7, wstrzykiwany inflate: `DecompressionStream` w przeglądarce, zlib w testach), rozpoznanie formatu (`png16` szary 16 bit, `rg16` = R starszy + G młodszy bajt + maska w B, `gray8`; podpowiedź z sidecara `_depth.json` wygrywa, bez niej heurystyka: w RGB szarym R≈G≈B na ≥ 50% pikseli), `depthFromRGBA` (WebP/JPEG/8-bit przez dekoder przeglądarki, średnia RGB, biały = blisko), przycięcia (`[x,y,w,h]`, ułamki, `"top-square"`, `"center-square"`), kondycjonowanie mapy, matematyka shadera (patrz niżej), ustawienia widoku (`normalizeView`, `viewFromTypeParallax` = seed z `cfg.depth.parallax`).
- `scripts/parallax/parallax-gl.mjs`: renderer WebGL2 (jeden kontekst, jedna tekstura obrazu, tekstura RGBA16F na mapę; każdy panel porównania = viewport tego samego płótna, więc ta sama klatka, zegar i kursor).
- `scripts/parallax/parallax-load.mjs`: portret jako ImageBitmap (opcjonalne przycięcie), mapy wszystkich formatów, `fileExists` przez FilePicker.browse (gniazdo, bez 404 w sieci).
- `scripts/parallax/parallax-app.mjs` + `templates/parallax.hbs` + `styles/parallax.css` (dopisany do `module.json` `styles`; wersja bez zmian): okno ApplicationV2.
- `scripts/parallax/entry.mjs`: `api.parallax.open({ image, depths: [{name, path, crop?, invert?, format?}], typeKey?, crop?, view? })` (dla każdego użytkownika; samo oglądanie), `api.parallax.app` (otwarte okno: `setLook`, `setView`, `setCompare`, `renderNow`, `benchmark`, `status`); przycisk na arkuszu (kostka, lewo od przycisku głębi/różdżki, tylko MG jak pozostałe przyciski, gdy `<name>_depth.png` istnieje obok obrazu; sprawdzenie przez browse, cache 30 s, czyszczone po nowym przebiegu głębi).
- Zmienione: `scripts/sheet-button.mjs` (przycisk + pozycja), `scripts/depth/depth-app.mjs` + `templates/depth.hbs` (przycisk „Pokaż paralaksę” w wyniku: otwiera obraz ze wszystkimi zapisanymi wynikami okna, bieżący silnik pierwszy; wynik pamięta format), lang en/pl (+37 kluczy `AIIMG.Parallax.*`, bez kolizji; `ViewLabel` zamiast `View`, bo `View.*` ma dzieci).
- Test: nowy `dev/test-parallax-core.mjs` (21).

### Shader (lepszy niż prototyp właściciela)
Prototyp: 10 iteracji punktu stałego `p = uv − off·(d(p) − 0.45)`. Na twardej krawędzi punkt stały oscyluje między stronami: pozycje próbek cofają się (test pokazuje skoki wstecz = podwojone kontury / rozdarcia).
- Szukanie promienia: od płaszczyzny bliskiej w dół, krok co ~1,5 teksela drogi (`stepsFor`, 8..64), potem 6 bisekcji. Pierwsza napotkana powierzchnia wygrywa, więc bliska krawędź zasłania dalszą stronę; test: pozycje próbek nigdy się nie cofają (4 przesunięcia, ±), bliska warstwa zawsze widoczna tam, gdzie promień ją trafia, cienki element 2 teksele nie jest przeskakiwany przy pełnej sile.
- Rozciągnięte piksele: współczynnik `1 + off·∇H` (ile pikseli ekranu pokrywa jeden piksel źródła; ∇H ze stencila 1,5 teksela, bo 1 teksel dawał postrzępione brzegi wypełnienia, sprawdzone na żywo). Powyżej 1,6 (pełne od 3,5) kolor brany z dalszej strony krawędzi: krótki marsz w dół gradientu do poziomu tła (kanał A = lokalne minimum głębi), 2 teksele za obrys, 3 próbki uśrednione. Wyłączalne („Wypełniaj dziury za krawędziami”).
- Overscan zamiast ramki tła: obraz powiększony o największe możliwe przesunięcie (`overscanFor`, test: każde przesunięcie mieści się), próbki nigdy nie wychodzą poza obraz.
- Kondycjonowanie przy wczytaniu: normalizacja percentylami 1..99,5% (mapy modułu są już znormalizowane, tu działa jak no-op), de-kwantyzacja map 8-bit (samoprowadzony filtr r=2: znikają schodki 1/255 w normalnych), poszerzenie sylwetki (piksel bierze bliższą wartość z promienia r, gdy różnica > 0,06: obrys idzie z postacią, nie z tłem = brak halo; gładka rzeźba nietknięta), rozmyta kopia dla normalnych (kanał G), maska w B (1 bez maski). Mapy większe niż portret zmniejszane boxem do ~rozmiaru portretu, > 2048 px zawsze /2.
- Gamma, kontrast, płaszczyzna nieruchoma: uniformy (suwaki natychmiastowe); poszerzenie i wygładzenie rzeźby: ponowne kondycjonowanie z opóźnieniem 180 ms.
- Światło (dyfuzja z normalnych rozmytej głębi), światło konturowe (krawędzie zwrócone ku kursorowi + połysk jak w prototypie), pył (3 płaszczyzny jak w prototypie, zasłaniane przez bliższe powierzchnie), winieta: każde z osobnym włącznikiem i siłą.
- LOD tekstury z nieprzesuniętego uv (`textureGrad`): bez szwów mipmap na krawędziach głębi.
- Widoki: Obraz / Głębia / Rozciągnięte piksele (diagnostyka: czerwone = rozciągnięcie, niebieskawe = wypełnienie).

### Okno
Zakładki map (`role=tablist`, roving tabindex, Lewo/Prawo/Home/End) albo „Porównaj” (do 3 map, przyciski `aria-pressed`, ta sama mysz i kołysanie). Kursor nad dowolnym panelem = to samo spojrzenie we wszystkich; strzałki na scenie (Shift = mały krok, Home = środek; po użyciu klawiatury kołysanie czeka na ruch kursora). Kołysanie po 1,5 s bezczynności (rampa 2 s), wygładzanie niezależne od liczby klatek (`easeToward`, połowa drogi w 0,14 s). Pauza: okno zminimalizowane, scena poza widokiem (IntersectionObserver), karta ukryta. DPR ≤ 2 i płótno ≤ 4,2 MP. Brak WebGL2 = komunikat w scenie (reszta okna działa). Utrata kontekstu = odtworzenie. Suwaki w stanie sesji strony (zamknięcie i ponowne otwarcie zachowuje; pierwszy seed z `cfg.depth.parallax` typu; `prefers-reduced-motion` = kołysanie 0 na start). Wąskie okno: panele porównania jeden pod drugim (`@container` 520 px), suwaki w jednej kolumnie.

### Na żywo (lane 8, `http://127.0.0.1:30008`, panel przeglądarki Claude, RTX 3070 Ti / ANGLE D3D11, świat invincible; potem restore, slot oddany, pliki testowe skasowane)
- Wczytane: portret 512 (przycięcie), 6 map Flare (webp 1024², 8 bit, zmniejszone do 512), mapa właściciela z zipa (941×1672 webp, przycięta `top-square` do 941²), plus dwie mapy formatu modułu zrobione z referencji tylko do testu dekodera (`png16` + sidecar, `png-rg16` + maska w B): wszystkie `ready`, formaty i maska rozpoznane, mapy wyrównane z obrazem.
- Przyciski: na arkuszu aktora z obrazem, obok którego leży `_depth.png` = jest i otwiera okno z mapą png16; aktor bez pliku = brak przycisku; w oknie „Dodaj głębię” (wyniki wstrzyknięte, bez liczenia) „Pokaż paralaksę” otwiera obie mapy (png16 i RG16 z maską). Klawiatura zakładek, suwak gamma (wartość i tekst), wąskie okno 420 px, motyw jasny (`themed theme-light`), komunikat bez WebGL2 (podmieniony `getContext`), pauza przy minimalizacji: sprawdzone.
- Czas klatki (synchronicznie z `readPixels`, płótno 1362×526, DPR 1): 1 panel 0,16 ms średnio (p95 0,3 ms) przy sile 0,5 i 0,17 ms przy 1,0; 3 panele 1,1 ms średnio (p95 3,5 ms). Czas CPU rysowania w pętli ~0,1 ms. FPS w panelu był dławiony do ~12-15 (ukryty panel przeglądarki), więc liczba kl./s nie mówi nic o GPU.
- Lokalny Depth Anything NIE był porównany: modelu nie ma w cache przeglądarki dla `127.0.0.1:30008` (cache W6-I był dla innego hosta), a pobierania są zakazane; brak też zapisanych `_depth.png` z W6-I. Okno pokaże go obok pozostałych po pierwszym „Dodaj głębię”.

### Porównanie map (zrzuty tylko w scratchpad; siła 0,5 = domyślna i 1,0 = test skrajny; L/R = spojrzenie (−1, −0,25) / (1, 0,25))
Udział pikseli rozciągniętych (widok „Rozciągnięte piksele”, chroma > 25; L / R): siła 0,5: ref 4,7 / 3,4 %; r1-low 5,3 / 2,7; r2-low 5,0 / 2,9; r1-medium 5,7 / 4,0; r2-medium 5,8 / 3,7; r1-high 6,1 / 4,6; r2-high 6,4 / 4,1. Siła 1,0: ref 4,4 / 3,4; r1-low 6,2 / 4,6; r2-low 6,6 / 4,9; r1-medium 6,9 / 5,5; r2-medium 6,9 / 5,6; r1-high 7,5 / 6,5; r2-high 7,6 / 5,7.
- Mapy Flare to w praktyce „rzeźba z gliny” z wypalonym światłem, nie geometria: cień pod brodą i szyja są ciemne (= daleko), światło z lewej góry rozjaśnia jedną stronę twarzy. r1 bardziej (wygląda jak oświetlony render), r2 mniej (bardziej frontalne, bliżej głębi).
- Referencja właściciela: gładka, bez wypalonego światła, kołnierz najbliżej, twarz jasna, czysta sylwetka. W ruchu twarz obraca się jako bryła, włosy z przodu idą z twarzą, najmniej rozciągnięć; przy sile 1,0 zostaje drobne pęknięcie przy nasadzie nosa / prawym oku przy spojrzeniu w lewo i postrzępiony obrys włosów przy spojrzeniu w prawo.
- Flare low (r1, r2): najmniej artefaktów spośród Flare; przy 0,5 czyste, tylko cienki jasny szew na granicy prawego policzka i włosów przy spojrzeniu w lewo. Przy 1,0 nos rozszczepiony, prawe oko rozmazane, ciemny pionowy szew na prawym policzku.
- Flare medium: więcej „gumowania” nosa i ust; przy 1,0 rozmazane prawe oko i zagięcia brwi.
- Flare high: najwięcej detalu = najwięcej krawędzi: najwięcej rozciągnięć, rozdarte fragmenty oka przy 1,0, postrzępione obrysy włosów przy spojrzeniu w prawo, duchy kosmyków w odsłoniętym pasie.
- Halo: poszerzenie sylwetki 2 px usuwa pas obrysu zostający za włosami (porównane z 0 px na żywo: przy 0 px jasny kontur włosów zostaje w tle jako duch).
- Ranking: 1. referencja właściciela (prawdziwa głębia, najmniej rozciągnięć przy każdej sile, najczystsze krawędzie); 2. Flare r2-low (najmniej wypalonego światła z Flare, artefakty jak r1-low); 3. Flare r1-low; 4. r2-medium; 5. r1-medium; 6. r2-high; 7. r1-high. Różnice między low a medium/high widać dopiero od siły ~0,7; przy 0,5 wszystkie są używalne. Wniosek: „więcej detalu” w mapie z modelu obrazu szkodzi paralaksie (więcej fałszywych krawędzi), a wypalone światło psuje rzeźbę (cień = daleko).
- Najlepszy widok porównania (zrzuty `best-s50-{L,C,R}.png`): Ref (zip) | Flare r2-low | Flare r1-low przy sile 0,5.

### Testy
`dev/test-parallax-core.mjs` (21): dekoder vs nasze enkodery png16/RG16/gray8 (dokładnie co do 1/65535), wszystkie filtry, RGBA 8, szary+alfa 16, RGB 16, paleta, 1/2/4 bit, Adam7, dzielone IDAT, śmieci odrzucane; heurystyka i podpowiedź formatu; przycięcia; poszerzenie i filtry rangowe; kondycjonowanie (kanały, de-kwantyzacja tylko 8 bit, maska, płaska mapa); gamma/kontrast; limity przesunięcia (koło w pikselach na nie-kwadratowym obrazie); overscan; liczba kroków; normalne; współczynnik rozciągnięcia; szukanie promienia vs punkt stały prototypu; cienki element; wygładzanie niezależne od klatek; kołysanie; rozmiar płótna; ustawienia widoku; shader zgodny z testowaną matematyką; brak hostów sieciowych w `scripts/parallax/`. Wszystkie 26 `dev/test-*.mjs` exit 0; `node --check` nowych i zmienionych skryptów OK.

### Niezweryfikowane
- Lokalny Depth Anything w oknie (brak modelu w cache, bez pobierania). Czas klatki na DPR 2 / dużym oknie (mierzone przy DPR 1). Electron/Foundry desktop. Motyw jasny tylko przez ręczne klasy `themed theme-light` na oknie. Teksty pl na żywo (świat lane po angielsku).
- Nie commitowane: lang/en.json, lang/pl.json (zawierają też niezacommitowane klucze `AIIMG.Batches.Retry*` innego agenta). Bez nich okno pokazuje surowe klucze `AIIMG.Parallax.*` (kod nie ma zapasowych tekstów).

## W6-M: silnik generatywny wg testów map głębi właściciela (prompt, Sunburst low, rozmiar z proporcji, przykład stylu)

Wejście (testy właściciela, 2026-11-18): najlepszy wynik dał prompt właściciela na `gpt-image-2.6-sunburst` (sync, quality low): korelacja z mapą wzorcową 0,91-0,96, przeciek światła z portretu ~0 (Flare 0,4-0,7). Flare 2.6 i 2.5 (Batch) gorsze; medium/high bez zysku względem low. Warunki: portret wysyłany ≤ 512 px, wyjście 1024×1024 (kwadrat) i 720×1280 (9:16). Drugi obraz jako „przykład stylu” zmieniał niewiele.

- `scripts/depth-settings.mjs`: schemat `cfg.depth` v3. `GEN_PROMPT_DEFAULT` = prompt właściciela dosłownie (LF); stary w `GEN_PROMPT_DEFAULT_V2`. Domyślne `gen`: openai / `gpt-image-2.6-sunburst` / `low`, nowe `maxLong: 1280` (zakres 1024-2048, krok 16) i `styleRef: ""` (wyłączone). Migracja v2 -> v3 w `normalizeDepth` (zapis bez `v` = stary): TYLKO nietknięty stary prompt jest podmieniany; jeśli cały blok był nietknięty (stary prompt + openai + Flare 2.6 + medium), także model i jakość idą na Sunburst/low. Własny prompt, wybrany model/jakość, inny dostawca i zapis v3 zostają. `cleanStylePath`: ścieżka Data albo http(s); data:/blob:/javascript:/file:, znaki sterujące i > 1024 znaki -> "".
- `scripts/depth/generative.mjs`: `genOutputSize` = ok. 1 MP w proporcjach źródła, dłuższy bok ≤ `maxLong`, boki ×16, potem reguły modelu (`fitSizeFor`: OpenAI ≥ 655 360 px, < 3:1; minimum pikseli wygrywa z limitem przy bardzo wąskich obrazach i przy 9:16 z limitem 1024). Kwadrat 1024×1024, 9:16 720×1280, 16:9 1280×720, 2:3 832×1248. Nieznany model OpenAI -> Sunburst 2.6, nieznana jakość -> low. Przykład stylu: drugi obraz (`extraRefs [źródło, styl]`, oba purpose `max` ≤ 512 px), prompt = prefiks właściciela + pusta linia + prompt głębi; szacunek liczy 2 referencje (`estimate(cfg, refCount)`, tokeny obu, rozmiar wysyłanego stylu w potwierdzeniu). Potwierdzenie przed każdym płatnym wywołaniem bez zmian.
- `scripts/depth/run.mjs`: wczytuje `gen.styleRef` przed szacunkiem (błąd -> `code: "styleRef"`, bez wywołania); sidecar `_depth.json` zapisuje `generated` (rozmiar wyjścia) i `styleRef`.
- UI: `templates/config.hbs` + `scripts/config-app.mjs` (zakładka Głębia, silnik generatywny): pole „Najdłuższy bok wyniku”, „Przykład stylu” (tekst + Wybierz z FilePickerem + Wyczyść), przycisk „Przywróć domyślny prompt” (gdy prompt różni się od domyślnego), textarea 10 wierszy; szacunek w ustawieniach liczy styl jako drugi obraz 1024². `depth-app.mjs`: linia ustawień pokazuje przykład stylu, potwierdzenie ma wiersz o nim. Lang en/pl +11 kluczy każdy, bez kolizji.
- Żaden przykładowy obraz nie jest w repo (portrety i mapy z testów to prywatna grafika właściciela).
- Testy: nowy `dev/test-depth-gen-tuning.mjs` (11: prompt dosłownie, domyślne model/jakość, migracja i czego nie rusza, rozmiary kwadrat/9:16/16:9/2:3 + przegląd proporcji i limitów, przykład stylu: domyślnie wyłączony, czyszczenie ścieżki, prefiks, szacunek, kolejność referencji i jedno żądanie z dwoma obrazami przez prawdziwy kod dostawcy z podmienionym fetch, wymagane potwierdzenie, okablowanie run.mjs). `test-depth-settings.mjs` i `test-depth-gen.mjs` dostosowane do nowych domyślnych (schemat 3, Sunburst/low, nowy prompt).
- Niezweryfikowane: żadnego płatnego wywołania (wyniki jakości to testy właściciela, nie nasze); okno ustawień i okno głębi na żywo (bez przeglądarki; szablon skompilowany Handlebarsem z instalacji Foundry); czy OpenAI przyjmuje dokładnie 720×1280 dla Sunburst 2.6 (wg reguł z przewodnika i testu właściciela tak); prawdziwe tokeny wejścia przy dwóch referencjach.

## W6-N: głębia i paralaksa na PORTRETACH aktorów (karta postaci) + wspólne API mapy głębi (dla tokenów)

Decyzja właściciela: «wdróż głębie i paralaksę na tokenach i na portretach». Tu tylko portrety; tokeny robi kolejny agent na wspólnym API poniżej. Masowe generowanie dla wszystkich aktorów: poza zakresem.

### Wspólne API: obraz -> mapa głębi (`scripts/depth/depth-index.mjs`)
- Jedno pytanie: ścieżka obrazu -> `{image, depth, format, mask, sidecar, source}` albo `null`. Klucz = znormalizowana ścieżka Data (`normalizeImagePath`: bez `?query`/`#`, bez wiodącego `/`, `\` -> `/`, dekodowane `%20`, ten sam origin i ROUTE_PREFIX ucięte; data:/blob: = brak).
- Skąd: (1) indeks świata (ukryte ustawienie świata `depthIndex`; czyta każdy, pisze MG): każdy zakończony przebieg „Dodaj głębię” (`run.mjs`) zapisuje `obraz -> mapa` z prawdziwą ścieżką i formatem; (2) MG i użytkownicy z FILES_BROWSE, gdy indeks nie zna obrazu: lista katalogu przez `FilePicker.browse` (gniazdo, bez HTTP 404; jedna lista na katalog, cache 30 s, wspólna dla równoległych zapytań); MG dopisuje znalezione mapy do indeksu (starsze przebiegi W6-I; wsadowo); (3) gracze widzą tylko to, co zna indeks; zmiana indeksu (onChange) czyści cache na każdym kliencie i otwarte karty same się odświeżają.
- Cache: wynik pozytywny do zmiany indeksu; „brak mapy” 30 s dla przeglądających, dla graczy do zmiany indeksu. `reportMissing` (mapa nie dała się wczytać): MG kasuje wpis.
- Zapis ustawienia jako LISTA `{v:1, list:[{k, d, f, m, s, t}]}`, nie obiekt z kluczami-ścieżkami: Foundry rozwija klucze z kropkami w wartości ustawienia (`a/hero.webp` -> `{"a/hero": {webp}}`); zobaczone na żywo na lane 8 i poprawione, test odtwarza rozwinięcie. Maks. 2000 wpisów (najstarsze wypadają).
- Dla agenta tokenów (każdy klient: `game.modules.get("moinens-ai-gen").api.depthMaps`, albo import `depthIndex` z `scripts/depth/depth-index.mjs`):
  - `lookup(src) -> Promise<info|null>` (nigdy nie rzuca), `peek(src) -> info|null|undefined` (bez I/O), `keyOf(src)`, `pathsFor(src)` (`{dir, base, writable, depth, mask, meta}`, ta sama reguła nazw co zapis), `onChange(fn(keys|null)) -> unsubscribe`, `entries()`, `stats()`, `invalidate(src?)`, `reportMissing(src)`, `load(info) -> Promise<{D, mask, w, h, bits, format, meta, path}>` (Float32 0..1, 1 = blisko; bez `_depth.json`, gdy `info.sidecar` = false); tylko MG: `remember(src, {depth, format?, mask?, sidecar?})`, `forget(src)`.
  - Mapę dla shadera przygotowuje `conditionDepth` z `scripts/parallax/parallax-core.mjs` (RGBA: głębia, rozmyta głębia, maska, tło). Token rysuje PIXI (kontekst Foundry), więc renderer WebGL2 portretów nie jest współdzielony z tokenami; wspólne są: indeks, nazwy plików, wczytywanie, kondycjonowanie i matematyka (`offsetFor`, `overscanFor`, `stepsFor`, shader `FS` w `parallax-gl.mjs`).

### Portret na karcie (`scripts/parallax/portrait.mjs`, czyste części w `portrait-core.mjs`)
- Hooki ogólne (`renderApplicationV2` + `DocumentSheetV2` aktora, `renderDocumentSheet` dla v1; `closeApplicationV2` / `closeDocumentSheet`). Nic w systemie ani w invincible-plus-ultra nie jest edytowane. `<img>` portretu: `img[data-edit="img"]`, `img.profile-img`, ... albo dowolny `<img>` (największy, poza nagłówkiem okna), ale tylko taki, który naprawdę pokazuje `actor.img` (porównanie znormalizowanych ścieżek). Brak takiego `<img>` / brak mapy / funkcja wyłączona: nic nie powstaje (żadnego płótna, nasłuchu, kontekstu).
- Jeden kontekst WebGL2 na wszystkie karty: odłączone płótno + ten sam `ParallaxRenderer` i shader co okno paralaksy (W6-L); każdy portret ma własną teksturę obrazu i mapy (klucze `pi<n>`/`pd<n>`) i rysuje się po kolei; klatka kopiowana `drawImage` do małego płótna 2D nałożonego na `<img>` (`pointer-events: none`, z-index 1, pod przyciskami modułu z-index 5; kliknięcie / edytor obrazu działa jak wcześniej). Ostatni widok zamknięty = kontekst zniszczony.
- Położenie: obszar faktycznie widocznego obrazu = prostokąt `object-fit`/`object-position` w content-boxie `<img>` (po jego transformacji, np. `scale(1.07)` plus-ultra), przycięty przez przodków z `overflow` innym niż visible i przez okno. Dzięki temu ramka plus-ultra (`overflow: hidden`) przycina płótno, choć płótno w niej nie jest zawierane. Przeliczane w każdej rysowanej klatce oraz na Resize/Intersection/Mutation (styl okna: przesuwanie, zmienne CSS plus-ultra) i scroll.
- Ruch: spojrzenie z kursora nad kartą względem obrazu (środek 0, krawędź 1, dalej pełne wychylenie w stronę kursora), wygładzanie jak w oknie; po wyjściu kursora powrót do środka. Pętla klatek TYLKO gdy coś się rusza (kursor, powrót, zmiana układu przez 450 ms); w spoczynku stoi (0 klatek). Pauza: karta zminimalizowana, portret poza ekranem / na ukrytej zakładce (IntersectionObserver), karta przeglądarki ukryta.
- Ustawienia widoku z `cfg.depth.parallax` typu (siła, światło, rim), ale bez kołysania, pyłu i winiety (kołysanie i pył wymagałyby wiecznej pętli; winieta zmieniałaby brzegi obrazu). Światło i rim rosną z wychyleniem (0 w spoczynku). Overscan W6-L zostaje, więc w spoczynku obraz jest powiększony o ok. 2 × 1,8% (siła 0,5) względem płaskiego `<img>`.
- Wyłączanie: ustawienie świata `portraitParallax` (MG, domyślnie wł., „Paralaksa głębi na portretach aktorów”); `prefers-reduced-motion: reduce` = brak efektu; brak WebGL2 = brak efektu; strażnik klatek (`createFrameGuard`: po 20 klatkach rozgrzewki, okno 90 klatek rysowanych pod rząd; mediana odstępu > 55 ms albo średni czas CPU rysowania > 8 ms) wyłącza efekt na tej stronie do przeładowania + jedno powiadomienie. Utrata kontekstu = odtworzenie i ponowne wgranie.
- MG: w kontrolkach nagłówka karty aktora „Generuj głębię (portret)” (`getHeaderControlsApplicationV2`; v1: `getActorSheetHeaderButtons`) otwiera istniejące okno „Dodaj głębię” na `actor.img` z typem aktora; szacunek + potwierdzenie przed każdym płatnym wywołaniem bez zmian (ten sam przebieg). Kontrolka jest zawsze dla MG przy prawdziwym obrazie (nie zależy od „włącz dla typu”, jak przycisk W6-I przy różdżce). Wynik trafia do indeksu i otwarte karty wszystkich klientów pokazują efekt bez przeładowania.
- `api.parallax.portraits`: `status()`, `refresh()`, `resume()` (po strażniku), `setView(partial)`, `drawNow(look?)`, `benchmark(frames?)`.

### Poprawki przy okazji (znalezione na żywo)
- `run.mjs` wgrywa mapę z `skipOptimize: true`: Media Optimizer (Local), gdy aktywny, zamieniał 16-bitowy `_depth.png` na 8-bitowy stratny `_depth.webp` (inna nazwa = wyszukiwanie po nazwie by go nie znalazło). Zobaczone na lane 8 przy wgrywaniu mapy testowej.
- `run.mjs`: serwer nie nadpisuje plików nie-mediów, więc drugi przebieg na tym samym obrazie rzucał „Upload failed” na `_depth.json` PO zapisaniu mapy. Teraz notatka `metaKept` (stary sidecar zostaje), przebieg się kończy, a indeks ma prawdziwy format (ładowarki wolą format z indeksu niż ze starego sidecara).
- `parallax-load.mjs`: `loadDepth({sidecar:false})` nie pyta o `_depth.json`; `loadPortrait({maxSide})` zmniejsza teksturę portretu (ok. 1,5 × piksele urządzenia, 256..1024).
- `parallax-gl.mjs`: tekstury obrazu po kluczu (panel może wskazać `image`), opcjonalne `alphaOut` (przezroczystość portretu PNG/WebP); okno W6-L bez zmian (nie podaje `alphaOut` = nieprzezroczyste jak dotąd). Przycisk W6-L „Pokaż paralaksę” szuka mapy przez indeks.

### Testy
- Nowy `dev/test-portrait-parallax.mjs` (22): klucze ścieżek, kandydaci, czyszczenie indeksu (śmieci, `__proto__`, limit), forma zapisu odporna na rozwijanie kropek, gracz bez listy katalogu (tylko indeks; widzi mapę po zapisie MG), MG z listą + dopisanie do indeksu jednym zapisem + jedna lista na katalog, przeglądający nie-MG nie pisze, wygasanie „brak mapy”, foldery spoza zapisu (`ai-image-gen/_depth`), remember/forget/reportMissing, scalanie z równoległym zapisem, brak wyjątków; `object-fit`/`object-position`, umieszczenie z przycięciem, piksele panelu, spojrzenie z kursora, ustawienia widoku portretu, rozmiar tekstury, strażnik klatek, porównanie src; okablowanie (ustawienia, hooki, `run.mjs`, jeden kontekst, okno bez `alphaOut`, `skipOptimize`, klucze lang en/pl, brak własnych wywołań sieci).
- Wszystkie 28 `dev/test-*.mjs` exit 0 (w tym `test-lang-expand.mjs`: brak kolizji, klucze en/pl są); `node --check` zmienionych plików OK.

### Na żywo (lane 8, `http://127.0.0.1:30008`, panel przeglądarki Claude (ukryty), RTX 3070 Ti / ANGLE D3D11, świat invincible z plus-ultra; potem pliki testowe skasowane, `lane8.ps1 restore`, slot oddany)
- Moduł włączony na czas testu (stary `ai-image-gen` wyłączony w konfiguracji świata, inaczej moduł śpi). Obraz testowy = kopia portretu z `invincible-core` w `ai-image-gen/_tests/w6n/hero.webp` + syntetyczna mapa png16 (elipsy) BEZ wpisu w indeksie; aktor testowy.
- MG: lookup znalazł mapę listą katalogu i dopisał ją do indeksu (po poprawce formy zapisu); karta (zakładka Portrait plus-ultra): płótno za `<img>` w ramce `isp-px-frame`, przycięte do ramki (354×474 przy `<img>` 390×507 ze `scale(1.07)` i ramką 3 px). Przy sile 0 obraz z płótna leży na `<img>` (najlepsze dopasowanie bez przesunięcia; skala 0,99 względem referencji liczonej bez ramki 3 px = zgodnie z content-boxem); różnica L/P przy pełnym wychyleniu 24 (średnio na kanał, premultiplied), spoczynek vs `<img>` 10,7 (overscan); przezroczystość portretu zachowana (115 tys. pikseli z alfą < 250).
- Pętla: ukryty panel nie daje `requestAnimationFrame` (0/s), więc pętlę sprawdzono z podmienionym rAF (setTimeout 16 ms): kursor przy prawej krawędzi -> spojrzenie 0,56 / 0,81 / 0,93 / 0,97 / 0,99 co 150 ms, potem pętla staje sama (kursor nadal nad kartą); wyjście kursora -> powrót do 0 i stop; 0 rysowań w bezczynności; średni czas CPU rysowania 0,31 ms. Strażnik: rAF co 80 ms + ruch kursora -> po ~3 s „bad” (mediana 58 ms), widok i płótno usunięte, kontekst zniszczony, powiadomienie (en).
- Zamknięcie karty: 0 widoków, kontekst zniszczony. Re-render (zmiana nazwy aktora): nowy `<img>`, ten sam widok przepięty, 1 płótno. Zmiana obrazu na inny bez mapy: widok i płótno znikają; powrót: wracają. Ustawienie wył./wł.: płótno znika / wraca. Aktor bez mapy: 0 płócien, brak kontekstu. Kontrolka nagłówka (MG) otwiera okno głębi z `path` portretu i typem `invincible.Actor.superhero` (bez uruchamiania).
- Test Gracz 1 (PLAYER, bez FILES_BROWSE, aktor OBSERVER): efekt jest (z indeksu: 0 list katalogu, 0 zapisów), brak kontrolki „Generuj głębię”, api gracza: `parallax` + `depthMaps` bez `remember`/`forget`; żadnego żądania `_depth.json` ani 404 z modułu (jedyny 404 na stronie: `moinen-maps/build.json`).
- `benchmark` (draw + `readPixels`, w ukrytym panelu): śr. 7 ms, p95 38 ms; bez czekania na GPU koszt CPU ~0-0,4 ms. Liczby z ukrytego panelu są niewiarygodne (W6-L mierzył okno 0,16 ms); prawdziwy koszt GPU na widocznej karcie niezmierzony.

### Niezweryfikowane
- Płynny ruch w widocznym panelu / prawdziwym Foundry (rAF w ukrytym panelu nie działa; pętla sprawdzona tylko z podmienionym rAF), koszt GPU klatki na widocznej karcie, DPR 2.
- `prefers-reduced-motion` na żywo (tylko kod: sprawdzenie przy każdym attach + nasłuch zmiany), utrata/odtworzenie kontekstu, karta odczepiona do osobnego okna (v14 detach), arkusze v1, inne systemy, motyw jasny.
- Prawdziwy przebieg „Dodaj głębię” z kontrolki (bez pobierania modeli i bez płatnych wywołań); zapis do indeksu przez `run.mjs` sprawdzony tylko testem okablowania (na żywo indeks pisał lookup MG).
- Teksty pl na żywo (świat lane po angielsku). Kolizja nazw w `ai-image-gen/_depth/` dla dwóch obrazów o tej samej nazwie z różnych folderów systemów/modułów (stara reguła `depthPathsFor`, nie zmieniana): indeks trzyma prawdziwą ścieżkę, ale druga mapa nadpisze plik pierwszej.

## W6-O: głębia i paralaksa na TOKENACH (scena) na wspólnym API mapy głębi

Decyzja właściciela: «wdróż głębie i paralaksę na tokenach». Szczegóły poniżej to domyślne wybory agenta (do zmiany przez właściciela; zaznaczone w „Wybory”). Masowe generowanie: poza zakresem.

### Pliki
- Nowe: `scripts/parallax/token-core.mjs` (czyste: przełączniki, nieobsługiwane tokeny, spojrzenie od kursora / z położenia na ekranie, przesunięcie uv dla dowolnej transformacji tokenu, siła, rozmiar tekstury głębi, pakowanie half-float, GLSL filtra), `scripts/parallax/token-parallax.mjs` (Foundry/PIXI: filtr, widoki tokenów, wspólne tekstury głębi, pętla, strażnik, hooki, przycisk HUD, pola w konfiguracji sceny i tokenu, `api.parallax.tokens`), `dev/test-token-parallax.mjs` (14).
- Zmienione: `scripts/settings.mjs` (`registerTokenSettings`), `scripts/sheet-button.mjs` (`registerTokenParallax` w init), `scripts/parallax/entry.mjs` (`api.parallax.tokens`), `lang/en.json` + `lang/pl.json` (+17 kluczy `AIIMG.TokenParallax.*` każdy; bez kolizji). Wersja i `module.json` bez zmian.

### Jak działa
- Mapa: `depthIndex.lookup(token.document.texture.src)` (W6-N). Mapa zrobiona dla portretu aktora działa sama, gdy token pokazuje ten sam plik. Token bez mapy: nic (brak filtra, brak pracy).
- Filtr PIXI 7 na `token.mesh` (PrimarySpriteMesh w grupie primary, kontekst Foundry; renderer WebGL2 portretów NIE jest używany). Wierzchołki jak `SpriteMaskFilter`: `calculateSpriteMatrix` mapuje wejście filtra na uv tekstury tokenu (dowolna skala, lustro, obrót, anchor, zoom). Fragment = port szukania promienia z okna (W6-L: kroki od płaszczyzny bliskiej + 6 bisekcji + wypełnianie dziur od dalszej strony krawędzi), w GLSL ES 1.0; kolor czytany z WEJŚCIA filtra (token tak, jak go narysował Foundry: tint, alfa, inne efekty). Alfa wyjścia = alfa wejścia w tym pikselu, więc sylwetka, przezroczystość, obrys, obszar kliknięcia, zaznaczenie, celowanie i przebieg „void” (ERASE) się nie zmieniają; zmieniają się tylko kolory w środku. Bez overscanu: w spoczynku token wygląda dokładnie jak bez modułu (filtr wyłączony, `enabled = false`).
- Kierunek: przesunięcie liczone na ekranie (warstwy idą w stronę kursora), przeniesione do uv przez odwrotność liniowej części `worldTransform` (`uvOffset`); |przesunięcie| = siła × 6% krótszego boku tokenu na ekranie.
- Napęd (ustawienie świata `tokenParallaxDrive`): `pointer` (domyślny) = kursor nad planszą; token przechyla się w stronę kursora (pełne wychylenie 1,25 × pół tokenu od środka), efekt gaśnie między 1 a 2,5 rozmiaru tokenu od kursora, więc włączony filtr ma tylko kilka tokenów przy kursorze. Wygładzanie jak w oknie (`easeToward`, 0,12 s). Pętla = callback tickera `canvas.app.ticker`, tylko gdy spojrzenia się ruszają; po ustaleniu się zdejmowana (0 pracy w spoczynku). Kursor poza planszą (HUD, okna, poza stroną) = powrót do płaskiego. `camera` = położenie tokenu na ekranie (środek ekranu płasko, pół krótszego boku = pełne); liczone w `apply()` filtra, więc przesuwanie widoku porusza warstwy bez pętli; w tym trybie filtr jest stale włączony na każdym tokenie z mapą (droższy).
- Przełączniki: ustawienie świata `tokenParallax` (domyślnie wł.; wył. = nigdzie nic), flaga sceny `flags.moinens-ai-gen.tokenParallax` (domyślnie wył.; pole „Paralaksa głębi na tokenach” na karcie Podstawy w konfiguracji sceny, tylko MG), flaga tokenu („” = jak scena / „on” / „off”; lista w zakładce Wygląd konfiguracji tokenu, tylko MG). Siła: `tokenParallaxStrength` (0,1-1, krok 0,05, domyślnie 0,5).
- Pomijane bez komunikatu: tokeny wideo (rozszerzenie albo źródło wideo Foundry), dynamiczny pierścień tokenu (shader pierścienia skaluje obraz w meshu: mapa by nie pasowała), podglądy (przeciąganie, podgląd konfiguracji), SVG / brak obrazu, `prefers-reduced-motion: reduce`.
- Inne filtry: nasz idzie pierwszy (na surowy mesh), cudze i Foundry (niewidzialność, przejście tekstury) zostają. Gdy inny moduł podmieni tablicę `mesh.filters` bez naszego, `refreshToken` dokłada go z powrotem na początek.
- Strażnik (`createFrameGuard` z portretów): tylko gdy efekt się animuje (ruch spojrzeń albo przesuwanie widoku w trybie camera) i jakiś filtr jest włączony; mediana odstępu klatek > max(55 ms, 1600/maxFPS) przez 90 klatek po rozgrzewce 20 = efekt wyłączony na tej stronie do przeładowania + jedno powiadomienie (`AIIMG.TokenParallax.Slow`). `api.parallax.tokens.resume()` włącza z powrotem.
- Tekstury głębi: jedna na plik mapy (RGBA16F z `conditionDepth`, dłuższy bok ≤ 512 px, bez mipmap), wspólna dla wszystkich tokenów z tym obrazem (licznik referencji); zniszczona 10 s po odejściu ostatniego tokenu, a przy `canvasTearDown` (zmiana sceny) od razu. Mapa nie do wczytania (404/403) -> `reportMissing`.
- Sprzątanie: `destroyToken` (usunięcie, przerysowanie), `refreshToken` (nowy mesh, inna tekstura, zmiana przełącznika), `updateToken` (flaga, `texture.src`, `ring`), `updateScene` (flaga sceny), zmiana indeksu (`depthIndex.onChange`) i ustawień = ponowne sprawdzenie wszystkich tokenów sceny.
- MG: przycisk w HUD tokenu („Generuj głębię (obraz tokenu)”, prawa kolumna, ikona warstw) otwiera istniejące okno „Dodaj głębię” na `token.document.texture.src` z typem aktora tokenu; szacunek + potwierdzenie przed każdym płatnym wywołaniem bez zmian (ten sam przebieg, nic nie startuje samo). Gotowa mapa trafia do indeksu i tokeny wszystkich klientów ją podejmują.
- `api.parallax.tokens`: `status()`, `refresh()`, `resume()`, `setPointer(p|null)`, `stepNow(n, dt)` (sprawdzenia w dławionej karcie), `whyNot(token)`.

### Wybory (domyślne agenta, do potwierdzenia)
- Flaga tokenu „on” włącza efekt także na scenie z wyłączonym przełącznikiem (wyłączone ustawienie świata wygrywa zawsze).
- Bez światła, rim, pyłu i winiety na tokenach (tylko paralaksa); bez overscanu (token w spoczynku 1:1).
- Promień działania kursora 1-2,5 rozmiaru tokenu; siła 0,5.
- Tokeny z dynamicznym pierścieniem pomijane (zamiast dopasowania mapy do skali podmiotu pierścienia).
- Konfiguracja prototypu tokenu nie ma pola (flaga ustawiana na tokenie na scenie).

### Testy
- Nowy `dev/test-token-parallax.mjs` (14): przełączniki, powody pominięcia, spojrzenie od kursora (kierunek, pełne przy zasięgu, gaśnięcie monotoniczne, płasko daleko), spojrzenie z ekranu, `uvOffset` = `offsetFor` okna dla tokenu bez obrotu przy każdym zoomie oraz kierunek i długość na ekranie przy skali / lustrze / obrocie, przypadki zdegenerowane, siła, rozmiar tekstury, half-float (dokładnie na siatce 1/1024, błąd ≤ 2^-11, wartości specjalne), spoczynek = filtr wyłączony, GLSL (atrybuty filtra legacy, tylko GLSL ES 1.0, fragmenty identyczne z shaderem okna, alfa wyjścia = alfa wejścia, odczyt tylko przez `inputClamp`), szukanie promienia przy zerowym przesunięciu = tożsamość, okablowanie (ustawienia, hooki, zniszczenie tekstur przy zmianie sceny, HUD -> okno głębi tylko dla MG, brak własnych wywołań sieci / generacji / pętli generowania), klucze lang en/pl.
- Wszystkie 29 `dev/test-*.mjs` exit 0 (w tym `test-lang-expand.mjs`: brak kolizji, 0 brakujących kluczy); `node --check` nowych i zmienionych plików OK.

### Na żywo (lane 8, `http://127.0.0.1:30008`, panel przeglądarki Claude (ukryty: brak `requestAnimationFrame`, ticker pchany ręcznie `canvas.app.ticker.update`), świat invincible, scena The Warehouse; potem pliki testowe skasowane, `lane8.ps1 restore`, slot oddany)
- Moduł włączony w konfiguracji świata na czas testu. Mapa testowa: syntetyczna png16 (alfa obrazu × elipsa) dla `modules/invincible-core/assets/tokens/omniman.webp`, wgrana do `ai-image-gen/_tests/w6o/` (`skipOptimize`; bez niego Media Optimizer znów zrobił z niej `.webp`) i zapisana w indeksie `remember`.
- Flaga sceny wył.: 0 widoków, `whyNot` = „off”. Wł.: 1 widok, filtr na meshu, 1 wczytanie mapy. Shader kompiluje się, `gl.getError()` = 0.
- Render samego meshu do RenderTexture (bez szumu sceny): alfa z filtrem vs bez filtra różni się maks. o 1/255 (zaokrąglenie) przy spojrzeniu (1, 0) i (−0,7, 0,7); filtr włączony przy spojrzeniu 0 = tożsamość (maks. 1/255); kolor w nieprzezroczystej części średnio 11,7/255, maks. 190 (krawędzie postaci). Obraz obok siebie (spoczynek / kursor z prawej / różnica, tylko scratchpad, nie w repo): postać i peleryna przesunięte, okrągła ramka tokenu nietknięta, bez rozdarć.
- 50 dodatkowych tokenów tego samego obrazu: 51 widoków, JEDNA tekstura głębi (refs 51, 1 wczytanie). Tryb kursora (zasięg po strojeniu 1-2,5): 16 z 41 tokenów ułożonych ciasno co 1 pole ma włączony filtr przy kursorze; po wyjściu kursora 0 włączonych, pętla stoi. Koszt (ukryty panel, liczby bardzo zaszumione): 50 meshy 88 px do RenderTexture + `readPixels`, minimum 0,2-0,3 ms bez filtrów vs 1,6-2 ms z 50 włączonymi filtrami; mediany 1-7 ms vs 31-48 ms (dławienie panelu). Prawdziwy czas klatki w widocznej karcie niezmierzony.
- Inne filtry: `ColorMatrixFilter` dołożony po naszym zostaje; tablica podmieniona bez naszego -> nasz wraca na początek; niewidzialność Foundry działa obok (wyłączenie statusu = Foundry sam ustawia swój filtr na `enabled = false`, to zachowanie Foundry). Render bez błędów GL.
- Flaga tokenu „off” -> filtr zdjęty (`whyNot` = „off”), „jak scena” -> wraca. Konfiguracja tokenu: lista w zakładce `appearance` (3 opcje), zapis formularzem ustawia flagę i zdejmuje filtr, ponowny render = jedno pole. Konfiguracja sceny: pole w zakładce `basics`; odznaczenie i zapis -> 0 widoków, żaden mesh bez naszego filtra, tekstura w „releasing”; ponowne włączenie -> 41 widoków.
- Usunięcie 10 tokenów: 10 widoków mniej, refs 51 -> 41. Zmiana sceny (Core Rules): 0 widoków, tekstura zniszczona (`depthDestroyed` 1); powrót: 41 widoków, nowe wczytanie.
- HUD MG: przycisk w `col right`, podpowiedź „Generate depth (token image)”; klik otwiera okno głębi z `path` obrazu tokenu i typem `invincible.Actor.superhero` (nic nie uruchomione, zamknięte).
- Strażnik: ruch kursora + klatki co 80 ms -> „bad” (mediana 58,9 ms), wszystkie filtry zdjęte, jedno powiadomienie (en).
- Test Gracz 1 (PLAYER, bez FILES_BROWSE): 41 widoków gotowych z indeksu (0 list katalogu, 0 zapisów), brak `remember`/`forget` w api gracza.

### Niezweryfikowane
- Płynność i prawdziwy czas klatki w widocznej karcie / prawdziwym Foundry (ukryty panel: rAF nie działa, ticker pchany ręcznie, liczby czasu zaszumione); DPR 2; słabszy GPU.
- Wygląd na prawdziwej mapie modułu (tylko mapa syntetyczna); tryb `camera` tylko kodem i testami (nie oglądany na żywo); `prefers-reduced-motion` na żywo (tylko kod); tokeny wideo i z pierścieniem na żywo (tylko testy `unsupportedReason`); mgła/wizja na scenie z wizją tokenów oglądane tylko pośrednio (alfa nietknięta, render bez błędów), nie wzrokowo; moduł pixel-vfx razem z filtrem (sprawdzony tylko cudzy `ColorMatrixFilter`).
- Teksty pl na żywo (świat lane po angielsku); przycisk HUD gracza (tylko kod: MG).

## W6-P: oddech, światło i pył w paralaksie PORTRETÓW i TOKENÓW

Zlecenie: trzy opcje do wyboru przez użytkownika („oddech” = powolne, drobne kołysanie w spoczynku, „światło” = cieniowanie z normalnych głębi + rim za przechyleniem, „pył” = drobiny w warstwach głębi), osobno dla portretów i tokenów. Wersja i `module.json` bez zmian.

### Pliki
- Nowe: `scripts/parallax/parallax-fx.mjs` (czyste: schemat i normalizacja ustawień, domyślne, reguła ograniczenia ruchu, spojrzenie oddechu, łączenie z kursorem, limit animowanych tokenów, skala pyłu, wspólny GLSL), `dev/test-parallax-fx.mjs` (14).
- Zmienione: `parallax-gl.mjs` (shader okna bierze pył i światło/rim z `GLSL_FX`; matematyka bez zmian, okno podaje skalę 1), `token-core.mjs` (filtr tokenu dołącza TEN SAM tekst `GLSL_FX`, nowe uniformy `uLook uLight uRim uRelief uDust uDustScale uTime`), `portrait.mjs`, `token-parallax.mjs`, `lang/en.json` + `lang/pl.json` (+24 klucze `AIIMG.ParallaxFx.*` każdy, bez kolizji), `dev/test-migrate-id.mjs` (reguła W5-F „żadnych ustawień klienta w oknie ustawień” ma teraz wyjątek: dokładnie te 12 opcji W6-P).

### Ustawienia (Configure Settings, zaraz pod istniejącymi ustawieniami paralaksy)
- 12 ustawień KLIENTA (`portraitFx*`, `tokenFx*`: Breath, BreathStrength, Light, LightStrength, Dust, DustStrength). Klient, bo to preferencja widza i koszt jego GPU; MG nadal decyduje przełącznikami świata/sceny/tokenu, czy paralaksa w ogóle jest. Klucze bez kropek (żeby rozwijanie kluczy nie zderzyło `portraitParallax` z `portraitParallax.x`); zapis formularzem sprawdzony na żywo.
- Domyślne: portrety światło wł. (mnożnik 1 = światło/rim z ustawień głębi typu, jak przed W6-P), oddech i pył wył.; tokeny wszystko wył. Zakresy: siła oddechu 0,1-1 (domyślnie 0,5), światło = mnożnik 0,25-1,5 (portret 1, token 0,6 × bazowe 0,6/0,5), pył 0,1-1 (0,4). Etykiety „Paralaksa portretów: …” / „Paralaksa tokenów: …”; podpowiedzi tokenów mówią wprost, że oddech i pył stale kosztują GPU i że animuje się najwyżej 12 tokenów.

### Jak działa
- Oddech: spojrzenie = wolna, gładka figura (sumy sinusów, okresy ok. 7,5 s i 11 s, głównie pionowo), amplituda siła × 0,2 pełnego wychylenia kursora; bez przycinania do koła (przycięcie dawało załamania ruchu, złapane testem drugiej różnicy). Kursor blisko wygrywa płynnie (`withBreath`). Wygładzanie jak dotąd (`easeToward`). Wyłączenie = powrót do środka i pętla staje.
- Światło: wspólna `fxLightRim` (kod okna 1:1); rośnie z wychyleniem (0 w spoczynku, więc token w spoczynku bez oddechu zostaje bez filtra). Token: kierunek światła przeniesiony do przestrzeni tekstury tokenu (jak przesunięcie uv, więc lustro i obrót działają), normalne z lekko rozmytej kopii głębi (kanał G, `normalBlurPx: 2`; kanał R = głębia bez zmian).
- Pył: wspólne `fxDust` (trzy płaszczyzny jak w oknie). Portret: we współrzędnych panelu, zapisywany z alfą portretu, więc tylko wewnątrz obrazu. Token: we współrzędnych tekstury tokenu, kolor dodany przed pomnożeniem przez alfę WEJŚCIA i obcięty do 0..1; piksele przezroczyste wracają przed czymkolwiek. Czyli pył na tokenie JEST zrobiony i nic nie rysuje poza tokenem, ale widać go tylko na nieprzezroczystych pikselach tokenu (nie w pustych rogach PNG). Skala komórek z rozmiaru tokenu na ekranie (0,3-1,5), żeby drobiny nie były mniejsze niż piksel.
- Alfa: w filtrze tokenu jedyne wyjścia to `gl_FragColor = orig` i `vec4(rgb * a, a)` z `a = orig.a` (test). Wszystkie opcje wył. = te same gałęzie co W6-O (uniformy 0), filtr włączany jak dotąd.
- Pętle: portret: przy oddechu/pyle pętla rAF trwa w spoczynku, ale rysuje najwyżej co 33 ms (gdy kursor daleko i nic się nie zmienia); pauza jak dotąd (karta zminimalizowana, portret poza ekranem / na ukrytej zakładce, karta przeglądarki ukryta). Strażnik klatek liczy też klatki pętli spoczynkowej. Tokeny: callback tickera trwa, dopóki jest choć jeden animowany token; zegar oddechu/pyłu przesuwa się najwyżej co 33 ms; co 250 ms wybór tokenów do animacji (`pickAnimated`: tylko na ekranie i `visible`, najbliżej kursora, bez kursora najbliżej środka ekranu, maks. `MAX_ANIMATED_TOKENS` = 12 w `parallax-fx.mjs`); pozostałe zachowują się jak w W6-O. Strażnik tokenów słucha także w czasie animacji spoczynkowej.
- Uczciwie o koszcie tokenów: filtr animowanego tokenu jest włączony, a Foundry renderuje płótno co klatkę, więc GPU płaci za te (≤ 12) filtry przy każdej klatce sceny niezależnie od limitu 30 kl./s (limit oszczędza tylko CPU i tempo zmian obrazu). Na portretach limit realnie zmniejsza liczbę rysowań.
- `prefers-reduced-motion: reduce`: reguła `effectiveFx` wyłącza oddech i pył (światło zostaje), ale portrety i tokeny i tak są wtedy wyłączone w całości (zachowanie W6-N/W6-O bez zmian).
- API: `api.parallax.portraits.status().fx`, `api.parallax.tokens.status()` (`fx`, `animated`, `maxAnimated`, `views[].animated`), `api.parallax.tokens.pick(clientPointer?)`; `stepNow` przesuwa też zegar oddechu.

### Testy
- `dev/test-parallax-fx.mjs` (14): domyślne (tokeny wył., portret światło wł. mnożnik 1, bez pętli), normalizacja (typy, zakresy, krok, śmieci, idempotencja), klucze bez kropek i bez kolizji, ograniczenie ruchu, oddech (amplituda ≤ 0,2, zmiana na klatkę < 0,004, druga różnica < 1e-4, skala, faza), łączenie z kursorem (ciągłe), faza, limit (tylko widoczne, najbliżej kursora / środka, cap, remisy), `inView`/`dustScale`, zgodność GLSL (tekst `GLSL_FX` = kod okna sprzed W6-P po samych zmianach nazw; jedna kopia, okno włącza ją raz, filtr tokenu ten sam tekst, brak drugiej kopii; wspólny podzbiór GLSL ES 1.0/3.0), alfa tokenu, okablowanie (klient, kolejność obok ustawień paralaksy, limit 33 ms, cap, strażnik), klucze lang en/pl i treść podpowiedzi (koszt, 12).
- Wszystkie 30 `dev/test-*.mjs` exit 0; `test-lang-expand.mjs` bez kolizji.

### Na żywo (lane 8, `http://127.0.0.1:30008`, panel przeglądarki ukryty: brak rAF, ticker pchany ręcznie; świat invincible, The Warehouse; potem testowe tokeny skasowane, ustawienia klienta przywrócone do domyślnych, wpisy indeksu usunięte, pliki testowe skasowane, `lane8.ps1 restore`, slot oddany)
- Moduł włączony w konfiguracji świata; syntetyczne mapy gray8 (elipsa × alfa obrazu) dla `omniman.webp` (token) i portretu Atom Eve (Media Optimizer znów zrobił z PNG `.webp`; wpisane do indeksu jako webp).
- 12 ustawień w oknie ustawień w kolejności: portret (przełącznik świata + 6), tokeny (3 + 6), etykiety en; zapis formularza zmienia tylko klikane opcje (`portraitParallax`/`tokenParallax` nietknięte).
- Token (render samego meshu do RenderTexture, porównanie z przejściowym `AlphaFilter`, bo każdy filtr przesuwa obraz o ułamek piksela względem renderu bez filtra): wszystko wył. w spoczynku = identycznie (0 różnic); światło przy wychyleniu: alfa 0 różnic, kolor średnio 1,6/255 (maks. 34); światło w spoczynku = 0 różnic; pył w spoczynku: alfa 0 różnic, 0 nowych pikseli poza tokenem, drobiny widoczne (maks. 33/255) i zmieniają się w czasie; `gl.getError()` 0. Tryb `camera` z oddechem: render bez błędów.
- Oddech tokenu: |spojrzenie| ≤ 0,099 przy sile 0,5 (kursor = 1), kursor blisko = pełne (1, 0); wyłączenie: spojrzenie 0, filtr wyłączony, 0 animowanych. Limit: 25 tokenów z mapą -> dokładnie 12 animowanych i włączonych; kursor przy dalekim tokenie -> ten token wśród wybranych; widok przesunięty poza tokeny -> 0. Strażnik: ticker co ~77 ms bez ruchu kursora -> po 6,7 s „slow”, filtry zdjęte, jedno powiadomienie.
- Portret (zakładka Portrait plus-ultra, `drawNow`): światło wł./wył. przy wychyleniu: alfa 0 różnic, kolor się zmienia; w spoczynku światło wył. = wł. (≤ 1/255); mnożnik 1,5 mocniejszy; pył: alfa 0 różnic, 0 nowych pikseli w przezroczystych miejscach portretu (115 tys. pikseli z alfą < 250), drobiny zmieniają się w czasie; pył wył. = jak przed. Pętla (rAF podmieniony na setTimeout 16 ms): bez opcji 0 rysowań w spoczynku; oddech: spojrzenie płynnie krąży (|look| ≤ 0,08), 102 rysowania w 4,2 s = ok. 24/s (limit 30 przy klatkach 17 ms działa); wyłączenie: powrót do 0, pętla staje, 0 rysowań; strażnik „ok” (mediana 17 ms, rysowanie 0,35 ms CPU).

### Niezweryfikowane
- Płynność dla oka i prawdziwy koszt GPU w widocznym panelu / prawdziwym Foundry (rAF w ukrytym panelu nie działa; tylko liczby i porównania pikseli, nic nie oglądane w ruchu). Limit 30 kl./s tokenów na żywo (ticker pchany co ~80 ms). `prefers-reduced-motion` na żywo (tylko kod + test reguły). Teksty pl na żywo (świat po angielsku). Okno paralaksy W6-L po zmianie shadera nie otwierane (ten sam program skompilował się i rysował portrety, a test sprawdza identyczność kodu). Wygląd na prawdziwej mapie modułu (tylko syntetyczne mapy).

## W6-Q: portret na karcie: płótno nad obrazem po zmianie zakładki, ostrość, kolory; dodatki W6-P domyślnie wł. i ustawiane przez MG

Zgłoszenie właściciela (prawdziwy Foundry, `InvincibleActorSheet`, karta otwarta na zakładce „powers”, potem „Portrait”): płótno ok. 490 px pod obrazem (poza widokiem), portret „wyprany” i nieostry w porównaniu z Tokenizerem.

### Przyczyny (sprawdzone)
- Położenie: płótno miało na serwerze właściciela wyliczony `position: static` (pomiar leada), więc stało w przepływie POD obrazem. Pozycjonowanie brało się wyłącznie z `styles/parallax.css`. Foundry v14 wczytuje style modułów jako `@import … layer(modules)` (sprawdzone na lane 8: brak `<link>` dla `parallax.css`, reguła siedzi w warstwie `modules`); każda reguła bez warstwy (np. z innego modułu) albo nieaktualny / niewczytany plik wygrywa niezależnie od specyficzności. Rozmiar płótna u właściciela (282×474) był dobry: to prostokąt NAMALOWANEGO obrazu (`object-fit: contain`, ramka 3 px, `scale(1.07)`), nie pudełko `<img>`; odtworzone 1:1 na lane 8 (281,8×474).
- Druga słabość: przy otwarciu na ukrytej zakładce `offsetParent` płótna = null, więc ResizeObserver nie obserwował bloku zawierającego; ponowne położenie zależało tylko od klatek rAF. Przewijane przodki były wiązane tylko raz.
- Nieostrość: tekstura portretu była pomniejszana do 1,5 × rozmiaru `<img>` na ekranie, a przy ukrytej zakładce (`offsetWidth` 0) do stałych 768 px: stąd `texture [432, 768]` dla obrazu 941×1672 u właściciela. Do tego overscan (ok. 3,7%) także w spoczynku = drugie przepróbkowanie.
- Kolory: `createImageBitmap(…, {colorSpaceConversion: "none"})` pomija profil ICC / gAMA, który `<img>` stosuje. Obraz z profilem Display-P3, zielony: `<img>` 0/208/0, stary tor 0/204/51 (wyprany), nowy tor 0/208/0. Obraz bez profilu: bez różnicy.

### Zmiany
- `portrait-core.mjs`: czyste `cssBoxFor` (left/top/width/height nad prostokątem ekranu dla dowolnego bloku zawierającego: ramka, przewinięcie, skala przodka), `rectsMatch`, `OVERLAY_STYLE` (pełne pozycjonowanie), `cropForLook` (overscan ∝ |spojrzenie|: w spoczynku tekstura 1:1 na obrazie, przy pełnym wychyleniu jak dotąd; przesunięcie jest liniowe w spojrzeniu, więc margines zawsze wystarcza), `overlayOpacity` (0 w spoczynku, narasta do 1 w pierwszych 0,06 wychylenia, 1 przy oddechu/pyle), `portraitTextureSide(natW, natH, maxTex)` = rozmiar naturalny, limit tylko MAX_TEXTURE_SIZE i 4096.
- `portrait.mjs`: styl płótna ustawiany INLINE z `important` (nie zależy od arkusza; inline important wygrywa z każdą warstwą i z regułami bez warstwy); `relayout()` = natychmiastowe `reposition()` (bez klatki) + krótka pętla + powtórka po 500 ms; wyzwalacze: ResizeObserver (img, rodzic, okno aplikacji, a od chwili widoczności także `offsetParent`), IntersectionObserver (zakładka w obie strony; ukryty = płótno ukryte), MutationObserver (styl/klasa okna; klasy/`hidden` w karcie = przełączenie zakładek; styl/klasa/src samego `<img>`), `resize` okna przeglądarki, scroll przodków (wiązany na nowo przy każdej zmianie listy). Ukryty obraz = płótno ukryte, 0 rysowań, pętla stoi. Spoczynek bez oddechu/pyłu = płótno przezroczyste i nierysowane (widać zwykły `<img>`); wychylenie = płynne pojawienie się. Backing płótna = CSS × DPR (limit 4 i 8,3 Mpx zamiast 2 i 1,5 Mpx). Tekstura w rozmiarze naturalnym, dekodowana z zarządzaniem kolorem (`colorManaged`).
- `parallax-load.mjs`: opcja `colorManaged` (portrety kart); okno W6-L bez zmian dekodowania. `parallax-gl.mjs`: `maxTextureSize`, filtrowanie anizotropowe (≤ 8) tekstur obrazu (dotyczy też okna W6-L: tylko ostrzej przy pomniejszaniu).
- Dodatki W6-P (polecenia właściciela „uruchom efekty” i „Niech MG to ustawia dla wszystkich”): oddech, światło i pył domyślnie WŁ. dla portretów i tokenów (siły bez zmian); 12 ustawień ma teraz zasięg ŚWIATA (`restricted`, edytuje tylko MG, onChange na każdym kliencie odświeża otwarte widoki); jedno ustawienie klienta `parallaxFxDeviceOff` („Dodatki paralaksy wyłączone na tym urządzeniu”, domyślnie wył.) wyłącza na tym urządzeniu oddech, światło i pył (samo przechylenie zostaje). Ograniczenie ruchu (oddech/pył wył.), strażnik klatek, limit 12 animowanych tokenów i pauza przy ukryciu bez zmian. Bez migracji (stare wartości klienta zostają w localStorage nieużywane). Podpowiedzi en/pl: „Set by the GM for all players.” / „Ustawia MG dla wszystkich graczy.”; podpowiedzi tokenów nadal mówią o stałym koszcie GPU i limicie 12. Pył na tokenie nadal tylko na nieprzezroczystych pikselach tokenu (shader bez zmian, test). Sekcja W6-P wyżej opisuje stare domyślne i zasięg klienta: od W6-Q nieaktualne w tych dwóch punktach.
- Uwaga: przy domyślnych dodatkach (oddech wł.) płótno portretu jest stale widoczne; reguła „spoczynek = zwykły `<img>`” działa, gdy MG wyłączy oddech i pył albo gracz użyje `parallaxFxDeviceOff`.

### Testy
- `dev/test-portrait-parallax.mjs` 27 (nowe: rozmiar tekstury, `cssBoxFor` przy ramce / przewinięciu / skali / ukryciu, `rectsMatch` z liczbami właściciela, styl inline, `cropForLook`, `overlayOpacity`); `dev/test-parallax-fx.mjs` 14 (domyślne wł., opcja urządzenia, zasięg świata, podpowiedzi „MG”); `dev/test-migrate-id.mjs` (wyjątek W6-P zastąpiony: 12 dodatków = świat + `restricted`, jedyne pokazywane ustawienie klienta = `parallaxFxDeviceOff`). Wszystkie 30 `dev/test-*.mjs` exit 0, `test-lang-expand.mjs` bez kolizji.

### Na żywo (lane 8, `http://127.0.0.1:30008`, karta panelu przeglądarki na pierwszym planie (rAF ok. 167/s), DPR 1, świat invincible z plus-ultra (C:\ipu-tactics); obraz testowy 941×1672 o mocnych kolorach + syntetyczna mapa gray8; potem `lane8.ps1 restore`, pliki testowe skasowane, slot oddany)
- Oczekiwany prostokąt liczony niezależnie (pudełko `<img>` po transformacji − ramka, `object-fit`, przycięcie przez przodków z overflow i okno) vs `canvas.getBoundingClientRect()`: zgodne ≤ 1 px (zwykle 0,0-0,1) w każdym scenariuszu, przy 800×600 i 1600×1000: start na „powers” → „Portrait” (np. 432/148/209,6×354 przy 800×600; 874,6/198/414,3×694 przy 1600×1000), „Portrait” → inne zakładki (płótno ukryte, 0 rysowań w 1,5 s, pętla stoi) i z powrotem, zmiana rozmiaru i przesunięcie karty, zmiana rozmiaru okna przeglądarki, re-render (zmiana nazwy), zmiana rozmiaru ramki (70%×60%) i `object-fit: cover` na `<img>`, otwarcie od razu na „Portrait”, minimalizacja (ukryte, 0 rysowań) i przywrócenie, wrogi CSS (`position: static; margin; transform; opacity; filter`) + wyłączony `parallax.css`: wyliczony styl płótna nadal `absolute`, margines 0, bez transformacji. Backing = rozmiar × DPR (np. 414×694). Gracz Test Gracz 1: to samo położenie.
- Bez rAF (panel w tle) położenie po przełączeniu zakładki, re-renderze, zmianie rozmiaru/przesunięciu karty też było dobre (MutationObserver + zegar); zmiana rozmiaru ramki i minimalizacja wymagają klatek (RO / animacja Foundry), więc sprawdzone dopiero z kartą na pierwszym planie.
- Ostrość (wariancja laplasjanu luminancji, ten sam wycinek 414×694): `<img>`-podobne (drawImage, jakość high) 8037, styl Tokenizera (drawImage obrazu naturalnego, domyślne wygładzanie) 8037, nasza nakładka w spoczynku 8185, w połowie wychylenia (0,5; 0,2) 8346; stary tor (tekstura 432×768) 3845. Tekstura `[941, 1672]`.
- Kolor w spoczynku (pył wył.; światło wł. = 0 w spoczynku): średnie kanałów nakładka 140,97/112,41/120,76 vs odniesienie 141,01/112,44/120,79; śr. bezwzględna różnica po rozmyciu 7×7: 0,64/0,57/0,56; na płaskich pasach 0,81/0,62/0,56; nasycenie 0,884 = 0,884. Bez rozmycia 6,3/5,4/5,4 (drobna szachownica 2 px wzorca przy skali 0,3: aliasing przepróbkowania, nie przesunięcie koloru); z domyślnym pyłem praktycznie tyle samo. W połowie wychylenia 32-34 (obraz się przesuwa, oczekiwane).
- Pojawianie się (oddech i pył wył.): spoczynek ukryty, 0 rysowań/s; kursor przy krawędzi: krycie 0,27 → 0,74 → 1 w trzech klatkach (spojrzenie 0,016 → 0,072); po wyjściu kursora: powrót do 0, ukryte, pętla stoi, 0 rysowań.
- Ustawienia: rejestracja 12 × `world` + `restricted` + `config`, `parallaxFxDeviceOff` = `client`; opcja urządzenia wł. → portrety i tokeny bez oddechu, światła i pyłu. Test Gracz 1: widzi wartości MG (oddech portretu wył., pył wył., siła pyłu tokenów 0,7), `game.settings.set` rzuca brak uprawnień, w oknie ustawień z modułu tylko `parallaxFxDeviceOff`.
- Tokeny (bez nowego pomiaru pikseli): filtr nie ustawia `resolution`, a `PIXI.Filter.defaultResolution` w Foundry = null (sprawdzone), więc filtr działa w rozdzielczości renderera (bez zmiękczenia na DPR 2); w spoczynku bez oddechu/pyłu filtr wyłączony (W6-O: tożsamość ≤ 1/255); tekstura głębi ≤ 512 px wystarcza (głębia jest gładka). Z domyślnym oddechem/pyłem do 12 tokenów ma filtr stale włączony.

### Niezweryfikowane
- DPR 2 na żywo (tylko test `backingSize` i kod), prawdziwy panel Tokenizera (porównanie tylko z jego sposobem rysowania: drawImage obrazu naturalnego), odświeżanie u gracza w chwili zmiany ustawienia przez MG (wymaga dwóch przeglądarek naraz; Foundry wywołuje onChange ustawień świata na każdym kliencie), prawdziwy obraz z profilem ICC przez cały tor modułu (sprawdzony dekoder: `createImageBitmap` none vs default vs `<img>`), przewijanie zakładki z portretem (w teście brak przepełnienia), serwer właściciela (zakaz). Przyczyna `position: static` u właściciela ustalona z pomiaru leada; którego arkusza / wersji pliku to dotyczyło, nie sprawdzano (nieistotne po przejściu na styl inline).

## W6-S key ping: ping gniazda magazynu kluczy tylko od MG, z ograniczeniem (przegląd adversary do W6-H)

- Problem (`scripts/key-vault.mjs`, `listenVault`): każdy użytkownik mógł wysłać `game.socket.emit("module.moinens-ai-gen", {type:"moinens-ai-gen.keys-changed"})`, a każdy klient MG odpalał wtedy `reloadVault()` (browse folderu świata, GET keys.svg bez cache, czasem `configurePath` + ostrzeżenie WasPublic) bez sprawdzenia nadawcy i bez ograniczenia; pętla w makrze gracza zalewała klientów MG i serwer.
- Źródło Foundry v14 (`dist/server/sockets.mjs`, `handleCustomSocket`): serwer przekazuje wiadomość modułu jako `(data, senderUserId)`, id nadawcy ustawia serwer (`this.user.id`), więc nie da się go podrobić; opcja `{recipients:[ids]}` wysyła tylko do wskazanych użytkowników.
- Poprawka:
  - `onVaultPing(msg, senderId)`: działa tylko gdy typ się zgadza, ten klient jest MG ORAZ `game.users.get(senderId)?.isGM`; inaczej nic.
  - Łączenie: najwyżej jedno przeładowanie z pingu w toku i najwyżej jedno kolejne (końcowe); dwa przeładowania z pingu startują co najmniej `PING_GAP_MS` = 3000 ms od siebie. Wywołania lokalne (`initVault`, `saveVault`, otwarcie okna kluczy) bez ograniczeń.
  - MG, który zapisał, ma nową pamięć od razu (jak dotąd) i wysyła ping; ping idzie teraz tylko do pozostałych aktywnych MG (`recipients`), gracze go w ogóle nie dostają (i tak nigdy nie dostawali kluczy, ping nie niesie wartości). Brak innych aktywnych MG = brak pingu.
  - Licznik zapisów (`state.gen`): przeładowanie, które zaczęło się przed lokalnym zapisem, nie nadpisuje nowszych kluczy po swoim końcu.
  - Zależności wstrzykiwane (`isUserGM`, `onSocket`, `now`, `setTimer`) dla testów węzłowych.
- Testy: `dev/test-key-store.mjs` +4 (18): ping od gracza / bez nadawcy / od nieznanego id ignorowany; ping od MG przeładowuje u MG, klient gracza nic nie czyta; 500 pingów = 1 w toku + 1 końcowe po przerwie (także pingi w trakcie przeładowania); zapisujący MG ma klucz od razu, wysyła ping, a starsze przeładowanie go nie nadpisuje. Wszystkie `dev/test-*.mjs` (30) exit 0.
- Niezweryfikowane na żywo: dwóch MG na serwerze (doręczenie z `recipients`, prawdziwe id nadawcy), zachowanie przy wylogowanym drugim MG.

## W6-R depth store: nazwy plików, indeks, rewizja, opłacony obraz (przegląd adversary + bug hunt + audyt wydajności)

Zakres: zapis map głębi, indeks obraz -> mapa i przebieg generacji (`scripts/depth/{post,run,depth-index,depth-app,generative,entry}.mjs`, `templates/depth.hbs`, lang). `scripts/parallax/*` nietknięte (inni agenci); co mają konsumować: na końcu.

### Ponowna weryfikacja zgłoszeń (przed poprawką, Node na prawdziwych modułach)
- Nazwy: cztery ścieżki atom-eve (`modules/invincible-core/assets/{actors,tokens}/atom-eve.webp`, `systems/invincible/assets/{portraits,tokens}/atom-eve.webp`) -> wszystkie `ai-image-gen/_depth/atom-eve_depth.png`. `depthPathsFor("worlds/x/100%.webp")` rzucało `URI malformed`; `a%2520b.webp` i `a b.webp` dawały tę samą nazwę `a-b` (podwójne dekodowanie).
- Indeks: `cleanIndex` przyjmował `d` = `../../etc/passwd`, `/abs.png`, `\\host\a.png`; `maps["toString"]` zwracało funkcję (wpis-widmo dla obrazu o nazwie `toString`). Pozostałe zgłoszenia potwierdzone czytaniem kodu (flush bez łańcucha, porównanie bez rewizji, nadpisywanie, sidecar, opłacony obraz tylko w pamięci, zmiana ścieżki w trakcie, surowe klucze błędów).

### Poprawki
1. Nazwy (kolizje): `depthPathsFor(key, {engine, run})` -> `<dir>/<baza>-<rozszerzenie>-<hash pełnego klucza>.<silnik>-<run>_depth.png` (+ `_mask.png`, `_depth.json`). Hash = cyrb53 znormalizowanego klucza (10 znaków base36), rozszerzenie w nazwie (`hero.webp` ≠ `hero.png`), czytelna baza zostaje. Każdy przebieg = nowe pliki (run = czas w ms base36). `legacy` = stare nazwy `<baza>_depth.png` (tylko do odczytu), `prefix` = początek nazw nowych plików obrazu, `parseRunFile` czyta silnik/run/rewizję z nazwy.
   - Backfill MG (lista katalogu): najpierw nowe nazwy tego obrazu (najnowszy run wygrywa; maska i sidecar po nazwie, bez czytania). Stary plik tylko gdy: (a) żaden nowszy wpis przebiegu (format znany) innego obrazu nie wskazuje tego pliku; (b) sidecar istnieje -> jego `source` (znormalizowany) MUSI być tym obrazem; (c) bez sidecara -> żaden inny wpis nie wskazuje pliku i w tym samym katalogu nie ma innego obrazu o tej samej starej nazwie. Sidecar czytany tylko gdy lista katalogu (albo wpis `s`) mówi, że istnieje (bez 404).
   - Naprawa istniejących złych wpisów: wpis w starym formacie (`r` = 0, `d` = stara nazwa) jest raz na sesję sprawdzany tymi samymi regułami przy lookup MG / przeglądającego; zły -> MG usuwa go z indeksu (warunkowo: tylko jeśli nadal wskazuje ten plik) i szuka dalej na dysku. Gracze czytają indeks bez sprawdzania; naprawa dociera do nich przez zmianę indeksu.
2. Bez nadpisywania: silnik i run w nazwie; przed zapisem lista katalogu docelowego, zajęta nazwa (ręczny plik, wcześniejszy przebieg) -> następna wolna z sufiksem `-2`, `-3` (`freeRunPaths`). Porównanie w oknie i „Pokaż paralaksę” mają dwa różne pliki (silnik w nazwie).
3. Rewizja: wpis indeksu ma `r` (czas przebiegu), porównywane przy zapisie (ten sam `d` z nowym `r` = zmiana), `lookup` zwraca `rev`. Ponieważ każdy przebieg ma nową ścieżkę, konsumenci kluczujący po ścieżce i tak dostają nowy plik; `rev` służy do `?v=<rev>`.
4. `%`/`#`/`?`: `normalizeImagePath` dekoduje raz (bez zmian), `depthPathsFor` już NIE dekoduje (przyjmuje klucz), `run.mjs` normalizuje ścieżkę okna do klucza na starcie. Nowy `encodeDataPath(path)` (kodowanie per segment; URL bez zmian) używany przez `run.mjs` (wczytanie obrazu) i odczyt sidecara. Uwaga (serwer Foundry, `dist/files/local.mjs toClientPath`): lista i upload zwracają ścieżkę zakodowaną, chyba że nazwa już wygląda na zakodowaną (wtedy surową); dekodowanie raz po obu stronach daje ten sam klucz.
5. Zapisy indeksu: łańcuch (jeden zapis w locie), każdy zapis czyta wartość po poprzednim zapisie i scala. Backfill jest „miękki” (nie zastępuje wpisu dopisanego w międzyczasie), usunięcie z `reportMissing` / naprawy jest warunkowe (`ifD`). Brak zmian = brak zapisu. `indexChanged` porównuje z ostatnim widzianym stanem: tylko obrazy, których wpis się zmienił, tracą cache (negatywne odpowiedzi innych obrazów zostają), słuchacze dostają te klucze; zmiana bez różnicy = nic.
6. Walidacja: `d`/`m` tylko względne ścieżki Data (`isDataPath`: bez schematu, bez wiodącego `/`, bez `\`, bez segmentów `..`/`.`/pustych, bez znaków sterujących, ≤ 1024). Klucze ustawiane jako własne właściwości i czytane tylko `Object.hasOwn` (`toString`, `hasOwnProperty` to zwykłe klucze); `__proto__`/`constructor`/`prototype` odrzucane jak dotąd.
7. Sidecar: zawsze nowa nazwa obok własnej mapy (serwer nie musi niczego nadpisywać), `v: 2`, `source` = klucz, `run`, `rev`; wpis indeksu ma format faktycznie zapisany i `s` tylko gdy sidecar naprawdę zapisano (inaczej notatka `metaFailed`). Format z indeksu wygrywa z sidecarem (ładowarki już tak robią: `format ?? meta.encoding.format`).
8. Opłacony obraz: `runGenerativeDepth` po płatnym wywołaniu najpierw woła `keep(blob)` -> `ai-image-gen/_candidates/depth/<stem>.<run>.<ext>` (upload z `skipOptimize`), dopiero potem dekodowanie. Każdy błąd po wywołaniu (płaska mapa, dekodowanie, maska, kodowanie, upload, utracona sesja) niesie `e.recover` ({blob, candidatePath, cost, estimate, model}); okno pokazuje „Zapisz ponownie” (i powiadomienie ze ścieżką), `runDepth({recover})` robi mapę z zachowanego obrazu (z pamięci albo z pliku `_candidates`) BEZ nowego wywołania i z kosztem 0 (notatka `recovered`); `api.depth.run({recover})` też. Upload: `uploadOrThrow` z W6-K; `session`/`permission` bez ponowień (kod `uploadSession` -> jasny tekst), inne błędy ponawiane po 1 s i 3 s. Nie da się zapisać do `_candidates` (np. sesja) -> obraz zostaje w pamięci okna (notatka `candidateNotKept`). Plików w `_candidates/depth` nic nie kasuje (klient Foundry nie ma API usuwania plików).
   - AbortSignal okna: zamknięcie okna przed potwierdzeniem / w trakcie potwierdzenia = brak wywołania; zamknięcie w trakcie wywołania = obraz zapisany do `_candidates`, potem AbortError z `recover`, bez postprocesu i bez mapy. Sygnał NIE idzie do `executeGeneration` (przerwany fetch po wysłaniu zgubiłby zapłacony obraz).
9. Okno: w trakcie przebiegu `open()` nie zmienia obrazu/silnika (ostrzeżenie `BusyWait`), pole ścieżki, wybór silnika i Wybierz ignorują zmiany (i są wyłączone w szablonie). Wynik ma `key` i `engine`; pokazywany tylko gdy pasuje do bieżącego obrazu i silnika (`resultMatches`), inaczej odrzucony (mapa i tak zapisana i w indeksie).
10. Tekst błędu: `depthErrorText` = tekst z lang tylko dla kodu-tekstu, dla którego `game.i18n.has` jest true; kody liczbowe (DOMException) i nieznane -> komunikat błędu.

### Migracja (bez utraty danych)
- Stare wpisy indeksu (`r` = 0) działają dalej; sprawdzane są tylko wpisy wskazujące starą wspólną nazwę, i usuwany jest tylko wpis, którego sidecar wskazuje inny obraz albo którego plik zajął nowszy przebieg innego obrazu. Stare pliki `<baza>_depth.png` nadal znajdowane (reguły pkt 1). Żaden plik nie jest kasowany ani nadpisywany. Wpisy zapisane po W6-R mają `r` > 0 i nie są sprawdzane.

### Dla agentów paralaksy (do skonsumowania w `scripts/parallax/*`; tu nic tam nie zmieniono)
- `lookup()` / `peek()` / `entries()` zwracają teraz także `rev` (liczba; 0 = stary wpis). Dopisać `?v=<rev>` przy pobieraniu mapy, maski i sidecara (gdy `rev` > 0) i uwzględnić `rev` w kluczu cache.
- `encodeDataPath(path)` z `scripts/depth/depth-index.mjs`: pobierać `getRoute(encodeDataPath(info.depth))` (także maska i `_depth.json`).
- Format: `info.format` wygrywa z `meta.encoding.format` (już tak jest). Sidecar nowych przebiegów leży zawsze obok mapy pod nazwą `..._depth.json` (zamiana `_depth.png` -> `_depth.json` w `sidecarOf` działa); `info.sidecar` false = nie pytać.
- `pathsFor(src, {engine, run}?)`: bez argumentów `depth/mask/meta` = stare nazwy (zgodność), nowe pola `stem`, `prefix`, `legacy`, `hash`, `ext`. `parallax-core.mjs depthNameFor` (`<nazwa>_depth.png`) opisuje tylko stare nazwy: przycisk/sprawdzenie musi iść przez indeks (`depthIndex.lookup`), nie przez nazwę.
- W chwili commitu dwa testy padają na NIEZACOMMITOWANEJ pracy agentów paralaksy (nie W6-R): `test-portrait-parallax.mjs` (regex `sidecar !== false ? await sidecarOf(path)` vs nowe `sidecarOf(path, rev)` w parallax-load) i `test-parallax-fx.mjs` („portrait idle draws capped”). Na HEAD `scripts/parallax/*` + zmiany W6-R oba przechodzą.

### Testy
- Nowy `dev/test-depth-store.mjs` (17): kolizja 4 ścieżek atom-eve + hero.webp/hero.png + nazwy po oczyszczeniu, silnik w nazwie; `%`/`#`/`?` (dosłowne `a%20b.webp`, `100%.webp`, `encodeDataPath` w obie strony); walidacja wpisów (`..`, `/`, `//`, URL, `javascript:`, `data:`, `file:`, `C:\`, `\`, `./`, znak sterujący) i nazwy prototypu (`toString`, `hasOwnProperty`, `constructor`); backfill wg `source` sidecara (tylko portret dostaje wspólny stary plik), obcy sidecar odrzucony, stary plik bez sidecara (jedyny) nadal czytany, hero.webp+hero.png bez sidecara = nikt; naprawa złego wpisu (MG usuwa, gracz widzi naprawę), nowszy przebieg innego obrazu przejmuje stary plik; sprawdzenie bez 404; nowe nazwy z listy (najnowszy run, maska, sidecar, `rev`); `rev` w zapisie i u innego klienta; łańcuch zapisów z zapisem w locie + zapis innego MG pomiędzy (nic nie ginie, max 1 w locie); miękki backfill i warunkowe `reportMissing`; diff zmiany indeksu (niezwiązane negatywy zostają, no-op nic nie emituje); `runDepth` z podmienionym I/O: nowe nazwy, zajęta nazwa -> `-2`, indeks z `rev`/formatem/`s`, druga postać z tą samą nazwą = osobna mapa; obraz w `_candidates` PRZED dekodowaniem, płaska mapa zachowuje go, „zapisz ponownie” bez wywołania i z kosztem 0 (z pliku); sesja = jedna próba + `uploadSession` + `recover`, sesja przy `_candidates` = notatka i przebieg idzie dalej, błąd sieci ponowiony (1 s, 3 s); abort w potwierdzeniu = 0 wywołań, abort w trakcie wywołania = obraz zapisany, bez dekodowania i mapy, sygnał nie trafia do żądania; `resultMatches`, `depthErrorText` (kod liczbowy), strażniki busy w oknie i szablonie.
- Dostosowane: `test-depth-post.mjs` (nazwy bez ponownego dekodowania; `depth-index.mjs` ma jeden fetch: stary sidecar), `test-depth-gen-tuning.mjs` (okablowanie styleRef w run.mjs), `test-portrait-parallax.mjs` (`rev`/`r` w oczekiwanych obiektach, okablowanie `uploadWithRetry`/`index.remember(key`, wyjątek na jeden fetch sidecara w depth-index).
- Wyniki: patrz raport commitu; `node --check` wszystkich `scripts/depth/*.mjs` OK, szablon skompilowany Handlebarsem z instalacji Foundry, `test-lang-expand.mjs` PASS (nowe klucze en/pl: `BusyWait`, `Kept`, `RetrySave`, `RecoverText`, `Candidate`, `Note.recovered`, `Note.candidateNotKept`, `Note.metaFailed`, `Err.upload`, `Err.uploadSession`).

### Niezweryfikowane
- Nic na żywo (lane nie był potrzebny i nie był użyty): prawdziwy upload/lista Foundry z nowymi nazwami (kontrakt sprawdzony w kodzie serwera `dist/files/local.mjs`), okno z przyciskiem „Zapisz ponownie”, zamknięcie okna w trakcie prawdziwego płatnego wywołania (zero płatnych wywołań), dwóch MG naraz na prawdziwym serwerze (łańcuch chroni tylko w obrębie jednego klienta; między klientami zostaje okno wyścigu odczyt-zapis serwera, scalanie per klucz je zmniejsza).
- Pliki z każdego przebiegu zostają na dysku (stare mapy i `_candidates/depth`): klient nie umie kasować; sprzątanie ręczne.

## W6-U: paralaksa TOKENÓW: płynność, zwalnianie tekstur, kursor przy przesuwaniu widoku, wydajność (adversary + bug hunt + audyt wydajności)

Pliki: `scripts/parallax/token-core.mjs`, `scripts/parallax/token-parallax.mjs`, nowy `scripts/parallax/token-depth-worker.mjs`, `dev/test-token-parallax.mjs` (15), nowy `dev/test-token-parallax-w6u.mjs` (9). Bez nowych tekstów UI (lang bez zmian). Wersja i `module.json` bez zmian.

### Zmiany
- 1 (zgłoszenie właściciela „skacze”): spojrzenie liczone sprężyną krytycznie tłumioną (`springStep`, rozwiązanie dokładne dla dt: identyczny ruch przy 30/60/144 kl./s, prędkość ciągła, bez przestrzału) zamiast `easeToward` (wykładnicze: przy wyjściu/wejściu kursora pełna prędkość od pierwszej klatki). Oddech, pył i światło mają własne wygładzane amplitudy 0..1 (`stepAmp`, ok. 1,5-2 s): token wypadający z limitu 12 animowanych WYGASZA oddech i pył, wchodzący je rozpala (wcześniej `breath = ZERO` i pył przełączane w jednej klatce); wyłączenie opcji przez MG też wygasza. Zegar oddechu/pyłu ciągły (co klatkę; wcześniej skokowo co 33 ms = schodki ruchu, zwłaszcza w trybie camera, gdzie oddech szedł bez wygładzania). Filtr wyłącza się dopiero, gdy token stanął w spoczynku (sprężyna osiadła dokładnie na 0, pył = 0).
- 2 (F2): tekstury głębi w `createDepthCache` (token-core, czyste): widok trzyma OBIEKT wpisu, który dostał, i zwalnia dokładnie ten wpis (raz). Klucz = ścieżka + `rev` (W6-R; 0 = stary wpis): nowa rewizja = nowa tekstura i nowy widok. `?v=<rev>` i kodowanie segmentów robi loader (W6-T), dostaje `rev`. `status().depthTextures` = stan rzeczywisty (`alive`); `views[].depthOk`.
- 3 (Z1): po `canvasPan` (kółko, klawisze, animatePan, ping) i `resize` pozycja kursora liczona na nowo z ostatnich współrzędnych KLIENTA, w następnym tiku (po renderze), bo `worldTransform` sceny aktualizuje dopiero render (pierwsza wersja liczyła w hooku i była o jeden pan do tyłu: złapane na żywo).
- 4 (Z2): GLSL `inpOr`: przesunięty odczyt poza wejściem filtra (token częściowo poza ekranem, autoFit) bierze kolor nieprzesunięty zamiast rozciągniętego piksela z brzegu; alfa nadal = alfa wejścia (test).
- 5 (Z3): v14 sprawdzone w `client/canvas/placeables/token.mjs` (`#handleTransitionChanges`, `#updatePadding`): padding tylko dla tekstur niekwadratowych i na czas przejścia; wtedy filtr przepuszcza obraz bez zmian (przesunięcie 0, bez światła/pyłu). Po przejściu Foundry ustawia `padding = 0`.
- 6 (F6): „wł.” tokenu wygrywa z wyłączoną sceną tylko, gdy MG to potwierdził: lista id w fladze SCENY `tokenParallaxGmOn` (scenę zmienia tylko MG, więc właściciel tokenu jej nie podrobi). Dopisuje: zapis konfiguracji tokenu przez MG (także bez zmiany wartości = potwierdzenie starego „on”), własna zmiana flagi przez MG (`setFlag` z makra), token postawiony przez MG z „on” (np. z prototypu). „Wył.” od każdego. Gołe „on” bez wpisu (ustawione przez właściciela albo przed W6-U) = „jak scena”. Układ właściciela (scena „Invincible” wł. + trzy tokeny „on”) działa bez zmian. Stare „on” na scenie WYŁĄCZONEJ (jeśli takie jest) trzeba raz zapisać w konfiguracji tokenu jako MG.
- 7a: `floatToHalf` bez alokacji (wspólny widok), `toHalfArray` w jednym przebiegu po bitach: identyczne bitowo (1M wartości, w tym specjalne). Warunkowanie mapy poza wątkiem strony: najpierw loader W6-T (`loadDepthConditioned`, jego worker), bez niego nasz `token-depth-worker.mjs` (`prepareDepthTexture`, wynik identyczny ze starą ścieżką, test), awaryjnie na stronie po jednym yield.
- 7b: przebieg void (ERASE) Foundry renderuje mesh z naszym filtrem wyłączonym na czas wywołania (owinięty `mesh._renderVoid`, zdejmowane przy odpięciu): alfa ta sama, drugi ray-march znika.
- 7c: tryb camera: filtr włączony tylko na tokenach na ekranie (margines 32 px), odświeżane po pan/zoom/resize i ruchu tokenu.
- 7d: tryb kursora: krok tylko dla tokenów blisko kursora (zasięg zaniku + 0,25 rozmiaru), w ruchu, przechylonych, animowanych albo z wygasającymi dodatkami.
- 7e: strażnik decyduje po KOSZCIE MODUŁU: zły odstęp klatek strony tylko otwiera pytanie, odpowiada niewidoczna próba A/B (nasze przebiegi filtra puszczane dwa razy w naprzemiennych blokach po 8 klatek, 2 pierwsze klatki bloku pomijane; drugi przebieg pisze te same piksele). Koszt = mediana(podwójne) − mediana(normalne); winni, gdy ≥ 6 ms i ≥ 25% klatki. „Nie my” = reset i 15 s przerwy. Ostatnia deska: nasz czas CPU w `apply` > 8 ms/klatkę. `api.parallax.tokens._test({costMs, loadDelayMs})` do sprawdzeń.

### Liczby (na żywo: lane 8, `http://127.0.0.1:30008`, karta panelu na pierwszym planie, rAF 166/s, ticker Foundry ok. 55 kl./s (mediana 18,2 ms), DPR 1, świat invincible, The Warehouse; syntetyczne mapy gray8 (elipsa × alfa) dla 8 obrazów tokenów, 22 tokeny; potem pliki skasowane, `lane8.ps1 restore`, slot oddany)
- 1 przed/po (symulacja w teście, te same ścieżki kursora): maks. zmiana spojrzenia na klatkę przy 60 kl./s wyjście/wejście 0,0587 -> 0,0431, przemiatanie 0,108 -> 0,083; maks. skok prędkości (|Δ²|) 0,057 -> 0,015 (144 kl./s: 0,023 -> 0,003). Na żywo (token, kursor 0,5 rozmiaru od środka, potem poza planszą): wejście: kolejne zmiany na klatkę 0,035, 0,048, 0,055, 0,058, 0,059 (narastanie, bez skoku), maks. 0,0589; wyjście: maks. 0,0586, maks. |Δ²| 0,013; filtr wyłączony w klatce 44 (ok. 0,8 s) przy |spojrzenie| 0,0012, potem 0. Limit 12 (22 tokeny, zmiana zbioru przesunięciem kursora): token wypadający: pył 0,997 -> 0,81 -> 0,55 -> 0,34 -> … -> 0 (próbki co 10 klatek), maks. 0,027 na klatkę, filtr wyłączony w klatce 127 przy pyle 0,001 i spojrzeniu 0,00007; wchodzący: 0,003 -> 1, maks. 0,027 na klatkę (przed: przełączenie 0 <-> 1 w jednej klatce).
- 2: opóźnienie wczytania 4 s, `await canvas.draw()` dwa razy, 17 s: 22/22 widoki gotowe, `depthOk` wszędzie, 8 tekstur żywych, refs = liczba widoków (15 dla omniman). Starego błędu nie odtwarzano na starym kodzie (opis bug hunta); test regresji na fabryce cache.
- 3: kursor nad tokenem A, pan bez zdarzenia kursora tak, by pod kursorem był B: A 0,48 -> 0, B -> 0,48; zoom ×1,5 wokół środka: `pointer` = `canvasCoordinatesFromClient(ostatni klient)` dokładnie.
- 7a: Node 1M wartości 198-210 ms -> 6 ms; na żywo 8 map: 8/8 przez worker, 0 długich zadań po `canvasReady`, gotowe 0,96 s po `canvasReady`.
- 7b: zastosowań filtra na klatkę 5,03 -> 2,44-2,51 (void pomijany w każdej klatce); czas GPU całego renderu (EXT_disjoint_timer_query_webgl2 dostępne) średnio 0,917 -> 0,840-0,867 ms (mało tokenów na ekranie).
- 7c (camera, 22 tokeny, 4 na ekranie): włączone filtry 22 -> 4, zastosowań na klatkę 6,91 -> 1,26, GPU renderu 0,752 -> 0,692 ms.
- 7d (kursor krąży przy jednym tokenie, oddech/pył wył.): kroków na klatkę 22 -> 3,48.
- 7e: obce obciążenie 62 ms/klatkę przy 12 animowanych tokenach: strażnik „bad” (mediana 64 ms), próba: base 64,2 / probe 64,4 oraz 64,0 / 64,1 = „notUs”, efekt NIE wyłączony przez 36 s (stary strażnik wyłączał po ok. 110 klatkach). Drogi filtr (symulowany koszt GPU 12 ms na przebieg, niewidoczny dla zegara CPU): base 62,3 / probe 122,9 = „slow”, wyłączony po ok. 9 s, jedno powiadomienie. Przy 52 ms obcego obciążenia (mediana 54 < 55) pytanie w ogóle nie pada.
- 6: scena wył. + gołe „on” bez listy = „off”; `setFlag` MG = lista + działa; zapis konfiguracji tokenu przez MG bez zmiany wartości = lista; scena wł. + „on” bez listy = działa; „off” = wył. i zdjęte z listy.
- 4: render bez błędu GL; przy krawędzi ekranu różnica wł./wył. 0,44/255 (kolumny 0-2) wobec 1,05-1,24 w środku: brak pasa; starego pasa nie porównywano obrazem.

### Testy
- `dev/test-token-parallax-w6u.mjs` (9): sprężyna (dokładność, bez przestrzału, osiadanie), wyjście/wejście/przemiatanie 60 i 144 kl./s vs stare wygładzanie, wygaszanie amplitud przy zmianie limitu, `needsStep`/`tokenOnScreen`, cache zwalniany po obiekcie (scenariusz F2 + rewizje), half-float identyczny bitowo ze starą funkcją i szybszy, `prepareDepthTexture` = stara ścieżka, decyzja strażnika i harmonogram próby, okablowanie (void, padding, pan, zegar, camera). `dev/test-token-parallax.mjs` (15): reguła „on” MG + lista, GLSL `inpOr`.
- Wszystkie `dev/test-*.mjs` exit 0 poza `dev/test-parallax-fx.mjs` (nie mój plik): 3 asercje okablowania tokenów opisują stare zachowanie (zegar co 33 ms, stare `filter.enabled`, stary warunek strażnika); do zmiany przez właściciela pliku (raport W6-U).

### Niezweryfikowane
- Gracz (Test Gracz 1) próbujący zapisać listę sceny: tylko uprawnienia Foundry (scenę zmienia MG), nie klikane na żywo. Przejście obrazu tokenu z niekwadratową teksturą (Z3) na żywo; reguła sprawdzona w kodzie v14. Ostatnia deska strażnika (CPU > 8 ms) tylko testem; efekt drogi, który nie zbija strony poniżej ~18 kl./s, nadal nie pyta strażnika (próg pytania bez zmian). DPR 2, słabszy GPU, prawdziwe mapy modułu (tylko syntetyczne). Płynność „na oko” (liczby z prawdziwych klatek ok. 55/s, bez nagrania). Nasz zapasowy worker sprawdzony na żywo bezpośrednio (wynik 450×350, Uint16); tokeny używały workera loadera W6-T (niezacommitowana praca równoległa: bez niej działa nasz worker).

## W6-T: portret na karcie: płynny powrót wszystkich efektów, bezpieczny dekoder, tańsze otwarcie, strażnik z własnego kosztu, okna odczepione

Zgłoszenie właściciela: „skacze; powrót przy wyjściu myszy z portretu ma być płynny dla WSZYSTKICH efektów, nie schodkowy”. Do tego adversary F3 (dekoder), bug hunt F8 (strażnik) i F9 (okna odczepione), audyt wydajności (otwarcie karty, rysowanie 166/s, nowy kontekst przy każdym otwarciu). Wersja i `module.json` bez zmian. Pliki: `scripts/parallax/{portrait,portrait-core,parallax-core,parallax-load,parallax-gl,parallax-app,entry}.mjs`, nowy `scripts/parallax/parallax-worker.mjs`, lang en/pl (tylko tekst `AIIMG.PortraitParallax.Slow`), testy: nowy `dev/test-portrait-motion.mjs`, `dev/test-parallax-core.mjs`, `dev/test-portrait-parallax.mjs`, `dev/test-parallax-fx.mjs` (linie portretu + 3 linie tokenów wg W6-U).

### 1. Płynność (zgłoszenie właściciela)
Przyczyny (kod + symulacja): (a) spojrzenie wygładzane wykładniczo (`easeToward`, połowa drogi 0,14 s): w chwili wyjścia kursora prędkość skacze z 0 do pełnej w JEDNEJ klatce (pierwsza klatka 0,079 drogi przy 60 Hz; przyspieszenie 291 jedn./s² przy 60 Hz i 805 przy 166 Hz: szarpnięcie rośnie z częstotliwością ekranu); (b) poza obrazem kursor dawał pełne wychylenie, więc wyjście z PORTRETU (a nie z karty) nie dawało powrotu, a wyjście z karty = skok celu 1 → 0; (c) krycie płótna liczone wprost z wychylenia, a włączenie/wyłączenie światła, pyłu i oddechu zmieniało ich wartość w jednej klatce; (d) limit 30 kl./s oddechu/pyłu włączał się już przy |spojrzenie − cel| < 0,05, czyli pod koniec powrotu.
Zmiany (`portrait-core.mjs`, czyste i testowane): `springStep` = sprężyna krytycznie tłumiona w postaci zamkniętej (dokładna dla każdego dt, bez przeregulowania, ta sama krzywa przy 30/60/166 Hz); `stepMotion` prowadzi sprężynami spojrzenie (ω 12 za kursorem, ω 8 powrót), amplitudę oddechu, mnożnik światła/rimu i pył (ω 6) oraz krycie płótna (ω 8). `pointerTarget`: wewnątrz obrazu jak dotąd; poza nim wychylenie gaśnie gładko (smoothstep) na 30% połowy rozmiaru obrazu, dalej 0 = kursor „poza portretem” (decyzja agenta: wcześniej pełne wychylenie w całej karcie). Wyjście z karty (`pointerleave`) i utrata fokusu okna (`blur`, przejście do innego okna) = poza. Płótno chowa się dopiero przy kryciu < 0,004, gdy wszystko inne stoi; dopiero wtedy pętla staje. Rysowanie ok. 60/s, dopóki coś się porusza (`MOVE_FRAME_MS` 13,3 ms: 60 Hz każda klatka, 166 Hz co trzecia), 30/s tylko przy samym oddechu/pyle po uspokojeniu (`idle`). Zegar oddechu/pyłu płynie tylko z dt pętli.
Na żywo (lane 8, karta panelu na pierwszym planie, rAF 165-166/s, DPR 1, plus-ultra zakładka Portrait, syntetyczny obraz 941×1672 + mapa png16; zdarzenia wskaźnika syntetyczne, klatki prawdziwe; wartości na klatkę przeliczone na 16,7 ms, tylko klatki narysowane):
- Wyjście po 1 s pełnego wychylenia przy krawędzi, dodatki wył.: przez krawędź karty / daleko poza obraz w karcie / `blur` okna: maks. zmiana spojrzenia 0,049 na klatkę (próg testu 0,05), maks. przyspieszenie 43 jedn./s² (sprężyna ≤ ω² = 64; stary model 291-805), krycie ≤ 0,035 na klatkę, światło/rim ≤ 0,029; rysowanie 55/s przy 166 Hz; płótno schowane po 1,82 s, ostatnia narysowana klatka: krycie 0,004 i spojrzenie 0 (bez „pyknięcia”), pętla staje w tej samej klatce.
- Dodatki wł. (domyślne): wyjście = płynne przejście w oddech (0,049/klatkę, 43 jedn./s², krycie stale 1, pętla dalej, potem 27-33 rys./s w spoczynku).
- Powrót kursora w połowie powrotu (po 250 ms, po drugiej stronie obrazu): ciągłe, bez skoku prędkości; ten przypadek to „teleport” celu przez cały obraz, więc 0,10 na klatkę (sprężyna za kursorem, test Node: ≤ 0,11), przyspieszenie 96. Wejście z zewnątrz: płótno pojawia się z kryciem 0,006 → narasta, 55 rys./s.
- Symulacja (Node, `node dev/test-portrait-motion.mjs --print`, 30/60/144/166 Hz z jitterem): maks. 0,049 na klatkę, pierwsza klatka po wyjściu 0,003-0,016 (stary model 0,079-0,081), przyspieszenie 36-58 (stary 291 / 805).

### 2. Dekoder (adversary F3)
`parallax-core.mjs`: `inflateZlib` strumieniowo z twardym limitem (czytanie stoi po `maxBytes`, reszta strumienia anulowana, IDAT podawane po kolei bez sklejania); `decodePng` sprawdza IHDR (piksele, bajty linii) PRZED dotknięciem danych i nadmuchuje dokładnie `pngRawSize` = Σ h·(1+stride) bajtów; `DEPTH_LIMITS`: `map` (portrety, tokeny, `api.depthMaps.load`): plik ≤ 64 MB, ≤ 4096² px, ≤ 64 MB linii; `window` (okno W6-L): 160 MB / 40 MP / 160 MB. Błędy przekroczenia mają `code: "too-large"`, widok portretu dostaje status `error` z powodem (bez wyjątku na zewnątrz). `prepareDepth` = jeden tor (bajty → głębia → kondycjonowanie → half float): PNG zmniejszany boxem już przy konwersji (`depthFromPng({factor})`, bez pełnej kopii Float32), mapy nie-PNG: rozmiar z nagłówka (`imageSize`: PNG/JPEG/WebP VP8/VP8L/VP8X/GIF) i odmowa przed dekoderem przeglądarki, potem `createImageBitmap` od razu w rozmiarze docelowym + limit pikseli po dekodowaniu. Testy: bomba 1 GB (≈ 1 MB zlib) zatrzymana po 4096 B w < 1,5 s; PNG 1×1 z IDAT 64 MB dekodowany z 2 bajtów; nagłówek 64 MP RGBA 16-bit odrzucony bez wywołania inflate.

### 3. Koszt otwarcia karty
Dekodowanie, zmniejszenie mapy do ≤ 1024 px (941×1672 → 470×836) i kondycjonowanie w module workerze (`parallax-worker.mjs`, ten sam `prepareDepth`; bez workera ten sam tor na wątku głównym), wynik jako half float (Uint16, przesłany bez kopii, wgrywany jako `HALF_FLOAT`). Obraz + mapa (= „asset”) wspólne dla wszystkich kart tego samego obrazu (klucz: obraz, mapa, `rev`, format, dilate, blur); kontekst, shader i tekstury trzymane 10 s po zamknięciu ostatniej karty.
Liczby (lane 8): przed: `conditionDepth` 941×1672 na wątku głównym 756 / 839 ms (pomiar teraz, w tej samej stronie; audyt: zadanie 870-980 ms); po: 0 zadań > 50 ms na wątku głównym od otwarcia karty do gotowości (PerformanceObserver longtask), worker 215 ms (poza wątkiem), wgranie tekstur 7,4 ms, gotowe 268 ms po utworzeniu widoku. Trzy karty tego samego obrazu: 1 asset (refs 3), druga i trzecia gotowe po 51 i 41 ms, 0 długich zadań; pamięć GPU (wyliczona, nie mierzona): obraz 941×1672 RGBA8 z mipmapami ≈ 8,4 MB + głębia 470×836 RGBA16F ≈ 3,1 MB ≈ 11,5 MB łącznie zamiast ≈ 21 MB na kartę. Ponowne otwarcie w ciągu 10 s: gotowe po 7 ms, bez nowego kontekstu i bez ponownego budowania; po 11 s kontekst i tekstury zwolnione.

### 4. Strażnik klatek (bug hunt F8)
`createCostGuard` (`portrait-core.mjs`): decyduje z WŁASNEGO kosztu: CPU kroku pętli + czas GPU z `EXT_disjoint_timer_query_webgl2` (`parallax-gl.mjs` `timerBegin/End/Poll`; na lane 8 dostępne). Średni koszt > 8 ms = wyłączenie (twardy próg ostatniej szansy). Wolna strona (mediana odstępu > 55 ms): przy znanym czasie GPU wyłączenie tylko, gdy nasz koszt ≥ 30% klatki; bez timera GPU porównanie wł./wył.: 20 klatek bez naszego rysowania (ruch i zegar wstrzymane, więc bez skoku po porównaniu); wyłączenie tylko, gdy strona bez nas wyraźnie przyspiesza; inaczej spokój na 30 s. Próbka = odstęp klatki PO naszym rysowaniu. Na żywo: obce obciążenie 70 ms/klatkę przez 9 s przy ruchu kursora: mediana 72,6 ms, nasz koszt 2,07 ms (GPU 0,56) → „ok”, efekt działa (stary strażnik wyłączyłby go po medianie > 55 ms); sztucznie drogie rysowanie (`api.parallax.portraits.simulateDrawCost(12)`): wyłączenie po 0,58 s, kontekst zniszczony, jedno powiadomienie (nowy tekst en/pl: „rysowanie zajmowało za dużo czasu w każdej klatce”). Ścieżka porównania wł./wył. sprawdzona tylko testem Node (na lane 8 timer GPU był).

### 5. Okna odczepione (bug hunt F9)
Widok używa okna `<img>` (`img.ownerDocument.defaultView`): obszar widoku (`innerWidth/innerHeight`), `resize`, `blur`, `visibilitychange`, DPR, `getComputedStyle`, Resize/Intersection/MutationObserver z tego okna; płótno tworzone w dokumencie obrazu. Pętla biegnie na `requestAnimationFrame` okna, które pokazuje jakiś widok (główne, gdy widoczne, inaczej odczepione); czas rAF przeliczany na zegar okna głównego (`timeOrigin`). Przeniesienie karty (Foundry `adoptNode`) wykrywane w `relayout`/`step` = ponowne związanie w nowym oknie. NIE sprawdzone na żywo: panel przeglądarki Claude otwiera `window.open` odczepionej karty w tej samej karcie (strona gry zastąpiona `/detached/index.html`), więc dwóch okien naraz nie da się tu mieć.

### 6. Drobniejsze
- Rysowanie przy ruchu ok. 60/s (przy 166 Hz: 55/s, wcześniej 166/s).
- Kontekst + shader + tekstury trzymane 10 s po ostatnim widoku (licznik `counters.contexts` nie rośnie przy ponownym otwarciu).
- `rev` z indeksu głębi (W6-R): `?v=<rev>` przy pobieraniu mapy, sidecara i obrazu (`withRev`), nowy `rev` = nowy widok i nowy asset; ścieżki kodowane przez `encodeDataPath` z depth-index (gdy brak: jak dotąd). `api.depthMaps.load` przekazuje `rev`.
- API: `status()` (`assets`, `counters`, `gpuTimer`, `gpuMs`, `lingering`, widoki: `asset`, `shared`, `readyMs`, `timing`, `motion`, `detached`), `trace(on, max)` (seria klatek), `simulateDrawCost(ms)` (tylko do sprawdzeń).
- Sterta JS 208 → 484-518 MB po 25 otwarciach (audyt): NIE sprawdzone; panel przeglądarki nie daje wymuszonego GC ani zrzutu sterty (brak CDP w tym narzędziu). Wspólne assety i zamykanie bitmap/tekstur po 10 s zmniejszają liczbę alokacji na otwarcie, ale wycieku nie potwierdzono ani nie wykluczono.

### Testy
`dev/test-portrait-motion.mjs` (10, nowy: sprężyna, `pointerTarget`, serie wyjścia / wejścia / powrotu w połowie przy 30/60/144/166 Hz, stary model dla porównania, dodatki wł./wył., limity rysowania, strażnik: obce obciążenie nie wyłącza, drogi efekt wyłącza, znany GPU, porównanie wł./wył., okablowanie); `dev/test-parallax-core.mjs` 28 (+7: bomba zlib, bomba PNG, limity z nagłówka, `imageSize`, wczesne zmniejszenie, half float, `withRev`, okablowanie workera); `dev/test-portrait-parallax.mjs` 27; `dev/test-parallax-fx.mjs` 14 (linie portretu na nowe nazwy; 3 linie tokenów wg W6-U). Wszystkie 33 `dev/test-*.mjs` exit 0 (w tym `test-lang-expand.mjs`, `test-token-parallax*.mjs`); `node --check` zmienionych skryptów OK.

### Niezweryfikowane
Okno odczepione na żywo (patrz 5), porównanie wł./wył. strażnika na żywo (timer GPU był dostępny), wyciek sterty (patrz 6), DPR 2, prawdziwe ruchy myszy (zdarzenia syntetyczne, klatki prawdziwe), prawdziwy portret właściciela (użyty syntetyczny obraz), Electron / serwer właściciela, teksty pl na żywo. Zmierzona pamięć GPU (podana wyliczona).

## W6-W: paralaksa tokenów przy 30 tokenach i w prawdziwej walce (tylko test i pomiar, kod modułu nietknięty)

Warunki: lane 8, `http://127.0.0.1:30008`, własna karta panelu przeglądarki na pierwszym planie (rAF 165-166/s), DPR 1, okno 1233×1265, WebGL2, `EXT_disjoint_timer_query_webgl2` dostępne; świat invincible (plus-ultra 0.20.2 z taktyką wł., moinen-maps 0.7.1), scena The Warehouse (5102×6650, siatka 350, deszcz/strefy moinen-maps). Moduł włączony w konfiguracji świata. Ticker Foundry ograniczony ustawieniem rdzenia maxFPS 60 = ok. 55 kl./s (odstęp 18,2 ms) we WSZYSTKICH scenariuszach. Kod: HEAD fa97a88 + NIEZACOMMITOWANE zmiany równoległego agenta od światła (m.in. `token-core.mjs`, `token-parallax.mjs`, `parallax-fx.mjs`, zmienione ok. 01:20, strona MG przeładowana po nich; np. siła światła tokenów u gracza 0,8 zamiast 0,6 przy pierwszym wczytaniu MG). Po teście: wpisy indeksu usunięte, pliki skasowane, `lane8.ps1 restore`, karta zamknięta, slot oddany.

Ustawienie: 11 tokenów sceny usunięte, 30 nowych tokenów (niepołączonych) z 24 aktorów `superhero`: 24 z mapą głębi (18 obrazów, 6 obrazów na dwóch tokenach = wspólna tekstura), 6 bez mapy. Mapy syntetyczne (elipsa × alfa obrazu, 500×500): 12 `gray8`, 6 `png16` (własny koder PNG 16-bit), w `ai-image-gen/_tests/tokens30/`, wpisane przez `api.depthMaps.remember`. Flaga sceny `tokenParallax` wł., dodatki domyślne (oddech 0,5, światło, pył 0,4), napęd `pointer`, siła 0,5.

Metoda: czas klatki = `ticker.elapsedMS`; CPU klatki = od callbacku tickera o priorytecie 100 do callbacku −100; GPU klatki = zapytanie TIME_ELAPSED obejmujące całą klatkę tickera (pierwsza próba z `prerender/postrender` łapała też małe rendery do tekstur: odrzucona); przebiegi filtrów = licznik `FilterSystem.applyFilter`; nasze = `counters.applies` / klatkę; pamięć tekstur = suma `managedTextures` (szacunek); long taski = PerformanceObserver. Czas GPU skacze między seriami (np. „wł. w spoczynku” 3,15 i 5,99 ms w dwóch seriach), więc koszt modułu podany z serii przeplatanych wył./wł. (2-3 powtórzenia po 4 s, mediana). Wył. = ustawienie świata `tokenParallax` false.

### Liczby (zweryfikowane na żywo)
| Scenariusz | widoczne tokeny z mapą | filtry wł. (med/maks) | nasze przebiegi/kl. | GPU kl. wył. → wł. (ms, med) | CPU kl. (ms, med/p95) | kl./s, maks. odstęp | long taski |
|---|---|---|---|---|---|---|---|
| Spoczynek, przegląd (zoom 0,28, 30/30 na ekranie), kursor poza planszą | 24 | 12/12 (animowane 12) | 12 | 2,59 → 3,20 (+0,6) | 1,6 → 1,8 | 55, 18,3 | 0 |
| Spoczynek, zoom 0,6 | 9 | 9 | 9 | 2,27 → 2,78 (+0,5) | 1,5 → 1,6 | 55, 18,3 | 0 |
| Spoczynek, zoom 1,0 | 4 | 4 | 4 | 2,15 → 2,62 (+0,5) | 1,5 → 1,5 | 55, 18,3 | 0 |
| Kursor stoi nad tokenem (0,28) | 24 | 12/18 | 12,8 | (jedna seria) 3,01 | 1,9/2,3 | 55, 18,3 | 0 |
| Kursor przemiata tokeny (0,28, 8 s) | 24 | 24/24 | 23 | 1,34 → 2,18 (pojedyncze serie, szum); p95 5,9 → 6,1 | 1,7/2,9 → 2,1/3,4 | 54,9, 24,3 | 0 |
| Zoom oscylacja ×0,6-1,4 (canvas.pan co klatkę) | 24 | 17/22 | 17 | 2,58 → 3,28 | 1,7 → 2,0 | 55, 18,3 | 0 |
| Przesuwanie widoku (canvas.pan co klatkę) | 24 | 16/17 | 16 | 2,92 → 3,24 | 1,7 → 2,0 | 55, 18,3 | 0 |
| Camera, spoczynek (0,28) | 24 | 24/24 | 24 | 3,57 (wobec wył. ok. 2,6) | 1,8/2,2 | 55, 18,3 | 0 |
| Camera, przesuwanie / zoom (0,28) | 24 | 24/24 | 23 | 4,06 / 4,12 | 2,0 | 55, 24,2 | 0 |
| Camera, przesuwanie (0,6) | ok. 9 | 9/16 | 10 | 3,33 | 1,8 | 55, 18,3 | 0 |
| Walka: 6× `nextTurn` (30 uczestników) | 24 | 12/12 | 12 | 2,85 | 1,8/2,4 | 54,4, 36,4 (4 kl. > 33 ms) | 0 |
| Walka: ruch aktywnego tokenu 3× (animacja, kursor na nim, `control`) | 24 | 12/18 | 13,3 | 3,03 | 1,9/4,6 | 54,3, 121 | 1 (120 ms) |
| To samo A/B ×2 (wył./wł./wył./wł.) | 24 | - | - | - | p95 4,0 / 4,2 / 3,8 / 4,2 | maks. odstęp 24,3 / 24,2 / 18,3 / 24,2 | 0 |
| 12 tokenów rusza naraz ×2, A/B ×2 | 24 | 12-13 | 12,5-15,6 | 2,64 → 2,97; 2,63 → 2,83 | 1,8 → 2,0 | 54,9, maks. 30,2 (wył.) / 24,3 (wł.) | 0 |
| Gracz (Test Gracz 1), spoczynek 0,28 | 24 | 12 | 12,1 | 3,33 | 1,9 | 54,9, 18,3 | 0 |
| Gracz, przemiatanie kursorem | 24 | 23 | 23,6 | 3,12 (p95 4,64) | 2,3 | 54,5, 30,2 | 0 |

- Własny CPU modułu (`ownCpuMs`, średnia w `apply`): 0,067-0,106 ms/klatkę we wszystkich scenariuszach. Strażnik: `last: "ok"`, mediana 18,2 ms, `lastVerdict` null przez cały test (żadnej próby A/B, żadnego wyłączenia, `disabled` = "").
- Pozostałe przebiegi filtrów sceny bez nas: 12-16/kl. (Foundry/moinen-maps); nasze dochodzą 1:1 (przebieg void pomijany: `voidSkips` = `applies`).
- Limit 12 w trybie `pointer` działa: 24 tokeny z mapą na ekranie → dokładnie 12 animowanych i 12 filtrów w spoczynku; filtry ponad 12 tylko wokół kursora (do 18 przy kursorze stojącym, do 24 przy przemiataniu, potem wygasają).
- Tekstury głębi: 18 wpisów (refs 1-2, suma 24 = liczba widoków), każda 500×500 RGBA16F bez mipmap ≈ 1,9 MiB → ok. 34 MiB GPU (wyliczone z wymiarów, nie zmierzone). Pamięć tekstur Foundry na tej scenie 330-620 MB (rośnie z moinen-maps przy zoomie/przesuwaniu także przy wył. efekcie: 565-585 MB wył. wobec 580-600 MB wł.).
- Gładkość (próbki `look`/amplitud co klatkę tickera, 24 widoki): przemiatanie kursorem maks. zmiana spojrzenia 0,105/kl. (przeliczone na 16,7 ms), maks. |Δ²| 0,039, amplitudy oddech/pył/światło ≤ 0,036/kl.; przesuwanie widoku w trybie `pointer` 0,076 / 0,017; zmiana tury 0,0055 / 0,0014 (amplitudy 0, brak przełączeń filtrów); ruch tokenu pod kursorem 0,071-0,077/kl., |Δ²| 0,017, filtr ruszanego tokenu włączony przez wszystkie 454 klatki. Camera: `look` w raporcie widoku = 0 (spojrzenie camera liczone w `apply`, nie raportowane), amplitudy ≤ 0,027/kl.
- Wyciek (liczniki `status()` przed / po walce, ruchach i 8 przełączeniach wył./wł.): widoki 24 → 24, tekstury głębi 18 → 18, `attached − detached` = 24, `depthLoads − depthDestroyed` = 18; wył. na 11,5 s: 0 widoków, 0 filtrów na meshach, 0 żywych tekstur głębi; przełączenie wył./wł. w ciągu < 10 s używa tych samych tekstur (`depthDestroyed` 0, `depthLoads` 18 po 4 przełączeniach). Sterta JS 210 → 318 MB po ok. 15 min pomiarów (bez wymuszonego GC: nic nie wnioskuje).
- Konsola: 0 błędów, 0 odrzuceń obietnic, 0 ostrzeżeń modułu u MG i gracza przez cały test (przechwycone `console.error`, `console.warn` z „parallax|ai-gen”, `error`, `unhandledrejection`).
- Walka z UI taktyki plus-ultra: 30 uczestników, `rollAll` + `startCombat` bez błędów, pasek inicjatywy u góry i dock widoczne (zrzut), 10 zmian tury (`nextTurn` 6-12 ms), bez przesuwania kamery przez zmianę tury, bez błędów. Gracz widzi pasek inicjatywy i stan walki (runda 1, tura 6).
- Gracz (Test Gracz 1, 3 aktorzy z uprawnieniem właściciela, osobne logowanie w tej samej karcie po wylogowaniu MG): `active`, 24 widoki gotowe, 18 tekstur, 12 animowanych, efekt działa jak u MG, 0 błędów.

### Znalezione problemy (nic nie naprawiane)
1. `status().animated` nieaktualne po wyłączeniu: ustawienie `tokenParallax` wył. → po 11,5 s `views` 0, `loop` false, a `animated` nadal 12. Powtarzalne (3/3). Hipoteza: `detachAll()` / ścieżka wyłączenia nie zeruje `animatedCount` (zeruje go tylko `repick()` i onChange dodatków). Tylko raport API, bez wpływu na obraz.
2. Tryb `camera` nie ma limitu: wszystkie tokeny z mapą na ekranie mają filtr stale włączony (24/24 przy przeglądzie; spoczynek GPU 3,57 ms wobec ok. 3,2 w `pointer` i ok. 2,6 wył.; przy przesuwaniu/zoomie 4,1 ms). Koszt rośnie liniowo z liczbą tokenów na ekranie (ok. 0,04-0,06 ms GPU na filtr przy zoomie 0,28 na tej maszynie). Zgodne z W6-U 7c (limit 12 dotyczy tylko oddechu/pyłu), ale przy 30+ tokenach z mapą to największy stały koszt. Do decyzji, nie błąd.
3. Włączenie filtru przy niezerowym spojrzeniu: w przemiataniu kursorem 2 z 20 włączeń filtru nastąpiły w klatce, w której |look| > 0,01 (w camera 2 z 48, tam `look` z oddechem). Możliwy mikroskok o ≥ 0,01 spojrzenia w chwili włączenia. Nie oglądane, wielkości skoku nie zmierzono. Hipoteza: filtr włączany w `sync()` o klatkę później niż krok sprężyny.
4. Jedno długie zadanie 120 ms (klatka 121 ms) przy pierwszym ruchu + `control` aktywnego tokenu w walce. Nie powtórzone w 4 kolejnych seriach A/B (wył./wł.): 0 long tasków, maks. odstęp 18-24 ms w obu stanach. Źródła nie ustalono (przypuszczalnie pierwsze otwarcie docka/HUD taktyki plus-ultra albo pierwsze rysowanie czegoś w moinen-maps; atrybucja longtask w Chrome nie wskazuje skryptu). Nie przypisane modułowi.
5. Zmiana tury: 4 klatki > 33 ms (maks. 36,4 ms) na 6 `nextTurn` z efektem wł.; serii wył. dla zmian tury nie robiono, więc udziału modułu nie rozdzielono (CPU modułu 0,08 ms, przełączeń filtrów 0, więc mało prawdopodobny).
6. Pomiarowe (nie błąd modułu): czas GPU tej maszyny zmienia się między seriami do ok. 2× (taktowanie GPU); pojedyncze serie wł. vs wył. bywają odwrócone (przemiatanie wył. 1,34 vs wł. 2,18 ms przy p95 5,9 / 6,1). Liczby kosztu tylko z serii przeplatanych.

### Niezweryfikowane
- Wygląd i płynność na oko (nic nie nagrane; jeden zrzut przy zoomie 1,0 zdominowany przez czerwoną strefę i deszcz moinen-maps); mikroskok z pkt 3 nie oglądany.
- Prawdziwe ruchy myszy (zdarzenia `pointermove` syntetyczne na płótnie, klatki prawdziwe); prawdziwe przeciąganie tokenu myszą (ruch przez `update` z animacją); ruch tokenu przez gracza.
- Gracz i MG jednocześnie (jedna przeglądarka naraz: lane lekki); zmiana tury widziana u gracza na żywo w chwili zmiany.
- Dock / pasek taktyki: tylko obserwacja (zrzut + brak błędów), bez klikania w dock.
- Pamięć GPU tekstur głębi wyliczona z wymiarów, nie zmierzona; sterta bez GC.
- Prawdziwe mapy modułu (tylko syntetyczne), DPR 2, słabszy GPU, Electron / serwer właściciela, `prefers-reduced-motion`.
- Wynik dotyczy kodu z niezacommitowanymi zmianami agenta od światła (patrz wyżej); po jego commicie liczby mogą się nieco zmienić.

## W6-V: światło paralaksy (portrety i tokeny): wyraźne, gładkie, bez ciepłego nalotu

Zgłoszenie: opcja „światło” za słaba i daje brudny ciepły nalot; ma wyraźnie, ale gładko i bez ziarna podkreślać plastykę postaci, światło zza kursora. Wersja i `module.json` bez zmian.

### Przyczyny (z renderów, nie z kodu)
- Nalot: stare `fxLightRim` mnożyło kolor przez `0,8 + 0,36·max(N·L, 0)` (na płaskiej powierzchni ok. 1,08) i dodawało ciepły rim `(1; 0,58; 0,44)` plus `pow(N·L, 6)·0,35`: cały obraz robił się różowy (na renderach średnio R +3…5, B +1,5…2,3 na 255; R−B +1,7…2,8), a nie modelowany.
- Słabość: rozpiętość cieniowania (dolnoprzepustowo, p5…p95 stosunku jasności do obrazu bez światła) tylko 1,00…1,11.
- Ziarno: normalne z różnic ±2 teksele mapy 1024 px, rozmytej tylko boxem 3 px: każdy drobny garb mapy = plamka przy ~300-400 px na ekranie.

### Zmiany
- `parallax-core.mjs`: `normalSource` + `NORMAL_SMOOTH` (kanał G tylko dla światła): głębia zmniejszona boxem do ok. 320 px krótszego boku, guided filter samoprowadzony (promień 1,7% krótszego boku, eps 6e-3), box 0,6%, dwuliniowo z powrotem. `conditionDepth({ normals: "guided" })`; domyślnie nadal stary box (okno paralaksy W6-L zostaje ze swoim suwakiem „normal blur”). Raz przy wczytaniu, w workerze; R/B/A bez zmian (test).
- `parallax-fx.mjs` (`GLSL_FX`, wspólne dla okna, portretów i filtra tokenu): `fxNormalK` = szablon ±0,5% krótszego boku (min. 1 teksel); `uRelief` = wysokość głębi 1 jako ułamek krótszego boku (0,13), shader zamienia na nachylenie (`relief / (2·k·max(texel))`, czyli 13 × różnica, niezależnie od rozdzielczości). Cieniowanie WZGLĘDEM PŁASKIEJ POWIERZCHNI: `c × (1 + fig·light·1,5·clamp(N·L − L.z, −0,35, 0,6))`, nachylenie ograniczone do 0,8, światło 41° nad obrazem od strony kursora (stała elewacja). Usunięte `pow(nl,6)·0,35` i ciepły kolor; rim neutralny, wzmocnienie 1. Dwie poprawki z renderów (nie było ich w kandydacie R): (a) `fxOnSurface(d, g)`: piksel poniżej wygładzonej powierzchni (tło lub dalsze włosy za krawędzią) nie dostaje światła — bez tego ciemna „aureola” wzdłuż włosów od strony przeciwnej do kursora (1,3-3,3% pikseli ciemniejszych niż 0,6× obrazu); (b) przyciemnianie gaśnie na stromych zboczach (nachylenie 0,7…1,6): bez czarnych kresek na cienkich pasmach. `LIGHT`, `normalK`, `reliefFor`, `lightShade` (lustro JS do testów).
- `portrait.mjs`: światło = `effectAmount(M.light, look)` (siła z ustawienia jest wprost ilością światła; zniknęła ukryta baza 0,6 / 0,5 z suwaków okna), rim = to samo × 1, `relief: LIGHT.relief`, `portraitCondition(view)` (guided, `normalBlurPx: 0`); klucz assetu ma „guided” zamiast `normalBlur`. Rampa/sprężyna/zanik światła (`effectAmount`, `stepMotion`, krycie) bez zmian.
- `token-core.mjs` / `token-parallax.mjs`: `TOKEN_CONDITION` (guided) dla loadera W6-T i zapasowego workera/inline; `TOKEN_LIGHT 1`, `TOKEN_RIM = LIGHT.rimGain`, `TOKEN_RELIEF = LIGHT.relief`; ta sama waga `fxOnSurface`. Kontrakty `loadDepthConditioned`, `rev`, cache wpisów, sprężyny `ampL`, wyjścia alfa filtra bez zmian.
- `parallax-app.mjs`: `relief: LIGHT.relief` (okno dostaje nowe cieniowanie; jego suwaki light/rim 0,6/0,5 dalej działają jako ilość).
- Domyślne: siła światła portretów 1 (bez zmian), tokenów 0,6 → 0,8 (`FX_DEFAULTS`, a przez nie `initial` ustawień). Bez migracji zapisanych wartości: zapisane 0,6 nie da się odróżnić od świadomego wyboru; znaczenie „1 = domyślna ilość światła” zostaje. Lang en/pl: „ciepłe światło konturowe” → „jasne”, „Delikatne cieniowanie” → „Cieniowanie”, podpowiedź siły portretu bez „1 = tak jak tam ustawiono” (teraz: ustawienia typu włączają/wyłączają, 1 = domyślnie).

### Liczby
- Wczytanie (Node, synt. mapy, mediana 7 przebiegów): `conditionDepth` 470×836 box 156 ms → guided 164 ms; 512×512 100 → 111 ms; 941×1672 689 → 702 ms (w workerze). Na żywo (worker loadera, rudy portret 576×1024 głębi): 181 → 212 ms; token 288×512: 70 → 79 ms. Poza wątkiem głównym.
- Klatka: ta sama liczba odczytów tekstury (4 × G; G czytane też raz z `dep`, już pobranego), kilka operacji ALU więcej. GPU (EXT_disjoint_timer_query, 60 rysowań, lane 8): portret 420×746 mediana 0,042 ms stary = nowy (p90 0,047 / 0,044); filtr tokenu 200 px 0,0276 ms stary = nowy. Nic per klatkę na CPU.
- Render (lane 8, prawdziwy `ParallaxRenderer` / prawdziwy `TOKEN_FS` przez PIXI Foundry, te same uniformy co `portrait.mjs draw()` / `TokenDepthFilter.apply`; wychylenie 0,85; porównanie z tym samym renderem bez światła):
  - nalot: średnia zmiana R/G/B stary +3,2…+5,0 / +1,8…+2,8 / +1,5…+2,3, R−B +1,7…+2,8 → nowy −2,6…+1,3 na kanał, R−B −2,5…+0,1 (portrety); tokeny stary R−B +1,2…+2,1 → nowy −1,8…+0,1;
  - siła: rozpiętość cieniowania (sam szary obraz, dolnoprzepustowo p5…p95, 128 = płasko) stary 124…137 / 124…139 → nowy 97…152 / 96…160; portret w kolorze: stosunek jasności p5/p95 0,96/1,15 → 0,74/1,27 (rudy), 0,94/1,16 → 0,71/1,35 (biała);
  - ziarno: na gładkich fragmentach (szary obraz) odchylenie górnoprzepustowe / rozpiętość cieniowania 7,2% / 7,0% → 4,8% / 4,3% (bezwzględnie rośnie z 1,0 do 2,6, bo samo cieniowanie jest ok. 4× mocniejsze).
- Arkusze (scratchpad, NIE w repo): `C:\Users\santa\AppData\Local\Temp\claude\48dc353776a1781e\e32e673b-a024-4493-b9df-62e1bbb48688\scratchpad\w6v\sheet_portrety.png` (przed | po, kursor lewo / środek-góra / prawo, 300×533 jak na karcie), `…\w6v\sheet_tokeny.png` (tokeny 200 px, powiększone 2,5×), `…\w6v\sheet_cieniowanie.png` (samo cieniowanie na szarym obrazie). Widać: przed = różowa mgiełka na całej postaci (szczególnie białe włosy), forma ledwo widoczna, plamkowate; po = kolory jak w obrazie, twarz, szyja, kołnierz, naramienniki i brzuch wyraźnie zaokrąglone od strony kursora i ocienione po drugiej, gładko; na cienkich pasmach włosów zostają cienkie jasne krawędzie (rim) i delikatne ciemne linie po stronie cienia.

### Testy
- `dev/test-parallax-fx.mjs` (15): stary test „parity” sprawdza teraz, że stare światło zniknęło; nowy test W6-V (stałe, kod GLSL, lustro JS: płasko = 1, symetria, granice, limit nachylenia, szablon/relief niezależne od rozdzielczości, okablowanie portretów/tokenów/okna); domyślna siła tokenu 0,8. `dev/test-parallax-core.mjs` (29): `normalSource` (R/B/A bez zmian, szum krzywizny G guided < ½ boxa, krawędź sylwetki zachowana, rampa bez przesunięcia). `dev/test-token-parallax-w6u.mjs`: `prepareDepthTexture` = ta sama ścieżka z `TOKEN_CONDITION`. Wszystkie 33 `dev/test-*.mjs` exit 0.

### Na żywo (lane 8, `http://127.0.0.1:30008`, własna karta panelu, GM, świat invincible; moduł NIE był włączony w świecie: kod importowany wprost z `/modules/moinens-ai-gen/...`, stary kod = eksport HEAD do katalogu tymczasowego w module; obrazy = kopie portretów rudy/biała; pliki tymczasowe skasowane, nic nie dodane do repo, `lane8.ps1 restore`, slot oddany)
Zweryfikowane: renderami jak wyżej (portrety i tokeny, przed/po, trzy kierunki), pomiary GPU i czasu workera.

### Niezweryfikowane
- Prawdziwa karta aktora z `portrait.mjs` i prawdziwy token na płótnie z `TokenDepthFilter` (render przez te same shadery i te same wzory uniformów w harnessie, nie przez widoki modułu). Ruch na oko (tylko klatki statyczne; zanik światła i sprężyny nietknięte). Okno paralaksy W6-L z nowym cieniowaniem i starym boxem G (nie otwierane). Inne portrety niż dwa testowe, mapy z maską, DPR 2, słabszy GPU. Zapisane w świecie wartości siły tokenów (bez migracji).

## W6-X: paralaksa tokenów: licznik `animated`, limit w trybie camera, filtr włączany klatkę wcześniej, A/B walki (poprawki z W6-W)

Pliki: `scripts/parallax/token-core.mjs`, `scripts/parallax/token-parallax.mjs`, nowy `dev/test-token-parallax-w6x.mjs` (5 testów), `dev/test-parallax-fx.mjs` i `dev/test-token-parallax-w6u.mjs` (asercje starego warunku `filter.enabled` w trybie camera). Bez tekstów UI, wersja i `module.json` bez zmian.

### Zmiany
1. `status().animated`: zmienna `animatedCount` usunięta; liczby (`animated`, nowe `cameraSelected`, `enabled`) liczone z żywych widoków (`countViews`). Po `detachAll()` widoków nie ma, więc 0. Także `tick`, `stepNow`, `pick` używają `animatedNow()`.
2. Tryb `camera` z limitem `MAX_CAMERA_TOKENS` = 12 (jak `MAX_ANIMATED_TOKENS`): `pickCamera` (czyste, token-core) wybiera tokeny NA EKRANIE najbliższe środka, odległość liczona do KRAWĘDZI tokenu (duży token blisko środka wygrywa), histereza (wybrany liczy odległość × 0,8 − 24 px: bez przeskoków przy granicy w czasie przesuwania). Każdy widok ma ilość kamery `ampC` 0..1 na sprężynie W6-U (`stepAmp`, `CAMERA_OMEGA` 6, ok. 1 s): wejście do zbioru = narastanie przechyłu od płaskiego, wyjście = wygaszanie, potem filtr wyłączony. Spojrzenie w `apply` = `cameraLook × ampC`, potem oddech (`cameraEffLook`); po ustaleniu (ampC = 1) dokładnie jak przed W6-X, więc dla ≤ 12 tokenów na ekranie wygląd w spoczynku bez zmian. W camera oddech/pył dostaje TEN SAM zbiór (wcześniej najbliżsi kursora), więc filtrów nigdy nie ma więcej niż limit + wygasające. Token, który zszedł z ekranu, zeruje od razu ampC/oddech/pył (niewidoczny) i wraca od zera (płynne narastanie zamiast pełnego przechyłu przy krawędzi). Pozycja na ekranie liczona ze ŚWIEŻEJ transformacji sceny (`stageClient`: `stage.transform.updateLocalTransform()`, bo `worldTransform` odświeża dopiero render), od razu w `canvasPan`; ponowny wybór co 250 ms, gdy `pickDue` (pan, resize, ruch tokenu, zmiana ustawień). Kroki w camera tylko dla widoków nieustalonych lub animowanych (wcześniej wszystkie co klatkę przy dodatkach).
3. Filtr włączany klatkę WCZEŚNIEJ: gdy krok sprężyny włączyłby wyłączony filtr, widok zostaje w tej klatce w poprzednim stanie spoczynku (`motionState`/`setMotionState`, `shouldArm`), filtr jest już włączony (obraz identyczny jak bez filtra: przesunięcie 0, bez światła/pyłu), ruch rusza od następnej klatki. Flaga `arming` trzyma filtr włączony do następnego kroku: bez niej `sync()` z `canvasPan` wyłączał go z powrotem i w camera token przy przesuwaniu nie ruszał (złapane na żywo: 5783 „uzbrojeń” w jednej serii, po poprawce 71-79). Przyczyna z W6-W: pierwszy krok sprężyny przy celu ok. 1 to ok. 0,017 spojrzenia (55 kl./s; przy dłuższej klatce do 0,06), a w camera filtr włączał się od razu z pełnym spojrzeniem pozycji (do 1,0).
4. Zmiana tury i pierwszy ruch w walce: zmierzone A/B (wł./wył.), NIE nasze (niżej). Bez zmian w kodzie.

### Liczby (lane 8, `http://127.0.0.1:30008`, własna karta, MG, The Warehouse, 30 tokenów: 24 z mapą (18 obrazów, 6 dzielonych), 6 bez; mapy syntetyczne gray8 (elipsa × alfa), `tokenParallax` sceny wł., dodatki domyślne)
Metryka włączeń: klatka, w której filtr widoku został NARYSOWANY (licznik `applied` wzrósł), a w poprzedniej nie; |spojrzenie| = |uOff| / (siła × MAX_SHIFT) z uniformu, czyli to, co faktycznie narysowano.

a) Prawdziwe klatki (rAF 166/s, ticker ok. 55 kl./s, tylko NOWY kod; potem okno aplikacji przestało być widoczne, rAF spadł do 1-3/s):
- spoczynek pointer, zoom 0,28: filtry 12/12, GPU kl. mediana 3,03 ms; wył. efekt: 2,90 ms.
- camera spoczynek (0,28, 24 tokeny z mapą na ekranie): filtry 12/12 (W6-W: 24/24), GPU 3,10 ms (W6-W: 3,57, przy pointer ok. 3,2).
- camera przesuwanie 0,28: filtry med./maks. 15/20 (W6-W 24/24), GPU 3,23 (W6-W 4,06); zoom ×0,6-1,4: 10/12 (W6-W camera 24/24), GPU 3,17 (W6-W 4,12); przesuwanie 0,6: 6/12, GPU 3,12 (W6-W 3,33, 9/16).
- włączenia przy |spojrzenie| > 0,01: camera przesuwanie 0/20, przy 0,6: 0/28, zoom 0/5; kursor przemiata 0/24 i 0/10. Maks. zmiana spojrzenia na klatkę: camera 0,042 (przesuwanie/zoom), pointer 0,086-0,115 (przemiatanie; W6-W 0,105).
- pkt 1: `animated` 12 → wył. ustawienia → `animated` 0, `cameraSelected` 0, widoki 0, `loop` false; wł. → 12 i 24 widoki.
- CPU klatki 1,7-1,9 ms, odstęp 18,2/18,3 ms, 0 klatek > 33 ms we wszystkich seriach.

b) Stary (4f0867b) vs nowy w TEJ SAMEJ sesji, klatki pompowane ręcznie (`canvas.app.ticker.update` co 18,2 ms, bo okno nie było widoczne; logika klatek i rysowanie prawdziwe, czasy GPU/odstępy z tych serii NIEWAŻNE):

| seria | filtry med./maks. stary → nowy | włączenia > 0,01 stary → nowy |
|---|---|---|
| camera spoczynek | 24/24 → 12/12 | 0/0 → 0/0 |
| camera przesuwanie 0,28 | 20/24 → 15/20 | 12/12 (wszystkie 1,0) → 0/21 |
| camera zoom | 10/24 → 10/12 | 16/16 → 0/5 |
| camera przesuwanie 0,6 | 6/12 → 6/12 | 28/28 → 0/30 |
| pointer przemiatanie ×2 | 19/21, 22/24 → 19/22, 22/24 | 0/24, 0/16 → 0/24, 0/16 |

- W trybie pointer stara wersja tą metryką NIE pokazała włączeń > 0,01 (W6-W: 2/20, mierzone stanem `look`, nie narysowanym uOff); poprawka 3 zamyka to z definicji (test: pierwszy krok przy dt 1/55, 0,036 i 0,1 dawał 1 włączenie > 0,01 na starym schemacie, teraz 0).

c) Pkt 4, A/B wł./wył. (nowy kod, klatki pompowane ręcznie, walka 30 uczestników, plus-ultra 0.20.2 + moinen-maps 0.7.1):
- 6× `nextTurn`: wł. long taski [67, 78] ms, maks. praca klatki na turę 14-74 ms, wywołanie 11-24 ms; wył. long taski [101, 68, 76, 87] ms, 16-53 ms, 12-33 ms. Skoki są tak samo przy wyłączonym efekcie: NIE nasz kod (przypuszczalnie pasek/HUD taktyki lub moinen-maps; nie profilowane).
- Pierwszy ruch aktywnego tokenu po przeładowaniu (2 × wł., 2 × wył., naprzemiennie): maks. praca klatki wł. 62,5 / 26,5 ms (long task brak / 75 ms), wył. 45,4 / 68,5 ms (brak). To samo bez efektu: NIE nasz kod.

### Testy
- `dev/test-token-parallax-w6x.mjs` (5): liczniki z widoków (statycznie + model), `pickCamera` (tylko na ekranie, najbliżsi środka do krawędzi, limit, histereza), model trybu camera 30 i 60 tokenów (spoczynek dokładnie 12 filtrów; przesuwanie średnio 14,5, maks. 19 = 12 + wygasające, nie rośnie z liczbą tokenów; 0 włączeń > 0,01; maks. zmiana na klatkę 0,046), ≤ 12 tokenów = wygląd jak przed (`cameraEffLook` przy ampC 1 = `cameraLook`, oddech jak `withBreath`), włączanie klatkę wcześniej w pointer, okablowanie (`arming`, świeża transformacja, zrzut przy zejściu z ekranu, `effLook` w `apply`).
- Wszystkie 34 `dev/test-*.mjs` exit 0.

### Uwagi z testu (nie błędy modułu)
- Foundry v14 przy `FilePicker.upload` PNG zapisał `.webp` (konwersja przy wysyłce); wpis indeksu wskazujący `.png` dostał 404 i `reportMissing` słusznie usunął wpisy. Mapy testowe = webp (stratne), tylko do pomiaru.
- Po teście: wpisy indeksu usunięte (`forget`), walka usunięta, pliki `ai-image-gen/_tests/tokens30x` skasowane z danych lane 8, `lane8.ps1 restore`, karta zamknięta, slot oddany. Stary kod tylko chwilowo na dysku (`git show 4f0867b:…`), przywrócony `git checkout`.

### Niezweryfikowane
- Porównanie GPU stary vs nowy w jednej sesji na prawdziwych klatkach (okno aplikacji niewidoczne po pierwszej serii: rAF 1-3/s, czekane ok. 15 min); liczby GPU „przed” z W6-W (inna sesja, szum GPU do 2×). Pkt 4 A/B na klatkach pompowanych ręcznie (porównanie wł./wył., nie bezwzględne ms prawdziwej strony).
- Wygląd i płynność na oko (nic nie nagrane): narastanie przechyłu tokenu wchodzącego na ekran w camera (ok. 1 s) to zmiana zachowania przy krawędzi ekranu także dla ≤ 12 tokenów (wcześniej wchodził od razu przechylony: to był ten skok); wymiana zbioru przy przesuwaniu (wygaszanie ponad 12) nie oglądana.
- Gracz, DPR 2, słabszy GPU, prawdziwe mapy modułu, Electron/serwer właściciela, prawdziwa mysz.

## W7-A: AI Tile: zaznaczasz prostokąt na mapie, model go zmienia, wynik wklejany jako Tile

Zlecenie właściciela: „nowy button w ai gen, który pozwala na tworzenie tilei. rysujemy kształt na mapie i wysyłamy to do
modelu z promptem co ma zmienić, a potem wklejamy tile”. Zmiana w trakcie: tylko prostokąt; do modelu dwa obrazy
(1 = zaznaczenie + maska u OpenAI, 2 = kontekst 2× wokół tego samego środka). Specyfikacja: `dev/tile-spec.md`, pytania
z zachowaniem tymczasowym: `dev/tile-questions.md` (10). Wersja modułu bez zmian, nic nie wypchnięte.

**Pliki.** `scripts/tile/tile-core.mjs` (czysta geometria, prompt, Tile), `tile-image.mjs` (render wycinka, maska,
obraz 2 z czerwoną ramką, przetworzenie wyniku), `tile-flow.mjs` (zadanie, Fast/Batch, zapis, Tile), `tile-draw.mjs`
(rysowanie prostokąta), `tile-app.mjs` + `templates/tile-dialog.hbs`, `tile-review.hbs` (okno, wersje, podgląd na mapie).
Zmiany wspólne: `executeGeneration` przyjmuje `editImage` (pierwszy, bez zmniejszania) i `mask` (tylko OpenAI);
`providers/openai.mjs` wysyła `mask`; gałęzie tile w `batch/apply.mjs` i `pick-app.mjs`; ustawienie `tileOptions`;
typ wirtualny `moinens-ai-gen.tile`; 56 kluczy lang pl/en; CSS; README. Testy: `dev/test-ai-tile-core.mjs` (20),
`dev/test-ai-tile-requests.mjs` (8). Wszystkie 36 `dev/test-*.mjs` przechodzą.

**Sprawdzone na żywo (lane 8, MG, scena The Warehouse, siatka 350 px = 1 m, dostawca ZAMOCKOWANY przez
`tileTestHooks.execute`, zero prawdziwych wywołań, kluczy brak):**
- przycisk AI Tile w kategorii Moinens AI Gen; prostokąt rysowany prawdziwym przeciągnięciem myszy = dokładnie
  1400,1750 → 2450,2450 (1050×700 px sceny); przeciąganie narożnika i całego prostokąta działa;
- okno: obraz 1, obraz 2 (2100×1400 px sceny wokół tego samego środka, ramka 25–75 %), maska; żądanie 1056×704;
  „2 obrazy wejściowe, ok. 1398 tokenów (obraz 1: 726, obraz 2: 672 przy 512×336)”; koszt $0.069 za wersję (Flare medium);
- do „dostawcy” poszło: caller `ai-tile`, 2 wersje, obraz 1 1056×704, maska (17 KB), jeden dodatkowy obraz (kontekst),
  prompt z położeniem i zdaniem o masce;
- okno wersji: podgląd na mapie dokładnie w miejscu prostokąta, przełączanie wersji (wersja 2 1024×1024 przycięta
  środkiem do proporcji);
- Akceptuj: plik `ai-image-gen/tiles/the-warehouse/…webp` 1056×704, Tile z granicami 1400,1750,1050×700, rotacja 0,
  elewacja 0, flaga `aiTile.key`; zrzuty przed / okno / podgląd / po: scratchpad `aitile-shots/`;
- ścieżka batcha (`applyTileBatchItem` z fałszywym rekordem, bez wywołania): plik zapisany, Tile 2800,2800,700×350,
  powtórzenie nie robi duplikatu.

**Znalezione i naprawione na żywo.**
- v14: `canvas.primary` to grupa z cache, sama się nie rysuje (render dawał pusty obraz, a plan B ze złożenia plików
  pokazywał INNY wycinek mapy, bo tło sceny w pliku różni się od tego, co rysują inne moduły). Teraz render dzieci
  grupy po kolei, bez pogody; zgodny z widokiem.
- v14: `x`/`y` Tile to punkt KOTWICY kształtu (domyślnie środek), nie lewy górny róg. Pierwsze wklejenie wyszło
  przesunięte o pół rozmiaru. Teraz x/y = środek prostokąta z jawną kotwicą 0.5; złożenie z plików też liczy kotwicę.

**Uwagi.** Na obrazach są znaczniki stref plus-ultra (rysowane w `canvas.primary`), deszcz nie. Pierwsze przeciągnięcie
zaraz po kliknięciu przycisku (w automacie, < 1 s) nie rysuje, bo okno ładuje się dynamicznym importem; człowiek tego
nie zauważy. Log wywołań: `estTokens` nie liczy obrazu 1 osobno (refsCount tak).

**NIESPRAWDZONE.** Prawdziwe odpowiedzi modeli (czy trzymają kadr, czy rozumieją ramkę i dwa obrazy), maska OpenAI
z prawdziwym kluczem, maska w batchu (nie wysyłana), Gemini/OpenRouter z prawdziwym kluczem, okno wyboru wersji z
prawdziwego batcha, gracze (funkcja tylko dla MG).

## W7-B: AI Tile: jeden obraz z czerwonym obrysem, bez maski (po teście na żywo właściciela)

Zlecenie: najpierw „domyślnie bez maski + nowy szablon promptu” (wynik testu: maska całego prostokąta = model rysuje
kadr od nowa), w trakcie zmiana projektu właściciela: zamiast obrazu 1 + obrazu 2 wysyłamy JEDEN obraz = otoczenie
zaznaczenia (domyślnie 2×, przycięte do płótna) z czerwonym obrysem, bez maski; z wyniku wycinamy dokładnie prostokąt.
Wersja modułu bez zmian, nic nie wypchnięte. Szczegóły: `dev/tile-spec.md` (0, 2-6), `dev/tile-questions.md` (wynik
testu, pytania 5, 6, 9, 11, 12).

**Zmiany.**
- `tile-core.mjs`: `contextRect` (otoczenie 1,5/2/3×, przycięte), `planRegion` liczy region z otoczenia (proporcje
  modelu, rozmiar = px sceny w limicie typu), `sel` w regionie, `outlineBands` (obrys tuż POZA zaznaczeniem, 0,4 %
  dłuższego boku, min. 4 px, #ff0000), `tileRaster` wycina z wyniku dokładnie prostokąt zaznaczenia, `inputEstimate`
  dla jednego obrazu (`INPUT_IMAGES = 1`), nowy `DEFAULT_TILE_PROMPT` (wg promptu właściciela + siatka + „No grid
  lines, text or labels”), `LEGACY_TILE_PROMPTS` / `isLegacyTilePrompt` / `tilePromptTemplate`, `normalizeTileOptions`
  (opcja `context`, dawny klucz `mask` pomijany). Usunięte: `contextPlan`, `CONTEXT_EDGE`, `GUIDE_MASK/NONE`.
- `tile-image.mjs`: `outlinedImage` (spłaszczenie na kolor tła sceny + obrys); usunięte `openaiMask`, `contextImage`.
- `tile-flow.mjs`: jeden obraz `sendBlob` jako `editImage`, `extraRefs: []`, bez maski; batch wysyła ten sam obraz
  (bez `prepareRefs`); opcje przez `normalizeTileOptions`.
- `tile-app.mjs` + `tile-dialog.hbs`: jeden podgląd (wysyłany obraz z obrysem), wybór „Otoczenie” 1,5×/2×/3×,
  bez maski; fakty i tokeny dla jednego obrazu. CSS: podgląd do 320 px, bez reguły maski.
- `config-store.mjs`: `patchSavedConfig(key, fn)`; `module.mjs`: przy starcie (MG) zapisany szablon AI Tile równy
  dawnemu domyślnemu -> nowy domyślny.
- lang pl/en: usunięte `CropLabel`, `ContextLabel`, `MaskLabel`, `Mask`, `MaskHint`; nowe `SendLabel`, `Context`,
  `ContextHint`; zmienione `Facts`, `Clipped`, `Inputs`, `InputsTokens`, `Tokens`. README: sekcja AI Tile + znane
  ograniczenie (obiekty na granicy obrysu).
- Testy: `dev/test-ai-tile-core.mjs` 23 (otoczenie 1,5/2/3×, przycięcie przy krawędzi i pozycja, plan OpenAI/Gemini/
  OpenRouter, obrys bez czerwieni w zaznaczeniu, koszt jednego obrazu, wycięcie wyniku, prompt, migracja szablonu,
  opcje), `dev/test-ai-tile-requests.mjs` 8 (jeden obraz u każdego dostawcy, bez maski, kontrakty źródeł). Wszystkie
  36 `dev/test-*.mjs` przechodzą.

**Zweryfikowane na żywo (lane 8, MG „claude”, scena The Warehouse, dostawca ZAMOCKOWANY przez
`tileTestHooks.execute`, zero prawdziwych wywołań, kluczy brak).** W kopii świata lane 8 moduł `moinens-ai-gen` był
wyłączony (w `core.moduleConfiguration` został tylko stary id `ai-image-gen`); włączyłem go tam (tylko lane 8).
- prostokąt 1400,1750 → 2450,2450 (1050×700): otoczenie 875,1400 2100×1400, region 2109×1401, żądanie i obraz
  2048×1360, `sel` ≈ 25–75 %; obrys 8 px: piksel tuż poza zaznaczeniem czerwony, żaden piksel na brzegu zaznaczenia
  czerwony, obraz bez przezroczystości; „1 obraz (2048×1360), ok. 1536 tokenów”, koszt $0.059 (Flare medium);
- okno: jeden podgląd z obrysem, wybór Otoczenie (2× zaznaczone), brak opcji maski (zrzut obejrzany);
- do „dostawcy”: `editImage` = wysyłany obraz, `extraRefs` 0, maska brak, caller `ai-tile`;
- fałszywa odpowiedź 1536×1024 (inny rozmiar niż wysłany; zaznaczenie zamalowane na niebiesko, obrys na zielono):
  kafelek 765×510, w środku 100 % niebieskiego, zero zieleni (także na brzegu), alfa 0 → 255 od brzegu;
- okno wersji: podgląd na mapie 1400,1750 1050×700; Akceptuj: plik WebP, Tile lewy górny róg 1400,1750, 1050×700,
  kotwica 0,5, rotacja 0, elewacja 0, flaga `aiTile` (potem usunięty; plik testowy został w
  `ai-image-gen/tiles/the-warehouse/`);
- krawędź płótna: prostokąt w rogu, otoczenie 3× przycięte do 1620×1030 (`clipped`, zaznaczenie przy lewym górnym
  rogu obrazu), 1,5× → 1020×655 / żądanie 1024×656;
- migracja szablonu: zapisany dawny domyślny (ze zmienionymi białymi znakami) zastąpiony nowym; własny szablon nie;
  zapis typu przywrócony do stanu sprzed testu.

**NIESPRAWDZONE.** Prawdziwy model z NOWYM kodem (właściciel sprawdził metodę ręcznie, nie ten kod): czy usuwa obrys
8 px przy 2048×1360 i czy prompt z siatką działa tak samo; Gemini / OpenRouter z kluczem; Batch (OpenAI JSON
`images/edits` z jednym obrazem) z prawdziwym batchem; wybór Otoczenie w oknie klikany myszą (sprawdzone
programowo przez `prepareJob`); okno w języku polskim (użytkownik testowy ma EN); migracja przy prawdziwym starcie
modułu (sprawdzona wywołaniem tej samej funkcji).
## W8: AI Tile na scenach moinen-maps: widoczność, ukryty przy wklejeniu + fade-in, obraz tylko z mapą

Zlecenia (koordynator, w trakcie trzy dopiski właściciela): (1) wklejony Tile „niewidoczny nawet na elewacji 5” na
scenie moinen-maps (The Warehouse); (2) fade-in ok. 5 s u wszystkich klientów; (3) nowy Tile UKRYTY przed graczami,
fade u MG po wklejeniu i u wszystkich przy odkryciu, informacja + przycisk „Pokaż graczom”; (4) do modelu WYŁĄCZNIE
mapa i kafelki w rejonie (bez tokenów, pogody, efektów, znaczników, bez opcji „efekty”). Wersja bez zmian, nic nie
wypchnięte.

**(1) Widoczność: przyczyny NIE odtworzono.** Lane 8 = ten sam commit moinen-maps (2b7de5c) co u właściciela, scena
The Warehouse z tymi samymi kluczami flag, ta sama ciemność 0,9, te same moduły (oprócz invincible-splash). Kod
moinen-maps nie ukrywa kafelków ani tła i nie zmienia sortowania `canvas.primary` (Foundry v14: elewacja, sortLayer,
sort). Jego warstwy mapy i efektów pod kafelkami: sortLayer 240-258 na elewacji 0 (kafelki 500); nad kafelkami tylko
tokeny, ogień/dym (750/800), para 801, presety 819-825, pogoda 990-1000 i pojemnik „Unlit” stref w grupie efektów
(podświetlenia stref nad wszystkim, wycięte są tylko TOKENY; półprzezroczyste). Na lane 8 kafelek wklejony całym
przepływem (prepareJob -> test seam -> acceptVariant) i przez `createTile` był widoczny: piksel w środku zmienia się
przy włączeniu/wyłączeniu siatki przy zoomie 0,17 / 0,25 / 0,5 / 1 / 1,17, na elewacji 0 i 5, także przy aktywnej
warstwie Kafelków. Plik właściciela (`ai-image-gen/tiles/the-warehouse/…mwnm4wovg8l.webp`) jest nieprzezroczysty.
Log serwera właściciela: Tile `ugbtQhWwcBFAeCNs` istniał 24 s, drugi (`xGs2pQYcCyvUNZae`) 14 s. Pułapka pomiaru: w
ukrytej karcie Foundry odświeża siatkę (alfa, elewacja, sortLayer) dopiero w następnej klatce, a ticker chodzi ok.
1/s, więc odczyt `mesh.elevation`/`sortLayer` zaraz po zmianie jest nieaktualny (pierwszy odczyt: sortLayer 0 zamiast
500). Zmiana w moinen-maps niepotrzebna. Gdy objaw wróci: zrzut `canvas.primary.children` (sortLayer, elevation,
visible) oraz `tile.mesh` (visible, alpha, texture.valid) w karcie właściciela, bez przełączania kart.

**(2)+(3) Ukryty przy wklejeniu, fade-in.**
- `tile-core.mjs` `tileData`: `hidden: true` domyślnie (każdy AI Tile: Fast, wybór wersji, batch).
- nowy `scripts/tile/tile-fade.mjs`: czyste `fadeSeconds` (0-30, domyślnie 5), `fadeFactor` (smoothstep), `fadeOnCreate`
  (kafelek AI, tylko u użytkownika, który go utworzył), `fadeOnUpdate` (kafelek AI, `hidden` -> false, u wszystkich),
  `stopOnUpdate` (ponowne ukrycie kończy fade); runtime: hooki `createTile`, `updateTile`, `deleteTile`, `drawTile`,
  `refreshTile`, `canvasTearDown` + ticker. Zmienia się WYŁĄCZNIE `mesh.alpha` na danym kliencie (cel = alfa, którą
  liczy Foundry: 0,5 dla ukrytego u MG, 1 u graczy); dokument nigdy nie jest zapisywany, więc błąd / zamknięcie sceny
  nie zostawia kafelka z alfą < 1 (koniec, błąd i teardown oddają alfę i ustawiają `refreshState`). `drawTile` gasi
  świeżą siatkę, zanim zobaczy ją klatka; zegar rusza, gdy tekstura jest wczytana (limit 15 s).
- ustawienie świata `tileFadeSeconds` („AI Tile: fade-in (seconds)”, 0-30, domyślnie 5); hooki instalowane w `init`.
- okno wersji po „Akceptuj i wklej” zostaje otwarte: „Kafelek jest ukryty przed graczami” + jak odkryć (HUD, oko) +
  przyciski „Pokaż graczom” (update `hidden: false`) i „Zamknij”; powiadomienie `PastedHidden`. Klucze pl/en, CSS.

**(4) Obraz do modelu: tylko mapa + kafelki.** `tile-core.mjs` `CAPTURE_MAP_LAYERS` [240 woda, 245 drogi, 247 ruiny]
i `captureInclude`: tło tak; kafelki poniżej `foregroundElevation` tak (TAKŻE ukryte: MG z nich buduje mapę, a nowy AI
Tile jest ukryty; w ich kolejności elewacja/sort, z alfą dokumentu); pierwszy plan/dachy, tokeny, pogoda i każde inne
dziecko `canvas.primary` nie (248 odbicia/odłamki, 249 cząstki zniszczeń, 250 dzielnice, 251 poświaty świateł, 255 auta
i zmarszczki, 256/750/800 ogień i dym, 258 strefy, 600 rysunki, 705, 801, 819-825, 990-1000, 100 życie Orbity,
Sequencer/pixel-vfx, nieznane). Siatka, ściany, notatki/pinezki i UI nie są w `canvas.primary`. `renderRegion`
pomija dzieci zamiast je ukrywać; jedyna zmiana stanu (siatki kafelków na czas renderu: alfa 1, `hidden` false,
visible/renderable, czyli wygląd „jak u graczy”, bez półprzezroczystości MG i bez trwającego fade) wraca w `finally`.
Plan B (złożenie z plików) też bierze ukryte kafelki. Opcja „Tokeny na obrazie” usunięta (okno, opcje, klucz lang;
stary zapis `tokens` pomijany); opcji „efekty” nie ma. README zaktualizowane.

**Testy.** Nowy `dev/test-ai-tile-fade.mjs` (5: ustawienie, krzywa/timing, czas 0, decyzje create/update/stop);
`dev/test-ai-tile-core.mjs` 24 (+ `hidden` w `tileData`, `captureInclude` dla wszystkich znanych warstw, opcje bez
`tokens`). Wszystkie 37 `dev/test-*.mjs` exit 0; `node --check` zmienionych skryptów OK.

**Na żywo (lane 8, `http://127.0.0.1:30008`, MG Gamemaster + Test Gracz 1, The Warehouse; zero płatnych wywołań: test
seam `tileTestHooks.execute` i pliki rdzenia Foundry; panel przeglądarki UKRYTY = ticker ok. 1/s; karta `seed` z
127.0.0.1:30000 w tym samym panelu nadpisywała ciasteczko sesji, więc przed uploadem ponowny /join).**
- Obraz: przechwycenie 2100×1400 wokół 1925,2100: „tylko mapa” bez deszczu, tokenów, zabarwienia/obrysów/plakietek
  stref („7”, ogień 6), ruiny (ślady pazurów, gruz) są; dla porównania stara reguła (wszystko) miała je wszystkie (oba
  obrazy obejrzane). Z kafelkami: widoczny A (pergamin), ukryty B nad A (sort 1, pełne krycie), C nad
  `foregroundElevation` pominięty, D (elewacja 2, alfa 0,5) półprzezroczysty — obraz obejrzany. Stan `canvas.primary`
  (visible, renderable, alpha, hidden, sortLayer, liczba dzieci) identyczny przed/po i po wymuszonym błędzie w środku
  renderu (`extract.canvas` rzuca).
- MG po wklejeniu: dokument `hidden: true`; alfa siatki 0 od pierwszej klatki, potem 0,05 / 0,18 / 0,33 / 0,45 ->
  0,5 po ok. 5 s; zrzuty po ok. 2-3 s (słaby zielony prostokąt) i po ok. 7 s (pełne 0,5).
- Gracz (Test Gracz 1): ukryty kafelek `isVisible` false, piksel w środku ten sam z siatką i bez. Po odkryciu przez
  MG: alfa u gracza 0 -> 0,12 (2,2 s) -> 0,38 -> 0,67 -> 0,91 -> 1 (5,2 s); zrzuty gracza w trakcie i po.
- Okno: stan „hidden from the players” z tekstem i przyciskami; prawdziwy klik „Show to players” -> `hidden` false,
  tekst „visible to the players now”, u MG ponowny fade do 1. Teardown w trakcie fade (`canvas.draw()`): stan
  wyczyszczony, alfa siatki 1, alfa dokumentu 1.
- Po teście: kafelki i pliki testowe na lane 8 skasowane, karty zamknięte, slot oddany.

**NIESPRAWDZONE.** Przyczyna „niewidocznego” kafelka u właściciela (nieodtworzona). Płynność fade w pierwszoplanowej
karcie z pełnym rAF (tu panel ukryty: sprawdzone tylko wartości alfy w czasie). Okno po polsku (świat lane po
angielsku). Batch: kafelek z batcha też jest ukryty, ale bez okna (MG odkrywa go przez HUD). Kafelek nad strefami
moinen-maps zakrywa ich obrysy/plakietki w swoim prostokącie (strefy 258 < kafelki 500): zachowanie Foundry, bez zmian.

## W8 poprawka: bez gruzu / zniszczeń na obrazie do modelu (2026-11-19)

**Powód (właściciel, prawdziwy test na The Warehouse).** Warstwa 247 moinen-maps rysuje pixel-artowy gruz zniszczeń na
mapie; model brał go za część mapy i edycja kończyła się na krawędzi gruzu (zbiornik szklany przemalowany tylko do
gruzu, widoczny szew). Do modelu ma iść czysta mapa.

**Zmiana.** `tile-core.mjs` `CAPTURE_MAP_LAYERS` = [240 woda, 245 drogi] (było [240, 245, 247]); 247 dołącza do
pomijanych warstw (komentarz z uzasadnieniem). `tile-image.mjs`: tylko komentarz. Kafelki (także ukryte, poniżej
`foregroundElevation`) bez zmian. Stan tymczasowy (alfa/hidden siatek kafelków) nadal wraca w `finally` (kod renderu
bez zmian). Plan B (`composeRegion`) i tak składa tylko tło + kafelki z plików, więc gruzu nie miał.

**Co jest mapą, a co zniszczeniem (moinen-maps).** 247/248/249 tworzy WYŁĄCZNIE `destruction/display.mjs`
(`layer(247)` = obiekty uszkodzeń: kratery, gruz, spalenizna, zalane dziury, rysy, cięcia, ich statyczny cache
`static-cache.mjs` dodawany do tego samego kontenera i „gumki” z łatami czystej mapy; 248 odłamki/odbicia, 249 pył i
żar). Nic z nienaruszonej mapy tam nie leży, a destruction nie zmienia tła sceny (żadnego zapisu `background` poza
`zones/orbit.mjs`, który dotyczy sceny Orbita). Woda zalanych dziur (flood) jest w 247 (patrz `water/reflect.mjs`),
więc też odpada; 240 to malowana woda mapy, 245 drogi — obie to mapa w stanie nienaruszonym i zostają.

**Testy.** `dev/test-ai-tile-core.mjs` 24 passed (zestaw [240, 245], 247/248/249 jawnie `false`, warunek elewacji
sprawdzany na 245). Wszystkie 37 `dev/test-*.mjs` exit 0.

**Na żywo (lane 8, `http://127.0.0.1:30008`, MG, The Warehouse ze zniszczeniami; zero płatnych wywołań).** Cała
scena 768×1001: nowa reguła (`renderRegion`) = czysta mapa (zbiornik, konsola, skrzynie, rury całe, bez gruzu i
kraterów); dla porównania stara reguła (tło+240+245+247) ma ślady pazurów, krater i gruz na zbiorniku; różni się 24,5%
pikseli. Wycinek 2200×2200 wokół zbiornika z tymczasowym UKRYTYM kafelkiem: kafelek jest na obrazie, gruzu brak;
`captureRegion` auto -> metoda `render`. Stan `canvas.primary` (sortLayer, elevation, visible, renderable, alpha,
hidden), siatek kafelków, dokumentów kafelków i flag sceny identyczny przed/po (3 powtórzenia + po `captureRegion`).
Wszystkie obrazy obejrzane. Po teście kafelek testowy i pliki skasowane, karta zamknięta, slot oddany.

**Uwaga / NIESPRAWDZONE.** Panel przeglądarki był ukryty (rAF stoi; ticker pompowany ręcznie, żeby nowy kafelek się
odświeżył). W tej karcie PIERWSZE wywołanie renderu zaraz po imporcie dało pusty obraz (kolejne poprawne); w produkcji
`captureRegion` auto wtedy przechodzi na plan B — niezwiązane z tą zmianą, nie badane dalej. Prawdziwa edycja modelu
po zmianie (płatna) nie była robiona: czy szew zniknie, sprawdzi właściciel.

## W9: AI Tile: edycje poza obrysem (ostrzejszy prompt + kafelek powiększany o zmiany modelu)

**Powód (właściciel, prawdziwy model gpt-image-2.6-flare):** „dlaczego edytuje poza zaznaczeniem”. Model dostaje jeden
obraz (otoczenie 2× z czerwonym obrysem) i zwraca cały; obiekt przecinający obrys przemalowuje w całości, także poza
nim, a kafelek był przycinany do zaznaczenia, więc część poza obrysem przepadała i zostawał szew (w środku nowe, obok
stare). Wersja modułu bez zmian, nic nie wypchnięte.

**(1) Prompt.** `DEFAULT_TILE_PROMPT` (tile-core): obrys = twarda granica („if an object crosses the red line, change
only the part of it inside the rectangle and leave the part outside exactly as it is, even if that cuts the object”),
poza obrysem nic nie przerysowywać / czyścić / wyostrzać / przebarwiać ani przesuwać, wprost z gruzem, odłamkami,
rysami, cieniami i stylem pixel-art; „Make the edit meet the untouched surroundings seamlessly at the red line”. Reszta
jak w W7-B. Poprzedni domyślny (W7-B) dopisany jako `LEGACY_TILE_PROMPTS[1]`, więc zapisany niezmieniony stary domyślny
-> nowy przy starcie (`module.mjs`, bez zmian kodu) i w `tilePromptTemplate`; własne szablony (także W7-B z dopiskiem)
zostają.

**(2) Kafelek powiększany o zmiany poza obrysem (Teraz / Fast).**
- `tile-core.mjs` (czyste, testowane): `expandFromDiff({a, b, w, h, sel, lw, opts})` = wysłany obraz vs wynik w tym
  samym kadrze, komórki 4×4 px obrazu analizy (średnia = rozmycie), strefa pominięta = zaznaczenie + obrys + 2× grubość
  obrysu + 1 px (obrys znika w wyniku), próg = max(20, mediana + 6 × MAD różnic komórek poza strefą; model zmienia
  wszystko troszkę), domknięcie o 1 komórkę, skupiska 8-spójne; zostają tylko skupiska DOTYKAJĄCE strefy obrysu i
  ≥ 3 komórek; wynik = zaznaczenie (dokładne ułamki) ∪ ich bbox. `expandTileRect({bbox, region, frac, bounds, pad,
  minGrow})` = ułamki -> px sceny, na powiększonych bokach + `pad`, przycięte do regionu (wysłany obszar) i `bounds`
  (płótno), nigdy mniejsze niż zaznaczenie, bok rośnie od `minGrow`. `EXPAND_DEFAULTS`, `EXPAND_ANALYSIS_EDGE` (512).
- `tile-image.mjs` `measureExpansion(send, result, geom, {bounds})`: oba obrazy zmniejszone do 512 px dłuższego boku
  (wynik przycięty `resultCrop` jak w `tileRaster`), grubość obrysu z `outlineBands`, `pad` = miękka krawędź + jedna
  komórka (px sceny), `minGrow` = jedna komórka (zaokrąglenie przy zmniejszeniu to nie zmiana).
- `tile-flow.mjs`: `processCandidate(job, blob)` (jedna bitmapa: analiza + `processResult` z `tileRect` = prostokąt
  kandydata); kandydat ma pola `rect` i `expansion` ({expanded, grow, threshold, noise} albo null); `acceptVariant`
  zapisuje plik i tworzy Tile z `cand.rect ?? job.tileRect`; `job.bounds` = `canvas.dimensions.rect`. Błąd analizy =
  ostrzeżenie w konsoli, kafelek = zaznaczenie. Test seam `tileTestHooks.execute` nadal zastępuje tylko
  `executeGeneration`, więc jego wyniki idą tą samą drogą.
- Opcja okna `expand` (domyślnie wł., także dla zapisów sprzed W9; `normalizeTileOptions`), checkbox „Expand tile to
  cover changes outside the outline” / „Powiększ kafelek o zmiany poza obrysem” z podpowiedzią; zmiana zapisuje opcje
  i trafia do zadania bez ponownego przygotowania. Okno wersji: karta „Expanded: W×H px” / „Powiększony: …”, podgląd na
  mapie i „pan” w prostokącie wybranej wersji (`MapPreview.setRect`). Klucze pl/en: `AIIMG.Tile.Expand`, `ExpandHint`,
  `Expanded`, `ExpandedHint`. CSS: dwie reguły. README: opis + ograniczenie.
- `tileData` (znalezione na lane 8): Foundry v14 zaokrągla Tile x/y do całych px (`x.integer`), więc przy NIEPARZYSTYM
  boku środek (np. 2062,5 -> 2063) przesuwał kafelek o pół piksela (dotyczyło też zwykłych zaznaczeń o nieparzystym
  boku). Teraz x/y = róg + floor(bok/2), kotwica = floor(bok/2)/bok (0,5 przy parzystym), róg dokładnie w bbox.
- Batch: bez powiększania (wysłany obraz nie jest przechowywany do przyjścia wyniku); kafelek = zaznaczenie jak dotąd.

**Testy.** `dev/test-ai-tile-core.mjs` 28 (nowe 4 na syntetycznych obrazach 240×160 z teksturą mapy, obrysem, szumem i
przesunięciem kolorów modelu: brak zmian poza obrysem (3 poziomy szumu/przesunięcia, też obraz identyczny) -> ten sam
prostokąt; blob przez prawą krawędź -> prawy bok rośnie do bloba + pad, reszta bez zmian, krawędzie zaznaczenia poza
siatką analizy zostają dokładne (regresja z lane 8), także lewy+górny róg; dalekie bloby i plamka 2×2 przy krawędzi
ignorowane, daleki blob nie ciągnie prostokąta; przycięcie do obrazu, regionu i `bounds`, nigdy poniżej zaznaczenia,
`minGrow`, zaznaczenie przy krawędzi obrazu) + zmienione: prompt (twarda granica, gruz/pixel-art), migracja W7-B,
opcje z `expand`, `tileData` (całkowite x/y, kotwica). `dev/test-ai-tile-requests.mjs` 9 (+ kontrakt: wynik test
seamu idzie przez `processCandidate`/`measureExpansion`, plik i Tile z prostokąta kandydata, checkbox, klucze lang).
Wszystkie 37 `dev/test-*.mjs` exit 0.

**Na żywo (lane 8, `http://127.0.0.1:30008`, MG „claude”, The Warehouse, własna karta panelu (panel ukryty), zero
płatnych wywołań i bez kluczy: test seam `tileTestHooks.execute`).** Zaznaczenie 1400,1750 -> 2450,2450 (1050×700),
region 871,1400 2109×1401, wysłany obraz 2048×1360 (render). Sztuczny „wynik modelu” = czysta mapa tego obszaru +
niebieski nalot w zaznaczeniu + elipsa (przemalowany obiekt) od 0,62 do 0,86 szerokości, czyli przez prawy obrys
(prawa krawędź ok. 2690 px sceny) + magentowe koło daleko w lewym górnym rogu + szum ±5 i +3 jasności, zwrócony jako
1536×1024. Wynik: próg 20 (szum: mediana 2,8, MAD 0,2), `grow` {right: 275, reszta 0} -> prostokąt 1400,1750
1325×700 (prawy bok 2725 = elipsa + pad 25 + zaokrąglenie komórki), magenta zignorowana; plik 965×510 (proporcje jak
prostokąt), Tile x 2062 / y 2100, kotwica 0,4996/0,5 -> róg dokładnie 1400,1750, siatka w tym samym miejscu, `hidden`.
Z opcją wył.: prostokąt = zaznaczenie, plik 765×510, Tile 1925,2100. Obraz bez zmian poza obrysem (nalot tylko w
zaznaczeniu): `expanded` false. Pierwsza próba pokazała wzrost lewego/górnego boku o 27/29 px bez żadnej zmiany tam:
zaokrąglenie krawędzi zaznaczenia do px obrazu analizy (0,2508 -> 0,25) -> poprawione (dokładne ułamki + `minGrow`) i
sprawdzone ponownie. Obejrzane (Read) PNG: wysłany obraz z obrysem, „wynik modelu”, złożenie po wklejeniu z wył.
(elipsa ucięta na krawędzi prostokąta = szew) i z wł. (cała elipsa na mapie, za nią mapa, bez szwu, magenty brak),
zbliżenie obu krawędzi obok siebie. Okno: checkbox z etykietą i podpowiedzią, odznaczenie/zaznaczenie -> `opts`,
`job.opts` i zapisane `tileOptions` false/true; podgląd promptu = nowy domyślny; okno wersji: karta „#1 Expanded:
1325×700 px”, podgląd na mapie i `rect` okna = 1325×700. Zapisany szablon typu na lane 8 po starcie = nowy domyślny.
Po teście: kafelki skasowane, pliki testowe (`_tests/w9`, `tiles/the-warehouse/ai-tile-w9-test-*`) skasowane, karta
zamknięta, `lane8.ps1 restore`, slot oddany; karty `seed` (30000) nie dotykałem.

**NIESPRAWDZONE.** Prawdziwy model (płatny): czy ostrzejszy prompt zmniejsza edycje poza obrysem i czy progi (20 /
mediana + 6 MAD / 3 komórki / strefa 2× obrys) pasują do prawdziwego szumu gpt-image (inne kadrowanie, przesunięcie
całego obrazu o kilka px dałoby wiele zmian przy krawędziach obiektów; wtedy kafelek urośnie bardziej niż trzeba,
najwyżej do wysłanego obszaru). Gemini / OpenRouter. Batch (bez powiększania z założenia). Okno po polsku (świat po
angielsku) i wygląd checkboxa / karty na zrzucie (sprawdzone tekstem z DOM). Migracja zapisanego szablonu W7-B przy
starcie: po starcie szablon na lane 8 był nowym domyślnym, ale nie sprawdziłem, co było zapisane przed startem.

## W10: AI Tile zgodny z wyglądem sceny (ciemność, strefy, deszcz) — kafelek AI pod nakładkami mapy

**Powód (właściciel, The Warehouse: ciemność 0,9, czerwone strefy, deszcz, ogień).** Model dostaje czystą mapę, a
wklejony kafelek był jaśniejszym / bardziej nasyconym prostokątem. Doprecyzowanie: kafelek ma wyglądać jak mapa, a
efekty sceny mają się rysować NA nim tak jak na mapie. Wersja bez zmian, nic nie wypchnięte.

**Przyczyna (zmierzona na lane 8).** Ciemność/światła Foundry v14 działają na kafelek identycznie jak na tło: ta sama
siatka `PrimarySpriteMesh` + `PrimaryBaseSamplerShader`, oświetlenie jako filtr całej grupy `canvas.primary`
(`PrimaryCanvasGroupAmbienceFilter`). Kafelek-kopia czystej mapy przy ukrytych wszystkich dzieciach `canvas.primary`
innych niż siatki: średnia różnica w prostokącie 1,2 / 255 (szum webp). Jaśniejszy prostokąt robiły nakładki moinen-maps
rysowane na mapie POD kafelkami (sortLayer kafelków 500 z `Tile#_refreshState`): pojedynczo (różnica w prostokącie
z / bez kafelka) 258 zabarwienie stref 18,5, 252 mokra ziemia deszczu (mnoży barwy mapy, k < 1) 11,6, 247 zniszczenia
10,4, 253 rozbryzgi 1,6; reszta (245, 249, 250, 255, `hr`) < 0,5. Razem przy sortLayer 500: 20,9.

**Zmiana.** Nowy `scripts/tile/tile-layer.mjs`, instalowany w `init` obok fade (`module.mjs`): hook `refreshTile`
(po `refreshState`, który zawsze wpisuje 500) ustawia na KAŻDYM kliencie siatce kafelka z flagą `aiTile` sortLayer
`AI_TILE_SORT_LAYER` = 247,5: nad tłem (0), wodą (240), drogami (245) i warstwą zniszczeń (247), pod 248-258 (odbicia,
pył, dzielnice, poświaty świateł, mokra ziemia, rozbryzgi, auta/zmarszczki, ogień przyziemny 256, strefy 258),
rysunkami 600, tokenami 700, 705, ogniem/dymem 750/800, parą 801, presetami, pogodą 990-1000. Silnik i moinen-maps
same nakładają na kafelek ciemność, światła, strefy, deszcz, także po ich zmianie (nic nie jest pieczone). Dokument
kafelka nie jest zmieniany (elewacja 0, sort jak dotąd). Na scenie bez warstw między 0 a 500 kolejność względem
wszystkiego poza innymi kafelkami jest ta sama co przy 500.
- Dlaczego nad 247, a nie pod: warstwa zniszczeń zawiera „łaty czystej mapy” (obiekt na starszym uszkodzeniu, pociągnięcia
  gumki: oryginalne tło nad wszystkim pod nimi); nad kafelkiem odsłoniłyby starą mapę na edycji. Gruz w prostokącie
  kafelka jest więc zakryty jak przed W10 (zgodnie z W8: model dostaje mapę bez gruzu).
- Wyjątek: ZWYKŁY kafelek na tej samej elewacji, nachodzący (pole > 0) i pod kafelkiem AI (sort <=) -> 500 jak dotąd
  (kafelek AI zostaje nad nim; wtedy nakładki są zakryte jak przed W10). Przeliczane po create/update/delete
  dowolnego kafelka sceny (`refreshState` kafelków AI). Inne kafelki AI też schodzą na 247,5 i zachowują swój `sort`.
- Czyste `aiTileSortLayer`, `rectsOverlap`, `isAiTileDoc`, stałe `AI_TILE_SORT_LAYER`, `TILES_SORT_LAYER`.
- Przechwycenie do modelu (`renderRegion`) idzie po posortowanych dzieciach `canvas.primary`, więc kafelek AI na 247,5
  trafia na obraz w tej samej kolejności co na ekranie (po 240/245, przed zwykłymi kafelkami).

**Testy.** Nowy `dev/test-ai-tile-layer.mjs` (5: położenie względem wszystkich znanych warstw, w tym
`CAPTURE_MAP_LAYERS`; tylko kafelki AI; wyjątek zwykłego kafelka pod spodem: sort równy/wyższy, inna elewacja, bez
nakładania, stykanie krawędzią, inne kafelki AI, liczby jako tekst; `rectsOverlap`; okablowanie hooków i brak zapisu
dokumentu). Wszystkie 38 `dev/test-*.mjs` exit 0.

**Na żywo (lane 8, `http://127.0.0.1:30008`, MG „claude”, własna karta panelu (panel ukryty, ticker pompowany ręcznie,
pogoda „w powietrzu” 990+ ukryta tylko na czas zrzutów, żeby smugi deszczu nie psuły porównań), zero płatnych wywołań,
bez kluczy).** moinens-ai-gen włączony w świecie lane (był wyłączony), na końcu `lane8.ps1 restore`.
- The Warehouse (ciemność 0,9, strefa 7 „ogień 6” na czerwono, deszcz): kafelek-kopia czystej mapy 900×600 przy
  1500,2250 (na granicy strefy): różnica z / bez kafelka w prostokącie 20,9 przy 500 -> 3,3 przy 247,5 -> 0,19 przy
  247,5 z ukrytą 247 (czyli cała reszta to zakryty gruz).
- Cały przepływ: `prepareJob` -> test seam `tileTestHooks.execute` (syntetyczny „wynik modelu” 1536×1019: czysta mapa
  otoczenia, w zaznaczeniu chłodny nalot soft-light + namalowana skrzynia) -> `generateTileVariants` -> `acceptVariant`
  (ukryty, fade) -> odkrycie. Siatka po odświeżeniu: sortLayer 247,5, między `247` a `248` w `canvas.primary`.
  Skok jasności w poprzek krawędzi (2-3 px po obu stronach, środki boków) stary/nowy: lewa 8,3/4,0, prawa 20,8/6,6,
  góra 7,7/3,1, dół 20,6/7,8 (dla porównania zwykły skok 5 px wewnątrz mapy 9,6/5,2). Zrzuty obejrzane: przy 500
  niebieskawy, jasny prostokąt bez czerwieni strefy i bez mokrej ziemi; przy 247,5 czerwień strefy, przyciemnienie
  deszczu i zmarszczki kropel przechodzą przez kafelek tak samo jak obok, skrzynia widoczna, ale w świetle sceny.
- Zmiana ciemności 0,9 -> 0,2 (bez animacji) przy wklejonym kafelku: nadal 247,5, kafelek jaśnieje razem z mapą;
  zrzut obejrzany (przy 500 znów jasny niebieski prostokąt). Ciemność wróciła do 0,9.
- Jasna scena bez stref i pogody (ZZ-t6-plain, ciemność 0): kafelek-kopia 500×400 przez cały przepływ: różnica z / bez
  kafelka 1,8 (resampling), zrzuty obejrzane: prostokąta nie widać, brak regresji.
- Wyjątek: zwykły kafelek pod spodem (sort -1, nachodzi) -> 500 i kafelek AI nad nim w `canvas.primary`; sort zwykłego
  5 -> 247,5; odsunięty -> 247,5; z powrotem -> 500; usunięty -> 247,5.
- Po teście: kafelki testowe i pliki (`_tests/blend`, dwa pliki w `tiles/`) skasowane, karta zamknięta, `lane8.ps1
  restore`, slot oddany; karty `seed` (30000) nie dotykałem.

**Pozostaje / NIESPRAWDZONE.** Szew gruzu: w prostokącie kafelka nie ma pikselowego gruzu/spalenizny warstwy 247, więc
na scenie ze zniszczeniami widać, gdzie gruz się urywa (słabo, ale widać; to zachowanie z W8, bez zmiany). Kafelek nad
zwykłym kafelkiem (wyjątek) nadal zakrywa nakładki. Ogień/dym moinen-maps (256/750/800) nad kafelkiem: na lane 8 nie
było ognia na scenie, sprawdzone tylko kolejnością sortLayer. Widok gracza (hook jest u wszystkich, bez warunku MG) nie
oglądany na żywo. Panel ukryty: płynność w pierwszoplanowej karcie nie oglądana. Prawdziwy wynik modelu (płatny) nie
robiony: jeśli model sam zmieni jasność/kolor w środku, tego W10 nie wyrówna.

## W10b: AI Tile na 247,5 także u gracza (i w karcie, która nie rysuje)

**Objaw.** Gracz (Test Gracz 1) na tej samej scenie: siatka kafelka AI na sortLayer 0, nawet po
`renderFlags.set({refreshState:true})`; ręczne `applyTileLayer(tile)` dawało 247,5 i zostawało.

**Przyczyna (zmierzona na lane 8, nie zależy od roli MG/gracz).** Foundry v14: `Tile#_draw` -> `canvas.primary.addTile`
tworzy `PrimarySpriteMesh` z domyślnym sortLayer 0; 500 wpisuje dopiero `Tile#_refreshState`, a flagi odświeżenia
(`refresh` z `PlaceableObject#draw`, potem `refreshState`) stosuje ticker kanwy (`applyRenderFlags` przed klatką). Hook
`refreshTile` (a w nim 247,5) idzie w tym samym przebiegu. Karta w tle / ukryty panel przeglądarki nie dostaje
`requestAnimationFrame` (zmierzone: rAF nie odpalił, `ticker.lastTime` stoi, `renderFlags.size` = 9 czeka), więc siatka
świeżo narysowanego kafelka zostaje na 0, dopóki karta nie narysuje klatki; `refreshState` tylko dopisuje się do
czekających flag. To samo stało się na żywo u MG w karcie w tle (kafelek utworzony: sortLayer 0, 9 flag czeka; jedno
`canvas.app.ticker.update()` -> 247,5). Odczyt u gracza był więc odczytem przed pierwszą klatką. W zwykłej grze klatka
z siatką na 0 nie jest rysowana, ale ręczne `renderer.render` / przechwycenie obrazu / pomiar w tym oknie widziały
kafelek na tle (pod wszystkimi warstwami moinen-maps).

**Zmiana (`scripts/tile/tile-layer.mjs`).** (1) hook `drawTile`: warstwa ustawiana od razu po narysowaniu siatki (nowy
kafelek, przerysowanie sceny, zmiana tekstury), bez czekania na ticker; (2) `refreshTile` z `refreshState` jak dotąd
(przywraca po każdym wpisaniu 500 w tym samym przebiegu flag, bez klatki pomiędzy); (3) `canvasReady`: przelicza
wszystkie kafelki AI; (4) `reflowAll` (create/update/delete dowolnego kafelka) stosuje warstwę od razu, potem
`refreshState`. Bez strażnika właściwości i bez własnego tickera: Foundry wpisuje sortLayer tylko w `_refreshState`.

**Testy.** `dev/test-ai-tile-layer.mjs` 5 -> 9: atrapa Foundry (siatka na 0 po draw, flagi stosowane tylko przez
„ticker”): warstwa 247,5 zaraz po draw przed klatką, powrót po 500 z `refreshState`, inne flagi nie ruszają warstwy,
przerysowanie (nowa siatka na 0), `canvasReady`, zwykły kafelek pod spodem -> 500 od razu i z powrotem, zniszczona
siatka, inna scena; okablowanie `drawTile` / `canvasReady`. Ze starym kodem 5 z 9 nie przechodzi. Wszystkie 38
`dev/test-*.mjs` exit 0.

**Na żywo (lane 8, slot `ai-tile-player`, MG `claude` na `http://127.0.0.1:30008`, gracz Test Gracz 1 na
`http://127.0.0.2:30008`, The Warehouse aktywna, ciemność 0,9, strefy, deszcz, ogień/dym; panel przeglądarki ukryty, więc
ticker pompowany ręcznie; zero płatnych wywołań, bez kluczy).** moinens-ai-gen włączony w świecie lane na czas testu.
- Stary kod: u MG (karta w tle) nowy kafelek AI sortLayer 0 z 9 czekającymi flagami; po jednym `ticker.update` 247,5.
  U gracza (po wczytaniu, z klatkami) 247,5; dziennik `refreshTile` u gracza: każdy `refreshState` kończy na 247,5.
- Nowy kod, gracz: ticker zatrzymany, MG tworzy kafelek AI -> u gracza `drawTile` już z 247,5, przed jakąkolwiek klatką
  (9 flag czeka); po klatce 247,5. `canvas.draw()` (przerysowanie sceny) przy zatrzymanym tickerze: 247,5 od razu i po
  klatce. Ukrycie / odkrycie przez MG z fade: u gracza po fade alpha 1, 247,5; sąsiedzi w `canvas.primary`: 245, 247,
  [kafelek], 248, 249; żaden obiekt elewacji 0 o warstwie > 247,5 przed nim ani < 247,5 za nim.
- Piksele u gracza (render + `readPixels` tej samej klatki, bez postępu animacji, szum 0; kafelek = kopia czystej mapy
  900×600 przy 1500,2250, pogoda 990+ ukryta tylko na czas próbek): różnica z / bez kafelka w prostokącie 1,1 przy
  247,5 wobec 3,9 przy 500; przy ukrytych nakładkach > 247,5 z / bez 3,76 (gruz 247 zakryty), niebieski tint kafelka
  zmienia środek o 5,94 (kafelek rysowany nad mapą), a ta sama siatka przeniesiona pod tło: 0; z nakładkami tint tylko
  1,83 (strefa / deszcz / ciemność nad kafelkiem jak nad mapą). Ogień / dym (256/750/800/801, 4 obiekty) zmienia
  prostokąt z kafelkiem o 1,99, czyli rysuje się nad nim. Skoki jasności na krawędziach (L/P/G/D): 247,5 3,71/0,54/0,3/0,9,
  bez kafelka 3,45/0,54/0,51/0,9, przy 500 4,45/0,54/0,19/0,9. Zrzut próbki obejrzany (jedna ciągła mapa ze strefą,
  dymem i deszczem).
- MG (nowy kod): po `canvas.draw()` od razu 247,5; ukrycie -> 247,5; odkrycie z fade -> alpha 1, 247,5; ta sama kolejność.
- Po teście: kafelki i plik `_tests/blend/zz-player-copy.png` usunięte, karty zamknięte, `lane8.ps1 restore`, slot oddany;
  karty `seed` (30000) nie dotykałem.

**NIESPRAWDZONE.** Pierwszoplanowa karta z prawdziwym rAF (panel był ukryty; klatki pompowane ręcznie tym samym
`ticker.update`, którego używa Foundry). Wyjątek 500 nie sprawdzany ponownie na żywo (tylko test jednostkowy z atrapą).
Gracz bez widoku sceny (nieaktywna scena) nie dotyczy.
