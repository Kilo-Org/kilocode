export const dict = {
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


  // Auto Model preview
  "autoModel.preview.button": "Aperçu du modèle",
  "autoModel.preview.buttonTooltip": "Afficher un aperçu du modèle que Auto Model choisirait pour ce prompt",
  "autoModel.preview.title": "Aperçu d'Auto Model",
  "autoModel.preview.close": "Fermer l'aperçu d'Auto Model",
  "autoModel.preview.loading": "Analyse du prompt…",
  "autoModel.preview.error": "Impossible d'afficher l'aperçu de la sélection d'Auto Model.",
  "autoModel.preview.retry": "Réessayer",
  "autoModel.preview.taskCategory": "Catégorie de tâche classifiée",
  "autoModel.preview.additionalAttributes": "Attributs supplémentaires",
  "autoModel.preview.attribute.contextComplexity": "Complexité du contexte",
  "autoModel.preview.attribute.reasoningComplexity": "Complexité du raisonnement",
  "autoModel.preview.attribute.risk": "Risque",
  "autoModel.preview.attribute.executionMode": "Mode d'exécution",
  "autoModel.preview.attribute.toolsRequired": "Outils requis",
  "autoModel.preview.notAvailable": "Non disponible.",
  "autoModel.preview.yes": "Oui",
  "autoModel.preview.no": "Non",
  "autoModel.preview.risk.low": "Faible",
  "autoModel.preview.risk.medium": "Moyen",
  "autoModel.preview.risk.high": "Élevé",
  "autoModel.preview.profile.efficient": "Auto Efficient",
  "autoModel.preview.profile.frontier": "Auto Frontier",
  "autoModel.preview.predictedSelection": "Sélection prévue · {{profile}}",
  "autoModel.preview.badge.predicted": "Prévu",
  "autoModel.preview.badge.current": "Actuel",
  "autoModel.preview.badge.unavailable": "Indisponible",
  "autoModel.preview.unavailableDescription":
    "Aucun modèle éligible n’est disponible pour la politique de routage de votre compte ou de votre organisation actuelle.",
  "autoModel.preview.table.candidate": "Candidat",
  "autoModel.preview.table.estCost": "Coût est.",
  "autoModel.preview.table.taskFit": "Pertinence",
  "autoModel.preview.fit.low": "Faible",
  "autoModel.preview.fit.medium": "Moyenne",
  "autoModel.preview.fit.high": "Élevée",
  "autoModel.preview.fit.veryHigh": "Très élevée",
  "autoModel.preview.consider": "Envisagez {{profile}}",
  "autoModel.preview.stale": "Prompt modifié — cliquez sur Aperçu du modèle pour actualiser.",
  "autoModel.preview.disclaimer.illustrative":
    'Classification, attributs, estimations et noms de modèles donnés à titre illustratif — il ne s\'agit pas du routage ni de la tarification réels. Les attributs manquants s\'afficheraient comme « Non disponible. » La sélection finale et le coût peuvent varier.',
  "autoModel.preview.disclaimer.live":
    'Les attributs manquants s\'affichent comme « Non disponible. » La sélection finale et le coût peuvent varier.',
}
