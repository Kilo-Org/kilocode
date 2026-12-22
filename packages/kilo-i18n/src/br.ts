export const dict = {
  "agentManager.worker.mode": "Agente do Swarm",
  "agentManager.worker.add": "Adicionar agente do Swarm…",
  "agentManager.worker.new": "Novo agente do Swarm…",
  "agentManager.worker.start": "Iniciar agente do Swarm",
  "agentManager.worker.joins": "Sessão principal:",
  "agentManager.worker.choose": "Selecione uma sessão principal",
  "agentManager.worker.unavailable": "Sessão indisponível",
  "agentManager.worker.hint": "Compartilha o quadro e o bloco de notas sem interromper a sessão principal.",
  "session.model.connecting": "Conectando ao modelo…",
  "session.model.switch": "Trocar modelo…",
  "session.provider.unavailable": "Provedor temporariamente indisponível",
  "session.retry.countdown": "Nova tentativa em {{seconds}} s",
  "session.model.connectionFailed": "O Kilo não conseguiu se conectar a {{model}}.",
  "session.model.unavailable": "O Kilo não conseguiu se conectar a {{model}}. Tente novamente ou escolha outro modelo.",

  "settings.aboutKiloCode.sessionSync.title": "Sincronizar sessões com o Kilo Cloud",
  "settings.aboutKiloCode.sessionSync.description":
    "Faça backup das suas conversas, veja-as no celular ou continue com o Cloud Agent. Com o controle Remote ativado, você também pode interagir com uma sessão em andamento no computador pelo celular ou navegador.",
  "settings.aboutKiloCode.sessionSync.yourPreference": "Sua preferência",
  "settings.aboutKiloCode.sessionSync.off":
    "Novas sessões e alterações neste dispositivo não serão sincronizadas com o Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.unavailable": "Indisponível",
  "settings.aboutKiloCode.sessionSync.orgDenied":
    "A sincronização está desativada para {{organization}}. Sua organização não permite sincronizar sessões locais com o Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.orgDeniedUnnamed":
    "Sua organização não permite sincronizar sessões locais com o Kilo Cloud.",

  // Kilo Gateway provider translations
  "provider.connect.kiloGateway.byok.prefix": "Para mais estatísticas de uso, utilize ",
  "provider.connect.kiloGateway.byok.link": "BYOK via Kilo's Gateway",
  "provider.connect.kiloGateway.byok.suffix": ".",

  // Provider settings translations
  "settings.providers.group.recommended": "Recomendados",
  "settings.providers.note.kilo": "Acesso a mais de 500 modelos de IA",
  "settings.providers.note.opencode": "Modelos selecionados, incluindo Claude, GPT, Gemini e mais",
  "settings.providers.note.anthropic": "Acesso direto aos modelos Claude, incluindo Pro e Max",
  "settings.providers.note.deepseek": "Modelos DeepSeek para tarefas de raciocínio e programação",
  "settings.providers.note.copilot": "Modelos Claude para assistência em programação",
  "settings.providers.note.openai": "Modelos GPT e Codex com chave de API ou login do ChatGPT",
  "settings.providers.note.google": "Modelos Gemini para respostas rápidas e estruturadas",
  "settings.providers.note.openrouter": "Acesse todos os modelos compatíveis em um só provedor",
  "settings.providers.note.vercel": "Acesso unificado a modelos de IA com roteamento inteligente",

  // Reasoning block label
  "ui.reasoning.label": "Raciocínio",

  // Marketplace
  "marketplace.card.installed": "Instalado",
  "marketplace.card.install": "Instalar",
  "marketplace.card.remove": "Remover",
  "marketplace.card.removeScope": "Remover ({{scope}})",
  "marketplace.card.showMore": "Mostrar mais",
  "marketplace.card.showLess": "Mostrar menos",
  "marketplace.install.title": "Instalar {{name}}",
  "marketplace.install.scope": "Escopo",
  "marketplace.install.scope.project": "Projeto",
  "marketplace.install.scope.global": "Global",
  "marketplace.install.scope.project.description":
    "Somente este projeto. Os arquivos instalados podem ser adicionados ao controle de versão e compartilhados com sua equipe.",
  "marketplace.install.scope.global.description":
    "Todos os projetos nesta máquina. Armazenado na sua configuração de usuário.",
  "marketplace.install.destination": "Destino da instalação",
  "marketplace.install.includedSkills": "Habilidades incluídas",
  "marketplace.install.about.mcp":
    "Um servidor MCP fornece ao Kilo ferramentas adicionais para trabalhar com serviços externos ou programas locais.",
  "marketplace.install.about.agent": "Um agente adiciona uma função reutilizável com instruções e permissões próprias.",
  "marketplace.install.about.skill":
    "Uma habilidade adiciona instruções e recursos específicos para tarefas que o Kilo pode carregar quando necessário.",
  "marketplace.install.mcp.warning":
    "Servidores MCP podem executar comandos locais ou se conectar a serviços externos. O Kilo solicitará permissão antes de usar suas ferramentas, a menos que suas permissões permitam isso automaticamente.",
  "marketplace.install.project.warning":
    "Os arquivos do projeto podem ser adicionados ao controle de versão. Não armazene segredos aqui, a menos que a configuração faça referência a uma variável de ambiente.",
  "marketplace.install.learnMore": "Saiba como funcionam as instalações do Marketplace",
  "marketplace.install.learnMcp": "Saiba mais sobre MCP",
  "marketplace.install.about.plugin":
    "Um plugin adiciona ferramentas e integrações personalizadas ao Kilo. Os plugins são executados com permissões totais.",
  "marketplace.install.plugin.warning":
    "Os plugins executam código com permissões totais. Eles podem ler e alterar seus arquivos, executar comandos e acessar suas credenciais e sua rede. Instale apenas plugins em que você confia.",
  "marketplace.intro":
    "Instale agentes, habilidades, ferramentas MCP e plugins reutilizáveis em um projeto ou em todos os projetos.",
  "marketplace.intro.learnMore": "Sobre o Marketplace",
  "marketplace.install.prerequisites": "Pré-requisitos",
  "marketplace.install.installing": "Instalando...",
  "marketplace.install.cancel": "Cancelar",
  "marketplace.install.success": "Instalado com sucesso!",
  "marketplace.install.failed": "Falha na instalação",
  "marketplace.install.done": "Concluído",
  "marketplace.install.close": "Fechar",
  "marketplace.install.mcp.signIn.message":
    "{{name}} está instalado, mas precisa de login antes que suas ferramentas possam ser usadas.",
  "marketplace.install.mcp.signIn.button": "Entrar",
  "marketplace.install.mcp.signIn.waiting": "Aguardando login pelo navegador…",
  "marketplace.install.mcp.signIn.cancel": "Cancelar",
  "marketplace.install.mcp.signIn.skip": "Mais tarde",
  "marketplace.install.mcp.signIn.success": "Login realizado em {{name}}.",
  "marketplace.install.mcp.signIn.failed": "Falha ao fazer login em {{name}}.",
  "marketplace.remove.title": "Remover {{name}}?",
  "marketplace.remove.confirm":
    "Tem certeza que deseja remover este {{type}}? Isso o removerá da sua configuração {{scope}}.",
  "marketplace.remove.cancel": "Cancelar",
  "marketplace.remove.mcp.skills":
    "Isso também remove as habilidades complementares pertencentes a esta instalação. As habilidades instaladas de forma independente são mantidas.",
  "marketplace.remove.confirm.button": "Remover",
  "marketplace.search": "Pesquisar...",
  "marketplace.filter.all": "Todos os Itens",
  "marketplace.filter.notInstalled": "Não Instalado",
  "marketplace.filter.relevant": "Relevantes para meu espaço de trabalho",
  "marketplace.empty": "Nenhum item encontrado",
  "marketplace.empty.relevant": "Nenhum item relevante do marketplace foi encontrado para este espaço de trabalho.",
  "marketplace.badge.mcpServer": "Servidor MCP",
  "marketplace.badge.skills": "Inclui habilidades",
  "marketplace.card.by": "por {{author}}",
  "marketplace.install.method": "Método de Instalação",
  "marketplace.install.parameters": "Parâmetros",
  "marketplace.install.optional": "(opcional)",
  "marketplace.scope.project": "projeto",
  "marketplace.scope.global": "global",
  "marketplace.remove.type.mcp": "servidor MCP",
  "marketplace.remove.type.plugin": "plugin",
  "marketplace.remove.type.skill": "habilidade",
  "marketplace.remove.type.agent": "agente",
  "marketplace.remove.failed": "Falha ao remover {{name}}",
  "marketplace.install": "Instalar",
  "marketplace.filter.installed": "Instalado",
  "marketplace.error.dismiss": "Dispensar",
  "marketplace.warning.busyOne": "Uma sessão está em execução e será interrompida",
  "marketplace.warning.busyMany": "Várias sessões estão em execução e serão interrompidas",
  "marketplace.warning.installAnyway": "Instalar mesmo assim",
  "marketplace.warning.cancel": "Cancelar",
  "marketplace.contribute.prompt": "Está faltando uma skill, agente, servidor MCP ou plugin?",
  "marketplace.contribute.cta": "Contribuir no GitHub",
  "marketplace.migration.notice":
    "Os modos foram substituídos por agentes. Se você instalou modos do marketplace anteriormente, remova-os e reinstale-os como agentes para migrar para o novo formato.",

  // Plan follow-up question shown after plan_exit
  "plan.followup.header": "Implementar",
  "plan.followup.question": "Pronto para implementar?",
  "plan.followup.answer.newSession": "Iniciar nova sessão",
  "plan.followup.answer.newSession.description": "Implementar em uma nova sessão com contexto limpo",
  "plan.followup.answer.continue": "Continuar aqui",
  "plan.followup.answer.continue.description": "Implementar o plano nesta sessão",
  "plan.followup.answer.keepRefining": "Continuar refinando",
  "plan.followup.answer.keepRefining.description": "Continuar planejando sem implementar ainda",

  // Slow-repo snapshot prompt
  "snapshot.slowRepo.header": "Snapshot está lento",
  "snapshot.slowRepo.question":
    "Está demorando muito para inicializar o sistema de snapshots, provavelmente por causa do tamanho do repositório.\n\nDeseja desativar os snapshots para este repositório?",
  "snapshot.slowRepo.answer.continue": "Continuar com snapshots",
  "snapshot.slowRepo.answer.continue.description":
    "Aguarde a conclusão do snapshot. Os próximos turnos serão rápidos depois que o snapshot inicial for criado.",
  "snapshot.slowRepo.answer.disable": "Desativar para este projeto",
  "snapshot.slowRepo.answer.disable.description":
    "Desligue os snapshots do Kilo para este projeto. Você perde desfazer/refazer das mudanças feitas pelo Kilo, mas o git continua rastreando tudo.",

  // Edit-tool header and shell-tool section labels
  "ui.messagePart.openInDiffViewer": "Abrir no Visualizador de Diferenças",
  "ui.messagePart.openInEditor": "Abrir no Editor",

  // Message feedback (thumbs up/down per assistant response)
  "ui.message.feedback.helpful": "Isso foi útil",
  "ui.message.feedback.notHelpful": "Isso não foi útil",
  "ui.message.feedback.clearRating": "Limpar avaliação",
  // Chart tool card
  "ui.tool.chart": "Gráfico",
  "ui.tool.chart.invalid": "Configuração de gráfico inválida — deve incluir tipo e dados",
  "ui.tool.chart.failed": "Falha ao renderizar o gráfico",
  // Browser tools: backend, observation, sensitive steps and origin grants.
  "browser.command.title": "Configurações do navegador",
  "browser.command.starting": "O Kilo ainda está iniciando. Tente novamente em instantes.",
  "browser.command.description": "Mostrar o backend do navegador, se ele pode rodar e as permissões de origem",
  "browser.command.backend": "Backend",
  "browser.command.observation": "Observação",
  "browser.command.sensitive": "Etapas sensíveis",
  "browser.command.grants": "Permissões de origem",
  "browser.backend.playwright": "Navegador incluído (Playwright)",
  "browser.backend.extension": "Extensão de navegador do Kilo",
  "browser.backend.off": "Desativado",
  "browser.backend.offHint": "Ocultar as ferramentas de navegador dos agentes",
  "browser.observation.full": "Snapshot completo",
  "browser.observation.diff": "Apenas o que mudou",
  "browser.observation.none": "Apenas status",
  "browser.sensitive.allowed": "executar sem perguntar",
  "browser.sensitive.asks": "perguntar a uma pessoa",
  "browser.grants.title": "Permissões de origem do navegador",
  "browser.grants.none": "Ainda não há regras de origem",
  "browser.grants.all": "todas as origens permitidas",
  "browser.grants.everyOriginAsk": "todas as origens → perguntar",
  "browser.grants.everyOriginDeny": "todas as origens → bloquear",
  "browser.grants.editHint":
    "Edite as regras nas configurações do Kilo Code, na aba Ferramentas da Web, em Permissões de sites.",
  "browser.state.ready": "pronto",
  "browser.state.unavailable": "indisponível",
  "browser.state.readyHint": "Um perfil Chromium do Kilo, iniciado na primeira chamada do navegador",
  "browser.state.extensionHint": "Conecte a extensão de navegador do Kilo para usar seu próprio navegador",
  "browser.command.usage":
    "Use /browser para as configurações, /browser share para dar sua aba ativa a esta sessão, ou /browser adopt para reutilizar o último grupo de abas encerrado.",
  // Browser permission prompt: one class on one origin, or one sensitive step.
  "browser.permission.read.title": "Ler páginas em {{origin}}",
  "browser.permission.act.title": "Clicar e digitar em {{origin}}",
  "browser.permission.navigate.title": "Abrir páginas em {{origin}}",
  "browser.permission.read.detail": "Aprovar permite que esta sessão leia páginas em {{origin}} até ela terminar.",
  "browser.permission.act.detail":
    "Aprovar permite que esta sessão clique, digite e execute scripts da página em {{origin}} até ela terminar.",
  "browser.permission.navigate.detail": "Aprovar permite que esta sessão abra páginas em {{origin}} até ela terminar.",
  "browser.permission.frame": "Esta origem é um quadro dentro da página, não a página em si.",
  "browser.permission.sensitive.title": "Etapa sensível do navegador em {{origin}}",
  "browser.permission.sensitive.reason": "Motivo: {{reason}}",
  "browser.permission.sensitive.once":
    "Só uma pessoa pode aprovar esta etapa. A aprovação vale apenas para esta etapa.",
  // `/browser share` and `/browser adopt`.
  "browser.share.title": "Compartilhar a aba ativa do navegador",
  "browser.share.description": "Mover a aba ativa do seu navegador para o grupo de abas desta sessão",
  "browser.share.done": "Sua aba ativa agora está no grupo de abas desta sessão.",
  "browser.adopt.title": "Reutilizar o grupo de abas encerrado",
  "browser.adopt.description": "Dar a esta sessão o grupo de abas Kilo encerrado mais recente",
  "browser.adopt.done": "Esta sessão agora usa o último grupo de abas encerrado.",
  "browser.adopt.none": "Não há grupo de abas encerrado para reutilizar.",
  "browser.adopt.kept": "Esta sessão já tem suas próprias abas e as mantém.",
  "browser.adopt.unconfirmed":
    "Pedimos ao navegador que reutilizasse o último grupo de abas encerrado. Atualize a extensão de navegador do Kilo para ver se ele fez isso.",
  "browser.control.notExtension":
    "Compartilhar e reutilizar abas exige a extensão de navegador do Kilo. Escolha-a em /browser.",
  "browser.control.organizationOff": "Sua organização desativou o controle do navegador no Kilo.",
  // Notices for a browser call the user has to act on.
  "browser.notice.unavailableTitle": "Navegador indisponível",
  "browser.notice.outdatedTitle": "Extensão de navegador desatualizada",
  "browser.notice.stopped":
    "Você parou o navegador para esta sessão. Execute /browser adopt para devolver as abas a esta sessão.",
  "browser.notice.extension":
    "A extensão de navegador do Kilo está conectada no {{browser}}. Usar seu próprio navegador nas ferramentas de navegador em vez do navegador incluído?",
  "browser.notice.switch": "Usar meu navegador",
  "settings.browser.status.extension.waiting": "Aguardando a extensão de navegador",
  "settings.browser.origins.saved.title": "Permitidos em chats",
  "settings.browser.origins.saved.description":
    "Sites que você permitiu em um chat com Permitir sempre, neste workspace. Eles valem além das regras acima.",
  "settings.browser.origins.saved.empty": "Nenhum site permitido em um chat ainda.",
  "settings.browser.origins.saved.failed": "Permissões salvas indisponíveis",
  "settings.browser.origins.saved.revoke": "Revogar",
  "ui.permission.reason": "Motivo: {{reason}}",

  // Auto-approve toggle for the TUI (`/auto-approve`, Ctrl+Alt+A).
  "tui.autoApprove.title": "Alternar aprovação automática",
  "tui.autoApprove.description": "Aprovar solicitações de permissão automaticamente para todos os clientes e lembrar desta configuração",
  "tui.autoApprove.enabled":
    "Aprovação automática ativada. As solicitações de permissão são aprovadas automaticamente.",
  "tui.autoApprove.disabled": "Aprovação automática desativada.",
  "tui.autoApprove.projectDisabled": "A aprovação automática está desativada na configuração deste projeto.",
  "tui.autoApprove.saveFailed": "Não foi possível salvar a configuração de aprovação automática.",

  // Model picker details
  "model.preview.priceDisclaimer": "A cobrança real pode variar conforme o provedor escolhido.",
  "model.preview.byokBilling": "Normalmente cobrado na sua conta do provedor.",

  // Session transcript export
  "session.export.success": "Transcrição da sessão exportada como Markdown.",
  "session.export.error": "Falha ao exportar a transcrição da sessão",

  // Session recap
  "session.recap.label": "Resumo",
  "session.recap.generating": "Resumindo de onde você parou…",
  "session.recap.dismiss": "Descartar",

  // Side question (/btw)
  "session.btw.description": "Faça uma pergunta paralela sem adicioná-la à conversa",
  "session.btw.generating": "Pensando…",
  "session.btw.empty": "Nenhuma resposta foi retornada.",
  "session.btw.copy": "Copiar resposta",
  "session.btw.dismiss": "Descartar",

  // The move to Kilo v2: shared by `kilo migrate` and the welcome screens.
  "migration.warning.clients":
    "Não abra o Kilo v1 nem nenhum outro app do Kilo (VS Code, Kilo Desktop, JetBrains, outro terminal) até a migração terminar.",
  "migration.warning.update":
    "Atualize seus outros apps do Kilo: assim que a migração começar, os apps do Kilo v1 param de funcionar nesta máquina.",
  "migration.warning.leftInBackup": "As sessões que você deixar para trás ficarão apenas no backup.",
  "migration.warning.leftLost": "Sem backup, talvez não seja possível recuperar as sessões que você deixar para trás.",
  "migration.warning.worktrees":
    "Worktrees do Agent Manager que perdem a conversa de uma sessão deixada para trás: {{count}}. Os arquivos delas continuam.",
  "migration.warning.noBackup": "Sem backup, você não poderá voltar ao Kilo v1.",
  "migration.restore.backup": "Para voltar ao Kilo v1, siga as etapas em {{readme}} ou em {{url}}.",
  "migration.restore.web": "Para voltar ao Kilo v1, siga as etapas em {{url}}.",
  "migration.step.backing_up": "Fazendo backup",
  "migration.step.restarting": "Reiniciando o servidor do Kilo",
  "migration.step.converting": "Convertendo sessões",
  "migration.step.cleaning": "Limpando",
  "migration.failed": "A migração para o Kilo v2 parou na etapa \"{{step}}\": {{message}}",
  "migration.notResumable": "Esta falha não pode ser retomada.",
  "migration.done": "Esta máquina foi migrada para o Kilo v2.",
  "migration.report.sessions":
    "Sessões migradas: {{moved}} · deixadas para trás: {{left}} · ignoradas: {{skipped}}",
  "migration.report.skipped": "{{session}} ignorada: {{reason}}",
  "migration.report.backup": "Backup: {{path}} ({{size}})",
  "migration.report.noBackup": "Nenhum backup foi feito.",
  "migration.items.converted": "Convertidos: {{items}}",
  "migration.items.carried": "Mantidos como estão: {{items}}",
  "migration.items.dropped": "Não trazidos, deixados onde estão: {{items}}",
  "migration.items.excluded": "Deixados de fora: {{items}}",
  "migration.items.failed": "Com falha: {{items}}",
  "migration.report.worktrees": "Worktrees do Agent Manager cujas sessões não foram migradas (os arquivos continuam):",
  "migration.report.worktree": "{{name}} ({{path}}), sessões não migradas: {{count}}",
  "migration.kept.v2ValueKept": "Mantido no Kilo v1, porque o Kilo v2 já tinha um valor diferente: {{items}}",
  "migration.elsewhere": "A migração para o Kilo v2 está em andamento em outra versão do Kilo. Abra o Kilo dessa versão para concluí-la.",
  "migration.backup.damaged": "O backup em {{path}} está danificado: alguns arquivos estão faltando ou não correspondem ao backup.json.",
  "migration.backup.files": "Faltando ou danificados: {{files}}",
  "migration.backup.outdated": "Seus dados do Kilo v1 mudaram depois do backup de {{date}}.",
  "migration.backup.updated": "Conversas atualizadas desde então: {{count}}",
  "migration.backup.outdatedWhy": "Isso costuma acontecer sem nenhuma mudança real, por exemplo depois de abrir ou fechar o Kilo v1.",
  "migration.backup.wrong": "O backup em {{path}} é de outro armazenamento de sessões ({{found}}, não {{expected}}). A migração parou para não migrar os dados errados.",
  "migration.backup.choice.new": "Fazer um novo backup (recomendado). A pasta antiga é deixada de lado, não excluída.",
  "migration.backup.choice.retry": "Vou corrigir e tentar de novo",
  "migration.backup.choice.none": "Continuar sem backup. Você não poderá voltar ao Kilo v1, e o Kilo não remove nenhum arquivo do Kilo v1 depois da migração.",
  "migration.backup.choice.keep": "Manter o backup antigo. Todas as suas conversas atuais ainda são migradas; só uma restauração traria de volta o estado anterior.",
  "migration.report.backupDeclined": "Você escolheu continuar sem backup depois que ele foi encontrado danificado.",
  "migration.report.backupOutdated": "Você escolheu manter um backup feito antes das suas últimas alterações.",
  "migration.report.backupAside": "O backup danificado foi deixado de lado em {{path}}.",

  // `kilo migrate`
  "cli.migrate.description":
    "Migra os dados do Kilo v1 desta máquina para o Kilo v2 pelo servidor do Kilo, com as mesmas opções das telas de boas-vindas",
  "cli.migrate.flag.sessions":
    "Sessões a trazer: all, none ou as sessões usadas em um período recente, como 14d, 2w, 36h, ou desde uma data como 2026-10-27",
  "cli.migrate.flag.backup": "Faz backup dos dados do Kilo v1 antes; --no-backup não faz backup",
  "cli.migrate.flag.yes": "Confirma sem perguntar; requer --sessions e --backup ou --no-backup",
  "cli.migrate.noData": "Esta máquina não tem dados do Kilo v1 para migrar.",
  "cli.migrate.found.title": "Dados do Kilo v1 nesta máquina",
  "cli.migrate.found.sessions": "Sessões: {{count}}, de {{oldest}} a {{newest}} ({{size}})",
  "cli.migrate.found.noSessions": "Sessões: nenhuma",
  "cli.migrate.found.carry": "Configurações e habilidades são mantidas como estão.",
  "cli.migrate.found.convert": "A converter: {{items}}",
  "cli.migrate.ask.sessions": "Quais sessões o Kilo v2 deve trazer?",
  "cli.migrate.ask.sessions.all": "Todas as sessões ({{count}})",
  "cli.migrate.ask.sessions.twoWeeks": "Sessões usadas nas últimas 2 semanas ({{count}})",
  "cli.migrate.ask.sessions.month": "Sessões usadas nos últimos 30 dias ({{count}})",
  "cli.migrate.ask.sessions.period": "Outro período…",
  "cli.migrate.ask.sessions.none": "Nenhuma sessão",
  "cli.migrate.ask.period": "Período: uma duração como 14d, 2w ou 36h, ou uma data como 2026-10-27",
  "cli.migrate.ask.backup": "Fazer backup dos seus dados do Kilo v1 antes? São necessários {{size}}, e há {{free}} livres.",
  "cli.migrate.ask.ready": "Pronto para migrar esta máquina para o Kilo v2?",
  "cli.migrate.ask.resume": "Retomar a migração?",
  "cli.migrate.notReady": "Nada foi alterado. Execute {{command}} quando estiver pronto.",
  "cli.migrate.needsTerminal":
    "{{command}} precisa de um terminal para fazer as perguntas. Sem um, passe --yes com --sessions e --backup ou --no-backup.",
  "cli.migrate.needsSessions": "--yes requer --sessions: all, none ou um período como 14d.",
  "cli.migrate.needsBackup": "--yes requer --backup ou --no-backup.",
  "cli.migrate.invalidPeriod":
    "Valor de --sessions inválido \"{{value}}\": use all, none, uma duração como 14d, 2w ou 36h, ou uma data passada como 2026-10-27.",
  "cli.migrate.started": "A migração para o Kilo v2 foi iniciada.",
  "cli.migrate.running": "A migração para o Kilo v2 já está em andamento. Acompanhando por aqui.",
  "cli.migrate.resuming": "Retomando a migração para o Kilo v2.",
  "cli.migrate.progress.bytes": "{{step}}: {{percent}}% ({{done}} de {{total}})",
  "cli.migrate.progress.sessions": "{{step}}: {{done}} / {{total}}",
  "cli.migrate.progress.step": "{{step}}…",
  "cli.migrate.resume.hint": "Execute {{command}} para retomá-la, ou {{yes}} para retomar sem perguntar.",
  "cli.migrate.ask.backupChoice": "O que a migração deve fazer?",
  "cli.migrate.backupChoice.hint": "Execute {{command}} em um terminal para escolher.",
  "cli.migrate.error.invalidChoice": "O servidor do Kilo recusou as opções: {{message}}",
  "cli.migrate.error.space":
    "Não há espaço livre suficiente em disco para o backup: são necessários {{required}}, e há {{available}} livres.",
  "cli.migrate.error.running":
    "Feche estes programas, que estão com o armazenamento de sessões do Kilo v1 aberto, e execute {{command}} novamente:",
  "cli.migrate.error.unavailable":
    "O servidor do Kilo não responde à migração para o Kilo v2. Verifique se ele executa esta versão do Kilo e tente novamente.",
  "cli.migrate.error.lost":
    "A conexão com o servidor do Kilo foi perdida. A migração continua sempre que um servidor do Kilo estiver em execução; execute {{command}} para ver em que ponto ela está.",
  "cli.migrate.error.failed": "O servidor do Kilo não conseguiu concluir: {{message}}",
  // The TUI's move to Kilo v2 (the welcome, progress and report screens).
  "tui.migration.title": "Boas-vindas ao Kilo v2",
  "tui.migration.intro":
    "O Kilo v2 encontrou dados do Kilo v1 nesta máquina. O Kilo os migra uma única vez, depois que você confirmar, e só atende à migração até ela terminar.",
  "tui.migration.checking": "Verificando em que ponto está a migração…",
  "tui.migration.waiting": "Outra janela do Kilo está preparando a migração. Esta janela a acompanha.",
  "tui.migration.away": "Aguardando o servidor do Kilo…",
  "tui.migration.backup.yes": "Fazer backup antes",
  "tui.migration.backup.no": "Não fazer backup",
  "tui.migration.start": "Iniciar a migração",
  "tui.migration.notReady": "Ainda não, sair do Kilo",
  "tui.migration.running": "Migrando esta máquina para o Kilo v2",
  "tui.migration.quitHint": "Se você sair, a migração continua na próxima vez que um servidor do Kilo for executado.",
  "tui.migration.resume": "Retomar a migração",
  "tui.migration.quit": "Sair do Kilo",
  "tui.migration.continue": "Continuar para o Kilo",
  "tui.migration.error.running":
    "Feche estes programas, que estão com o armazenamento de sessões do Kilo v1 aberto, e tente novamente:",
  "tui.migration.error.lost": "Não foi possível acessar o servidor do Kilo. Tente novamente.",
  "tui.migration.hint": "↑↓ escolher · enter confirmar · esc voltar · ctrl+c sair",
  "tui.migration.hint.continue": "enter continuar · ctrl+c sair",
  // VS Code while the move to Kilo v2 is pending: the sidebar welcome card, and the editor panels pointing to it.
  "vscode.migration.panel": "Conclua a migração para o Kilo v2 na barra lateral do Kilo.",
  "vscode.migration.back": "Voltar",
  "vscode.migration.notReady": "Ainda não",
  "vscode.migration.notReady.note": "Nada foi alterado. Inicie a migração aqui quando estiver pronto.",
}
