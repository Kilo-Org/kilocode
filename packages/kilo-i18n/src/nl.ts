// Kilo-specific translations and overrides
// Keys here will override any matching keys from upstream translations
export const dict = {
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


  // Auto Model preview
  "autoModel.preview.button": "Modelvoorbeeld",
  "autoModel.preview.buttonTooltip": "Bekijk welk model Auto Model voor deze prompt zou kiezen",
  "autoModel.preview.title": "Voorbeeld van Auto Model",
  "autoModel.preview.close": "Voorbeeld van Auto Model sluiten",
  "autoModel.preview.loading": "Prompt wordt geanalyseerd…",
  "autoModel.preview.error": "Kan de selectie van Auto Model niet vooraf bekijken.",
  "autoModel.preview.retry": "Opnieuw proberen",
  "autoModel.preview.taskCategory": "Geclassificeerde taakcategorie",
  "autoModel.preview.additionalAttributes": "Aanvullende kenmerken",
  "autoModel.preview.attribute.contextComplexity": "Contextcomplexiteit",
  "autoModel.preview.attribute.reasoningComplexity": "Redeneercomplexiteit",
  "autoModel.preview.attribute.risk": "Risico",
  "autoModel.preview.attribute.executionMode": "Uitvoeringsmodus",
  "autoModel.preview.attribute.toolsRequired": "Tools vereist",
  "autoModel.preview.notAvailable": "Niet beschikbaar.",
  "autoModel.preview.yes": "Ja",
  "autoModel.preview.no": "Nee",
  "autoModel.preview.risk.low": "Laag",
  "autoModel.preview.risk.medium": "Gemiddeld",
  "autoModel.preview.risk.high": "Hoog",
  "autoModel.preview.profile.efficient": "Auto Efficient",
  "autoModel.preview.profile.frontier": "Auto Frontier",
  "autoModel.preview.predictedSelection": "Verwachte selectie · {{profile}}",
  "autoModel.preview.badge.predicted": "Verwacht",
  "autoModel.preview.badge.current": "Huidig",
  "autoModel.preview.badge.unavailable": "Niet beschikbaar",
  "autoModel.preview.unavailableDescription":
    "Er is geen geschikt model beschikbaar voor het huidige routeringsbeleid van je account of organisatie.",
  "autoModel.preview.table.candidate": "Kandidaat",
  "autoModel.preview.table.estCost": "Gesch. kosten",
  "autoModel.preview.table.taskFit": "Geschiktheid",
  "autoModel.preview.fit.low": "Laag",
  "autoModel.preview.fit.medium": "Gemiddeld",
  "autoModel.preview.fit.high": "Hoog",
  "autoModel.preview.fit.veryHigh": "Zeer hoog",
  "autoModel.preview.consider": "Overweeg {{profile}}",
  "autoModel.preview.stale": "Prompt gewijzigd — klik op Modelvoorbeeld om te vernieuwen.",
  "autoModel.preview.disclaimer.illustrative":
    'Illustratieve classificatie, kenmerken, schattingen en modelnamen — geen werkelijke routering of tarieven. Ontbrekende kenmerken worden weergegeven als "Niet beschikbaar." De uiteindelijke selectie en kosten kunnen afwijken.',
  "autoModel.preview.disclaimer.live":
    'Ontbrekende kenmerken worden weergegeven als "Niet beschikbaar." De uiteindelijke selectie en kosten kunnen afwijken.',
}
