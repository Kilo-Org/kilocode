// Kilo-specific translations and overrides
// Keys here will override any matching keys from upstream translations
export const dict = {
  "settings.aboutKiloCode.sessionSync.title": "Sincronizza le sessioni con Kilo Cloud",
  "settings.aboutKiloCode.sessionSync.description":
    "Salva una copia delle conversazioni, consultale sul telefono o prosegui con Cloud Agent. Con il controllo remoto attivo puoi anche interagire con una sessione desktop in corso dal telefono o dal browser.",
  "settings.aboutKiloCode.sessionSync.off":
    "Le nuove sessioni e le modifiche su questo dispositivo non verranno sincronizzate con Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.unavailable": "Non disponibile",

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

  // Review settings
  "settings.review.model.title": "Modello di revisione del codice",
  "settings.review.model.description":
    "Modello usato dai sub-agenti di /review. Sostituisce la configurazione del repository; per impostazione predefinita usa il modello della sessione attiva.",
  "settings.review.model.default": "Modello della sessione attiva",
  "settings.review.autoModel.title": "Modello di auto-revisione",
  "settings.review.autoModel.description":
    "Modello usato dai sub-agenti di /autoreview. Per impostazione predefinita usa il modello veloce/piccolo del sistema.",
  "settings.review.autoModel.default": "Modello veloce / piccolo (auto)",
  "settings.review.parallelism.title": "Parallelismo degli agenti di revisione",
  "settings.review.parallelism.description":
    "Numero massimo di sub-agenti paralleli per /review e /autoreview (1–64). Sostituisce la configurazione del repository; predefinito 16.",
  "settings.review.parallelism.default": "Configurazione / predefinito (16)",
  "settings.review.parallelism.invalid": "Inserisci un numero intero tra 1 e 64",
  "settings.review.saveFailed": "Impossibile salvare il modello di revisione",

  // Review change graph panel
  "review.graph.title": "Grafo di revisione",
  "review.graph.toggle": "Attiva/disattiva grafo di revisione",
  "review.graph.empty": "Nessun grafo di revisione per questa sessione. Esegui /review per generarne uno.",
  "review.graph.close": "Chiudi",
  "review.graph.model.command": "Configura i modelli di revisione",
  "review.graph.parallelism.command": "Configura il parallelismo di revisione",
  "review.graph.settings.title": "Impostazioni di revisione e auto-revisione",
  "review.graph.settings.loadFailed": "Impossibile caricare le impostazioni di revisione",
  "review.graph.settings.saveFailed": "Impossibile salvare le impostazioni di revisione",
  "review.graph.settings.enableAuto": "Abilita auto-revisione",
  "review.graph.settings.disableAuto": "Disabilita auto-revisione",
  "review.graph.settings.enabled": "Attualmente abilitata",
  "review.graph.settings.disabled": "Attualmente disabilitata",
  "review.graph.settings.autoEnabled": "Auto-revisione abilitata",
  "review.graph.settings.autoDisabled": "Auto-revisione disabilitata",
  "review.graph.settings.defaultCategory": "Predefinito",
  "review.graph.settings.defaultOption": "Predefinito ({{fallback}})",
  "review.graph.settings.selectReview": "Seleziona modello di revisione del codice",
  "review.graph.settings.selectAuto": "Seleziona modello di auto-revisione",
  "review.graph.settings.selectParallelism": "Seleziona parallelismo degli agenti di revisione",
  "review.graph.settings.parallelismCustom": "Personalizzato…",
  "review.graph.settings.parallelismCustomDesc": "Inserisci un numero da 1 a 64",
  "review.graph.settings.parallelismPrompt": "Max agenti di revisione paralleli (1–64)",
  "review.graph.settings.parallelismSet": "Parallelismo degli agenti di revisione: {{label}}",
  "review.graph.settings.parallelismValue": "Max {{count}} in parallelo",
  "review.graph.settings.reviewModelSet": "Modello di revisione del codice: {{label}}",
  "review.graph.settings.autoModelSet": "Modello di auto-revisione: {{label}}",
  "review.graph.cancel.command": "Annulla revisione",
  "review.graph.cancel.cancelled": "Annullamento della revisione…",
  "review.graph.cancel.failed": "Impossibile annullare la revisione",
  "review.graph.status.preparing": "Revisione in corso…",
  "review.graph.status.running": "Revisione in corso ({{completed}}/{{total}})…",
  "review.graph.status.escCancel": "esc annulla",
  "review.graph.status.escConfirm": "esc di nuovo per annullare la revisione",
  "review.graph.sidebar.title": "Lotti di revisione ({{completed}}/{{total}})",
  "review.graph.sidebar.more": "+{{count}} altri",
  "review.graph.nav.down": "Lotto di revisione successivo",
  "review.graph.nav.up": "Lotto di revisione precedente",
  "review.graph.nav.toggle": "Espandi o comprimi lotto di revisione",
  "review.graph.nav.toggleAll": "Espandi o comprimi tutti i lotti di revisione",
  "review.graph.nav.fullscreen": "Attiva/disattiva schermo intero del grafo di revisione",
  "review.graph.footer": "j/k sposta · Invio alterna · a tutti · f schermo intero · q chiudi",
  "review.graph.footerActive": "j/k sposta · Invio alterna · a tutti · f schermo intero · c annulla · q chiudi",
  "review.graph.callers.more": "+{{count}} altro/i chiamante/i esterno/i",
  "review.graph.sidebar.echo": "eco",
  "review.graph.batch.files.one": "{{count}} file",
  "review.graph.batch.files.other": "{{count}} file",
  "review.graph.batch.hunks.one": "{{count}} blocco",
  "review.graph.batch.hunks.other": "{{count}} blocchi",
  "review.graph.batch.callers.one": "{{count}} chiamante",
  "review.graph.batch.callers.other": "{{count}} chiamanti",
  "review.graph.batch.findings.one": "{{count}} rilievo",
  "review.graph.batch.findings.other": "{{count}} rilievi",
  "review.graph.batch.pureEcho": "[ECO-PURO]",
  "review.graph.hunk.echo": "[eco x{{count}}]",
  "review.graph.caller.entry": "chiamante {{file}}:{{line}} [{{symbol}}]",
}
