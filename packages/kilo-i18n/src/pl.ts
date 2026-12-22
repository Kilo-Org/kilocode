export const dict = {
  "agentManager.worker.mode": "Agent Swarm",
  "agentManager.worker.add": "Dodaj agenta Swarm…",
  "agentManager.worker.new": "Nowy agent Swarm…",
  "agentManager.worker.start": "Uruchom agenta Swarm",
  "agentManager.worker.joins": "Sesja nadrzędna:",
  "agentManager.worker.choose": "Wybierz sesję nadrzędną",
  "agentManager.worker.unavailable": "Sesja niedostępna",
  "agentManager.worker.hint": "Udostępnia tablicę i notatnik bez przerywania sesji nadrzędnej.",
  "session.model.connecting": "Łączenie z modelem…",
  "session.model.switch": "Zmień model…",
  "session.provider.unavailable": "Dostawca jest tymczasowo niedostępny",
  "session.retry.countdown": "Ponowna próba za {{seconds}} s",
  "session.model.connectionFailed": "Kilo nie może połączyć się z modelem {{model}}.",
  "session.model.unavailable":
    "Kilo nie może połączyć się z modelem {{model}}. Spróbuj ponownie lub wybierz inny model.",

  "settings.aboutKiloCode.sessionSync.title": "Synchronizuj sesje z Kilo Cloud",
  "settings.aboutKiloCode.sessionSync.description":
    "Twórz kopie zapasowe rozmów, przeglądaj je na telefonie lub kontynuuj pracę z Cloud Agent. Po włączeniu sterowania Remote możesz też pracować w aktywnej sesji na komputerze za pomocą telefonu lub przeglądarki.",
  "settings.aboutKiloCode.sessionSync.yourPreference": "Twój wybór",
  "settings.aboutKiloCode.sessionSync.off":
    "Nowe sesje i zmiany na tym urządzeniu nie będą synchronizowane z Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.unavailable": "Niedostępne",
  "settings.aboutKiloCode.sessionSync.orgDenied":
    "Synchronizacja jest wyłączona w organizacji {{organization}}. Twoja organizacja nie zezwala na synchronizację lokalnych sesji z Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.orgDeniedUnnamed":
    "Twoja organizacja nie zezwala na synchronizację lokalnych sesji z Kilo Cloud.",

  // Kilo Gateway provider translations
  "provider.connect.kiloGateway.byok.prefix": "Aby uzyskać więcej statystyk użycia, użyj ",
  "provider.connect.kiloGateway.byok.link": "BYOK przez Kilo's Gateway",
  "provider.connect.kiloGateway.byok.suffix": ".",

  // Provider settings translations
  "settings.providers.group.recommended": "Polecane",
  "settings.providers.note.kilo": "Dostęp do ponad 500 modeli AI",
  "settings.providers.note.opencode": "Wyselekcjonowane modele, w tym Claude, GPT, Gemini i inne",
  "settings.providers.note.anthropic": "Bezpośredni dostęp do modeli Claude, w tym Pro i Max",
  "settings.providers.note.deepseek": "Modele DeepSeek do zadań rozumowania i kodowania",
  "settings.providers.note.copilot": "Modele Claude do pomocy w kodowaniu",
  "settings.providers.note.openai": "Modele GPT i Codex z kluczem API lub logowaniem ChatGPT",
  "settings.providers.note.google": "Modele Gemini do szybkich, ustrukturyzowanych odpowiedzi",
  "settings.providers.note.openrouter": "Dostęp do wszystkich obsługiwanych modeli od jednego dostawcy",
  "settings.providers.note.vercel": "Ujednolicony dostęp do modeli AI z inteligentnym routingiem",

  // Reasoning block label
  "ui.reasoning.label": "Rozumowanie",

  // Marketplace
  "marketplace.card.installed": "Zainstalowano",
  "marketplace.card.install": "Zainstaluj",
  "marketplace.card.remove": "Usuń",
  "marketplace.card.removeScope": "Usuń ({{scope}})",
  "marketplace.card.showMore": "Pokaż więcej",
  "marketplace.card.showLess": "Pokaż mniej",
  "marketplace.install.title": "Instalacja: {{name}}",
  "marketplace.install.scope": "Zakres",
  "marketplace.install.scope.project": "Projekt",
  "marketplace.install.scope.global": "Globalny",
  "marketplace.install.scope.project.description":
    "Tylko ten projekt. Zainstalowane pliki można dodać do systemu kontroli wersji i udostępnić zespołowi.",
  "marketplace.install.scope.global.description":
    "Wszystkie projekty na tym komputerze. Zapisywane w konfiguracji użytkownika.",
  "marketplace.install.destination": "Miejsce instalacji",
  "marketplace.install.includedSkills": "Dołączone umiejętności",
  "marketplace.install.about.mcp":
    "Serwer MCP zapewnia Kilo dodatkowe narzędzia do pracy z usługami zewnętrznymi lub programami lokalnymi.",
  "marketplace.install.about.agent": "Agent dodaje rolę wielokrotnego użytku z własnymi instrukcjami i uprawnieniami.",
  "marketplace.install.about.skill":
    "Umiejętność dodaje instrukcje i zasoby dotyczące określonych zadań, które Kilo może wczytać w razie potrzeby.",
  "marketplace.install.mcp.warning":
    "Serwery MCP mogą uruchamiać lokalne polecenia lub łączyć się z usługami zewnętrznymi. Kilo poprosi o pozwolenie przed użyciem ich narzędzi, chyba że uprawnienia zezwalają na to automatycznie.",
  "marketplace.install.project.warning":
    "Pliki projektu mogą zostać dodane do systemu kontroli wersji. Nie przechowuj tutaj sekretów, chyba że konfiguracja odwołuje się do zmiennej środowiskowej.",
  "marketplace.install.learnMore": "Dowiedz się, jak działają instalacje z Marketplace",
  "marketplace.install.learnMcp": "Dowiedz się więcej o MCP",
  "marketplace.install.about.plugin":
    "Wtyczka dodaje niestandardowe narzędzia i integracje do Kilo. Wtyczki działają z pełnymi uprawnieniami.",
  "marketplace.install.plugin.warning":
    "Wtyczki wykonują kod z pełnymi uprawnieniami. Mogą odczytywać i zmieniać Twoje pliki, uruchamiać polecenia oraz uzyskiwać dostęp do Twoich danych uwierzytelniających i sieci. Instaluj tylko wtyczki, którym ufasz.",
  "marketplace.intro":
    "Instaluj agentów, umiejętności, narzędzia MCP i wtyczki wielokrotnego użytku w jednym lub we wszystkich projektach.",
  "marketplace.intro.learnMore": "O Marketplace",
  "marketplace.install.prerequisites": "Wymagania wstępne",
  "marketplace.install.installing": "Instalowanie...",
  "marketplace.install.cancel": "Anuluj",
  "marketplace.install.success": "Zainstalowano pomyślnie!",
  "marketplace.install.failed": "Instalacja nie powiodła się",
  "marketplace.install.done": "Gotowe",
  "marketplace.install.close": "Zamknij",
  "marketplace.install.mcp.signIn.message":
    "{{name}} jest zainstalowany, ale wymaga zalogowania, zanim będzie można używać jego narzędzi.",
  "marketplace.install.mcp.signIn.button": "Zaloguj się",
  "marketplace.install.mcp.signIn.waiting": "Czekanie na zalogowanie w przeglądarce…",
  "marketplace.install.mcp.signIn.cancel": "Anuluj",
  "marketplace.install.mcp.signIn.skip": "Później",
  "marketplace.install.mcp.signIn.success": "Zalogowano do {{name}}.",
  "marketplace.install.mcp.signIn.failed": "Logowanie do {{name}} nie powiodło się.",
  "marketplace.remove.title": "Usunąć {{name}}?",
  "marketplace.remove.confirm":
    "Czy na pewno chcesz usunąć ten {{type}}? Spowoduje to usunięcie z konfiguracji: {{scope}}.",
  "marketplace.remove.cancel": "Anuluj",
  "marketplace.remove.mcp.skills":
    "Spowoduje to również usunięcie towarzyszących umiejętności należących do tej instalacji. Umiejętności zainstalowane niezależnie zostaną zachowane.",
  "marketplace.remove.confirm.button": "Usuń",
  "marketplace.search": "Szukaj...",
  "marketplace.filter.all": "Wszystkie elementy",
  "marketplace.filter.notInstalled": "Nie zainstalowano",
  "marketplace.filter.relevant": "Istotne dla mojego obszaru roboczego",
  "marketplace.empty": "Nie znaleziono elementów",
  "marketplace.empty.relevant": "Nie znaleziono elementów marketplace istotnych dla tego obszaru roboczego.",
  "marketplace.badge.mcpServer": "Serwer MCP",
  "marketplace.badge.skills": "Zawiera umiejętności",
  "marketplace.card.by": "autor: {{author}}",
  "marketplace.install.method": "Metoda instalacji",
  "marketplace.install.parameters": "Parametry",
  "marketplace.install.optional": "(opcjonalne)",
  "marketplace.scope.project": "projekt",
  "marketplace.scope.global": "globalny",
  "marketplace.remove.type.mcp": "serwer MCP",
  "marketplace.remove.type.plugin": "wtyczka",
  "marketplace.remove.type.skill": "umiejętność",
  "marketplace.remove.type.agent": "agent",
  "marketplace.remove.failed": "Nie udało się usunąć {{name}}",
  "marketplace.install": "Zainstaluj",
  "marketplace.filter.installed": "Zainstalowano",
  "marketplace.error.dismiss": "Odrzuć",
  "marketplace.warning.busyOne": "Jedna sesja jest uruchomiona i zostanie przerwana",
  "marketplace.warning.busyMany": "Kilka sesji jest uruchomionych i zostanie przerwanych",
  "marketplace.warning.installAnyway": "Zainstaluj mimo to",
  "marketplace.warning.cancel": "Anuluj",
  "marketplace.contribute.prompt": "Brakuje umiejętności, agenta, serwera MCP lub wtyczki?",
  "marketplace.contribute.cta": "Wnieś wkład na GitHubie",
  "marketplace.migration.notice":
    "Tryby zostały zastąpione przez agentów. Jeśli wcześniej instalowałeś tryby z marketplace, usuń je i zainstaluj ponownie jako agenty, aby przejść na nowy format.",

  // Plan follow-up question shown after plan_exit
  "plan.followup.header": "Wdróż",
  "plan.followup.question": "Gotowy do wdrożenia?",
  "plan.followup.answer.newSession": "Rozpocznij nową sesję",
  "plan.followup.answer.newSession.description": "Wdróż w nowej sesji z czystym kontekstem",
  "plan.followup.answer.continue": "Kontynuuj tutaj",
  "plan.followup.answer.continue.description": "Wdróż plan w tej sesji",
  "plan.followup.answer.keepRefining": "Dalej dopracowuj",
  "plan.followup.answer.keepRefining.description": "Kontynuuj planowanie bez wdrażania na razie",

  // Slow-repo snapshot prompt
  "snapshot.slowRepo.header": "Snapshot jest wolny",
  "snapshot.slowRepo.question":
    "Inicjalizacja systemu snapshotów trwa długo, prawdopodobnie ze względu na rozmiar repozytorium.\n\nCzy chcesz wyłączyć snapshoty dla tego repozytorium?",
  "snapshot.slowRepo.answer.continue": "Kontynuuj ze snapshotami",
  "snapshot.slowRepo.answer.continue.description":
    "Poczekaj, aż snapshot się zakończy. Kolejne tury są szybkie, gdy początkowy snapshot jest już zbudowany.",
  "snapshot.slowRepo.answer.disable": "Wyłącz dla tego projektu",
  "snapshot.slowRepo.answer.disable.description":
    "Wyłącz snapshoty Kilo dla tego projektu. Stracisz cofanie/przywracanie zmian Kilo, ale git nadal śledzi wszystko.",

  // Edit-tool header and shell-tool section labels
  "ui.messagePart.openInDiffViewer": "Otwórz w podglądzie różnic",
  "ui.messagePart.openInEditor": "Otwórz w edytorze",

  // Message feedback (thumbs up/down per assistant response)
  "ui.message.feedback.helpful": "To było pomocne",
  "ui.message.feedback.notHelpful": "To nie było pomocne",
  "ui.message.feedback.clearRating": "Wyczyść ocenę",
  // Chart tool card
  "ui.tool.chart": "Wykres",
  "ui.tool.chart.invalid": "Nieprawidłowa konfiguracja wykresu — musi zawierać typ i dane",
  "ui.tool.chart.failed": "Nie udało się wyrenderować wykresu",
  // Browser tools: backend, observation, sensitive steps and origin grants.
  "browser.command.title": "Ustawienia przeglądarki",
  "browser.command.starting": "Kilo nadal się uruchamia. Spróbuj ponownie za chwilę.",
  "browser.command.description": "Pokaż backend przeglądarki, jego dostępność i uprawnienia dla źródeł",
  "browser.command.backend": "Backend",
  "browser.command.observation": "Obserwacja",
  "browser.command.sensitive": "Kroki wrażliwe",
  "browser.command.grants": "Uprawnienia dla źródeł",
  "browser.backend.playwright": "Przeglądarka dołączona (Playwright)",
  "browser.backend.extension": "Rozszerzenie przeglądarki Kilo",
  "browser.backend.off": "Wyłączone",
  "browser.backend.offHint": "Ukryj narzędzia przeglądarki przed agentami",
  "browser.observation.full": "Pełny zrzut",
  "browser.observation.diff": "Tylko zmiany",
  "browser.observation.none": "Tylko status",
  "browser.sensitive.allowed": "wykonuj bez pytania",
  "browser.sensitive.asks": "zapytaj osobę",
  "browser.grants.title": "Uprawnienia przeglądarki dla źródeł",
  "browser.grants.none": "Brak reguł dla źródeł",
  "browser.grants.all": "wszystkie źródła dozwolone",
  "browser.grants.everyOriginAsk": "wszystkie źródła → pytaj",
  "browser.grants.everyOriginDeny": "wszystkie źródła → odmów",
  "browser.grants.editHint":
    "Edytuj reguły w ustawieniach Kilo Code, na karcie Narzędzia internetowe, w sekcji Uprawnienia witryn.",
  "browser.state.ready": "gotowa",
  "browser.state.unavailable": "niedostępna",
  "browser.state.readyHint": "Profil Chromium należący do Kilo, uruchamiany przy pierwszym wywołaniu przeglądarki",
  "browser.state.extensionHint": "Podłącz rozszerzenie przeglądarki Kilo, aby używać własnej przeglądarki",
  "browser.command.usage":
    "Użyj /browser, aby otworzyć ustawienia, /browser share, aby udostępnić tej sesji aktywną kartę, lub /browser adopt, aby ponownie użyć ostatniej zakończonej grupy kart.",
  // Browser permission prompt: one class on one origin, or one sensitive step.
  "browser.permission.read.title": "Odczytuj strony w {{origin}}",
  "browser.permission.act.title": "Klikaj i wpisuj tekst w {{origin}}",
  "browser.permission.navigate.title": "Otwieraj strony w {{origin}}",
  "browser.permission.read.detail":
    "Zatwierdzenie pozwala tej sesji odczytywać strony w {{origin}} do jej zakończenia.",
  "browser.permission.act.detail":
    "Zatwierdzenie pozwala tej sesji klikać, wpisywać tekst i uruchamiać skrypty strony w {{origin}} do jej zakończenia.",
  "browser.permission.navigate.detail":
    "Zatwierdzenie pozwala tej sesji otwierać strony w {{origin}} do jej zakończenia.",
  "browser.permission.frame": "To źródło jest ramką wewnątrz strony, a nie samą stroną.",
  "browser.permission.sensitive.title": "Krok wrażliwy przeglądarki w {{origin}}",
  "browser.permission.sensitive.reason": "Powód: {{reason}}",
  "browser.permission.sensitive.once":
    "Ten krok może zatwierdzić tylko osoba. Zatwierdzenie obejmuje wyłącznie ten jeden krok.",
  // `/browser share` and `/browser adopt`.
  "browser.share.title": "Udostępnij aktywną kartę przeglądarki",
  "browser.share.description": "Przenieś aktywną kartę przeglądarki do grupy kart tej sesji",
  "browser.share.done": "Twoja aktywna karta jest teraz w grupie kart tej sesji.",
  "browser.adopt.title": "Użyj ponownie zakończonej grupy kart",
  "browser.adopt.description": "Przypisz tej sesji najnowszą zakończoną grupę kart Kilo",
  "browser.adopt.done": "Ta sesja używa teraz ostatniej zakończonej grupy kart.",
  "browser.adopt.none": "Brak zakończonej grupy kart do ponownego użycia.",
  "browser.adopt.kept": "Ta sesja ma już własne karty i zachowuje je.",
  "browser.adopt.unconfirmed":
    "Poproszono przeglądarkę o ponowne użycie ostatniej zakończonej grupy kart. Zaktualizuj rozszerzenie przeglądarki Kilo, aby sprawdzić, czy to zrobiła.",
  "browser.control.notExtension":
    "Udostępnianie i ponowne używanie kart wymaga rozszerzenia przeglądarki Kilo. Wybierz je w /browser.",
  "browser.control.organizationOff": "Twoja organizacja wyłączyła sterowanie przeglądarką w Kilo.",
  // Notices for a browser call the user has to act on.
  "browser.notice.unavailableTitle": "Przeglądarka niedostępna",
  "browser.notice.outdatedTitle": "Rozszerzenie przeglądarki jest nieaktualne",
  "browser.notice.stopped":
    "Zatrzymano przeglądarkę dla tej sesji. Uruchom /browser adopt, aby zwrócić tej sesji jej karty.",
  "browser.notice.extension":
    "Rozszerzenie przeglądarki Kilo jest połączone w przeglądarce {{browser}}. Używać własnej przeglądarki w narzędziach przeglądarki zamiast dołączonej?",
  "browser.notice.switch": "Użyj mojej przeglądarki",
  "settings.browser.status.extension.waiting": "Oczekiwanie na rozszerzenie przeglądarki",
  "settings.browser.origins.saved.title": "Dozwolone w czatach",
  "settings.browser.origins.saved.description":
    "Witryny dozwolone z czatu przyciskiem Zezwalaj zawsze, dla tego obszaru roboczego. Obowiązują dodatkowo do reguł powyżej.",
  "settings.browser.origins.saved.empty": "Żadna witryna nie została jeszcze dozwolona z czatu.",
  "settings.browser.origins.saved.failed": "Zapisane uprawnienia są niedostępne",
  "settings.browser.origins.saved.revoke": "Odwołaj",
  "ui.permission.reason": "Powód: {{reason}}",

  // Auto-approve toggle for the TUI (`/auto-approve`, Ctrl+Alt+A).
  "tui.autoApprove.title": "Przełącz automatyczne zatwierdzanie",
  "tui.autoApprove.description": "Automatycznie zatwierdzaj prośby o uprawnienia dla każdego klienta i zapamiętaj to ustawienie",
  "tui.autoApprove.enabled": "Automatyczne zatwierdzanie włączone. Prośby o uprawnienia są zatwierdzane automatycznie.",
  "tui.autoApprove.disabled": "Automatyczne zatwierdzanie wyłączone.",
  "tui.autoApprove.projectDisabled": "Automatyczne zatwierdzanie jest wyłączone w konfiguracji tego projektu.",
  "tui.autoApprove.saveFailed": "Nie udało się zapisać ustawienia automatycznego zatwierdzania.",

  // Model picker details
  "model.preview.priceDisclaimer": "Rzeczywista opłata może się różnić w zależności od wybranego dostawcy.",
  "model.preview.byokBilling": "Zwykle rozliczane przez Twoje konto u dostawcy.",

  // Session transcript export
  "session.export.success": "Transkrypcja sesji została wyeksportowana jako Markdown.",
  "session.export.error": "Nie udało się wyeksportować transkrypcji sesji",

  // Session recap
  "session.recap.label": "Podsumowanie",
  "session.recap.generating": "Podsumowywanie, na czym skończyłeś…",
  "session.recap.dismiss": "Odrzuć",

  // Side question (/btw)
  "session.btw.description": "Zadaj pytanie poboczne bez dodawania go do rozmowy",
  "session.btw.generating": "Myślę…",
  "session.btw.empty": "Nie zwrócono odpowiedzi.",
  "session.btw.copy": "Kopiuj odpowiedź",
  "session.btw.dismiss": "Odrzuć",

  // The move to Kilo v2: shared by `kilo migrate` and the welcome screens.
  "migration.warning.clients":
    "Nie uruchamiaj Kilo v1 ani żadnej innej aplikacji Kilo (VS Code, Kilo Desktop, JetBrains, inny terminal), dopóki migracja się nie zakończy.",
  "migration.warning.update":
    "Zaktualizuj pozostałe aplikacje Kilo: po rozpoczęciu migracji aplikacje Kilo v1 przestaną działać na tym komputerze.",
  "migration.warning.leftInBackup": "Sesje, które pozostawisz, będą dostępne tylko w kopii zapasowej.",
  "migration.warning.leftLost": "Bez kopii zapasowej odzyskanie pozostawionych sesji może nie być możliwe.",
  "migration.warning.worktrees":
    "Worktree Agent Managera, które stracą rozmowę z pozostawionej sesji: {{count}}. Ich pliki zostają.",
  "migration.warning.noBackup": "Bez kopii zapasowej nie będzie można wrócić do Kilo v1.",
  "migration.restore.backup": "Aby wrócić do Kilo v1, wykonaj kroki opisane w {{readme}} lub na stronie {{url}}.",
  "migration.restore.web": "Aby wrócić do Kilo v1, wykonaj kroki opisane na stronie {{url}}.",
  "migration.step.backing_up": "Tworzenie kopii zapasowej",
  "migration.step.restarting": "Ponowne uruchamianie serwera Kilo",
  "migration.step.converting": "Konwertowanie sesji",
  "migration.step.cleaning": "Porządkowanie",
  "migration.failed": "Migracja do Kilo v2 zatrzymała się na kroku \"{{step}}\": {{message}}",
  "migration.notResumable": "Po tym błędzie nie można wznowić migracji.",
  "migration.done": "Ten komputer został przeniesiony do Kilo v2.",
  "migration.report.sessions":
    "Przeniesione sesje: {{moved}} · pozostawione: {{left}} · pominięte: {{skipped}}",
  "migration.report.skipped": "Pominięto {{session}}: {{reason}}",
  "migration.report.backup": "Kopia zapasowa: {{path}} ({{size}})",
  "migration.report.noBackup": "Nie utworzono kopii zapasowej.",
  "migration.items.converted": "Przekonwertowane: {{items}}",
  "migration.items.carried": "Przeniesione bez zmian: {{items}}",
  "migration.items.dropped": "Nieprzeniesione, pozostawione na miejscu: {{items}}",
  "migration.items.excluded": "Pominięte: {{items}}",
  "migration.items.failed": "Nieudane: {{items}}",
  "migration.report.worktrees": "Worktree Agent Managera, których sesje nie zostały przeniesione (pliki zostają):",
  "migration.report.worktree": "{{name}} ({{path}}), nieprzeniesione sesje: {{count}}",
  "migration.kept.v2ValueKept": "Pozostawiono w Kilo v1, ponieważ Kilo v2 miało już inną wartość: {{items}}",
  "migration.elsewhere": "Migracja do Kilo v2 trwa w innej kompilacji Kilo. Otwórz Kilo z tej kompilacji, aby ją dokończyć.",
  "migration.backup.damaged": "Kopia zapasowa w {{path}} jest uszkodzona: brakuje niektórych jej plików lub nie zgadzają się z backup.json.",
  "migration.backup.files": "Brakujące lub uszkodzone: {{files}}",
  "migration.backup.outdated": "Twoje dane Kilo v1 zmieniły się po kopii zapasowej z {{date}}.",
  "migration.backup.updated": "Rozmowy zaktualizowane od tego czasu: {{count}}",
  "migration.backup.outdatedWhy": "Często dzieje się tak bez rzeczywistej zmiany, na przykład po otwarciu lub zamknięciu Kilo v1.",
  "migration.backup.wrong": "Kopia zapasowa w {{path}} pochodzi z innego magazynu sesji ({{found}}, nie {{expected}}). Migracja została zatrzymana, aby nie przenieść niewłaściwych danych.",
  "migration.backup.choice.new": "Utwórz nową kopię zapasową (zalecane). Stary folder zostanie odłożony na bok, nie usunięty.",
  "migration.backup.choice.retry": "Naprawię to i spróbuję ponownie",
  "migration.backup.choice.none": "Kontynuuj bez kopii zapasowej. Nie będzie można wrócić do Kilo v1, a Kilo po migracji nie usunie żadnych plików Kilo v1.",
  "migration.backup.choice.keep": "Zachowaj starą kopię zapasową. Wszystkie bieżące rozmowy nadal zostaną przeniesione; tylko przywrócenie przywróciłoby starszy stan.",
  "migration.report.backupDeclined": "Wybrano kontynuowanie bez kopii zapasowej po wykryciu jej uszkodzenia.",
  "migration.report.backupOutdated": "Wybrano zachowanie kopii zapasowej utworzonej przed ostatnimi zmianami.",
  "migration.report.backupAside": "Uszkodzona kopia zapasowa została odłożona do {{path}}.",

  // `kilo migrate`
  "cli.migrate.description":
    "Przenieś dane Kilo v1 z tego komputera do Kilo v2 przez serwer Kilo, z tymi samymi opcjami co na ekranach powitalnych",
  "cli.migrate.flag.sessions":
    "Sesje do przeniesienia: all, none lub sesje używane w ostatnim okresie, np. 14d, 2w, 36h, albo od daty, np. 2026-10-27",
  "cli.migrate.flag.backup": "Najpierw utwórz kopię zapasową danych Kilo v1; --no-backup pomija kopię zapasową",
  "cli.migrate.flag.yes": "Potwierdź bez pytania; wymaga --sessions oraz --backup lub --no-backup",
  "cli.migrate.noData": "Na tym komputerze nie ma danych Kilo v1 do przeniesienia.",
  "cli.migrate.found.title": "Dane Kilo v1 na tym komputerze",
  "cli.migrate.found.sessions": "Sesje: {{count}}, od {{oldest}} do {{newest}} ({{size}})",
  "cli.migrate.found.noSessions": "Sesje: brak",
  "cli.migrate.found.carry": "Ustawienia i umiejętności zostaną przeniesione bez zmian.",
  "cli.migrate.found.convert": "Do konwersji: {{items}}",
  "cli.migrate.ask.sessions": "Które sesje Kilo v2 ma przenieść?",
  "cli.migrate.ask.sessions.all": "Wszystkie sesje ({{count}})",
  "cli.migrate.ask.sessions.twoWeeks": "Sesje używane w ciągu ostatnich 2 tygodni ({{count}})",
  "cli.migrate.ask.sessions.month": "Sesje używane w ciągu ostatnich 30 dni ({{count}})",
  "cli.migrate.ask.sessions.period": "Inny okres…",
  "cli.migrate.ask.sessions.none": "Żadne sesje",
  "cli.migrate.ask.period": "Okres: czas trwania, np. 14d, 2w lub 36h, albo data, np. 2026-10-27",
  "cli.migrate.ask.backup":
    "Najpierw utworzyć kopię zapasową danych Kilo v1? Wymaga ona {{size}}, a wolne miejsce to {{free}}.",
  "cli.migrate.ask.ready": "Czy przenieść ten komputer do Kilo v2?",
  "cli.migrate.ask.resume": "Wznowić migrację?",
  "cli.migrate.notReady": "Nic nie zostało zmienione. Uruchom {{command}}, gdy będziesz gotowy.",
  "cli.migrate.needsTerminal":
    "{{command}} wymaga terminala, aby zadać pytania. Bez niego podaj --yes razem z --sessions oraz --backup lub --no-backup.",
  "cli.migrate.needsSessions": "--yes wymaga --sessions: all, none lub okresu, np. 14d.",
  "cli.migrate.needsBackup": "--yes wymaga --backup lub --no-backup.",
  "cli.migrate.invalidPeriod":
    "Nieprawidłowa wartość --sessions \"{{value}}\": użyj all, none, czasu trwania, np. 14d, 2w lub 36h, albo daty z przeszłości, np. 2026-10-27.",
  "cli.migrate.started": "Migracja do Kilo v2 została rozpoczęta.",
  "cli.migrate.running": "Migracja do Kilo v2 już trwa. Postęp jest wyświetlany tutaj.",
  "cli.migrate.resuming": "Wznawianie migracji do Kilo v2.",
  "cli.migrate.progress.bytes": "{{step}}: {{percent}}% ({{done}} z {{total}})",
  "cli.migrate.progress.sessions": "{{step}}: {{done}} / {{total}}",
  "cli.migrate.progress.step": "{{step}}…",
  "cli.migrate.resume.hint": "Uruchom {{command}}, aby ją wznowić, lub {{yes}}, aby wznowić bez pytania.",
  "cli.migrate.ask.backupChoice": "Co ma zrobić migracja?",
  "cli.migrate.backupChoice.hint": "Uruchom {{command}} w terminalu, aby wybrać.",
  "cli.migrate.error.invalidChoice": "Serwer Kilo odrzucił wybrane opcje: {{message}}",
  "cli.migrate.error.space":
    "Za mało wolnego miejsca na dysku na kopię zapasową: wymaga ona {{required}}, a wolne miejsce to {{available}}.",
  "cli.migrate.error.running":
    "Zamknij te programy, które mają otwarty magazyn sesji Kilo v1, a następnie ponownie uruchom {{command}}:",
  "cli.migrate.error.unavailable":
    "Serwer Kilo nie obsługuje migracji do Kilo v2. Sprawdź, czy działa na nim ta wersja Kilo, i spróbuj ponownie.",
  "cli.migrate.error.lost":
    "Utracono połączenie z serwerem Kilo. Migracja jest kontynuowana, gdy tylko działa serwer Kilo; uruchom {{command}}, aby sprawdzić jej stan.",
  "cli.migrate.error.failed": "Serwer Kilo nie mógł tego wykonać: {{message}}",
  // The TUI's move to Kilo v2 (the welcome, progress and report screens).
  "tui.migration.title": "Witamy w Kilo v2",
  "tui.migration.intro":
    "Kilo v2 znalazło dane Kilo v1 na tym komputerze. Kilo przeniesie je jeden raz, po potwierdzeniu, i do czasu zakończenia będzie obsługiwać wyłącznie migrację.",
  "tui.migration.checking": "Sprawdzanie stanu migracji…",
  "tui.migration.waiting": "Inne okno Kilo przygotowuje migrację. To okno śledzi jej przebieg.",
  "tui.migration.away": "Oczekiwanie na serwer Kilo…",
  "tui.migration.backup.yes": "Najpierw utwórz kopię zapasową",
  "tui.migration.backup.no": "Nie twórz kopii zapasowej",
  "tui.migration.start": "Rozpocznij migrację",
  "tui.migration.notReady": "Jeszcze nie, zamknij Kilo",
  "tui.migration.running": "Przenoszenie tego komputera do Kilo v2",
  "tui.migration.quitHint":
    "Jeśli zamkniesz Kilo, migracja będzie kontynuowana przy następnym uruchomieniu serwera Kilo.",
  "tui.migration.resume": "Wznów migrację",
  "tui.migration.quit": "Zamknij Kilo",
  "tui.migration.continue": "Przejdź do Kilo",
  "tui.migration.error.running":
    "Zamknij te programy, które mają otwarty magazyn sesji Kilo v1, a następnie spróbuj ponownie:",
  "tui.migration.error.lost": "Nie można połączyć się z serwerem Kilo. Spróbuj ponownie.",
  "tui.migration.hint": "↑↓ wybierz · enter potwierdź · esc wstecz · ctrl+c zakończ",
  "tui.migration.hint.continue": "enter kontynuuj · ctrl+c zakończ",
  // VS Code while the move to Kilo v2 is pending: the sidebar welcome card, and the editor panels pointing to it.
  "vscode.migration.panel": "Dokończ przenoszenie do Kilo v2 na pasku bocznym Kilo.",
  "vscode.migration.back": "Wstecz",
  "vscode.migration.notReady": "Jeszcze nie",
  "vscode.migration.notReady.note": "Nic nie zostało zmienione. Rozpocznij migrację tutaj, gdy będziesz gotowy.",
}
