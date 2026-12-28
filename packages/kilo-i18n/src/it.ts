// Kilo-specific translations and overrides
// Keys here will override any matching keys from upstream translations
export const dict = {
  "agentManager.worker.mode": "Agente Swarm",
  "agentManager.worker.add": "Aggiungi agente Swarm…",
  "agentManager.worker.new": "Nuovo agente Swarm…",
  "agentManager.worker.start": "Avvia agente Swarm",
  "agentManager.worker.joins": "Sessione principale:",
  "agentManager.worker.choose": "Seleziona una sessione principale",
  "agentManager.worker.unavailable": "Sessione non disponibile",
  "agentManager.worker.hint": "Condivide la bacheca e il blocco note senza interrompere la sessione principale.",
  "session.model.connecting": "Connessione al modello…",
  "session.model.switch": "Cambia modello…",
  "session.provider.unavailable": "Provider temporaneamente non disponibile",
  "session.retry.countdown": "Nuovo tentativo tra {{seconds}} s",
  "session.model.connectionFailed": "Kilo non è riuscito a connettersi a {{model}}.",
  "session.model.unavailable": "Kilo non è riuscito a connettersi a {{model}}. Riprova o scegli un altro modello.",

  "settings.aboutKiloCode.sessionSync.title": "Sincronizza le sessioni con Kilo Cloud",
  "settings.aboutKiloCode.sessionSync.description":
    "Salva una copia delle conversazioni, consultale sul telefono o prosegui con Cloud Agent. Con il controllo remoto attivo puoi anche interagire con una sessione desktop in corso dal telefono o dal browser.",
  "settings.aboutKiloCode.sessionSync.yourPreference": "La tua preferenza",
  "settings.aboutKiloCode.sessionSync.off":
    "Le nuove sessioni e le modifiche su questo dispositivo non verranno sincronizzate con Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.unavailable": "Non disponibile",
  "settings.aboutKiloCode.sessionSync.orgDenied":
    "La sincronizzazione è disattivata per {{organization}}. La tua organizzazione non consente di sincronizzare le sessioni locali con Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.orgDeniedUnnamed":
    "La tua organizzazione non consente di sincronizzare le sessioni locali con Kilo Cloud.",

  // Kilo Gateway provider translations
  "provider.connect.kiloGateway.byok.prefix": "Per ulteriori statistiche sull'utilizzo, utilizza ",
  "provider.connect.kiloGateway.byok.link": "BYOK tramite Kilo's Gateway",
  "provider.connect.kiloGateway.byok.suffix": ".",

  // Provider settings translations
  "settings.providers.group.recommended": "Consigliati",
  "settings.providers.note.kilo": "Accesso a oltre 500 modelli AI",
  "settings.providers.note.opencode": "Modelli selezionati, inclusi Claude, GPT, Gemini e altri",
  "settings.providers.note.anthropic": "Accesso diretto ai modelli Claude, inclusi Pro e Max",
  "settings.providers.note.deepseek": "Modelli DeepSeek per attività di ragionamento e programmazione",
  "settings.providers.note.copilot": "Modelli Claude per assistenza alla programmazione",
  "settings.providers.note.openai": "Modelli GPT e Codex con chiave API o accesso ChatGPT",
  "settings.providers.note.google": "Modelli Gemini per risposte rapide e strutturate",
  "settings.providers.note.openrouter": "Accesso a tutti i modelli supportati da un unico provider",
  "settings.providers.note.vercel": "Accesso unificato ai modelli IA con routing intelligente",

  // Reasoning block label
  "ui.reasoning.label": "Ragionamento",

  // Marketplace
  "marketplace.card.installed": "Installato",
  "marketplace.card.install": "Installa",
  "marketplace.card.remove": "Rimuovi",
  "marketplace.card.removeScope": "Rimuovi ({{scope}})",
  "marketplace.card.showMore": "Mostra altro",
  "marketplace.card.showLess": "Mostra meno",
  "marketplace.install.title": "Installa {{name}}",
  "marketplace.install.scope": "Ambito",
  "marketplace.install.scope.project": "Progetto",
  "marketplace.install.scope.global": "Globale",
  "marketplace.install.scope.project.description":
    "Solo questo progetto. I file installati possono essere aggiunti al controllo versione e condivisi con il team.",
  "marketplace.install.scope.global.description":
    "Tutti i progetti su questo computer. Viene salvato nella configurazione utente.",
  "marketplace.install.destination": "Destinazione dell'installazione",
  "marketplace.install.includedSkills": "Skill incluse",
  "marketplace.install.about.mcp":
    "Un server MCP fornisce a Kilo strumenti aggiuntivi per interagire con servizi esterni o programmi locali.",
  "marketplace.install.about.agent":
    "Un agente aggiunge un ruolo riutilizzabile con istruzioni e autorizzazioni proprie.",
  "marketplace.install.about.skill":
    "Una skill aggiunge istruzioni e risorse specifiche per un'attività che Kilo può caricare quando necessario.",
  "marketplace.install.mcp.warning":
    "I server MCP possono eseguire comandi locali o connettersi a servizi esterni. Kilo chiederà l'autorizzazione prima di usare i loro strumenti, a meno che le tue autorizzazioni non lo consentano automaticamente.",
  "marketplace.install.project.warning":
    "I file del progetto possono essere aggiunti al controllo versione. Non salvare segreti qui, a meno che la configurazione non faccia riferimento a una variabile di ambiente.",
  "marketplace.install.learnMore": "Scopri come funzionano le installazioni dal Marketplace",
  "marketplace.install.learnMcp": "Scopri di più su MCP",
  "marketplace.install.about.plugin":
    "Un plugin aggiunge strumenti e integrazioni personalizzati a Kilo. I plugin vengono eseguiti con tutte le autorizzazioni.",
  "marketplace.install.plugin.warning":
    "I plugin eseguono codice con tutte le autorizzazioni. Possono leggere e modificare i tuoi file, eseguire comandi e accedere alle tue credenziali e alla tua rete. Installa solo plugin di cui ti fidi.",
  "marketplace.intro": "Installa agenti, skill, strumenti MCP e plugin riutilizzabili per uno o tutti i progetti.",
  "marketplace.intro.learnMore": "Informazioni sul Marketplace",
  "marketplace.install.prerequisites": "Prerequisiti",
  "marketplace.install.installing": "Installazione...",
  "marketplace.install.cancel": "Annulla",
  "marketplace.install.success": "Installato correttamente!",
  "marketplace.install.failed": "Installazione non riuscita",
  "marketplace.install.done": "Fatto",
  "marketplace.install.close": "Chiudi",
  "marketplace.install.mcp.signIn.message":
    "{{name}} è installato, ma richiede l'accesso prima che i suoi strumenti possano essere usati.",
  "marketplace.install.mcp.signIn.button": "Accedi",
  "marketplace.install.mcp.signIn.waiting": "In attesa dell'accesso tramite browser…",
  "marketplace.install.mcp.signIn.cancel": "Annulla",
  "marketplace.install.mcp.signIn.skip": "Più tardi",
  "marketplace.install.mcp.signIn.success": "Accesso effettuato a {{name}}.",
  "marketplace.install.mcp.signIn.failed": "Accesso a {{name}} non riuscito.",
  "marketplace.remove.title": "Rimuovere {{name}}?",
  "marketplace.remove.confirm": "Vuoi davvero rimuovere questo {{type}}? Verrà rimosso dalla configurazione {{scope}}.",
  "marketplace.remove.cancel": "Annulla",
  "marketplace.remove.mcp.skills":
    "Questa operazione rimuove anche le skill complementari appartenenti a questa installazione. Le skill installate in modo indipendente vengono conservate.",
  "marketplace.remove.confirm.button": "Rimuovi",
  "marketplace.search": "Cerca...",
  "marketplace.filter.all": "Tutti gli elementi",
  "marketplace.filter.notInstalled": "Non installati",
  "marketplace.filter.relevant": "Rilevanti per il mio spazio di lavoro",
  "marketplace.empty": "Nessun elemento trovato",
  "marketplace.empty.relevant": "Nessun elemento rilevante del marketplace trovato per questo spazio di lavoro.",
  "marketplace.badge.mcpServer": "Server MCP",
  "marketplace.badge.skills": "Include skill",
  "marketplace.card.by": "di {{author}}",
  "marketplace.install.method": "Metodo di installazione",
  "marketplace.install.parameters": "Parametri",
  "marketplace.install.optional": "(opzionale)",
  "marketplace.scope.project": "progetto",
  "marketplace.scope.global": "globale",
  "marketplace.remove.type.mcp": "server MCP",
  "marketplace.remove.type.plugin": "plugin",
  "marketplace.remove.type.skill": "skill",
  "marketplace.remove.type.agent": "agente",
  "marketplace.remove.failed": "Rimozione di {{name}} non riuscita",
  "marketplace.install": "Installa",
  "marketplace.filter.installed": "Installati",
  "marketplace.error.dismiss": "Ignora",
  "marketplace.warning.busyOne": "Una sessione è attiva e verrà interrotta",
  "marketplace.warning.busyMany": "Più sessioni sono attive e verranno interrotte",
  "marketplace.warning.installAnyway": "Installa comunque",
  "marketplace.warning.cancel": "Annulla",
  "marketplace.contribute.prompt": "Manca una skill, un agente, un server MCP o un plugin?",
  "marketplace.contribute.cta": "Contribuisci su GitHub",
  "marketplace.migration.notice":
    "Le Modalità sono state sostituite dagli agenti. Se in precedenza hai installato Modalità dal marketplace, rimuovile e reinstallale come agenti per migrare al nuovo formato.",

  // Plan follow-up question shown after plan_exit
  "plan.followup.header": "Implementa",
  "plan.followup.question": "Pronto per implementare?",
  "plan.followup.answer.newSession": "Avvia una nuova sessione",
  "plan.followup.answer.newSession.description": "Implementa in una nuova sessione con contesto vuoto",
  "plan.followup.answer.continue": "Continua qui",
  "plan.followup.answer.continue.description": "Implementa il piano in questa sessione",
  "plan.followup.answer.keepRefining": "Continua a rifinire",
  "plan.followup.answer.keepRefining.description": "Continua a pianificare senza implementare per ora",

  "snapshot.slowRepo.header": "Snapshot lento",
  "snapshot.slowRepo.question":
    "L'inizializzazione del sistema snapshot sta richiedendo molto tempo, probabilmente a causa delle dimensioni del repository.\n\nVuoi disabilitare gli snapshot per questo repository?",
  "snapshot.slowRepo.answer.continue": "Continua con gli snapshot",
  "snapshot.slowRepo.answer.continue.description":
    "Continua ad attendere il completamento dello snapshot. Le iterazioni successive saranno rapide dopo la creazione dello snapshot iniziale.",
  "snapshot.slowRepo.answer.disable": "Disabilita per questo progetto",
  "snapshot.slowRepo.answer.disable.description":
    "Disattiva gli snapshot di Kilo per questo progetto. Perderai annulla/ripeti sulle modifiche ai file fatte da Kilo, ma git continuerà a tracciare tutto.",

  "ui.messagePart.openInDiffViewer": "Apri nel visualizzatore diff",
  "ui.messagePart.openInEditor": "Apri nell'editor",

  "ui.message.feedback.helpful": "È stato utile",
  "ui.message.feedback.notHelpful": "Non è stato utile",
  "ui.message.feedback.clearRating": "Cancella valutazione",
  // Chart tool card
  "ui.tool.chart": "Grafico",
  "ui.tool.chart.invalid": "Configurazione del grafico non valida — deve includere tipo e dati",
  "ui.tool.chart.failed": "Impossibile eseguire il rendering del grafico",
  // Browser tools: backend, observation, sensitive steps and origin grants.
  "browser.command.title": "Impostazioni del browser",
  "browser.command.starting": "Kilo si sta ancora avviando. Riprova tra un momento.",
  "browser.command.description": "Mostra il backend del browser, se può essere eseguito e le autorizzazioni di origine",
  "browser.command.backend": "Backend",
  "browser.command.observation": "Osservazione",
  "browser.command.sensitive": "Passaggi sensibili",
  "browser.command.grants": "Autorizzazioni di origine",
  "browser.backend.playwright": "Browser incluso (Playwright)",
  "browser.backend.extension": "Estensione browser Kilo",
  "browser.backend.off": "Disattivato",
  "browser.backend.offHint": "Nascondi gli strumenti del browser agli agenti",
  "browser.observation.full": "Istantanea completa",
  "browser.observation.diff": "Solo ciò che è cambiato",
  "browser.observation.none": "Solo stato",
  "browser.sensitive.allowed": "eseguire senza chiedere",
  "browser.sensitive.asks": "chiedere a una persona",
  "browser.grants.title": "Autorizzazioni di origine del browser",
  "browser.grants.none": "Ancora nessuna regola di origine",
  "browser.grants.all": "tutte le origini consentite",
  "browser.grants.everyOriginAsk": "tutte le origini → chiedi",
  "browser.grants.everyOriginDeny": "tutte le origini → nega",
  "browser.grants.editHint":
    "Modifica le regole nelle impostazioni di Kilo Code, nella scheda Strumenti web, in Permessi dei siti.",
  "browser.state.ready": "pronto",
  "browser.state.unavailable": "non disponibile",
  "browser.state.readyHint": "Un profilo Chromium gestito da Kilo, avviato alla prima chiamata del browser",
  "browser.state.extensionHint": "Collega l'estensione browser Kilo per usare il tuo browser",
  "browser.command.usage":
    "Usa /browser per le impostazioni, /browser share per dare a questa sessione la scheda attiva, o /browser adopt per riutilizzare l'ultimo gruppo di schede terminato.",
  // Browser permission prompt: one class on one origin, or one sensitive step.
  "browser.permission.read.title": "Leggi le pagine su {{origin}}",
  "browser.permission.act.title": "Fai clic e digita su {{origin}}",
  "browser.permission.navigate.title": "Apri pagine su {{origin}}",
  "browser.permission.read.detail":
    "L'approvazione consente a questa sessione di leggere pagine su {{origin}} fino al suo termine.",
  "browser.permission.act.detail":
    "L'approvazione consente a questa sessione di fare clic, digitare ed eseguire script della pagina su {{origin}} fino al suo termine.",
  "browser.permission.navigate.detail":
    "L'approvazione consente a questa sessione di aprire pagine su {{origin}} fino al suo termine.",
  "browser.permission.frame": "Questa origine è un frame all'interno della pagina, non la pagina stessa.",
  "browser.permission.sensitive.title": "Passaggio sensibile del browser su {{origin}}",
  "browser.permission.sensitive.reason": "Motivo: {{reason}}",
  "browser.permission.sensitive.once":
    "Solo una persona può approvare questo passaggio. L'approvazione copre solo questo passaggio.",
  // `/browser share` and `/browser adopt`.
  "browser.share.title": "Condividi la scheda attiva del browser",
  "browser.share.description": "Sposta la scheda attiva del tuo browser nel gruppo di schede di questa sessione",
  "browser.share.done": "La tua scheda attiva ora è nel gruppo di schede di questa sessione.",
  "browser.adopt.title": "Riutilizza il gruppo di schede terminato",
  "browser.adopt.description": "Assegna a questa sessione il gruppo di schede Kilo terminato più recente",
  "browser.adopt.done": "Questa sessione ora usa l'ultimo gruppo di schede terminato.",
  "browser.adopt.none": "Non c'è alcun gruppo di schede terminato da riutilizzare.",
  "browser.adopt.kept": "Questa sessione ha già le proprie schede e le mantiene.",
  "browser.adopt.unconfirmed":
    "È stato chiesto al browser di riutilizzare l'ultimo gruppo di schede terminato. Aggiorna l'estensione browser Kilo per vedere se lo ha fatto.",
  "browser.control.notExtension":
    "Condividere e riutilizzare le schede richiede l'estensione browser Kilo. Sceglila in /browser.",
  "browser.control.organizationOff": "La tua organizzazione ha disattivato il controllo del browser in Kilo.",
  // Notices for a browser call the user has to act on.
  "browser.notice.unavailableTitle": "Browser non disponibile",
  "browser.notice.outdatedTitle": "Estensione browser obsoleta",
  "browser.notice.stopped":
    "Hai fermato il browser per questa sessione. Esegui /browser adopt per restituirle le sue schede.",
  "browser.notice.extension":
    "L'estensione browser Kilo è connessa in {{browser}}. Usare il tuo browser per gli strumenti browser invece di quello incluso?",
  "browser.notice.switch": "Usa il mio browser",
  "settings.browser.status.extension.waiting": "In attesa dell'estensione browser",
  "settings.browser.origins.saved.title": "Consentiti nelle chat",
  "settings.browser.origins.saved.description":
    "Siti che hai consentito da una chat con Consenti sempre, per questo workspace. Valgono in aggiunta alle regole sopra.",
  "settings.browser.origins.saved.empty": "Nessun sito ancora consentito da una chat.",
  "settings.browser.origins.saved.failed": "Permessi salvati non disponibili",
  "settings.browser.origins.saved.revoke": "Revoca",
  "ui.permission.reason": "Motivo: {{reason}}",

  // Auto-approve toggle for the TUI (`/auto-approve`, Ctrl+Alt+A).
  "tui.autoApprove.title": "Attiva/disattiva approvazione automatica",
  "tui.autoApprove.description": "Approva automaticamente le richieste di autorizzazione per ogni client e ricorda questa impostazione",
  "tui.autoApprove.enabled":
    "Approvazione automatica attivata. Le richieste di autorizzazione vengono approvate automaticamente.",
  "tui.autoApprove.disabled": "Approvazione automatica disattivata.",
  "tui.autoApprove.projectDisabled": "L'approvazione automatica è disattivata nella configurazione di questo progetto.",
  "tui.autoApprove.saveFailed": "Impossibile salvare l'impostazione di approvazione automatica.",

  // Model picker details
  "model.preview.priceDisclaimer": "Il costo effettivo può variare in base al provider scelto.",
  "model.preview.byokBilling": "Di solito addebitato sul tuo account del provider.",

  // Session transcript export
  "session.export.success": "Trascrizione della sessione esportata in formato Markdown.",
  "session.export.error": "Impossibile esportare la trascrizione della sessione",

  // Session recap
  "session.recap.label": "Riepilogo",
  "session.recap.generating": "Riepilogo di dove eri rimasto…",
  "session.recap.dismiss": "Ignora",

  // Side question (/btw)
  "session.btw.description": "Fai una domanda a margine senza aggiungerla alla conversazione",
  "session.btw.generating": "Sto pensando…",
  "session.btw.empty": "Nessuna risposta restituita.",
  "session.btw.copy": "Copia risposta",
  "session.btw.dismiss": "Ignora",

  // The move to Kilo v2: shared by `kilo migrate` and the welcome screens.
  "migration.warning.clients":
    "Non avviare Kilo v1 né altre app Kilo (VS Code, Kilo Desktop, JetBrains, un altro terminale) finché la migrazione non è completata.",
  "migration.warning.update":
    "Aggiorna le altre app Kilo: quando inizia la migrazione, le app Kilo v1 smettono di funzionare su questo dispositivo.",
  "migration.warning.leftInBackup": "Le sessioni che non trasferisci resteranno solo nel backup.",
  "migration.warning.leftLost": "Senza backup, le sessioni che non trasferisci potrebbero non essere recuperabili.",
  "migration.warning.worktrees":
    "Worktree dell'Agent Manager che perdono la conversazione di una sessione non trasferita: {{count}}. I loro file restano.",
  "migration.warning.noBackup": "Senza backup, non potrai tornare a Kilo v1.",
  "migration.restore.backup": "Per tornare a Kilo v1, segui i passaggi in {{readme}} o su {{url}}.",
  "migration.restore.web": "Per tornare a Kilo v1, segui i passaggi su {{url}}.",
  "migration.step.backing_up": "Backup in corso",
  "migration.step.restarting": "Riavvio del server Kilo",
  "migration.step.converting": "Conversione delle sessioni",
  "migration.step.cleaning": "Pulizia",
  "migration.failed": "La migrazione a Kilo v2 si è interrotta al passaggio \"{{step}}\": {{message}}",
  "migration.notResumable": "Impossibile riprendere dopo questo errore.",
  "migration.done": "Questo dispositivo è passato a Kilo v2.",
  "migration.report.sessions": "Sessioni trasferite: {{moved}} · non trasferite: {{left}} · saltate: {{skipped}}",
  "migration.report.skipped": "{{session}} saltata: {{reason}}",
  "migration.report.backup": "Backup: {{path}} ({{size}})",
  "migration.report.noBackup": "Non è stato creato alcun backup.",
  "migration.items.converted": "Convertiti: {{items}}",
  "migration.items.carried": "Trasferiti senza modifiche: {{items}}",
  "migration.items.dropped": "Non trasferiti, lasciati dove sono: {{items}}",
  "migration.items.excluded": "Esclusi: {{items}}",
  "migration.items.failed": "Non riusciti: {{items}}",
  "migration.report.worktrees":
    "Worktree dell'Agent Manager le cui sessioni non sono state trasferite (i file restano):",
  "migration.report.worktree": "{{name}} ({{path}}), sessioni non trasferite: {{count}}",
  "migration.kept.v2ValueKept": "Mantenuto in Kilo v1, perché Kilo v2 aveva già un valore diverso: {{items}}",
  "migration.elsewhere": "Il trasferimento a Kilo v2 è in corso in un'altra build di Kilo. Apri Kilo da quella build per completarlo.",
  "migration.backup.damaged": "Il backup in {{path}} è danneggiato: alcuni suoi file mancano o non corrispondono a backup.json.",
  "migration.backup.files": "Mancanti o danneggiati: {{files}}",
  "migration.backup.outdated": "I tuoi dati di Kilo v1 sono cambiati dopo il backup del {{date}}.",
  "migration.backup.updated": "Conversazioni aggiornate da allora: {{count}}",
  "migration.backup.outdatedWhy": "Succede spesso senza alcuna modifica reale, ad esempio dopo aver aperto o chiuso Kilo v1.",
  "migration.backup.wrong": "Il backup in {{path}} è di un altro archivio di sessioni ({{found}}, non {{expected}}). Il trasferimento si è fermato per non trasferire i dati sbagliati.",
  "migration.backup.choice.new": "Crea un nuovo backup (consigliato). La vecchia cartella viene messa da parte, non eliminata.",
  "migration.backup.choice.retry": "Lo sistemo, poi riprovo",
  "migration.backup.choice.none": "Continua senza backup. Non potrai tornare a Kilo v1, e Kilo non rimuove alcun file di Kilo v1 dopo il trasferimento.",
  "migration.backup.choice.keep": "Mantieni il vecchio backup. Tutte le tue conversazioni attuali vengono comunque trasferite; solo un ripristino riporterebbe lo stato precedente.",
  "migration.report.backupDeclined": "Hai scelto di continuare senza backup dopo che è risultato danneggiato.",
  "migration.report.backupOutdated": "Hai scelto di mantenere un backup creato prima delle tue ultime modifiche.",
  "migration.report.backupAside": "Il backup danneggiato è stato messo da parte in {{path}}.",

  // `kilo migrate`
  "cli.migrate.description":
    "Trasferisci i dati di Kilo v1 di questo dispositivo a Kilo v2 tramite il server Kilo, con le stesse scelte delle schermate di benvenuto",
  "cli.migrate.flag.sessions":
    "Sessioni da trasferire: all, none o le sessioni usate in un periodo recente, ad esempio 14d, 2w, 36h, oppure da una data come 2026-10-27",
  "cli.migrate.flag.backup": "Esegui prima il backup dei dati di Kilo v1; --no-backup non esegue alcun backup",
  "cli.migrate.flag.yes": "Conferma senza chiedere; richiede --sessions e --backup o --no-backup",
  "cli.migrate.noData": "Su questo dispositivo non ci sono dati di Kilo v1 da trasferire.",
  "cli.migrate.found.title": "Dati di Kilo v1 su questo dispositivo",
  "cli.migrate.found.sessions": "Sessioni: {{count}}, da {{oldest}} a {{newest}} ({{size}})",
  "cli.migrate.found.noSessions": "Sessioni: nessuna",
  "cli.migrate.found.carry": "Impostazioni e skill vengono trasferite senza modifiche.",
  "cli.migrate.found.convert": "Da convertire: {{items}}",
  "cli.migrate.ask.sessions": "Quali sessioni deve trasferire Kilo v2?",
  "cli.migrate.ask.sessions.all": "Tutte le sessioni ({{count}})",
  "cli.migrate.ask.sessions.twoWeeks": "Sessioni usate nelle ultime 2 settimane ({{count}})",
  "cli.migrate.ask.sessions.month": "Sessioni usate negli ultimi 30 giorni ({{count}})",
  "cli.migrate.ask.sessions.period": "Altro periodo…",
  "cli.migrate.ask.sessions.none": "Nessuna sessione",
  "cli.migrate.ask.period": "Periodo: una durata come 14d, 2w o 36h, oppure una data come 2026-10-27",
  "cli.migrate.ask.backup":
    "Eseguire prima il backup dei dati di Kilo v1? Spazio richiesto: {{size}}, spazio disponibile: {{free}}.",
  "cli.migrate.ask.ready": "Vuoi migrare ora questo dispositivo a Kilo v2?",
  "cli.migrate.ask.resume": "Riprendere la migrazione?",
  "cli.migrate.notReady": "Nessuna modifica effettuata. Esegui {{command}} quando vuoi.",
  "cli.migrate.needsTerminal":
    "{{command}} richiede un terminale per porre le domande. Senza terminale, passa --yes con --sessions e --backup o --no-backup.",
  "cli.migrate.needsSessions": "--yes richiede --sessions: all, none o un periodo come 14d.",
  "cli.migrate.needsBackup": "--yes richiede --backup o --no-backup.",
  "cli.migrate.invalidPeriod":
    "Valore di --sessions non valido \"{{value}}\": usa all, none, una durata come 14d, 2w o 36h, oppure una data passata come 2026-10-27.",
  "cli.migrate.started": "La migrazione a Kilo v2 è iniziata.",
  "cli.migrate.running": "La migrazione a Kilo v2 è già in corso. L'avanzamento viene mostrato qui.",
  "cli.migrate.resuming": "Ripresa della migrazione a Kilo v2.",
  "cli.migrate.progress.bytes": "{{step}}: {{percent}}% ({{done}} di {{total}})",
  "cli.migrate.progress.sessions": "{{step}}: {{done}} / {{total}}",
  "cli.migrate.progress.step": "{{step}}…",
  "cli.migrate.resume.hint": "Esegui {{command}} per riprenderla oppure {{yes}} per riprenderla senza conferma.",
  "cli.migrate.ask.backupChoice": "Cosa deve fare il trasferimento?",
  "cli.migrate.backupChoice.hint": "Esegui {{command}} in un terminale per scegliere.",
  "cli.migrate.error.invalidChoice": "Il server Kilo ha rifiutato le scelte: {{message}}",
  "cli.migrate.error.space":
    "Spazio libero su disco insufficiente per il backup: servono {{required}} e sono liberi {{available}}.",
  "cli.migrate.error.running":
    "Chiudi questi programmi, che hanno aperto l'archivio delle sessioni di Kilo v1, quindi esegui di nuovo {{command}}:",
  "cli.migrate.error.unavailable":
    "Il server Kilo non risponde alla migrazione a Kilo v2. Verifica che esegua questa versione di Kilo, quindi riprova.",
  "cli.migrate.error.lost":
    "Connessione al server Kilo persa. La migrazione prosegue quando è in esecuzione un server Kilo; esegui {{command}} per vedere a che punto è.",
  "cli.migrate.error.failed": "Il server Kilo non è riuscito a completare l'operazione: {{message}}",
  // The TUI's move to Kilo v2 (the welcome, progress and report screens).
  "tui.migration.title": "Ti diamo il benvenuto in Kilo v2",
  "tui.migration.intro":
    "Kilo v2 ha trovato dati di Kilo v1 su questo dispositivo. Kilo li migra una sola volta, dopo la tua conferma, e fino al termine si occupa solo della migrazione.",
  "tui.migration.checking": "Verifica dello stato della migrazione…",
  "tui.migration.waiting": "Un'altra finestra di Kilo sta preparando la migrazione. Questa finestra la segue.",
  "tui.migration.away": "In attesa del server Kilo…",
  "tui.migration.backup.yes": "Esegui prima il backup",
  "tui.migration.backup.no": "Non eseguire il backup",
  "tui.migration.start": "Avvia la migrazione",
  "tui.migration.notReady": "Non ancora, esci da Kilo",
  "tui.migration.running": "Migrazione di questo dispositivo a Kilo v2",
  "tui.migration.quitHint": "Se esci, la migrazione prosegue la prossima volta che è in esecuzione un server Kilo.",
  "tui.migration.resume": "Riprendi la migrazione",
  "tui.migration.quit": "Esci da Kilo",
  "tui.migration.continue": "Continua su Kilo",
  "tui.migration.error.running":
    "Chiudi questi programmi, che hanno aperto l'archivio delle sessioni di Kilo v1, quindi riprova:",
  "tui.migration.error.lost": "Impossibile raggiungere il server Kilo. Riprova.",
  "tui.migration.hint": "↑↓ scegli · enter conferma · esc indietro · ctrl+c esci",
  "tui.migration.hint.continue": "enter continua · ctrl+c esci",
  // VS Code while the move to Kilo v2 is pending: the sidebar welcome card, and the editor panels pointing to it.
  "vscode.migration.panel": "Completa la migrazione a Kilo v2 nella barra laterale di Kilo.",
  "vscode.migration.back": "Indietro",
  "vscode.migration.notReady": "Non ancora",
  "vscode.migration.notReady.note": "Nessuna modifica effettuata. Avvia la migrazione da qui quando vuoi.",
}
