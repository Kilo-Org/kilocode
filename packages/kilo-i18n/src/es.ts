export const dict = {
  "agentManager.worker.mode": "Agente de Swarm",
  "agentManager.worker.add": "Añadir agente de Swarm…",
  "agentManager.worker.new": "Nuevo agente de Swarm…",
  "agentManager.worker.start": "Iniciar agente de Swarm",
  "agentManager.worker.joins": "Sesión principal:",
  "agentManager.worker.choose": "Selecciona una sesión principal",
  "agentManager.worker.unavailable": "Sesión no disponible",
  "agentManager.worker.hint": "Comparte el tablero y el bloc de notas sin interrumpir la sesión principal.",
  "session.model.connecting": "Conectando con el modelo…",
  "session.model.switch": "Cambiar modelo…",
  "session.provider.unavailable": "Proveedor no disponible temporalmente",
  "session.retry.countdown": "Nuevo intento en {{seconds}} s",
  "session.model.connectionFailed": "Kilo no pudo conectarse a {{model}}.",
  "session.model.unavailable": "Kilo no pudo conectarse a {{model}}. Vuelve a intentarlo o elige otro modelo.",

  "settings.aboutKiloCode.sessionSync.title": "Sincronizar sesiones con Kilo Cloud",
  "settings.aboutKiloCode.sessionSync.description":
    "Guarda una copia de tus conversaciones, consúltalas en el teléfono o continúa con Cloud Agent. Si activas el control Remote, también puedes interactuar con una sesión de escritorio en curso desde el teléfono o el navegador.",
  "settings.aboutKiloCode.sessionSync.yourPreference": "Tu preferencia",
  "settings.aboutKiloCode.sessionSync.off":
    "Las sesiones nuevas y los cambios de este dispositivo no se sincronizarán con Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.unavailable": "No disponible",
  "settings.aboutKiloCode.sessionSync.orgDenied":
    "La sincronización está desactivada para {{organization}}. Tu organización no permite sincronizar sesiones locales con Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.orgDeniedUnnamed":
    "Tu organización no permite sincronizar sesiones locales con Kilo Cloud.",

  // Kilo Gateway provider translations
  "provider.connect.kiloGateway.byok.prefix": "Para más estadísticas de uso, utiliza ",
  "provider.connect.kiloGateway.byok.link": "BYOK a través de Kilo's Gateway",
  "provider.connect.kiloGateway.byok.suffix": ".",

  // Provider settings translations
  "settings.providers.group.recommended": "Recomendados",
  "settings.providers.note.kilo": "Acceso a más de 500 modelos de IA",
  "settings.providers.note.opencode": "Modelos seleccionados, incluidos Claude, GPT, Gemini y más",
  "settings.providers.note.anthropic": "Acceso directo a modelos Claude, incluidos Pro y Max",
  "settings.providers.note.deepseek": "Modelos DeepSeek para tareas de razonamiento y programación",
  "settings.providers.note.copilot": "Modelos Claude para asistencia de programación",
  "settings.providers.note.openai": "Modelos GPT y Codex con clave de API o inicio de sesión de ChatGPT",
  "settings.providers.note.google": "Modelos Gemini para respuestas rápidas y estructuradas",
  "settings.providers.note.openrouter": "Accede a todos los modelos compatibles desde un solo proveedor",
  "settings.providers.note.vercel": "Acceso unificado a modelos de IA con enrutamiento inteligente",

  // Reasoning block label
  "ui.reasoning.label": "Razonamiento",

  // Marketplace
  "marketplace.card.installed": "Instalado",
  "marketplace.card.install": "Instalar",
  "marketplace.card.remove": "Eliminar",
  "marketplace.card.removeScope": "Eliminar ({{scope}})",
  "marketplace.card.showMore": "Mostrar más",
  "marketplace.card.showLess": "Mostrar menos",
  "marketplace.install.title": "Instalar {{name}}",
  "marketplace.install.scope": "Alcance",
  "marketplace.install.scope.project": "Proyecto",
  "marketplace.install.scope.global": "Global",
  "marketplace.install.scope.project.description":
    "Solo este proyecto. Los archivos instalados se pueden añadir al control de versiones y compartir con tu equipo.",
  "marketplace.install.scope.global.description":
    "Todos los proyectos de este equipo. Se almacena en tu configuración de usuario.",
  "marketplace.install.destination": "Destino de la instalación",
  "marketplace.install.includedSkills": "Habilidades incluidas",
  "marketplace.install.about.mcp":
    "Un servidor MCP proporciona a Kilo herramientas adicionales para trabajar con servicios externos o programas locales.",
  "marketplace.install.about.agent": "Un agente añade un rol reutilizable con sus propias instrucciones y permisos.",
  "marketplace.install.about.skill":
    "Una habilidad añade instrucciones y recursos específicos para tareas que Kilo puede cargar cuando sea necesario.",
  "marketplace.install.mcp.warning":
    "Los servidores MCP pueden ejecutar comandos locales o conectarse a servicios externos. Kilo pedirá permiso antes de usar sus herramientas, a menos que tus permisos lo permitan automáticamente.",
  "marketplace.install.project.warning":
    "Los archivos del proyecto pueden añadirse al control de versiones. No guardes secretos aquí, a menos que la configuración haga referencia a una variable de entorno.",
  "marketplace.install.learnMore": "Descubre cómo funcionan las instalaciones de Marketplace",
  "marketplace.install.learnMcp": "Más información sobre MCP",
  "marketplace.install.about.plugin":
    "Un complemento añade herramientas e integraciones personalizadas a Kilo. Los complementos se ejecutan con todos los permisos.",
  "marketplace.install.plugin.warning":
    "Los complementos ejecutan código con todos los permisos. Pueden leer y modificar tus archivos, ejecutar comandos y acceder a tus credenciales y a tu red. Instala solo complementos en los que confíes.",
  "marketplace.intro":
    "Instala agentes, habilidades, herramientas MCP y complementos reutilizables en uno o todos los proyectos.",
  "marketplace.intro.learnMore": "Acerca de Marketplace",
  "marketplace.install.prerequisites": "Requisitos previos",
  "marketplace.install.installing": "Instalando...",
  "marketplace.install.cancel": "Cancelar",
  "marketplace.install.success": "¡Instalado con éxito!",
  "marketplace.install.failed": "La instalación falló",
  "marketplace.install.done": "Hecho",
  "marketplace.install.close": "Cerrar",
  "marketplace.install.mcp.signIn.message":
    "{{name}} está instalado, pero necesita iniciar sesión antes de poder usar sus herramientas.",
  "marketplace.install.mcp.signIn.button": "Iniciar sesión",
  "marketplace.install.mcp.signIn.waiting": "Esperando el inicio de sesión en el navegador…",
  "marketplace.install.mcp.signIn.cancel": "Cancelar",
  "marketplace.install.mcp.signIn.skip": "Más tarde",
  "marketplace.install.mcp.signIn.success": "Sesión iniciada en {{name}}.",
  "marketplace.install.mcp.signIn.failed": "No se pudo iniciar sesión en {{name}}.",
  "marketplace.remove.title": "¿Eliminar {{name}}?",
  "marketplace.remove.confirm":
    "¿Estás seguro de que deseas eliminar este {{type}}? Esto lo eliminará de tu configuración {{scope}}.",
  "marketplace.remove.cancel": "Cancelar",
  "marketplace.remove.mcp.skills":
    "Esto también elimina las habilidades complementarias que pertenecen a esta instalación. Se conservan las habilidades instaladas de forma independiente.",
  "marketplace.remove.confirm.button": "Eliminar",
  "marketplace.search": "Buscar...",
  "marketplace.filter.all": "Todos los elementos",
  "marketplace.filter.notInstalled": "No instalado",
  "marketplace.filter.relevant": "Relevantes para mi espacio de trabajo",
  "marketplace.empty": "No se encontraron elementos",
  "marketplace.empty.relevant": "No se encontraron elementos relevantes del marketplace para este espacio de trabajo.",
  "marketplace.badge.mcpServer": "Servidor MCP",
  "marketplace.badge.skills": "Incluye habilidades",
  "marketplace.card.by": "por {{author}}",
  "marketplace.install.method": "Método de instalación",
  "marketplace.install.parameters": "Parámetros",
  "marketplace.install.optional": "(opcional)",
  "marketplace.scope.project": "proyecto",
  "marketplace.scope.global": "global",
  "marketplace.remove.type.mcp": "servidor MCP",
  "marketplace.remove.type.plugin": "complemento",
  "marketplace.remove.type.skill": "habilidad",
  "marketplace.remove.type.agent": "agente",
  "marketplace.remove.failed": "Error al eliminar {{name}}",
  "marketplace.install": "Instalar",
  "marketplace.filter.installed": "Instalado",
  "marketplace.error.dismiss": "Descartar",
  "marketplace.warning.busyOne": "Una sesión está en ejecución y se interrumpirá",
  "marketplace.warning.busyMany": "Varias sesiones están en ejecución y se interrumpirán",
  "marketplace.warning.installAnyway": "Instalar de todas formas",
  "marketplace.warning.cancel": "Cancelar",
  "marketplace.contribute.prompt": "¿Falta una skill, agente, servidor MCP o complemento?",
  "marketplace.contribute.cta": "Contribuir en GitHub",
  "marketplace.migration.notice":
    "Los modos han sido reemplazados por agentes. Si anteriormente instalaste modos del marketplace, elimínalos y reinstálalos como agentes para migrar al nuevo formato.",

  // Plan follow-up question shown after plan_exit
  "plan.followup.header": "Implementar",
  "plan.followup.question": "¿Listo para implementar?",
  "plan.followup.answer.newSession": "Iniciar nueva sesión",
  "plan.followup.answer.newSession.description": "Implementar en una sesión nueva con contexto limpio",
  "plan.followup.answer.continue": "Continuar aquí",
  "plan.followup.answer.continue.description": "Implementar el plan en esta sesión",
  "plan.followup.answer.keepRefining": "Seguir refinando",
  "plan.followup.answer.keepRefining.description": "Seguir planificando sin implementar todavía",

  // Slow-repo snapshot prompt
  "snapshot.slowRepo.header": "La instantánea es lenta",
  "snapshot.slowRepo.question":
    "Está tardando mucho en inicializar el sistema de instantáneas, probablemente por el tamaño del repositorio.\n\n¿Quieres desactivar las instantáneas para este repositorio?",
  "snapshot.slowRepo.answer.continue": "Continuar con instantáneas",
  "snapshot.slowRepo.answer.continue.description":
    "Sigue esperando hasta que termine la instantánea. Los turnos siguientes serán rápidos una vez creada la instantánea inicial.",
  "snapshot.slowRepo.answer.disable": "Desactivar para este proyecto",
  "snapshot.slowRepo.answer.disable.description":
    "Apaga las instantáneas de Kilo para este proyecto. Perderás deshacer/rehacer de los cambios de Kilo, pero git seguirá rastreando todo.",

  // Edit-tool header and shell-tool section labels
  "ui.messagePart.openInDiffViewer": "Abrir en el visor de diferencias",
  "ui.messagePart.openInEditor": "Abrir en el editor",

  // Message feedback (thumbs up/down per assistant response)
  "ui.message.feedback.helpful": "Esto fue útil",
  "ui.message.feedback.notHelpful": "Esto no fue útil",
  "ui.message.feedback.clearRating": "Borrar valoración",
  // Chart tool card
  "ui.tool.chart": "Gráfico",
  "ui.tool.chart.invalid": "Configuración de gráfico no válida — debe incluir tipo y datos",
  "ui.tool.chart.failed": "No se pudo representar el gráfico",
  // Browser tools: backend, observation, sensitive steps and origin grants.
  "browser.command.title": "Ajustes del navegador",
  "browser.command.starting": "Kilo todavía se está iniciando. Vuelve a intentarlo en un momento.",
  "browser.command.description": "Mostrar el backend del navegador, si puede ejecutarse y los permisos de origen",
  "browser.command.backend": "Backend",
  "browser.command.observation": "Observación",
  "browser.command.sensitive": "Pasos sensibles",
  "browser.command.grants": "Permisos de origen",
  "browser.backend.playwright": "Navegador incluido (Playwright)",
  "browser.backend.extension": "Extensión de navegador de Kilo",
  "browser.backend.off": "Desactivado",
  "browser.backend.offHint": "Ocultar las herramientas de navegador a los agentes",
  "browser.observation.full": "Instantánea completa",
  "browser.observation.diff": "Solo lo que cambió",
  "browser.observation.none": "Solo estado",
  "browser.sensitive.allowed": "ejecutar sin preguntar",
  "browser.sensitive.asks": "preguntar a una persona",
  "browser.grants.title": "Permisos de origen del navegador",
  "browser.grants.none": "Aún no hay reglas de origen",
  "browser.grants.all": "todos los orígenes permitidos",
  "browser.grants.everyOriginAsk": "todos los orígenes → preguntar",
  "browser.grants.everyOriginDeny": "todos los orígenes → denegar",
  "browser.grants.editHint":
    "Edita las reglas en la configuración de Kilo Code, en la pestaña Herramientas web, en Permisos de sitios.",
  "browser.state.ready": "listo",
  "browser.state.unavailable": "no disponible",
  "browser.state.readyHint": "Un perfil de Chromium propio de Kilo, iniciado en la primera llamada al navegador",
  "browser.state.extensionHint": "Conecta la extensión de navegador de Kilo para usar tu propio navegador",
  "browser.command.usage":
    "Usa /browser para los ajustes, /browser share para dar a esta sesión tu pestaña activa, o /browser adopt para reutilizar el último grupo de pestañas finalizado.",
  // Browser permission prompt: one class on one origin, or one sensitive step.
  "browser.permission.read.title": "Leer páginas en {{origin}}",
  "browser.permission.act.title": "Hacer clic y escribir en {{origin}}",
  "browser.permission.navigate.title": "Abrir páginas en {{origin}}",
  "browser.permission.read.detail": "Aprobar permite que esta sesión lea páginas en {{origin}} hasta que termine.",
  "browser.permission.act.detail":
    "Aprobar permite que esta sesión haga clic, escriba y ejecute scripts de página en {{origin}} hasta que termine.",
  "browser.permission.navigate.detail": "Aprobar permite que esta sesión abra páginas en {{origin}} hasta que termine.",
  "browser.permission.frame": "Este origen es un marco dentro de la página, no la página en sí.",
  "browser.permission.sensitive.title": "Paso sensible del navegador en {{origin}}",
  "browser.permission.sensitive.reason": "Motivo: {{reason}}",
  "browser.permission.sensitive.once":
    "Solo una persona puede aprobar este paso. La aprobación cubre únicamente este paso.",
  // `/browser share` and `/browser adopt`.
  "browser.share.title": "Compartir la pestaña activa del navegador",
  "browser.share.description": "Mover la pestaña activa de tu navegador al grupo de pestañas de esta sesión",
  "browser.share.done": "Tu pestaña activa ya está en el grupo de pestañas de esta sesión.",
  "browser.adopt.title": "Reutilizar el grupo de pestañas finalizado",
  "browser.adopt.description": "Dar a esta sesión el grupo de pestañas de Kilo finalizado más reciente",
  "browser.adopt.done": "Esta sesión ahora usa el último grupo de pestañas finalizado.",
  "browser.adopt.none": "No hay ningún grupo de pestañas finalizado que reutilizar.",
  "browser.adopt.kept": "Esta sesión ya tiene sus propias pestañas y las conserva.",
  "browser.adopt.unconfirmed":
    "Se pidió al navegador que reutilizara el último grupo de pestañas finalizado. Actualiza la extensión de navegador de Kilo para ver si lo hizo.",
  "browser.control.notExtension":
    "Compartir y reutilizar pestañas requiere la extensión de navegador de Kilo. Elígela en /browser.",
  "browser.control.organizationOff": "Tu organización desactivó el control del navegador en Kilo.",
  // Notices for a browser call the user has to act on.
  "browser.notice.unavailableTitle": "Navegador no disponible",
  "browser.notice.outdatedTitle": "Extensión de navegador desactualizada",
  "browser.notice.stopped":
    "Detuviste el navegador para esta sesión. Ejecuta /browser adopt para devolver sus pestañas a la sesión.",
  "browser.notice.extension":
    "La extensión de navegador de Kilo está conectada en {{browser}}. ¿Usar tu propio navegador para las herramientas de navegador en lugar del navegador incluido?",
  "browser.notice.switch": "Usar mi navegador",
  "settings.browser.status.extension.waiting": "Esperando la extensión de navegador",
  "settings.browser.origins.saved.title": "Permitidos en chats",
  "settings.browser.origins.saved.description":
    "Sitios que permitiste desde un chat con Permitir siempre, para este espacio de trabajo. Se aplican además de las reglas anteriores.",
  "settings.browser.origins.saved.empty": "Todavía no se ha permitido ningún sitio desde un chat.",
  "settings.browser.origins.saved.failed": "Permisos guardados no disponibles",
  "settings.browser.origins.saved.revoke": "Revocar",
  "ui.permission.reason": "Motivo: {{reason}}",

  // Auto-approve toggle for the TUI (`/auto-approve`, Ctrl+Alt+A).
  "tui.autoApprove.title": "Alternar aprobación automática",
  "tui.autoApprove.description": "Aprobar solicitudes de permiso automáticamente para todos los clientes y recordar esta configuración",
  "tui.autoApprove.enabled": "Aprobación automática activada. Las solicitudes de permiso se aprueban automáticamente.",
  "tui.autoApprove.disabled": "Aprobación automática desactivada.",
  "tui.autoApprove.projectDisabled": "La aprobación automática está desactivada en la configuración de este proyecto.",
  "tui.autoApprove.saveFailed": "No se pudo guardar la configuración de aprobación automática.",

  // Model picker details
  "model.preview.priceDisclaimer": "El cargo real puede variar según el proveedor elegido.",
  "model.preview.byokBilling": "Normalmente se factura a tu cuenta del proveedor.",

  // Session transcript export
  "session.export.success": "Transcripción de la sesión exportada como Markdown.",
  "session.export.error": "Error al exportar la transcripción de la sesión",

  // Session recap
  "session.recap.label": "Resumen",
  "session.recap.generating": "Resumiendo dónde lo dejaste…",
  "session.recap.dismiss": "Descartar",

  // Side question (/btw)
  "session.btw.description": "Hacer una pregunta al margen sin añadirla a la conversación",
  "session.btw.generating": "Pensando…",
  "session.btw.empty": "No se devolvió ninguna respuesta.",
  "session.btw.copy": "Copiar respuesta",
  "session.btw.dismiss": "Descartar",

  // The move to Kilo v2: shared by `kilo migrate` and the welcome screens.
  "migration.warning.clients":
    "No inicies Kilo v1 ni ninguna otra aplicación de Kilo (VS Code, Kilo Desktop, JetBrains, otra terminal) hasta que termine la migración.",
  "migration.warning.update":
    "Actualiza tus otras aplicaciones de Kilo: en cuanto empiece la migración, las aplicaciones de Kilo v1 dejarán de funcionar en este dispositivo.",
  "migration.warning.leftInBackup": "Las sesiones que no traslades solo se conservarán en la copia de seguridad.",
  "migration.warning.leftLost":
    "Sin copia de seguridad, puede que no se puedan recuperar las sesiones que no traslades.",
  "migration.warning.worktrees":
    "Worktrees del Agent Manager que pierden la conversación de una sesión que no trasladas: {{count}}. Sus archivos se quedan.",
  "migration.warning.noBackup": "Sin copia de seguridad, no podrás volver a Kilo v1.",
  "migration.restore.backup": "Para volver a Kilo v1, sigue los pasos de {{readme}} o de {{url}}.",
  "migration.restore.web": "Para volver a Kilo v1, sigue los pasos de {{url}}.",
  "migration.step.backing_up": "Creando copia de seguridad",
  "migration.step.restarting": "Reiniciando el servidor de Kilo",
  "migration.step.converting": "Convirtiendo sesiones",
  "migration.step.cleaning": "Limpiando",
  "migration.failed": "La migración a Kilo v2 se detuvo en el paso \"{{step}}\": {{message}}",
  "migration.notResumable": "No se puede reanudar tras este error.",
  "migration.done": "Este dispositivo se ha migrado a Kilo v2.",
  "migration.report.sessions":
    "Sesiones trasladadas: {{moved}} · no trasladadas: {{left}} · omitidas: {{skipped}}",
  "migration.report.skipped": "Se omitió {{session}}: {{reason}}",
  "migration.report.backup": "Copia de seguridad: {{path}} ({{size}})",
  "migration.report.noBackup": "No se hizo ninguna copia de seguridad.",
  "migration.items.converted": "Convertidos: {{items}}",
  "migration.items.carried": "Trasladados sin cambios: {{items}}",
  "migration.items.dropped": "No trasladados, se quedan donde están: {{items}}",
  "migration.items.excluded": "Excluidos: {{items}}",
  "migration.items.failed": "Con errores: {{items}}",
  "migration.report.worktrees":
    "Worktrees del Agent Manager cuyas sesiones no se trasladaron (sus archivos se quedan):",
  "migration.report.worktree": "{{name}} ({{path}}), sesiones no trasladadas: {{count}}",
  "migration.kept.v2ValueKept": "Se mantiene en Kilo v1, porque Kilo v2 ya tenía un valor distinto: {{items}}",
  "migration.elsewhere": "La migración a Kilo v2 se está ejecutando en otra compilación de Kilo. Abre Kilo desde esa compilación para terminarla.",
  "migration.backup.damaged": "La copia de seguridad de {{path}} está dañada: faltan algunos de sus archivos o no coinciden con backup.json.",
  "migration.backup.files": "Faltan o están dañados: {{files}}",
  "migration.backup.outdated": "Tus datos de Kilo v1 cambiaron después de la copia de seguridad del {{date}}.",
  "migration.backup.updated": "Conversaciones actualizadas desde entonces: {{count}}",
  "migration.backup.outdatedWhy": "Esto suele pasar sin ningún cambio real, por ejemplo después de abrir o cerrar Kilo v1.",
  "migration.backup.wrong": "La copia de seguridad de {{path}} es de otro almacén de sesiones ({{found}}, no {{expected}}). La migración se detuvo para no migrar datos equivocados.",
  "migration.backup.choice.new": "Hacer una nueva copia de seguridad (recomendado). La carpeta antigua se aparta, no se elimina.",
  "migration.backup.choice.retry": "Lo arreglaré y volveré a intentarlo",
  "migration.backup.choice.none": "Continuar sin copia de seguridad. No podrás volver a Kilo v1, y Kilo no elimina ningún archivo de Kilo v1 después de la migración.",
  "migration.backup.choice.keep": "Conservar la copia de seguridad antigua. Todas tus conversaciones actuales se migran igualmente; solo una restauración devolvería el estado anterior.",
  "migration.report.backupDeclined": "Elegiste continuar sin copia de seguridad después de que se encontrara dañada.",
  "migration.report.backupOutdated": "Elegiste conservar una copia de seguridad hecha antes de tus últimos cambios.",
  "migration.report.backupAside": "La copia de seguridad anterior se guardó por separado en {{path}}.",

  // `kilo migrate`
  "cli.migrate.description":
    "Migra los datos de Kilo v1 de este dispositivo a Kilo v2 mediante el servidor de Kilo, con las mismas opciones que las pantallas de bienvenida",
  "cli.migrate.flag.sessions":
    "Sesiones que trasladar: all, none o las sesiones usadas en un periodo reciente, como 14d, 2w, 36h, o desde una fecha como 2026-10-27",
  "cli.migrate.flag.backup":
    "Hace primero una copia de seguridad de los datos de Kilo v1; --no-backup no hace ninguna copia de seguridad",
  "cli.migrate.flag.yes": "Confirma sin preguntar; requiere --sessions y --backup o --no-backup",
  "cli.migrate.noData": "Este dispositivo no tiene datos de Kilo v1 que migrar.",
  "cli.migrate.found.title": "Datos de Kilo v1 en este dispositivo",
  "cli.migrate.found.sessions": "Sesiones: {{count}}, de {{oldest}} a {{newest}} ({{size}})",
  "cli.migrate.found.noSessions": "Sesiones: ninguna",
  "cli.migrate.found.carry": "La configuración y las habilidades se trasladan sin cambios.",
  "cli.migrate.found.convert": "Por convertir: {{items}}",
  "cli.migrate.ask.sessions": "¿Qué sesiones debe trasladar Kilo v2?",
  "cli.migrate.ask.sessions.all": "Todas las sesiones ({{count}})",
  "cli.migrate.ask.sessions.twoWeeks": "Sesiones usadas en las últimas 2 semanas ({{count}})",
  "cli.migrate.ask.sessions.month": "Sesiones usadas en los últimos 30 días ({{count}})",
  "cli.migrate.ask.sessions.period": "Otro periodo…",
  "cli.migrate.ask.sessions.none": "Ninguna sesión",
  "cli.migrate.ask.period": "Periodo: una duración como 14d, 2w o 36h, o una fecha como 2026-10-27",
  "cli.migrate.ask.backup":
    "¿Hacer primero una copia de seguridad de tus datos de Kilo v1? Necesita {{size}} y hay {{free}} libres.",
  "cli.migrate.ask.ready": "¿Todo listo para migrar este dispositivo a Kilo v2?",
  "cli.migrate.ask.resume": "¿Reanudar la migración?",
  "cli.migrate.notReady": "No se ha cambiado nada. Ejecuta {{command}} cuando quieras.",
  "cli.migrate.needsTerminal":
    "{{command}} necesita una terminal para hacer sus preguntas. Sin ella, pasa --yes con --sessions y --backup o --no-backup.",
  "cli.migrate.needsSessions": "--yes requiere --sessions: all, none o un periodo como 14d.",
  "cli.migrate.needsBackup": "--yes requiere --backup o --no-backup.",
  "cli.migrate.invalidPeriod":
    "Valor de --sessions no válido \"{{value}}\": usa all, none, una duración como 14d, 2w o 36h, o una fecha pasada como 2026-10-27.",
  "cli.migrate.started": "Se ha iniciado la migración a Kilo v2.",
  "cli.migrate.running": "La migración a Kilo v2 ya está en curso. Su progreso se muestra aquí.",
  "cli.migrate.resuming": "Reanudando la migración a Kilo v2.",
  "cli.migrate.progress.bytes": "{{step}}: {{percent}} % ({{done}} de {{total}})",
  "cli.migrate.progress.sessions": "{{step}}: {{done}} / {{total}}",
  "cli.migrate.progress.step": "{{step}}…",
  "cli.migrate.resume.hint": "Ejecuta {{command}} para reanudarla o {{yes}} para reanudarla sin preguntar.",
  "cli.migrate.ask.backupChoice": "¿Qué debe hacer la migración?",
  "cli.migrate.backupChoice.hint": "Ejecuta {{command}} en una terminal para elegir.",
  "cli.migrate.error.invalidChoice": "El servidor de Kilo rechazó las opciones: {{message}}",
  "cli.migrate.error.space":
    "No hay suficiente espacio libre en disco para la copia de seguridad: necesita {{required}} y hay {{available}} libres.",
  "cli.migrate.error.running":
    "Cierra estos programas, que tienen abierto el almacén de sesiones de Kilo v1, y vuelve a ejecutar {{command}}:",
  "cli.migrate.error.unavailable":
    "El servidor de Kilo no responde a la migración a Kilo v2. Comprueba que ejecuta esta versión de Kilo y vuelve a intentarlo.",
  "cli.migrate.error.lost":
    "Se perdió la conexión con el servidor de Kilo. La migración continúa siempre que haya un servidor de Kilo en ejecución; ejecuta {{command}} para ver en qué punto está.",
  "cli.migrate.error.failed": "El servidor de Kilo no pudo hacerlo: {{message}}",
  // The TUI's move to Kilo v2 (the welcome, progress and report screens).
  "tui.migration.title": "Te damos la bienvenida a Kilo v2",
  "tui.migration.intro":
    "Kilo v2 ha encontrado datos de Kilo v1 en este dispositivo. Kilo los migra una sola vez, después de que lo confirmes, y solo atiende la migración hasta que termine.",
  "tui.migration.checking": "Comprobando en qué punto está la migración…",
  "tui.migration.waiting": "Otra ventana de Kilo está preparando la migración. Esta ventana la sigue.",
  "tui.migration.away": "Esperando al servidor de Kilo…",
  "tui.migration.backup.yes": "Hacer primero una copia de seguridad",
  "tui.migration.backup.no": "No hacer copia de seguridad",
  "tui.migration.start": "Iniciar la migración",
  "tui.migration.notReady": "Todavía no, salir de Kilo",
  "tui.migration.running": "Migrando este dispositivo a Kilo v2",
  "tui.migration.quitHint": "Si sales, la migración continuará la próxima vez que se ejecute un servidor de Kilo.",
  "tui.migration.resume": "Reanudar la migración",
  "tui.migration.quit": "Salir de Kilo",
  "tui.migration.continue": "Continuar a Kilo",
  "tui.migration.error.running":
    "Cierra estos programas, que tienen abierto el almacén de sesiones de Kilo v1, y vuelve a intentarlo:",
  "tui.migration.error.lost": "No se pudo conectar con el servidor de Kilo. Vuelve a intentarlo.",
  "tui.migration.hint": "↑↓ elegir · enter confirmar · esc volver · ctrl+c salir",
  "tui.migration.hint.continue": "enter continuar · ctrl+c salir",
  // VS Code while the move to Kilo v2 is pending: the sidebar welcome card, and the editor panels pointing to it.
  "vscode.migration.panel": "Termina la migración a Kilo v2 en la barra lateral de Kilo.",
  "vscode.migration.back": "Atrás",
  "vscode.migration.notReady": "Todavía no",
  "vscode.migration.notReady.note": "No se ha cambiado nada. Inicia la migración aquí cuando quieras.",
}
