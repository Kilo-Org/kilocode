// Kilo-specific translations and overrides
// Keys here will override any matching keys from upstream translations
export const dict = {
  "agentManager.worker.mode": "Swarm-agent",
  "agentManager.worker.add": "Swarm-agent toevoegen…",
  "agentManager.worker.new": "Nieuwe Swarm-agent…",
  "agentManager.worker.start": "Swarm-agent starten",
  "agentManager.worker.joins": "Bovenliggende sessie:",
  "agentManager.worker.choose": "Selecteer een bovenliggende sessie",
  "agentManager.worker.unavailable": "Sessie niet beschikbaar",
  "agentManager.worker.hint": "Deelt het bord en het kladblok zonder de bovenliggende sessie te onderbreken.",
  "session.model.connecting": "Verbinding maken met het model…",
  "session.model.switch": "Model wisselen…",
  "session.provider.unavailable": "Provider tijdelijk niet beschikbaar",
  "session.retry.countdown": "Nieuwe poging over {{seconds}} s",
  "session.model.connectionFailed": "Kilo kon geen verbinding maken met {{model}}.",
  "session.model.unavailable":
    "Kilo kon geen verbinding maken met {{model}}. Probeer het opnieuw of kies een ander model.",

  "settings.aboutKiloCode.sessionSync.title": "Sessies synchroniseren met Kilo Cloud",
  "settings.aboutKiloCode.sessionSync.description":
    "Maak een back-up van je gesprekken, bekijk ze op je telefoon of ga verder met Cloud Agent. Met Remote-bediening kun je ook vanaf je telefoon of browser werken in een actieve sessie op je computer.",
  "settings.aboutKiloCode.sessionSync.yourPreference": "Je voorkeur",
  "settings.aboutKiloCode.sessionSync.off":
    "Nieuwe sessies en wijzigingen op dit apparaat worden niet gesynchroniseerd met Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.unavailable": "Niet beschikbaar",
  "settings.aboutKiloCode.sessionSync.orgDenied":
    "Synchronisatie is uitgeschakeld voor {{organization}}. Je organisatie staat niet toe dat lokale sessies met Kilo Cloud worden gesynchroniseerd.",
  "settings.aboutKiloCode.sessionSync.orgDeniedUnnamed":
    "Je organisatie staat niet toe dat lokale sessies met Kilo Cloud worden gesynchroniseerd.",

  // Kilo Gateway provider translations
  "provider.connect.kiloGateway.byok.prefix": "Voor meer gebruiksstatistieken, gebruik ",
  "provider.connect.kiloGateway.byok.link": "BYOK via Kilo's Gateway",
  "provider.connect.kiloGateway.byok.suffix": ".",

  // Provider settings translations
  "settings.providers.group.recommended": "Aanbevolen",
  "settings.providers.note.kilo": "Toegang tot 500+ AI modellen",
  "settings.providers.note.opencode": "Geselecteerde modellen, waaronder Claude, GPT, Gemini en meer",
  "settings.providers.note.anthropic": "Directe toegang tot Claude-modellen, inclusief Pro en Max",
  "settings.providers.note.deepseek": "DeepSeek-modellen voor redeneer- en codeertaken",
  "settings.providers.note.copilot": "Claude-modellen voor hulp bij programmeren",
  "settings.providers.note.openai": "GPT- en Codex-modellen met API-sleutel of ChatGPT-login",
  "settings.providers.note.google": "Gemini-modellen voor snelle, gestructureerde antwoorden",
  "settings.providers.note.openrouter": "Toegang tot alle ondersteunde modellen via één provider",
  "settings.providers.note.vercel": "Geïntegreerde toegang tot AI-modellen met slimme routering",

  // Reasoning block label
  "ui.reasoning.label": "Redenering",

  // Marketplace
  "marketplace.card.installed": "Geïnstalleerd",
  "marketplace.card.install": "Installeren",
  "marketplace.card.remove": "Verwijderen",
  "marketplace.card.removeScope": "Verwijderen ({{scope}})",
  "marketplace.card.showMore": "Toon meer",
  "marketplace.card.showLess": "Toon minder",
  "marketplace.install.title": "Installeer {{name}}",
  "marketplace.install.scope": "Scope",
  "marketplace.install.scope.project": "Project",
  "marketplace.install.scope.global": "Globaal",
  "marketplace.install.scope.project.description":
    "Alleen dit project. De geïnstalleerde bestanden kunnen aan versiebeheer worden toegevoegd en met je team worden gedeeld.",
  "marketplace.install.scope.global.description":
    "Alle projecten op deze computer. Wordt opgeslagen in je gebruikersconfiguratie.",
  "marketplace.install.destination": "Installatielocatie",
  "marketplace.install.includedSkills": "Meegeleverde skills",
  "marketplace.install.about.mcp":
    "Een MCP-server geeft Kilo extra hulpmiddelen om met externe diensten of lokale programma's te werken.",
  "marketplace.install.about.agent": "Een agent voegt een herbruikbare rol toe met eigen instructies en machtigingen.",
  "marketplace.install.about.skill":
    "Een vaardigheid voegt taakspecifieke instructies en bronnen toe die Kilo indien nodig kan laden.",
  "marketplace.install.mcp.warning":
    "MCP-servers kunnen lokale opdrachten uitvoeren of verbinding maken met externe diensten. Kilo vraagt toestemming voordat hun hulpmiddelen worden gebruikt, tenzij je machtigingen dit automatisch toestaan.",
  "marketplace.install.project.warning":
    "Projectbestanden kunnen aan versiebeheer worden toegevoegd. Sla hier geen geheimen op, tenzij de configuratie naar een omgevingsvariabele verwijst.",
  "marketplace.install.learnMore": "Lees hoe installaties vanuit Marketplace werken",
  "marketplace.install.learnMcp": "Meer informatie over MCP",
  "marketplace.install.about.plugin":
    "Een plugin voegt aangepaste hulpmiddelen en integraties toe aan Kilo. Plugins worden uitgevoerd met volledige machtigingen.",
  "marketplace.install.plugin.warning":
    "Plugins voeren code uit met volledige machtigingen. Ze kunnen je bestanden lezen en wijzigen, opdrachten uitvoeren en toegang krijgen tot je inloggegevens en netwerk. Installeer alleen plugins die je vertrouwt.",
  "marketplace.intro":
    "Installeer herbruikbare agenten, vaardigheden, MCP-hulpmiddelen en plugins voor één project of voor alle projecten.",
  "marketplace.intro.learnMore": "Over Marketplace",
  "marketplace.install.prerequisites": "Vereisten",
  "marketplace.install.installing": "Installeren...",
  "marketplace.install.cancel": "Annuleren",
  "marketplace.install.success": "Succesvol geïnstalleerd!",
  "marketplace.install.failed": "Installatie mislukt",
  "marketplace.install.done": "Klaar",
  "marketplace.install.close": "Sluiten",
  "marketplace.install.mcp.signIn.message":
    "{{name}} is geïnstalleerd, maar vereist een login voordat de tools gebruikt kunnen worden.",
  "marketplace.install.mcp.signIn.button": "Inloggen",
  "marketplace.install.mcp.signIn.waiting": "Wachten op inloggen via de browser…",
  "marketplace.install.mcp.signIn.cancel": "Annuleren",
  "marketplace.install.mcp.signIn.skip": "Later",
  "marketplace.install.mcp.signIn.success": "Ingelogd bij {{name}}.",
  "marketplace.install.mcp.signIn.failed": "Inloggen bij {{name}} mislukt.",
  "marketplace.remove.title": "{{name}} verwijderen?",
  "marketplace.remove.confirm":
    "Weet je zeker dat je deze {{type}} wilt verwijderen? Dit verwijdert het uit je {{scope}} configuratie.",
  "marketplace.remove.cancel": "Annuleren",
  "marketplace.remove.mcp.skills":
    "Dit verwijdert ook de bijbehorende skills die bij deze installatie horen. Afzonderlijk geïnstalleerde skills blijven behouden.",
  "marketplace.remove.confirm.button": "Verwijderen",
  "marketplace.search": "Zoeken...",
  "marketplace.filter.all": "Alle items",
  "marketplace.filter.notInstalled": "Niet geïnstalleerd",
  "marketplace.filter.relevant": "Relevant voor mijn werkruimte",
  "marketplace.empty": "Geen items gevonden",
  "marketplace.empty.relevant": "Geen relevante marketplace-items gevonden voor deze werkruimte.",
  "marketplace.badge.mcpServer": "MCP Server",
  "marketplace.badge.skills": "Inclusief skills",
  "marketplace.card.by": "door {{author}}",
  "marketplace.install.method": "Installatiemethode",
  "marketplace.install.parameters": "Parameters",
  "marketplace.install.optional": "(optioneel)",
  "marketplace.scope.project": "project",
  "marketplace.scope.global": "globaal",
  "marketplace.remove.type.mcp": "MCP server",
  "marketplace.remove.type.plugin": "plugin",
  "marketplace.remove.type.skill": "skill",
  "marketplace.remove.type.agent": "agent",
  "marketplace.remove.failed": "Verwijderen van {{name}} mislukt",
  "marketplace.install": "Installeren",
  "marketplace.filter.installed": "Geïnstalleerd",
  "marketplace.error.dismiss": "Sluiten",
  "marketplace.warning.busyOne": "Er is één sessie actief en deze zal worden onderbroken",
  "marketplace.warning.busyMany": "Er zijn meerdere sessies actief en deze zullen worden onderbroken",
  "marketplace.warning.installAnyway": "Toch installeren",
  "marketplace.warning.cancel": "Annuleren",
  "marketplace.contribute.prompt": "Mist u een skill, agent, MCP-server of plugin?",
  "marketplace.contribute.cta": "Bijdragen op GitHub",
  "marketplace.migration.notice":
    "Modi zijn vervangen door agenten. Als u eerder marketplace-modi hebt geïnstalleerd, verwijder ze dan en installeer ze opnieuw als agenten om naar het nieuwe formaat te migreren.",

  // Plan follow-up question shown after plan_exit
  "plan.followup.header": "Implementeren",
  "plan.followup.question": "Klaar om te implementeren?",
  "plan.followup.answer.newSession": "Nieuwe sessie starten",
  "plan.followup.answer.newSession.description": "Implementeren in een nieuwe sessie met een lege context",
  "plan.followup.answer.continue": "Hier doorgaan",
  "plan.followup.answer.continue.description": "Het plan in deze sessie implementeren",
  "plan.followup.answer.keepRefining": "Blijven verfijnen",
  "plan.followup.answer.keepRefining.description": "Blijven plannen zonder nu te implementeren",

  // Slow-repo snapshot prompt
  "snapshot.slowRepo.header": "Snapshot is traag",
  "snapshot.slowRepo.question":
    "Het initialiseren van het snapshot-systeem duurt lang, waarschijnlijk vanwege de grootte van de repository.\n\nWil je snapshots voor deze repository uitschakelen?",
  "snapshot.slowRepo.answer.continue": "Doorgaan met snapshots",
  "snapshot.slowRepo.answer.continue.description":
    "Wacht tot de snapshot klaar is. Volgende beurten zijn snel zodra de eerste snapshot is gemaakt.",
  "snapshot.slowRepo.answer.disable": "Uitschakelen voor dit project",
  "snapshot.slowRepo.answer.disable.description":
    "Zet Kilo-snapshots uit voor dit project. Je verliest ongedaan maken/opnieuw doen van Kilo-wijzigingen, maar git blijft alles volgen.",

  // Edit-tool header and shell-tool section labels
  "ui.messagePart.openInDiffViewer": "Openen in Diff-weergave",
  "ui.messagePart.openInEditor": "Openen in editor",

  // Message feedback (thumbs up/down per assistant response)
  "ui.message.feedback.helpful": "Dit was nuttig",
  "ui.message.feedback.notHelpful": "Dit was niet nuttig",
  "ui.message.feedback.clearRating": "Beoordeling wissen",
  // Chart tool card
  "ui.tool.chart": "Grafiek",
  "ui.tool.chart.invalid": "Ongeldige grafiekconfiguratie — moet type en data bevatten",
  "ui.tool.chart.failed": "Grafiek kon niet worden weergegeven",
  // Browser tools: backend, observation, sensitive steps and origin grants.
  "browser.command.title": "Browserinstellingen",
  "browser.command.starting": "Kilo wordt nog gestart. Probeer het zo meteen opnieuw.",
  "browser.command.description": "Toon de browserbackend, of die kan draaien, en de oorsprongsmachtigingen",
  "browser.command.backend": "Backend",
  "browser.command.observation": "Observatie",
  "browser.command.sensitive": "Gevoelige stappen",
  "browser.command.grants": "Oorsprongsmachtigingen",
  "browser.backend.playwright": "Meegeleverde browser (Playwright)",
  "browser.backend.extension": "Kilo-browserextensie",
  "browser.backend.off": "Uit",
  "browser.backend.offHint": "Verberg de browsergereedschappen voor agents",
  "browser.observation.full": "Volledige snapshot",
  "browser.observation.diff": "Alleen wat veranderde",
  "browser.observation.none": "Alleen status",
  "browser.sensitive.allowed": "uitvoeren zonder te vragen",
  "browser.sensitive.asks": "een persoon vragen",
  "browser.grants.title": "Machtigingen voor browseroorsprongen",
  "browser.grants.none": "Nog geen oorsprongsregels",
  "browser.grants.all": "alle oorsprongen toegestaan",
  "browser.grants.everyOriginAsk": "alle oorsprongen → vragen",
  "browser.grants.everyOriginDeny": "alle oorsprongen → weigeren",
  "browser.grants.editHint":
    "Bewerk de regels in de Kilo Code-instellingen, op het tabblad Webtools, onder Sitetoestemmingen.",
  "browser.state.ready": "gereed",
  "browser.state.unavailable": "niet beschikbaar",
  "browser.state.readyHint": "Een Chromium-profiel van Kilo, gestart bij de eerste browseroproep",
  "browser.state.extensionHint": "Verbind de Kilo-browserextensie om je eigen browser te gebruiken",
  "browser.command.usage":
    "Gebruik /browser voor instellingen, /browser share om deze sessie je actieve tabblad te geven, of /browser adopt om de laatst beëindigde tabbladgroep opnieuw te gebruiken.",
  // Browser permission prompt: one class on one origin, or one sensitive step.
  "browser.permission.read.title": "Pagina's lezen op {{origin}}",
  "browser.permission.act.title": "Klikken en typen op {{origin}}",
  "browser.permission.navigate.title": "Pagina's openen op {{origin}}",
  "browser.permission.read.detail": "Na goedkeuring kan deze sessie tot het einde pagina's op {{origin}} lezen.",
  "browser.permission.act.detail":
    "Na goedkeuring kan deze sessie tot het einde op {{origin}} klikken, typen en paginascripts uitvoeren.",
  "browser.permission.navigate.detail": "Na goedkeuring kan deze sessie tot het einde pagina's op {{origin}} openen.",
  "browser.permission.frame": "Deze oorsprong is een frame binnen de pagina, niet de pagina zelf.",
  "browser.permission.sensitive.title": "Gevoelige browserstap op {{origin}}",
  "browser.permission.sensitive.reason": "Reden: {{reason}}",
  "browser.permission.sensitive.once":
    "Alleen een persoon kan deze stap goedkeuren. De goedkeuring geldt alleen voor deze stap.",
  // `/browser share` and `/browser adopt`.
  "browser.share.title": "Het actieve browsertabblad delen",
  "browser.share.description": "Verplaats het actieve tabblad van je browser naar de tabbladgroep van deze sessie",
  "browser.share.done": "Je actieve tabblad staat nu in de tabbladgroep van deze sessie.",
  "browser.adopt.title": "De beëindigde browsertabbladgroep hergebruiken",
  "browser.adopt.description": "Geef deze sessie de meest recent beëindigde Kilo-tabbladgroep",
  "browser.adopt.done": "Deze sessie gebruikt nu de laatst beëindigde tabbladgroep.",
  "browser.adopt.none": "Er is geen beëindigde tabbladgroep om te hergebruiken.",
  "browser.adopt.kept": "Deze sessie heeft al eigen tabbladen en behoudt die.",
  "browser.adopt.unconfirmed":
    "De browser is gevraagd de laatst beëindigde tabbladgroep opnieuw te gebruiken. Werk de Kilo-browserextensie bij om te zien of dat is gelukt.",
  "browser.control.notExtension":
    "Tabbladen delen en hergebruiken vereist de Kilo-browserextensie. Kies die in /browser.",
  "browser.control.organizationOff": "Je organisatie heeft browserbesturing in Kilo uitgeschakeld.",
  // Notices for a browser call the user has to act on.
  "browser.notice.unavailableTitle": "Browser niet beschikbaar",
  "browser.notice.outdatedTitle": "Browserextensie is verouderd",
  "browser.notice.stopped":
    "Je hebt de browser voor deze sessie gestopt. Voer /browser adopt uit om de sessie haar tabbladen terug te geven.",
  "browser.notice.extension":
    "De Kilo-browserextensie is verbonden in {{browser}}. Je eigen browser gebruiken voor de browsertools in plaats van de meegeleverde?",
  "browser.notice.switch": "Mijn browser gebruiken",
  "settings.browser.status.extension.waiting": "Wachten op de browserextensie",
  "settings.browser.origins.saved.title": "Toegestaan in chats",
  "settings.browser.origins.saved.description":
    "Sites die je vanuit een chat hebt toegestaan met Altijd toestaan, voor deze werkruimte. Ze gelden bovenop de regels hierboven.",
  "settings.browser.origins.saved.empty": "Nog geen site toegestaan vanuit een chat.",
  "settings.browser.origins.saved.failed": "Opgeslagen toestemmingen niet beschikbaar",
  "settings.browser.origins.saved.revoke": "Intrekken",
  "ui.permission.reason": "Reden: {{reason}}",

  // Auto-approve toggle for the TUI (`/auto-approve`, Ctrl+Alt+A).
  "tui.autoApprove.title": "Automatisch goedkeuren wisselen",
  "tui.autoApprove.description": "Keur verzoeken om toestemming automatisch goed voor elke client en onthoud deze instelling",
  "tui.autoApprove.enabled":
    "Automatisch goedkeuren ingeschakeld. Verzoeken om toestemming worden automatisch goedgekeurd.",
  "tui.autoApprove.disabled": "Automatisch goedkeuren uitgeschakeld.",
  "tui.autoApprove.projectDisabled": "Automatisch goedkeuren is uitgeschakeld door de configuratie van dit project.",
  "tui.autoApprove.saveFailed": "Kan de instelling voor automatisch goedkeuren niet opslaan.",

  // Model picker details
  "model.preview.priceDisclaimer": "De werkelijke kosten kunnen verschillen afhankelijk van de gekozen provider.",
  "model.preview.byokBilling": "Wordt meestal gefactureerd via je provideraccount.",

  // Session transcript export
  "session.export.success": "Het sessietranscript is geëxporteerd als Markdown.",
  "session.export.error": "Exporteren van sessietranscript mislukt",

  // Session recap
  "session.recap.label": "Samenvatting",
  "session.recap.generating": "Samenvatten waar je gebleven was…",
  "session.recap.dismiss": "Negeren",

  // Side question (/btw)
  "session.btw.description": "Stel een zijvraag zonder deze aan het gesprek toe te voegen",
  "session.btw.generating": "Aan het nadenken…",
  "session.btw.empty": "Er is geen antwoord teruggegeven.",
  "session.btw.copy": "Antwoord kopiëren",
  "session.btw.dismiss": "Negeren",

  // The move to Kilo v2: shared by `kilo migrate` and the welcome screens.
  "migration.warning.clients":
    "Start Kilo v1 of een andere Kilo-app (VS Code, Kilo Desktop, JetBrains, een andere terminal) pas als de overstap klaar is.",
  "migration.warning.update":
    "Werk je andere Kilo-apps bij: zodra de overstap begint, werken apps van Kilo v1 niet meer op dit apparaat.",
  "migration.warning.leftInBackup": "Sessies die je achterlaat, staan alleen nog in de back-up.",
  "migration.warning.leftLost": "Zonder back-up zijn de sessies die je achterlaat mogelijk niet te herstellen.",
  "migration.warning.worktrees":
    "Agent Manager-worktrees die het gesprek van een achtergelaten sessie verliezen: {{count}}. Hun bestanden blijven.",
  "migration.warning.noBackup": "Zonder back-up kun je niet terug naar Kilo v1.",
  "migration.restore.backup": "Volg de stappen in {{readme}} of op {{url}} om terug te gaan naar Kilo v1.",
  "migration.restore.web": "Volg de stappen op {{url}} om terug te gaan naar Kilo v1.",
  "migration.step.backing_up": "Back-up maken",
  "migration.step.restarting": "Kilo-server opnieuw starten",
  "migration.step.converting": "Sessies converteren",
  "migration.step.cleaning": "Opruimen",
  "migration.failed": "De overstap naar Kilo v2 is gestopt bij de stap \"{{step}}\": {{message}}",
  "migration.notResumable": "Na deze fout kan niet worden hervat.",
  "migration.done": "Dit apparaat is overgestapt naar Kilo v2.",
  "migration.report.sessions": "Sessies overgezet: {{moved}} · achtergelaten: {{left}} · overgeslagen: {{skipped}}",
  "migration.report.skipped": "{{session}} overgeslagen: {{reason}}",
  "migration.report.backup": "Back-up: {{path}} ({{size}})",
  "migration.report.noBackup": "Er is geen back-up gemaakt.",
  "migration.items.converted": "Geconverteerd: {{items}}",
  "migration.items.carried": "Ongewijzigd overgenomen: {{items}}",
  "migration.items.dropped": "Niet meegenomen, blijven waar ze zijn: {{items}}",
  "migration.items.excluded": "Weggelaten: {{items}}",
  "migration.items.failed": "Mislukt: {{items}}",
  "migration.report.worktrees":
    "Agent Manager-worktrees waarvan de sessies niet zijn overgezet (de bestanden blijven):",
  "migration.report.worktree": "{{name}} ({{path}}), sessies niet overgezet: {{count}}",
  "migration.kept.v2ValueKept": "Bewaard in Kilo v1, omdat Kilo v2 al een andere waarde had: {{items}}",
  "migration.elsewhere": "De verhuizing naar Kilo v2 loopt in een andere Kilo-build. Open Kilo vanuit die build om ze af te ronden.",
  "migration.backup.damaged": "De back-up in {{path}} is beschadigd: sommige bestanden ontbreken of komen niet overeen met backup.json.",
  "migration.backup.files": "Ontbrekend of beschadigd: {{files}}",
  "migration.backup.outdated": "Je Kilo v1-gegevens zijn gewijzigd na de back-up van {{date}}.",
  "migration.backup.updated": "Sindsdien bijgewerkte gesprekken: {{count}}",
  "migration.backup.outdatedWhy": "Dit gebeurt vaak zonder echte wijziging, bijvoorbeeld nadat je Kilo v1 hebt geopend of afgesloten.",
  "migration.backup.wrong": "De back-up in {{path}} is van een andere sessieopslag ({{found}}, niet {{expected}}). De verhuizing is gestopt zodat ze niet de verkeerde gegevens verhuist.",
  "migration.backup.choice.new": "Maak een nieuwe back-up (aanbevolen). De oude map wordt opzijgezet, niet verwijderd.",
  "migration.backup.choice.retry": "Ik los het op en probeer het opnieuw",
  "migration.backup.choice.none": "Doorgaan zonder back-up. Je kunt niet terug naar Kilo v1, en Kilo verwijdert na de verhuizing geen Kilo v1-bestanden.",
  "migration.backup.choice.keep": "De oude back-up houden. Al je huidige gesprekken worden nog steeds verhuisd; alleen een herstel brengt de oudere toestand terug.",
  "migration.report.backupDeclined": "Je hebt gekozen om zonder back-up door te gaan nadat deze beschadigd bleek.",
  "migration.report.backupOutdated": "Je hebt gekozen om een back-up te houden die vóór je laatste wijzigingen is gemaakt.",
  "migration.report.backupAside": "De vorige back-up is apart opgeslagen in {{path}}.",

  // `kilo migrate`
  "cli.migrate.description":
    "De gegevens van Kilo v1 op dit apparaat via de Kilo-server overzetten naar Kilo v2, met dezelfde keuzes als in de welkomstschermen",
  "cli.migrate.flag.sessions":
    "Mee te nemen sessies: all, none of de sessies die in een recente periode zijn gebruikt, zoals 14d, 2w, 36h, of sinds een datum zoals 2026-10-27",
  "cli.migrate.flag.backup": "Eerst een back-up maken van de gegevens van Kilo v1; --no-backup maakt geen back-up",
  "cli.migrate.flag.yes": "Bevestigen zonder te vragen; vereist --sessions en --backup of --no-backup",
  "cli.migrate.noData": "Dit apparaat heeft geen gegevens van Kilo v1 om over te zetten.",
  "cli.migrate.found.title": "Gegevens van Kilo v1 op dit apparaat",
  "cli.migrate.found.sessions": "Sessies: {{count}}, van {{oldest}} tot {{newest}} ({{size}})",
  "cli.migrate.found.noSessions": "Sessies: geen",
  "cli.migrate.found.carry": "Instellingen en skills worden ongewijzigd overgenomen.",
  "cli.migrate.found.convert": "Te converteren: {{items}}",
  "cli.migrate.ask.sessions": "Welke sessies moet Kilo v2 meenemen?",
  "cli.migrate.ask.sessions.all": "Alle sessies ({{count}})",
  "cli.migrate.ask.sessions.twoWeeks": "Sessies gebruikt in de afgelopen 2 weken ({{count}})",
  "cli.migrate.ask.sessions.month": "Sessies gebruikt in de afgelopen 30 dagen ({{count}})",
  "cli.migrate.ask.sessions.period": "Andere periode…",
  "cli.migrate.ask.sessions.none": "Geen sessies",
  "cli.migrate.ask.period": "Periode: een duur zoals 14d, 2w of 36h, of een datum zoals 2026-10-27",
  "cli.migrate.ask.backup":
    "Eerst een back-up maken van je gegevens van Kilo v1? Daarvoor is {{size}} nodig en er is {{free}} vrij.",
  "cli.migrate.ask.ready": "Klaar om dit apparaat over te zetten naar Kilo v2?",
  "cli.migrate.ask.resume": "De overstap hervatten?",
  "cli.migrate.notReady": "Er is niets gewijzigd. Voer {{command}} uit wanneer je er klaar voor bent.",
  "cli.migrate.needsTerminal":
    "{{command}} heeft een terminal nodig om vragen te stellen. Geef zonder terminal --yes mee met --sessions en --backup of --no-backup.",
  "cli.migrate.needsSessions": "--yes vereist --sessions: all, none of een periode zoals 14d.",
  "cli.migrate.needsBackup": "--yes vereist --backup of --no-backup.",
  "cli.migrate.invalidPeriod":
    "Ongeldige waarde voor --sessions \"{{value}}\": gebruik all, none, een duur zoals 14d, 2w of 36h, of een datum in het verleden zoals 2026-10-27.",
  "cli.migrate.started": "De overstap naar Kilo v2 is gestart.",
  "cli.migrate.running": "De overstap naar Kilo v2 is al bezig. De voortgang wordt hier weergegeven.",
  "cli.migrate.resuming": "De overstap naar Kilo v2 wordt hervat.",
  "cli.migrate.progress.bytes": "{{step}}: {{percent}}% ({{done}} van {{total}})",
  "cli.migrate.progress.sessions": "{{step}}: {{done}} / {{total}}",
  "cli.migrate.progress.step": "{{step}}…",
  "cli.migrate.resume.hint": "Voer {{command}} uit om de overstap te hervatten, of {{yes}} om te hervatten zonder te vragen.",
  "cli.migrate.ask.backupChoice": "Wat moet de verhuizing doen?",
  "cli.migrate.backupChoice.hint": "Voer {{command}} uit in een terminal om te kiezen.",
  "cli.migrate.error.invalidChoice": "De Kilo-server heeft de keuzes geweigerd: {{message}}",
  "cli.migrate.error.space":
    "Onvoldoende vrije schijfruimte voor de back-up: er is {{required}} nodig en er is {{available}} vrij.",
  "cli.migrate.error.running":
    "Sluit deze programma's, die de sessieopslag van Kilo v1 geopend hebben, en voer {{command}} daarna opnieuw uit:",
  "cli.migrate.error.unavailable":
    "De Kilo-server reageert niet op de overstap naar Kilo v2. Controleer of deze versie van Kilo erop draait en probeer het opnieuw.",
  "cli.migrate.error.lost":
    "De verbinding met de Kilo-server is verbroken. De overstap gaat verder zodra er een Kilo-server draait; voer {{command}} uit om te zien hoe ver deze is.",
  "cli.migrate.error.failed": "De Kilo-server kon dit niet uitvoeren: {{message}}",
  // The TUI's move to Kilo v2 (the welcome, progress and report screens).
  "tui.migration.title": "Welkom bij Kilo v2",
  "tui.migration.intro":
    "Kilo v2 heeft gegevens van Kilo v1 op dit apparaat gevonden. Kilo zet ze één keer over nadat je dat bevestigt, en doet niets anders tot de overstap klaar is.",
  "tui.migration.checking": "Controleren hoe ver de overstap is…",
  "tui.migration.waiting": "Een ander Kilo-venster bereidt de overstap voor. Dit venster volgt het.",
  "tui.migration.away": "Wachten op de Kilo-server…",
  "tui.migration.backup.yes": "Eerst een back-up maken",
  "tui.migration.backup.no": "Geen back-up maken",
  "tui.migration.start": "Overstap starten",
  "tui.migration.notReady": "Nog niet klaar, Kilo afsluiten",
  "tui.migration.running": "Dit apparaat wordt overgezet naar Kilo v2",
  "tui.migration.quitHint": "Als je afsluit, gaat de overstap verder zodra er weer een Kilo-server draait.",
  "tui.migration.resume": "Overstap hervatten",
  "tui.migration.quit": "Kilo afsluiten",
  "tui.migration.continue": "Doorgaan naar Kilo",
  "tui.migration.error.running":
    "Sluit deze programma's, die de sessieopslag van Kilo v1 geopend hebben, en probeer het daarna opnieuw:",
  "tui.migration.error.lost": "Kan de Kilo-server niet bereiken. Probeer het opnieuw.",
  "tui.migration.hint": "↑↓ kiezen · enter bevestigen · esc terug · ctrl+c afsluiten",
  "tui.migration.hint.continue": "enter doorgaan · ctrl+c afsluiten",
  // VS Code while the move to Kilo v2 is pending: the sidebar welcome card, and the editor panels pointing to it.
  "vscode.migration.panel": "Rond de overstap naar Kilo v2 af in de Kilo-zijbalk.",
  "vscode.migration.back": "Terug",
  "vscode.migration.notReady": "Nog niet klaar",
  "vscode.migration.notReady.note": "Er is niets gewijzigd. Start de overstap hier wanneer je er klaar voor bent.",
}
