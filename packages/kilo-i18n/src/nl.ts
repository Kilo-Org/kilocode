// Kilo-specific translations and overrides
// Keys here will override any matching keys from upstream translations
export const dict = {
  "settings.aboutKiloCode.sessionSync.title": "Sessies synchroniseren met Kilo Cloud",
  "settings.aboutKiloCode.sessionSync.description":
    "Maak een back-up van je gesprekken, bekijk ze op je telefoon of ga verder met Cloud Agent. Met Remote-bediening kun je ook vanaf je telefoon of browser werken in een actieve sessie op je computer.",
  "settings.aboutKiloCode.sessionSync.off":
    "Nieuwe sessies en wijzigingen op dit apparaat worden niet gesynchroniseerd met Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.unavailable": "Niet beschikbaar",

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

  // Review settings
  "settings.review.model.title": "Code-reviewmodel",
  "settings.review.model.description":
    "Model gebruikt door /review-subagents. Overschrijft de repositoryconfiguratie; gebruikt standaard het actieve sessiemodel.",
  "settings.review.model.default": "Actief sessiemodel",
  "settings.review.autoModel.title": "Auto-reviewmodel",
  "settings.review.autoModel.description":
    "Model gebruikt door /autoreview-subagents. Gebruikt standaard het snelle/kleine model van het harness.",
  "settings.review.autoModel.default": "Snel / klein model (auto)",
  "settings.review.parallelism.title": "Parallellisme van review-agents",
  "settings.review.parallelism.description":
    "Maximaal aantal parallelle subagents voor /review en /autoreview (1–64). Overschrijft de repositoryconfiguratie; standaard 16.",
  "settings.review.parallelism.default": "Configuratie / standaard (16)",
  "settings.review.parallelism.invalid": "Voer een geheel getal tussen 1 en 64 in",
  "settings.review.saveFailed": "Kan reviewmodel niet opslaan",

  // Review change graph panel
  "review.graph.title": "Reviewgrafiek",
  "review.graph.toggle": "Reviewgrafiek schakelen",
  "review.graph.empty": "Nog geen reviewgrafiek voor deze sessie. Voer /review uit om er een te genereren.",
  "review.graph.close": "Sluiten",
  "review.graph.model.command": "Reviewmodellen configureren",
  "review.graph.parallelism.command": "Reviewparallellisme configureren",
  "review.graph.settings.title": "Review- & auto-reviewinstellingen",
  "review.graph.settings.loadFailed": "Kan reviewinstellingen niet laden",
  "review.graph.settings.saveFailed": "Kan reviewinstellingen niet opslaan",
  "review.graph.settings.enableAuto": "Auto-review inschakelen",
  "review.graph.settings.disableAuto": "Auto-review uitschakelen",
  "review.graph.settings.enabled": "Momenteel ingeschakeld",
  "review.graph.settings.disabled": "Momenteel uitgeschakeld",
  "review.graph.settings.autoEnabled": "Auto-review ingeschakeld",
  "review.graph.settings.autoDisabled": "Auto-review uitgeschakeld",
  "review.graph.settings.defaultCategory": "Standaard",
  "review.graph.settings.defaultOption": "Standaard ({{fallback}})",
  "review.graph.settings.selectReview": "Code-reviewmodel selecteren",
  "review.graph.settings.selectAuto": "Auto-reviewmodel selecteren",
  "review.graph.settings.selectParallelism": "Parallellisme van review-agents selecteren",
  "review.graph.settings.parallelismCustom": "Aangepast…",
  "review.graph.settings.parallelismCustomDesc": "Voer een getal van 1 tot 64 in",
  "review.graph.settings.parallelismPrompt": "Max. parallelle review-agents (1–64)",
  "review.graph.settings.parallelismSet": "Parallellisme van review-agents: {{label}}",
  "review.graph.settings.parallelismValue": "Max. {{count}} parallel",
  "review.graph.settings.reviewModelSet": "Code-reviewmodel: {{label}}",
  "review.graph.settings.autoModelSet": "Auto-reviewmodel: {{label}}",
  "review.graph.cancel.command": "Review annuleren",
  "review.graph.cancel.cancelled": "Review annuleren…",
  "review.graph.cancel.failed": "Kan review niet annuleren",
  "review.graph.status.preparing": "Reviewen…",
  "review.graph.status.running": "Reviewen ({{completed}}/{{total}})…",
  "review.graph.status.escCancel": "esc annuleren",
  "review.graph.status.escConfirm": "esc opnieuw om review te annuleren",
  "review.graph.sidebar.title": "Reviewbatches ({{completed}}/{{total}})",
  "review.graph.sidebar.more": "+{{count}} meer",
  "review.graph.nav.down": "Volgende reviewbatch",
  "review.graph.nav.up": "Vorige reviewbatch",
  "review.graph.nav.toggle": "Reviewbatch uit- of samenvouwen",
  "review.graph.nav.toggleAll": "Alle reviewbatches uit- of samenvouwen",
  "review.graph.nav.fullscreen": "Volledig scherm voor reviewgrafiek schakelen",
  "review.graph.footer": "j/k verplaatsen · Enter schakelen · a alles · f volledig scherm · q sluiten",
  "review.graph.footerActive": "j/k verplaatsen · Enter schakelen · a alles · f volledig scherm · c annuleren · q sluiten",
  "review.graph.callers.more": "+{{count}} extra externe aanroeper(s)",
  "review.graph.sidebar.echo": "echo",
  "review.graph.batch.files.one": "{{count}} bestand",
  "review.graph.batch.files.other": "{{count}} bestanden",
  "review.graph.batch.hunks.one": "{{count}} hunk",
  "review.graph.batch.hunks.other": "{{count}} hunks",
  "review.graph.batch.callers.one": "{{count}} aanroeper",
  "review.graph.batch.callers.other": "{{count}} aanroepers",
  "review.graph.batch.findings.one": "{{count}} bevinding",
  "review.graph.batch.findings.other": "{{count}} bevindingen",
  "review.graph.batch.pureEcho": "[PUUR-ECHO]",
  "review.graph.hunk.echo": "[echo x{{count}}]",
  "review.graph.caller.entry": "aanroeper {{file}}:{{line}} [{{symbol}}]",
}
