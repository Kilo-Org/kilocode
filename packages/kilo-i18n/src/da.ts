export const dict = {
  "agentManager.worker.mode": "Swarm-agent",
  "agentManager.worker.add": "Tilføj Swarm-agent…",
  "agentManager.worker.new": "Ny Swarm-agent…",
  "agentManager.worker.start": "Start Swarm-agent",
  "agentManager.worker.joins": "Overordnet session:",
  "agentManager.worker.choose": "Vælg en overordnet session",
  "agentManager.worker.unavailable": "Sessionen er ikke tilgængelig",
  "agentManager.worker.hint": "Deler tavle og notesblok uden at afbryde den overordnede session.",
  "session.model.connecting": "Opretter forbindelse til modellen…",
  "session.model.switch": "Skift model…",
  "session.provider.unavailable": "Udbyderen er midlertidigt utilgængelig",
  "session.retry.countdown": "Prøver igen om {{seconds}} sek.",
  "session.model.connectionFailed": "Kilo kunne ikke oprette forbindelse til {{model}}.",
  "session.model.unavailable":
    "Kilo kunne ikke oprette forbindelse til {{model}}. Prøv igen, eller vælg en anden model.",

  "settings.aboutKiloCode.sessionSync.title": "Synkroniser sessioner med Kilo Cloud",
  "settings.aboutKiloCode.sessionSync.description":
    "Sikkerhedskopiér dine samtaler, se dem på telefonen, eller fortsæt med Cloud Agent. Med Remote-styring slået til kan du også arbejde videre i en aktiv session på computeren fra telefonen eller browseren.",
  "settings.aboutKiloCode.sessionSync.yourPreference": "Din indstilling",
  "settings.aboutKiloCode.sessionSync.off":
    "Nye sessioner og ændringer fra denne enhed bliver ikke synkroniseret med Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.unavailable": "Utilgængelig",
  "settings.aboutKiloCode.sessionSync.orgDenied":
    "Synkronisering er slået fra for {{organization}}. Din organisation tillader ikke, at lokale sessioner synkroniseres med Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.orgDeniedUnnamed":
    "Din organisation tillader ikke, at lokale sessioner synkroniseres med Kilo Cloud.",

  // Kilo Gateway provider translations
  "provider.connect.kiloGateway.byok.prefix": "For flere brugsstatistikker, brug ",
  "provider.connect.kiloGateway.byok.link": "BYOK via Kilo's Gateway",
  "provider.connect.kiloGateway.byok.suffix": ".",

  // Provider settings translations
  "settings.providers.group.recommended": "Anbefalede",
  "settings.providers.note.kilo": "Adgang til 500+ AI-modeller",
  "settings.providers.note.opencode": "Udvalgte modeller inklusive Claude, GPT, Gemini og mere",
  "settings.providers.note.anthropic": "Direkte adgang til Claude-modeller, inklusive Pro og Max",
  "settings.providers.note.deepseek": "DeepSeek-modeller til ræsonnement og kodningsopgaver",
  "settings.providers.note.copilot": "Claude-modeller til kodningsassistance",
  "settings.providers.note.openai": "GPT- og Codex-modeller med API-nøgle eller ChatGPT-login",
  "settings.providers.note.google": "Gemini-modeller til hurtige, strukturerede svar",
  "settings.providers.note.openrouter": "Adgang til alle understøttede modeller fra én udbyder",
  "settings.providers.note.vercel": "Samlet adgang til AI-modeller med smart routing",

  // Reasoning block label
  "ui.reasoning.label": "Ræsonnement",

  // Marketplace
  "marketplace.card.installed": "Installeret",
  "marketplace.card.install": "Installer",
  "marketplace.card.remove": "Fjern",
  "marketplace.card.removeScope": "Fjern ({{scope}})",
  "marketplace.card.showMore": "Vis mere",
  "marketplace.card.showLess": "Vis mindre",
  "marketplace.install.title": "Installer {{name}}",
  "marketplace.install.scope": "Omfang",
  "marketplace.install.scope.project": "Projekt",
  "marketplace.install.scope.global": "Global",
  "marketplace.install.scope.project.description":
    "Kun dette projekt. De installerede filer kan føjes til versionsstyring og deles med dit team.",
  "marketplace.install.scope.global.description": "Alle projekter på denne maskine. Gemmes i din brugerkonfiguration.",
  "marketplace.install.destination": "Installationsplacering",
  "marketplace.install.includedSkills": "Inkluderede færdigheder",
  "marketplace.install.about.mcp":
    "En MCP-server giver Kilo yderligere værktøjer til at arbejde med eksterne tjenester eller lokale programmer.",
  "marketplace.install.about.agent": "En agent tilføjer en genanvendelig rolle med egne instruktioner og tilladelser.",
  "marketplace.install.about.skill":
    "En færdighed tilføjer opgavespecifikke instruktioner og ressourcer, som Kilo kan indlæse efter behov.",
  "marketplace.install.mcp.warning":
    "MCP-servere kan køre lokale kommandoer eller oprette forbindelse til eksterne tjenester. Kilo beder om tilladelse, før deres værktøjer bruges, medmindre dine tilladelser automatisk tillader det.",
  "marketplace.install.project.warning":
    "Projektfiler kan føjes til versionsstyring. Gem ikke hemmeligheder her, medmindre konfigurationen henviser til en miljøvariabel.",
  "marketplace.install.learnMore": "Se, hvordan installationer fra Marketplace fungerer",
  "marketplace.install.learnMcp": "Få mere at vide om MCP",
  "marketplace.install.about.plugin":
    "Et plugin tilføjer tilpassede værktøjer og integrationer til Kilo. Plugins kører med fulde tilladelser.",
  "marketplace.install.plugin.warning":
    "Plugins kører kode med fulde tilladelser. De kan læse og ændre dine filer, køre kommandoer og få adgang til dine legitimationsoplysninger og dit netværk. Installer kun plugins, du har tillid til.",
  "marketplace.intro":
    "Installer genanvendelige agenter, færdigheder, MCP-værktøjer og plugins til ét eller alle projekter.",
  "marketplace.intro.learnMore": "Om Marketplace",
  "marketplace.install.prerequisites": "Forudsætninger",
  "marketplace.install.installing": "Installerer...",
  "marketplace.install.cancel": "Annuller",
  "marketplace.install.success": "Installeret med succes!",
  "marketplace.install.failed": "Installation mislykkedes",
  "marketplace.install.done": "Færdig",
  "marketplace.install.close": "Luk",
  "marketplace.install.mcp.signIn.message": "{{name}} er installeret, men kræver login, før dens værktøjer kan bruges.",
  "marketplace.install.mcp.signIn.button": "Log ind",
  "marketplace.install.mcp.signIn.waiting": "Venter på login via browser…",
  "marketplace.install.mcp.signIn.cancel": "Annuller",
  "marketplace.install.mcp.signIn.skip": "Senere",
  "marketplace.install.mcp.signIn.success": "Logget ind på {{name}}.",
  "marketplace.install.mcp.signIn.failed": "Login til {{name}} mislykkedes.",
  "marketplace.remove.title": "Fjern {{name}}?",
  "marketplace.remove.confirm":
    "Er du sikker på, at du vil fjerne denne {{type}}? Dette vil fjerne den fra din {{scope}} konfiguration.",
  "marketplace.remove.cancel": "Annuller",
  "marketplace.remove.mcp.skills":
    "Dette fjerner også de medfølgende færdigheder, som tilhører denne installation. Selvstændigt installerede færdigheder bevares.",
  "marketplace.remove.confirm.button": "Fjern",
  "marketplace.search": "Søg...",
  "marketplace.filter.all": "Alle elementer",
  "marketplace.filter.notInstalled": "Ikke installeret",
  "marketplace.filter.relevant": "Relevante for mit arbejdsområde",
  "marketplace.empty": "Ingen elementer fundet",
  "marketplace.empty.relevant": "Der blev ikke fundet relevante marketplace-elementer for dette arbejdsområde.",
  "marketplace.badge.mcpServer": "MCP-server",
  "marketplace.badge.skills": "Inkluderer færdigheder",
  "marketplace.card.by": "af {{author}}",
  "marketplace.install.method": "Installationsmetode",
  "marketplace.install.parameters": "Parametre",
  "marketplace.install.optional": "(valgfrit)",
  "marketplace.scope.project": "projekt",
  "marketplace.scope.global": "global",
  "marketplace.remove.type.mcp": "MCP-server",
  "marketplace.remove.type.plugin": "plugin",
  "marketplace.remove.type.skill": "færdighed",
  "marketplace.remove.type.agent": "agent",
  "marketplace.remove.failed": "Kunne ikke fjerne {{name}}",
  "marketplace.install": "Installer",
  "marketplace.filter.installed": "Installeret",
  "marketplace.error.dismiss": "Afvis",
  "marketplace.warning.busyOne": "En session kører og vil blive afbrudt",
  "marketplace.warning.busyMany": "Flere sessioner kører og vil blive afbrudt",
  "marketplace.warning.installAnyway": "Installer alligevel",
  "marketplace.warning.cancel": "Annuller",
  "marketplace.contribute.prompt": "Mangler du en skill, agent, MCP-server eller et plugin?",
  "marketplace.contribute.cta": "Bidrag på GitHub",
  "marketplace.migration.notice":
    "Tilstande er blevet erstattet af agenter. Hvis du tidligere har installeret marketplace-tilstande, skal du fjerne dem og geninstallere dem som agenter for at migrere til det nye format.",

  // Plan follow-up question shown after plan_exit
  "plan.followup.header": "Implementér",
  "plan.followup.question": "Klar til at implementere?",
  "plan.followup.answer.newSession": "Start ny session",
  "plan.followup.answer.newSession.description": "Implementér i en ny session med ren kontekst",
  "plan.followup.answer.continue": "Fortsæt her",
  "plan.followup.answer.continue.description": "Implementér planen i denne session",
  "plan.followup.answer.keepRefining": "Fortsæt med at finpudse",
  "plan.followup.answer.keepRefining.description": "Fortsæt planlægningen uden at implementere endnu",

  // Slow-repo snapshot prompt
  "snapshot.slowRepo.header": "Snapshot er langsomt",
  "snapshot.slowRepo.question":
    "Det tager lang tid at initialisere snapshot-systemet, sandsynligvis på grund af størrelsen på repositoryet.\n\nVil du deaktivere snapshots for dette repository?",
  "snapshot.slowRepo.answer.continue": "Fortsæt med snapshots",
  "snapshot.slowRepo.answer.continue.description":
    "Vent, indtil snapshot'et er færdigt. Efterfølgende ture er hurtige, når det indledende snapshot er bygget.",
  "snapshot.slowRepo.answer.disable": "Deaktivér for dette projekt",
  "snapshot.slowRepo.answer.disable.description":
    "Slå Kilos snapshots fra for dette projekt. Du mister fortryd/gentag for Kilo-ændringer, men git sporer stadig alt.",

  // Edit-tool header and shell-tool section labels
  "ui.messagePart.openInDiffViewer": "Åbn i Diff-visning",
  "ui.messagePart.openInEditor": "Åbn i editor",

  // Message feedback (thumbs up/down per assistant response)
  "ui.message.feedback.helpful": "Dette var nyttigt",
  "ui.message.feedback.notHelpful": "Dette var ikke nyttigt",
  "ui.message.feedback.clearRating": "Ryd bedømmelse",
  // Chart tool card
  "ui.tool.chart": "Diagram",
  "ui.tool.chart.invalid": "Ugyldig diagramkonfiguration — skal indeholde type og data",
  "ui.tool.chart.failed": "Diagrammet kunne ikke vises",
  // Browser tools: backend, observation, sensitive steps and origin grants.
  "browser.command.title": "Browserindstillinger",
  "browser.command.starting": "Kilo starter stadig. Prøv igen om et øjeblik.",
  "browser.command.description": "Vis browserens backend, om den kan køre, og oprindelsestilladelserne",
  "browser.command.backend": "Backend",
  "browser.command.observation": "Observation",
  "browser.command.sensitive": "Følsomme trin",
  "browser.command.grants": "Oprindelsestilladelser",
  "browser.backend.playwright": "Medfølgende browser (Playwright)",
  "browser.backend.extension": "Kilo-browserudvidelse",
  "browser.backend.off": "Fra",
  "browser.backend.offHint": "Skjul browserværktøjerne for agenter",
  "browser.observation.full": "Fuldt snapshot",
  "browser.observation.diff": "Kun det ændrede",
  "browser.observation.none": "Kun status",
  "browser.sensitive.allowed": "kør uden at spørge",
  "browser.sensitive.asks": "spørg en person",
  "browser.grants.title": "Tilladelser for browseroprindelser",
  "browser.grants.none": "Ingen oprindelsesregler endnu",
  "browser.grants.all": "alle oprindelser tilladt",
  "browser.grants.everyOriginAsk": "alle oprindelser → spørg",
  "browser.grants.everyOriginDeny": "alle oprindelser → afvis",
  "browser.grants.editHint":
    "Rediger reglerne i Kilo Code-indstillingerne på fanen Webværktøjer under Tilladelser pr. websted.",
  "browser.state.ready": "klar",
  "browser.state.unavailable": "utilgængelig",
  "browser.state.readyHint": "En Chromium-profil ejet af Kilo, startet ved det første browserkald",
  "browser.state.extensionHint": "Forbind Kilo-browserudvidelsen for at bruge din egen browser",
  "browser.command.usage":
    "Brug /browser til indstillinger, /browser share til at give denne session din aktive fane, eller /browser adopt til at genbruge den senest afsluttede fanegruppe.",
  // Browser permission prompt: one class on one origin, or one sensitive step.
  "browser.permission.read.title": "Læs sider på {{origin}}",
  "browser.permission.act.title": "Klik og skriv på {{origin}}",
  "browser.permission.navigate.title": "Åbn sider på {{origin}}",
  "browser.permission.read.detail": "Godkendelse lader denne session læse sider på {{origin}}, indtil den slutter.",
  "browser.permission.act.detail":
    "Godkendelse lader denne session klikke, skrive og køre sideskripter på {{origin}}, indtil den slutter.",
  "browser.permission.navigate.detail": "Godkendelse lader denne session åbne sider på {{origin}}, indtil den slutter.",
  "browser.permission.frame": "Denne oprindelse er en ramme inde i siden, ikke selve siden.",
  "browser.permission.sensitive.title": "Følsomt browsertrin på {{origin}}",
  "browser.permission.sensitive.reason": "Årsag: {{reason}}",
  "browser.permission.sensitive.once": "Kun en person kan godkende dette trin. Godkendelsen dækker kun dette ene trin.",
  // `/browser share` and `/browser adopt`.
  "browser.share.title": "Del den aktive browserfane",
  "browser.share.description": "Flyt din browsers aktive fane til denne sessions fanegruppe",
  "browser.share.done": "Din aktive fane er nu i denne sessions fanegruppe.",
  "browser.adopt.title": "Genbrug den afsluttede browserfanegruppe",
  "browser.adopt.description": "Giv denne session den senest afsluttede Kilo-fanegruppe",
  "browser.adopt.done": "Denne session bruger nu den senest afsluttede fanegruppe.",
  "browser.adopt.none": "Der er ingen afsluttet fanegruppe at genbruge.",
  "browser.adopt.kept": "Denne session har allerede sine egne faner og beholder dem.",
  "browser.adopt.unconfirmed":
    "Bad browseren om at genbruge den senest afsluttede fanegruppe. Opdater Kilo-browserudvidelsen for at se, om den gjorde det.",
  "browser.control.notExtension": "Deling og genbrug af faner kræver Kilo-browserudvidelsen. Vælg den i /browser.",
  "browser.control.organizationOff": "Din organisation har slået browserstyring fra i Kilo.",
  // Notices for a browser call the user has to act on.
  "browser.notice.unavailableTitle": "Browser ikke tilgængelig",
  "browser.notice.outdatedTitle": "Browserudvidelsen er forældet",
  "browser.notice.stopped":
    "Du stoppede browseren for denne session. Kør /browser adopt for at give sessionen dens faner tilbage.",
  "browser.notice.extension":
    "Kilo-browserudvidelsen er forbundet i {{browser}}. Vil du bruge din egen browser til browserværktøjerne i stedet for den medfølgende?",
  "browser.notice.switch": "Brug min browser",
  "settings.browser.status.extension.waiting": "Venter på browserudvidelsen",
  "settings.browser.origins.saved.title": "Tilladt i chats",
  "settings.browser.origins.saved.description":
    "Websteder, du har tilladt fra en chat med Tillad altid, for dette arbejdsområde. De gælder oven i reglerne ovenfor.",
  "settings.browser.origins.saved.empty": "Intet websted er tilladt fra en chat endnu.",
  "settings.browser.origins.saved.failed": "Gemte tilladelser er ikke tilgængelige",
  "settings.browser.origins.saved.revoke": "Tilbagekald",
  "ui.permission.reason": "Årsag: {{reason}}",

  // Auto-approve toggle for the TUI (`/auto-approve`, Ctrl+Alt+A).
  "tui.autoApprove.title": "Skift auto-godkendelse",
  "tui.autoApprove.description": "Godkend anmodninger om tilladelse automatisk for hver klient, og husk denne indstilling",
  "tui.autoApprove.enabled": "Auto-godkendelse aktiveret. Anmodninger om tilladelse godkendes automatisk.",
  "tui.autoApprove.disabled": "Auto-godkendelse deaktiveret.",
  "tui.autoApprove.projectDisabled": "Auto-godkendelse er deaktiveret i dette projekts konfiguration.",
  "tui.autoApprove.saveFailed": "Kunne ikke gemme indstillingen for automatisk godkendelse.",

  // Model picker details
  "model.preview.priceDisclaimer": "Den faktiske pris kan variere afhængigt af den valgte udbyder.",
  "model.preview.byokBilling": "Faktureres normalt via din konto hos udbyderen.",

  // Session transcript export
  "session.export.success": "Sessionsudskriften blev eksporteret som Markdown.",
  "session.export.error": "Eksport af sessionsudskrift mislykkedes",

  // Session recap
  "session.recap.label": "Opsummering",
  "session.recap.generating": "Opsummerer hvor du slap…",
  "session.recap.dismiss": "Afvis",

  // Side question (/btw)
  "session.btw.description": "Stil et sidespørgsmål uden at føje det til samtalen",
  "session.btw.generating": "Tænker…",
  "session.btw.empty": "Der blev ikke returneret noget svar.",
  "session.btw.copy": "Kopiér svar",
  "session.btw.dismiss": "Afvis",

  // The move to Kilo v2: shared by `kilo migrate` and the welcome screens.
  "migration.warning.clients":
    "Start ikke Kilo v1 eller nogen anden Kilo-app (VS Code, Kilo Desktop, JetBrains, en anden terminal), før flytningen er færdig.",
  "migration.warning.update":
    "Opdater dine andre Kilo-apps: Når flytningen starter, holder Kilo v1-apps op med at virke på denne maskine.",
  "migration.warning.leftInBackup": "Sessioner, du efterlader, findes kun i sikkerhedskopien.",
  "migration.warning.leftLost": "Uden en sikkerhedskopi kan de sessioner, du efterlader, muligvis ikke gendannes.",
  "migration.warning.worktrees":
    "Agent Manager-worktrees, der mister samtalen fra en session, du efterlader: {{count}}. Deres filer bliver.",
  "migration.warning.noBackup": "Uden en sikkerhedskopi kan du ikke vende tilbage til Kilo v1.",
  "migration.restore.backup": "Følg trinnene i {{readme}} eller på {{url}} for at vende tilbage til Kilo v1.",
  "migration.restore.web": "Følg trinnene på {{url}} for at vende tilbage til Kilo v1.",
  "migration.step.backing_up": "Sikkerhedskopierer",
  "migration.step.restarting": "Genstarter Kilo-serveren",
  "migration.step.converting": "Konverterer sessioner",
  "migration.step.cleaning": "Rydder op",
  "migration.failed": "Flytningen til Kilo v2 stoppede ved trinnet \"{{step}}\": {{message}}",
  "migration.notResumable": "Denne fejl kan ikke genoptages.",
  "migration.done": "Denne maskine er flyttet til Kilo v2.",
  "migration.report.sessions": "Sessioner flyttet: {{moved}} · efterladt: {{left}} · sprunget over: {{skipped}}",
  "migration.report.skipped": "Sprang {{session}} over: {{reason}}",
  "migration.report.backup": "Sikkerhedskopi: {{path}} ({{size}})",
  "migration.report.noBackup": "Der blev ikke lavet nogen sikkerhedskopi.",
  "migration.items.converted": "Konverteret: {{items}}",
  "migration.items.carried": "Overført, som de er: {{items}}",
  "migration.items.dropped": "Ikke overført, efterladt, hvor de er: {{items}}",
  "migration.items.excluded": "Udeladt: {{items}}",
  "migration.items.failed": "Mislykkedes: {{items}}",
  "migration.report.worktrees": "Agent Manager-worktrees, hvis sessioner ikke blev flyttet (filerne bliver):",
  "migration.report.worktree": "{{name}} ({{path}}), sessioner ikke flyttet: {{count}}",
  "migration.kept.v2ValueKept": "Bevaret i Kilo v1, fordi Kilo v2 allerede havde en anden værdi: {{items}}",
  "migration.elsewhere": "Flytningen til Kilo v2 kører i en anden Kilo-version. Åbn Kilo fra den version for at gøre den færdig.",
  "migration.backup.damaged": "Sikkerhedskopien i {{path}} er beskadiget: nogle af dens filer mangler eller passer ikke med backup.json.",
  "migration.backup.files": "Mangler eller beskadiget: {{files}}",
  "migration.backup.outdated": "Dine Kilo v1-data er ændret efter sikkerhedskopien fra {{date}}.",
  "migration.backup.updated": "Samtaler opdateret siden da: {{count}}",
  "migration.backup.outdatedWhy": "Det sker ofte uden nogen reel ændring, for eksempel når du åbner eller lukker Kilo v1.",
  "migration.backup.wrong": "Sikkerhedskopien i {{path}} er af et andet sessionslager ({{found}}, ikke {{expected}}). Flytningen stoppede, så den ikke flytter de forkerte data.",
  "migration.backup.choice.new": "Lav en ny sikkerhedskopi (anbefalet). Den gamle mappe lægges til side, ikke slettet.",
  "migration.backup.choice.retry": "Jeg retter det og prøver igen",
  "migration.backup.choice.none": "Fortsæt uden sikkerhedskopi. Du kan ikke gå tilbage til Kilo v1, og Kilo fjerner ingen Kilo v1-filer efter flytningen.",
  "migration.backup.choice.keep": "Behold den gamle sikkerhedskopi. Alle dine nuværende samtaler flyttes stadig; kun en gendannelse ville bringe den ældre tilstand tilbage.",
  "migration.report.backupDeclined": "Du valgte at fortsætte uden sikkerhedskopi, efter at den blev fundet beskadiget.",
  "migration.report.backupOutdated": "Du valgte at beholde en sikkerhedskopi lavet før dine seneste ændringer.",
  "migration.report.backupAside": "Den beskadigede sikkerhedskopi blev lagt til side i {{path}}.",

  // `kilo migrate`
  "cli.migrate.description":
    "Flyt denne maskines Kilo v1-data til Kilo v2 via Kilo-serveren med de samme valg som velkomstskærmene",
  "cli.migrate.flag.sessions":
    "Sessioner, der skal overføres: all, none eller de sessioner, der er brugt i en nylig periode, f.eks. 14d, 2w, 36h, eller siden en dato som 2026-10-27",
  "cli.migrate.flag.backup": "Sikkerhedskopiér Kilo v1-dataene først; --no-backup laver ingen sikkerhedskopi",
  "cli.migrate.flag.yes": "Bekræft uden at spørge; kræver --sessions og --backup eller --no-backup",
  "cli.migrate.noData": "Denne maskine har ingen Kilo v1-data at flytte.",
  "cli.migrate.found.title": "Kilo v1-data på denne maskine",
  "cli.migrate.found.sessions": "Sessioner: {{count}}, fra {{oldest}} til {{newest}} ({{size}})",
  "cli.migrate.found.noSessions": "Sessioner: ingen",
  "cli.migrate.found.carry": "Indstillinger og færdigheder overføres, som de er.",
  "cli.migrate.found.convert": "Skal konverteres: {{items}}",
  "cli.migrate.ask.sessions": "Hvilke sessioner skal Kilo v2 overføre?",
  "cli.migrate.ask.sessions.all": "Alle sessioner ({{count}})",
  "cli.migrate.ask.sessions.twoWeeks": "Sessioner brugt inden for de sidste 2 uger ({{count}})",
  "cli.migrate.ask.sessions.month": "Sessioner brugt inden for de sidste 30 dage ({{count}})",
  "cli.migrate.ask.sessions.period": "En anden periode…",
  "cli.migrate.ask.sessions.none": "Ingen sessioner",
  "cli.migrate.ask.period": "Periode: en varighed som 14d, 2w eller 36h, eller en dato som 2026-10-27",
  "cli.migrate.ask.backup": "Sikkerhedskopiér dine Kilo v1-data først? Det kræver {{size}}, og der er {{free}} ledigt.",
  "cli.migrate.ask.ready": "Klar til at flytte denne maskine til Kilo v2?",
  "cli.migrate.ask.resume": "Genoptag flytningen?",
  "cli.migrate.notReady": "Intet blev ændret. Kør {{command}}, når du er klar.",
  "cli.migrate.needsTerminal":
    "{{command}} skal bruge en terminal for at stille sine spørgsmål. Uden en skal du angive --yes med --sessions og --backup eller --no-backup.",
  "cli.migrate.needsSessions": "--yes kræver --sessions: all, none eller en periode som 14d.",
  "cli.migrate.needsBackup": "--yes kræver --backup eller --no-backup.",
  "cli.migrate.invalidPeriod":
    "Ugyldig værdi for --sessions \"{{value}}\": brug all, none, en varighed som 14d, 2w eller 36h, eller en tidligere dato som 2026-10-27.",
  "cli.migrate.started": "Flytningen til Kilo v2 er startet.",
  "cli.migrate.running": "Flytningen til Kilo v2 kører allerede. Følger den her.",
  "cli.migrate.resuming": "Genoptager flytningen til Kilo v2.",
  "cli.migrate.progress.bytes": "{{step}}: {{percent}}% ({{done}} af {{total}})",
  "cli.migrate.progress.sessions": "{{step}}: {{done}} / {{total}}",
  "cli.migrate.progress.step": "{{step}}…",
  "cli.migrate.resume.hint": "Kør {{command}} for at genoptage den, eller {{yes}} for at genoptage uden at spørge.",
  "cli.migrate.ask.backupChoice": "Hvad skal flytningen gøre?",
  "cli.migrate.backupChoice.hint": "Kør {{command}} i en terminal for at vælge.",
  "cli.migrate.error.invalidChoice": "Kilo-serveren afviste valgene: {{message}}",
  "cli.migrate.error.space":
    "Der er ikke nok ledig diskplads til sikkerhedskopien: Den kræver {{required}}, og der er {{available}} ledigt.",
  "cli.migrate.error.running":
    "Afslut disse programmer, som har Kilo v1-sessionslageret åbent, og kør derefter {{command}} igen:",
  "cli.migrate.error.unavailable":
    "Kilo-serveren svarer ikke på flytningen til Kilo v2. Kontrollér, at den kører denne version af Kilo, og prøv igen.",
  "cli.migrate.error.lost":
    "Forbindelsen til Kilo-serveren blev afbrudt. Flytningen fortsætter, når en Kilo-server kører; kør {{command}} for at se, hvor langt den er nået.",
  "cli.migrate.error.failed": "Kilo-serveren kunne ikke gennemføre det: {{message}}",
  // The TUI's move to Kilo v2 (the welcome, progress and report screens).
  "tui.migration.title": "Velkommen til Kilo v2",
  "tui.migration.intro":
    "Kilo v2 fandt Kilo v1-data på denne maskine. Kilo flytter dem én gang, når du har bekræftet, og håndterer kun flytningen, indtil den er færdig.",
  "tui.migration.checking": "Tjekker, hvor langt flytningen er nået…",
  "tui.migration.waiting": "Et andet Kilo-vindue er ved at forberede flytningen. Dette vindue følger den.",
  "tui.migration.away": "Venter på Kilo-serveren…",
  "tui.migration.backup.yes": "Lav en sikkerhedskopi først",
  "tui.migration.backup.no": "Lav ingen sikkerhedskopi",
  "tui.migration.start": "Start flytningen",
  "tui.migration.notReady": "Ikke klar, afslut Kilo",
  "tui.migration.running": "Flytter denne maskine til Kilo v2",
  "tui.migration.quitHint": "Hvis du afslutter, fortsætter flytningen, næste gang en Kilo-server kører.",
  "tui.migration.resume": "Genoptag flytningen",
  "tui.migration.quit": "Afslut Kilo",
  "tui.migration.continue": "Fortsæt til Kilo",
  "tui.migration.error.running":
    "Afslut disse programmer, som har Kilo v1-sessionslageret åbent, og prøv derefter igen:",
  "tui.migration.error.lost": "Kunne ikke nå Kilo-serveren. Prøv igen.",
  "tui.migration.hint": "↑↓ vælg · enter bekræft · esc tilbage · ctrl+c afslut",
  "tui.migration.hint.continue": "enter fortsæt · ctrl+c afslut",
  // VS Code while the move to Kilo v2 is pending: the sidebar welcome card, and the editor panels pointing to it.
  "vscode.migration.panel": "Gør flytningen til Kilo v2 færdig i Kilo-sidepanelet.",
  "vscode.migration.back": "Tilbage",
  "vscode.migration.notReady": "Ikke klar",
  "vscode.migration.notReady.note": "Intet blev ændret. Start flytningen her, når du er klar.",
}
