export const dict = {
  "agentManager.worker.mode": "Agent Swarm",
  "agentManager.worker.add": "Ajouter un agent Swarm…",
  "agentManager.worker.new": "Nouvel agent Swarm…",
  "agentManager.worker.start": "Démarrer l’agent Swarm",
  "agentManager.worker.joins": "Session parente :",
  "agentManager.worker.choose": "Sélectionner une session parente",
  "agentManager.worker.unavailable": "Session indisponible",
  "agentManager.worker.hint": "Partage le tableau et le bloc-notes sans interrompre la session parente.",
  "session.model.connecting": "Connexion au modèle…",
  "session.model.switch": "Changer de modèle…",
  "session.provider.unavailable": "Fournisseur temporairement indisponible",
  "session.retry.countdown": "Nouvelle tentative dans {{seconds}} s",
  "session.model.connectionFailed": "Kilo n’a pas pu se connecter à {{model}}.",
  "session.model.unavailable": "Kilo n’a pas pu se connecter à {{model}}. Réessayez ou choisissez un autre modèle.",

  "settings.aboutKiloCode.sessionSync.title": "Synchroniser les sessions avec Kilo Cloud",
  "settings.aboutKiloCode.sessionSync.description":
    "Sauvegardez vos conversations, consultez-les sur votre téléphone ou poursuivez-les avec Cloud Agent. Si le contrôle Remote est activé, vous pouvez aussi intervenir dans une session en cours sur votre ordinateur depuis votre téléphone ou votre navigateur.",
  "settings.aboutKiloCode.sessionSync.yourPreference": "Votre préférence",
  "settings.aboutKiloCode.sessionSync.off":
    "Les nouvelles sessions et les modifications sur cet appareil ne seront pas synchronisées avec Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.unavailable": "Indisponible",
  "settings.aboutKiloCode.sessionSync.orgDenied":
    "La synchronisation est désactivée pour {{organization}}. Votre organisation ne permet pas de synchroniser les sessions locales avec Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.orgDeniedUnnamed":
    "Votre organisation ne permet pas de synchroniser les sessions locales avec Kilo Cloud.",

  // Kilo Gateway provider translations
  "provider.connect.kiloGateway.byok.prefix": "Pour plus de statistiques d'utilisation, utilisez ",
  "provider.connect.kiloGateway.byok.link": "BYOK via Kilo's Gateway",
  "provider.connect.kiloGateway.byok.suffix": ".",

  // Provider settings translations
  "settings.providers.group.recommended": "Recommandés",
  "settings.providers.note.kilo": "Accès à plus de 500 modèles d'IA",
  "settings.providers.note.opencode": "Modèles sélectionnés, dont Claude, GPT, Gemini et plus encore",
  "settings.providers.note.anthropic": "Accès direct aux modèles Claude, y compris Pro et Max",
  "settings.providers.note.deepseek": "Modèles DeepSeek pour les tâches de raisonnement et de codage",
  "settings.providers.note.copilot": "Modèles Claude pour l'assistance au codage",
  "settings.providers.note.openai": "Modèles GPT et Codex avec clé API ou connexion ChatGPT",
  "settings.providers.note.google": "Modèles Gemini pour des réponses rapides et structurées",
  "settings.providers.note.openrouter": "Accédez à tous les modèles pris en charge depuis un seul fournisseur",
  "settings.providers.note.vercel": "Accès unifié aux modèles IA avec routage intelligent",

  // Reasoning block label
  "ui.reasoning.label": "Raisonnement",

  // Marketplace
  "marketplace.card.installed": "Installé",
  "marketplace.card.install": "Installer",
  "marketplace.card.remove": "Supprimer",
  "marketplace.card.removeScope": "Supprimer ({{scope}})",
  "marketplace.card.showMore": "Afficher plus",
  "marketplace.card.showLess": "Afficher moins",
  "marketplace.install.title": "Installer {{name}}",
  "marketplace.install.scope": "Portée",
  "marketplace.install.scope.project": "Projet",
  "marketplace.install.scope.global": "Global",
  "marketplace.install.scope.project.description":
    "Uniquement ce projet. Les fichiers installés peuvent être ajoutés au contrôle de version et partagés avec votre équipe.",
  "marketplace.install.scope.global.description":
    "Tous les projets sur cette machine. Enregistré dans votre configuration utilisateur.",
  "marketplace.install.destination": "Destination de l'installation",
  "marketplace.install.includedSkills": "Compétences incluses",
  "marketplace.install.about.mcp":
    "Un serveur MCP fournit à Kilo des outils supplémentaires pour interagir avec des services externes ou des programmes locaux.",
  "marketplace.install.about.agent":
    "Un agent ajoute un rôle réutilisable avec ses propres instructions et autorisations.",
  "marketplace.install.about.skill":
    "Une compétence ajoute des instructions et des ressources propres à une tâche que Kilo peut charger en cas de besoin.",
  "marketplace.install.mcp.warning":
    "Les serveurs MCP peuvent exécuter des commandes locales ou se connecter à des services externes. Kilo demandera votre autorisation avant d'utiliser leurs outils, sauf si vos autorisations le permettent automatiquement.",
  "marketplace.install.project.warning":
    "Les fichiers du projet peuvent être ajoutés au contrôle de version. N'y stockez pas de secrets, sauf si la configuration fait référence à une variable d'environnement.",
  "marketplace.install.learnMore": "Découvrir le fonctionnement des installations depuis le Marketplace",
  "marketplace.install.learnMcp": "En savoir plus sur MCP",
  "marketplace.install.about.plugin":
    "Un plugin ajoute des outils et des intégrations personnalisés à Kilo. Les plugins s'exécutent avec toutes les autorisations.",
  "marketplace.install.plugin.warning":
    "Les plugins exécutent du code avec toutes les autorisations. Ils peuvent lire et modifier vos fichiers, exécuter des commandes et accéder à vos identifiants et à votre réseau. Installez uniquement des plugins auxquels vous faites confiance.",
  "marketplace.intro":
    "Installez des agents, des compétences, des outils MCP et des plugins réutilisables pour un projet ou pour tous vos projets.",
  "marketplace.intro.learnMore": "À propos du Marketplace",
  "marketplace.install.prerequisites": "Prérequis",
  "marketplace.install.installing": "Installation en cours...",
  "marketplace.install.cancel": "Annuler",
  "marketplace.install.success": "Installé avec succès !",
  "marketplace.install.failed": "L'installation a échoué",
  "marketplace.install.done": "Terminé",
  "marketplace.install.close": "Fermer",
  "marketplace.install.mcp.signIn.message":
    "{{name}} est installé, mais nécessite une connexion avant que ses outils puissent être utilisés.",
  "marketplace.install.mcp.signIn.button": "Se connecter",
  "marketplace.install.mcp.signIn.waiting": "En attente de connexion via le navigateur…",
  "marketplace.install.mcp.signIn.cancel": "Annuler",
  "marketplace.install.mcp.signIn.skip": "Plus tard",
  "marketplace.install.mcp.signIn.success": "Connecté à {{name}}.",
  "marketplace.install.mcp.signIn.failed": "La connexion à {{name}} a échoué.",
  "marketplace.remove.title": "Supprimer {{name}} ?",
  "marketplace.remove.confirm":
    "Êtes-vous sûr de vouloir supprimer ce {{type}} ? Cela le supprimera de votre configuration {{scope}}.",
  "marketplace.remove.cancel": "Annuler",
  "marketplace.remove.mcp.skills":
    "Cela supprime aussi les compétences associées qui appartiennent à cette installation. Les compétences installées indépendamment sont conservées.",
  "marketplace.remove.confirm.button": "Supprimer",
  "marketplace.search": "Rechercher...",
  "marketplace.filter.all": "Tous les éléments",
  "marketplace.filter.notInstalled": "Non installé",
  "marketplace.filter.relevant": "Pertinents pour mon espace de travail",
  "marketplace.empty": "Aucun élément trouvé",
  "marketplace.empty.relevant": "Aucun élément pertinent du marketplace trouvé pour cet espace de travail.",
  "marketplace.badge.mcpServer": "Serveur MCP",
  "marketplace.badge.skills": "Inclut des compétences",
  "marketplace.card.by": "par {{author}}",
  "marketplace.install.method": "Méthode d'installation",
  "marketplace.install.parameters": "Paramètres",
  "marketplace.install.optional": "(facultatif)",
  "marketplace.scope.project": "projet",
  "marketplace.scope.global": "global",
  "marketplace.remove.type.mcp": "serveur MCP",
  "marketplace.remove.type.plugin": "plugin",
  "marketplace.remove.type.skill": "compétence",
  "marketplace.remove.type.agent": "agent",
  "marketplace.remove.failed": "Échec de la suppression de {{name}}",
  "marketplace.install": "Installer",
  "marketplace.filter.installed": "Installé",
  "marketplace.error.dismiss": "Ignorer",
  "marketplace.warning.busyOne": "Une session est en cours et sera interrompue",
  "marketplace.warning.busyMany": "Plusieurs sessions sont en cours et seront interrompues",
  "marketplace.warning.installAnyway": "Installer quand même",
  "marketplace.warning.cancel": "Annuler",
  "marketplace.contribute.prompt": "Il manque une compétence, un agent, un serveur MCP ou un plugin ?",
  "marketplace.contribute.cta": "Contribuer sur GitHub",
  "marketplace.migration.notice":
    "Les modes ont été remplacés par des agents. Si vous avez précédemment installé des modes depuis le marketplace, veuillez les supprimer et les réinstaller en tant qu'agents pour migrer vers le nouveau format.",

  // Plan follow-up question shown after plan_exit
  "plan.followup.header": "Implémenter",
  "plan.followup.question": "Prêt à implémenter ?",
  "plan.followup.answer.newSession": "Démarrer une nouvelle session",
  "plan.followup.answer.newSession.description": "Implémenter dans une nouvelle session avec un contexte vierge",
  "plan.followup.answer.continue": "Continuer ici",
  "plan.followup.answer.continue.description": "Implémenter le plan dans cette session",
  "plan.followup.answer.keepRefining": "Continuer à affiner",
  "plan.followup.answer.keepRefining.description": "Continuer à planifier sans implémenter pour l'instant",

  // Slow-repo snapshot prompt
  "snapshot.slowRepo.header": "Instantané lent",
  "snapshot.slowRepo.question":
    "L'initialisation du système d'instantanés prend beaucoup de temps, probablement en raison de la taille du dépôt.\n\nVoulez-vous désactiver les instantanés pour ce dépôt ?",
  "snapshot.slowRepo.answer.continue": "Continuer avec les instantanés",
  "snapshot.slowRepo.answer.continue.description":
    "Attendez la fin de l'instantané. Les tours suivants sont rapides une fois l'instantané initial créé.",
  "snapshot.slowRepo.answer.disable": "Désactiver pour ce projet",
  "snapshot.slowRepo.answer.disable.description":
    "Désactivez les instantanés Kilo pour ce projet. Vous perdez l'annulation/restauration des modifications faites par Kilo, mais git continue de tout suivre.",

  // Edit-tool header and shell-tool section labels
  "ui.messagePart.openInDiffViewer": "Ouvrir dans le visualiseur de différences",
  "ui.messagePart.openInEditor": "Ouvrir dans l'éditeur",

  // Message feedback (thumbs up/down per assistant response)
  "ui.message.feedback.helpful": "C'était utile",
  "ui.message.feedback.notHelpful": "Ce n'était pas utile",
  "ui.message.feedback.clearRating": "Effacer la notation",
  // Chart tool card
  "ui.tool.chart": "Graphique",
  "ui.tool.chart.invalid": "Configuration de graphique non valide — doit inclure le type et les données",
  "ui.tool.chart.failed": "Échec du rendu du graphique",
  // Browser tools: backend, observation, sensitive steps and origin grants.
  "browser.command.title": "Paramètres du navigateur",
  "browser.command.starting": "Kilo est encore en cours de démarrage. Réessayez dans un instant.",
  "browser.command.description": "Afficher le backend du navigateur, sa disponibilité et les autorisations d'origine",
  "browser.command.backend": "Backend",
  "browser.command.observation": "Observation",
  "browser.command.sensitive": "Étapes sensibles",
  "browser.command.grants": "Autorisations d'origine",
  "browser.backend.playwright": "Navigateur intégré (Playwright)",
  "browser.backend.extension": "Extension de navigateur Kilo",
  "browser.backend.off": "Désactivé",
  "browser.backend.offHint": "Masquer les outils de navigateur aux agents",
  "browser.observation.full": "Instantané complet",
  "browser.observation.diff": "Uniquement les changements",
  "browser.observation.none": "Statut seulement",
  "browser.sensitive.allowed": "exécuter sans demander",
  "browser.sensitive.asks": "demander à une personne",
  "browser.grants.title": "Autorisations d'origine du navigateur",
  "browser.grants.none": "Aucune règle d'origine",
  "browser.grants.all": "toutes les origines autorisées",
  "browser.grants.everyOriginAsk": "toutes les origines → demander",
  "browser.grants.everyOriginDeny": "toutes les origines → refuser",
  "browser.grants.editHint":
    "Modifiez les règles dans les paramètres de Kilo Code, onglet Outils web, sous Autorisations des sites.",
  "browser.state.ready": "prêt",
  "browser.state.unavailable": "indisponible",
  "browser.state.readyHint": "Un profil Chromium géré par Kilo, lancé au premier appel du navigateur",
  "browser.state.extensionHint": "Connectez l'extension de navigateur Kilo pour piloter votre navigateur",
  "browser.command.usage":
    "Utilisez /browser pour les paramètres, /browser share pour donner l'onglet actif à cette session, ou /browser adopt pour réutiliser le dernier groupe d'onglets terminé.",
  // Browser permission prompt: one class on one origin, or one sensitive step.
  "browser.permission.read.title": "Lire les pages sur {{origin}}",
  "browser.permission.act.title": "Cliquer et saisir du texte sur {{origin}}",
  "browser.permission.navigate.title": "Ouvrir des pages sur {{origin}}",
  "browser.permission.read.detail":
    "L'approbation permet à cette session de lire des pages sur {{origin}} jusqu'à sa fin.",
  "browser.permission.act.detail":
    "L'approbation permet à cette session de cliquer, de saisir du texte et d'exécuter des scripts de page sur {{origin}} jusqu'à sa fin.",
  "browser.permission.navigate.detail":
    "L'approbation permet à cette session d'ouvrir des pages sur {{origin}} jusqu'à sa fin.",
  "browser.permission.frame": "Cette origine est un cadre à l'intérieur de la page, pas la page elle-même.",
  "browser.permission.sensitive.title": "Étape sensible du navigateur sur {{origin}}",
  "browser.permission.sensitive.reason": "Motif : {{reason}}",
  "browser.permission.sensitive.once":
    "Seule une personne peut approuver cette étape. L'approbation ne couvre que cette étape.",
  // `/browser share` and `/browser adopt`.
  "browser.share.title": "Partager l'onglet actif du navigateur",
  "browser.share.description": "Déplacer l'onglet actif de votre navigateur dans le groupe d'onglets de cette session",
  "browser.share.done": "Votre onglet actif est maintenant dans le groupe d'onglets de cette session.",
  "browser.adopt.title": "Réutiliser le groupe d'onglets terminé",
  "browser.adopt.description": "Donner à cette session le groupe d'onglets Kilo terminé le plus récent",
  "browser.adopt.done": "Cette session utilise maintenant le dernier groupe d'onglets terminé.",
  "browser.adopt.none": "Aucun groupe d'onglets terminé à réutiliser.",
  "browser.adopt.kept": "Cette session a déjà ses propres onglets et les conserve.",
  "browser.adopt.unconfirmed":
    "Le navigateur a été invité à réutiliser le dernier groupe d'onglets terminé. Mettez à jour l'extension de navigateur Kilo pour voir s'il l'a fait.",
  "browser.control.notExtension":
    "Partager et réutiliser des onglets nécessite l'extension de navigateur Kilo. Choisissez-la dans /browser.",
  "browser.control.organizationOff": "Votre organisation a désactivé le contrôle du navigateur dans Kilo.",
  // Notices for a browser call the user has to act on.
  "browser.notice.unavailableTitle": "Navigateur indisponible",
  "browser.notice.outdatedTitle": "Extension de navigateur obsolète",
  "browser.notice.stopped":
    "Vous avez arrêté le navigateur pour cette session. Exécutez /browser adopt pour rendre ses onglets à la session.",
  "browser.notice.extension":
    "L'extension de navigateur Kilo est connectée dans {{browser}}. Utiliser votre propre navigateur pour les outils de navigateur au lieu du navigateur intégré ?",
  "browser.notice.switch": "Utiliser mon navigateur",
  "settings.browser.status.extension.waiting": "En attente de l'extension de navigateur",
  "settings.browser.origins.saved.title": "Autorisés dans les chats",
  "settings.browser.origins.saved.description":
    "Sites que vous avez autorisés depuis un chat avec Toujours autoriser, pour cet espace de travail. Ils s'appliquent en plus des règles ci-dessus.",
  "settings.browser.origins.saved.empty": "Aucun site autorisé depuis un chat pour l'instant.",
  "settings.browser.origins.saved.failed": "Autorisations enregistrées indisponibles",
  "settings.browser.origins.saved.revoke": "Révoquer",
  "ui.permission.reason": "Raison : {{reason}}",

  // Auto-approve toggle for the TUI (`/auto-approve`, Ctrl+Alt+A).
  "tui.autoApprove.title": "Basculer l'approbation automatique",
  "tui.autoApprove.description": "Approuver automatiquement les demandes d'autorisation pour chaque client et mémoriser ce réglage",
  "tui.autoApprove.enabled":
    "Approbation automatique activée. Les demandes d'autorisation sont approuvées automatiquement.",
  "tui.autoApprove.disabled": "Approbation automatique désactivée.",
  "tui.autoApprove.projectDisabled": "L'approbation automatique est désactivée par la configuration de ce projet.",
  "tui.autoApprove.saveFailed": "Impossible d'enregistrer le réglage d'approbation automatique.",

  // Model picker details
  "model.preview.priceDisclaimer": "Le coût réel peut varier selon le fournisseur choisi.",
  "model.preview.byokBilling": "Généralement facturé sur votre compte fournisseur.",

  // Session transcript export
  "session.export.success": "Transcription de la session exportée au format Markdown.",
  "session.export.error": "Échec de l'exportation de la transcription de la session",

  // Session recap
  "session.recap.label": "Récapitulatif",
  "session.recap.generating": "Résumé de là où vous en étiez…",
  "session.recap.dismiss": "Ignorer",

  // Side question (/btw)
  "session.btw.description": "Poser une question annexe sans l'ajouter à la conversation",
  "session.btw.generating": "Réflexion…",
  "session.btw.empty": "Aucune réponse n'a été renvoyée.",
  "session.btw.copy": "Copier la réponse",
  "session.btw.dismiss": "Ignorer",

  // The move to Kilo v2: shared by `kilo migrate` and the welcome screens.
  "migration.warning.clients":
    "Ne lancez pas Kilo v1 ni aucune autre application Kilo (VS Code, Kilo Desktop, JetBrains, un autre terminal) tant que le passage n'est pas terminé.",
  "migration.warning.update":
    "Mettez à jour vos autres applications Kilo : dès que le passage commence, les applications Kilo v1 cessent de fonctionner sur cet appareil.",
  "migration.warning.leftInBackup": "Les sessions que vous laissez de côté ne seront conservées que dans la sauvegarde.",
  "migration.warning.leftLost":
    "Sans sauvegarde, les sessions que vous laissez de côté pourraient ne pas être récupérables.",
  "migration.warning.worktrees":
    "Worktrees de l'Agent Manager qui perdent la conversation d'une session laissée de côté : {{count}}. Leurs fichiers restent.",
  "migration.warning.noBackup": "Sans sauvegarde, vous ne pourrez pas revenir à Kilo v1.",
  "migration.restore.backup": "Pour revenir à Kilo v1, suivez les étapes décrites dans {{readme}} ou sur {{url}}.",
  "migration.restore.web": "Pour revenir à Kilo v1, suivez les étapes décrites sur {{url}}.",
  "migration.step.backing_up": "Sauvegarde",
  "migration.step.restarting": "Redémarrage du serveur Kilo",
  "migration.step.converting": "Conversion des sessions",
  "migration.step.cleaning": "Nettoyage",
  "migration.failed": "Le passage à Kilo v2 s'est arrêté à l'étape « {{step}} » : {{message}}",
  "migration.notResumable": "Impossible de reprendre après cet échec.",
  "migration.done": "Cet appareil est passé à Kilo v2.",
  "migration.report.sessions":
    "Sessions transférées : {{moved}} · laissées de côté : {{left}} · ignorées : {{skipped}}",
  "migration.report.skipped": "{{session}} ignorée : {{reason}}",
  "migration.report.backup": "Sauvegarde : {{path}} ({{size}})",
  "migration.report.noBackup": "Aucune sauvegarde n'a été effectuée.",
  "migration.items.converted": "Convertis : {{items}}",
  "migration.items.carried": "Repris tels quels : {{items}}",
  "migration.items.dropped": "Non transférés, laissés en place : {{items}}",
  "migration.items.excluded": "Exclus : {{items}}",
  "migration.items.failed": "Échecs : {{items}}",
  "migration.report.worktrees":
    "Worktrees de l'Agent Manager dont les sessions n'ont pas été transférées (leurs fichiers restent) :",
  "migration.report.worktree": "{{name}} ({{path}}), sessions non transférées : {{count}}",
  "migration.kept.v2ValueKept": "Conservé dans Kilo v1, car Kilo v2 avait déjà une valeur différente : {{items}}",
  "migration.elsewhere": "La migration vers Kilo v2 s'exécute dans une autre version de Kilo. Ouvrez Kilo depuis cette version pour la terminer.",
  "migration.backup.damaged": "La sauvegarde dans {{path}} est endommagée : certains de ses fichiers manquent ou ne correspondent pas à backup.json.",
  "migration.backup.files": "Manquants ou endommagés : {{files}}",
  "migration.backup.outdated": "Vos données Kilo v1 ont changé après la sauvegarde du {{date}}.",
  "migration.backup.updated": "Conversations mises à jour depuis : {{count}}",
  "migration.backup.outdatedWhy": "Cela arrive souvent sans vrai changement, par exemple après avoir ouvert ou quitté Kilo v1.",
  "migration.backup.wrong": "La sauvegarde dans {{path}} provient d'un autre stockage de sessions ({{found}}, pas {{expected}}). La migration s'est arrêtée pour ne pas migrer les mauvaises données.",
  "migration.backup.choice.new": "Faire une nouvelle sauvegarde (recommandé). L'ancien dossier est mis de côté, pas supprimé.",
  "migration.backup.choice.retry": "Je la répare, puis je réessaie",
  "migration.backup.choice.none": "Continuer sans sauvegarde. Vous ne pourrez pas revenir à Kilo v1, et Kilo ne supprime aucun fichier de Kilo v1 après la migration.",
  "migration.backup.choice.keep": "Garder l'ancienne sauvegarde. Toutes vos conversations actuelles sont quand même migrées ; seule une restauration ramènerait l'état plus ancien.",
  "migration.report.backupDeclined": "Vous avez choisi de continuer sans sauvegarde après qu'elle a été trouvée endommagée.",
  "migration.report.backupOutdated": "Vous avez choisi de garder une sauvegarde faite avant vos dernières modifications.",
  "migration.report.backupAside": "La sauvegarde endommagée a été mise de côté dans {{path}}.",

  // `kilo migrate`
  "cli.migrate.description":
    "Transférer les données Kilo v1 de cet appareil vers Kilo v2 via le serveur Kilo, avec les mêmes choix que dans les écrans d'accueil",
  "cli.migrate.flag.sessions":
    "Sessions à transférer : all, none, ou les sessions utilisées sur une période récente, par exemple 14d, 2w, 36h, ou depuis une date comme 2026-10-27",
  "cli.migrate.flag.backup": "Sauvegarder d'abord les données Kilo v1 ; --no-backup n'effectue aucune sauvegarde",
  "cli.migrate.flag.yes": "Confirmer sans demander ; nécessite --sessions et --backup ou --no-backup",
  "cli.migrate.noData": "Cet appareil ne contient aucune donnée Kilo v1 à transférer.",
  "cli.migrate.found.title": "Données Kilo v1 sur cet appareil",
  "cli.migrate.found.sessions": "Sessions : {{count}}, de {{oldest}} à {{newest}} ({{size}})",
  "cli.migrate.found.noSessions": "Sessions : aucune",
  "cli.migrate.found.carry": "Les paramètres et les compétences sont repris tels quels.",
  "cli.migrate.found.convert": "À convertir : {{items}}",
  "cli.migrate.ask.sessions": "Quelles sessions Kilo v2 doit-il transférer ?",
  "cli.migrate.ask.sessions.all": "Toutes les sessions ({{count}})",
  "cli.migrate.ask.sessions.twoWeeks": "Sessions utilisées ces 2 dernières semaines ({{count}})",
  "cli.migrate.ask.sessions.month": "Sessions utilisées ces 30 derniers jours ({{count}})",
  "cli.migrate.ask.sessions.period": "Autre période…",
  "cli.migrate.ask.sessions.none": "Aucune session",
  "cli.migrate.ask.period": "Période : une durée comme 14d, 2w ou 36h, ou une date comme 2026-10-27",
  "cli.migrate.ask.backup":
    "Sauvegarder d'abord vos données Kilo v1 ? Espace nécessaire : {{size}}, espace disponible : {{free}}.",
  "cli.migrate.ask.ready": "Faire passer cet appareil à Kilo v2 maintenant ?",
  "cli.migrate.ask.resume": "Reprendre le passage à Kilo v2 ?",
  "cli.migrate.notReady": "Rien n'a été modifié. Exécutez {{command}} quand vous le souhaitez.",
  "cli.migrate.needsTerminal":
    "{{command}} a besoin d'un terminal pour poser ses questions. Sans terminal, passez --yes avec --sessions et --backup ou --no-backup.",
  "cli.migrate.needsSessions": "--yes nécessite --sessions : all, none ou une période comme 14d.",
  "cli.migrate.needsBackup": "--yes nécessite --backup ou --no-backup.",
  "cli.migrate.invalidPeriod":
    "Valeur de --sessions non valide « {{value}} » : utilisez all, none, une durée comme 14d, 2w ou 36h, ou une date passée comme 2026-10-27.",
  "cli.migrate.started": "Le passage à Kilo v2 a commencé.",
  "cli.migrate.running": "Le passage à Kilo v2 est déjà en cours. Sa progression s'affiche ici.",
  "cli.migrate.resuming": "Reprise du passage à Kilo v2.",
  "cli.migrate.progress.bytes": "{{step}} : {{percent}} % ({{done}} sur {{total}})",
  "cli.migrate.progress.sessions": "{{step}} : {{done}} / {{total}}",
  "cli.migrate.progress.step": "{{step}}…",
  "cli.migrate.resume.hint":
    "Exécutez {{command}} pour le reprendre, ou {{yes}} pour le reprendre sans confirmation.",
  "cli.migrate.ask.backupChoice": "Que doit faire la migration ?",
  "cli.migrate.backupChoice.hint": "Lancez {{command}} dans un terminal pour choisir.",
  "cli.migrate.error.invalidChoice": "Le serveur Kilo a refusé les choix : {{message}}",
  "cli.migrate.error.space":
    "Espace disque insuffisant pour la sauvegarde : {{required}} nécessaires, {{available}} disponibles.",
  "cli.migrate.error.running":
    "Quittez ces programmes, qui ont ouvert le stockage des sessions Kilo v1, puis exécutez à nouveau {{command}} :",
  "cli.migrate.error.unavailable":
    "Le serveur Kilo ne répond pas à la demande de passage à Kilo v2. Vérifiez qu'il exécute cette version de Kilo, puis réessayez.",
  "cli.migrate.error.lost":
    "Connexion au serveur Kilo perdue. Le passage se poursuit dès qu'un serveur Kilo est en cours d'exécution ; exécutez {{command}} pour voir où il en est.",
  "cli.migrate.error.failed": "Le serveur Kilo n'a pas pu effectuer l'opération : {{message}}",
  // The TUI's move to Kilo v2 (the welcome, progress and report screens).
  "tui.migration.title": "Bienvenue dans Kilo v2",
  "tui.migration.intro":
    "Kilo v2 a trouvé des données Kilo v1 sur cet appareil. Kilo les transfère une seule fois, après votre confirmation, et ne traite que le passage jusqu'à ce qu'il soit terminé.",
  "tui.migration.checking": "Vérification de l'état du passage…",
  "tui.migration.waiting": "Une autre fenêtre Kilo prépare le passage. Cette fenêtre le suit.",
  "tui.migration.away": "En attente du serveur Kilo…",
  "tui.migration.backup.yes": "Faire d'abord une sauvegarde",
  "tui.migration.backup.no": "Ne pas faire de sauvegarde",
  "tui.migration.start": "Lancer le passage",
  "tui.migration.notReady": "Pas encore, quitter Kilo",
  "tui.migration.running": "Passage de cet appareil à Kilo v2",
  "tui.migration.quitHint":
    "Si vous quittez Kilo, le passage reprendra la prochaine fois qu'un serveur Kilo s'exécutera.",
  "tui.migration.resume": "Reprendre le passage",
  "tui.migration.quit": "Quitter Kilo",
  "tui.migration.continue": "Continuer vers Kilo",
  "tui.migration.error.running":
    "Quittez ces programmes, qui ont ouvert le stockage des sessions Kilo v1, puis réessayez :",
  "tui.migration.error.lost": "Impossible de joindre le serveur Kilo. Réessayez.",
  "tui.migration.hint": "↑↓ choisir · enter confirmer · esc retour · ctrl+c quitter",
  "tui.migration.hint.continue": "enter continuer · ctrl+c quitter",
  // VS Code while the move to Kilo v2 is pending: the sidebar welcome card, and the editor panels pointing to it.
  "vscode.migration.panel": "Terminez le passage à Kilo v2 dans la barre latérale de Kilo.",
  "vscode.migration.back": "Retour",
  "vscode.migration.notReady": "Pas encore",
  "vscode.migration.notReady.note": "Rien n'a été modifié. Lancez le passage ici quand vous le souhaitez.",
}
