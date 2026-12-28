export const dict = {
  "agentManager.worker.mode": "Агент Swarm",
  "agentManager.worker.add": "Добавить агента Swarm…",
  "agentManager.worker.new": "Новый агент Swarm…",
  "agentManager.worker.start": "Запустить агента Swarm",
  "agentManager.worker.joins": "Родительская сессия:",
  "agentManager.worker.choose": "Выберите родительскую сессию",
  "agentManager.worker.unavailable": "Сессия недоступна",
  "agentManager.worker.hint": "Использует общую доску и блокнот, не прерывая родительскую сессию.",
  "session.model.connecting": "Подключение к модели…",
  "session.model.switch": "Сменить модель…",
  "session.provider.unavailable": "Провайдер временно недоступен",
  "session.retry.countdown": "Повторная попытка через {{seconds}} с",
  "session.model.connectionFailed": "Kilo не удалось подключиться к модели {{model}}.",
  "session.model.unavailable":
    "Kilo не удалось подключиться к модели {{model}}. Повторите попытку или выберите другую модель.",

  "settings.aboutKiloCode.sessionSync.title": "Синхронизировать сеансы с Kilo Cloud",
  "settings.aboutKiloCode.sessionSync.description":
    "Сохраняйте резервные копии разговоров, просматривайте их на телефоне или продолжайте работу с Cloud Agent. Включите управление Remote, чтобы работать в активном сеансе на компьютере с телефона или из браузера.",
  "settings.aboutKiloCode.sessionSync.yourPreference": "Ваш выбор",
  "settings.aboutKiloCode.sessionSync.off":
    "Новые сеансы и изменения на этом устройстве не будут синхронизироваться с Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.unavailable": "Недоступно",
  "settings.aboutKiloCode.sessionSync.orgDenied":
    "Для организации «{{organization}}» синхронизация отключена. Ваша организация не разрешает синхронизировать локальные сеансы с Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.orgDeniedUnnamed":
    "Ваша организация не разрешает синхронизировать локальные сеансы с Kilo Cloud.",

  // Kilo Gateway provider translations
  "provider.connect.kiloGateway.byok.prefix": "Для получения дополнительной статистики использования используйте ",
  "provider.connect.kiloGateway.byok.link": "BYOK через Kilo's Gateway",
  "provider.connect.kiloGateway.byok.suffix": ".",

  // Provider settings translations
  "settings.providers.group.recommended": "Рекомендуемые",
  "settings.providers.note.kilo": "Доступ к 500+ моделям ИИ",
  "settings.providers.note.opencode": "Подобранные модели, включая Claude, GPT, Gemini и другие",
  "settings.providers.note.anthropic": "Прямой доступ к моделям Claude, включая Pro и Max",
  "settings.providers.note.deepseek": "Модели DeepSeek для задач рассуждения и программирования",
  "settings.providers.note.copilot": "Модели Claude для помощи в программировании",
  "settings.providers.note.openai": "Модели GPT и Codex с API-ключом или входом через ChatGPT",
  "settings.providers.note.google": "Модели Gemini для быстрых структурированных ответов",
  "settings.providers.note.openrouter": "Доступ ко всем поддерживаемым моделям через одного провайдера",
  "settings.providers.note.vercel": "Единый доступ к AI-моделям с умной маршрутизацией",

  // Reasoning block label
  "ui.reasoning.label": "Рассуждение",

  // Marketplace
  "marketplace.card.installed": "Установлено",
  "marketplace.card.install": "Установить",
  "marketplace.card.remove": "Удалить",
  "marketplace.card.removeScope": "Удалить ({{scope}})",
  "marketplace.card.showMore": "Показать больше",
  "marketplace.card.showLess": "Показать меньше",
  "marketplace.install.title": "Установка {{name}}",
  "marketplace.install.scope": "Область",
  "marketplace.install.scope.project": "Проект",
  "marketplace.install.scope.global": "Глобально",
  "marketplace.install.scope.project.description":
    "Только этот проект. Установленные файлы можно добавить в систему контроля версий и предоставить команде.",
  "marketplace.install.scope.global.description":
    "Все проекты на этом компьютере. Сохраняется в вашей пользовательской конфигурации.",
  "marketplace.install.destination": "Место установки",
  "marketplace.install.includedSkills": "Включённые навыки",
  "marketplace.install.about.mcp":
    "MCP-сервер предоставляет Kilo дополнительные инструменты для работы с внешними сервисами или локальными программами.",
  "marketplace.install.about.agent":
    "Агент добавляет многократно используемую роль с собственными инструкциями и разрешениями.",
  "marketplace.install.about.skill":
    "Навык добавляет инструкции и ресурсы для определённых задач, которые Kilo может загрузить при необходимости.",
  "marketplace.install.mcp.warning":
    "MCP-серверы могут выполнять локальные команды или подключаться к внешним сервисам. Kilo запросит разрешение перед использованием их инструментов, если только ваши разрешения не допускают это автоматически.",
  "marketplace.install.project.warning":
    "Файлы проекта могут быть добавлены в систему контроля версий. Не храните здесь секреты, если только конфигурация не ссылается на переменную окружения.",
  "marketplace.install.learnMore": "Узнайте, как работает установка из Marketplace",
  "marketplace.install.learnMcp": "Подробнее о MCP",
  "marketplace.install.about.plugin":
    "Плагин добавляет в Kilo пользовательские инструменты и интеграции. Плагины выполняются с полными правами доступа.",
  "marketplace.install.plugin.warning":
    "Плагины выполняют код с полными правами доступа. Они могут читать и изменять ваши файлы, выполнять команды и получать доступ к вашим учётным данным и сети. Устанавливайте только те плагины, которым доверяете.",
  "marketplace.intro":
    "Устанавливайте многократно используемых агентов, навыки, инструменты MCP и плагины для одного или всех проектов.",
  "marketplace.intro.learnMore": "О Marketplace",
  "marketplace.install.prerequisites": "Предварительные требования",
  "marketplace.install.installing": "Установка...",
  "marketplace.install.cancel": "Отмена",
  "marketplace.install.success": "Успешно установлено!",
  "marketplace.install.failed": "Сбой установки",
  "marketplace.install.done": "Готово",
  "marketplace.install.close": "Закрыть",
  "marketplace.install.mcp.signIn.message":
    "{{name}} установлен, но требуется вход, прежде чем его инструменты можно будет использовать.",
  "marketplace.install.mcp.signIn.button": "Войти",
  "marketplace.install.mcp.signIn.waiting": "Ожидание входа через браузер…",
  "marketplace.install.mcp.signIn.cancel": "Отмена",
  "marketplace.install.mcp.signIn.skip": "Позже",
  "marketplace.install.mcp.signIn.success": "Вход в {{name}} выполнен.",
  "marketplace.install.mcp.signIn.failed": "Не удалось войти в {{name}}.",
  "marketplace.remove.title": "Удалить {{name}}?",
  "marketplace.remove.confirm":
    "Вы уверены, что хотите удалить этот {{type}}? Это удалит его из вашей конфигурации ({{scope}}).",
  "marketplace.remove.cancel": "Отмена",
  "marketplace.remove.mcp.skills":
    "Также будут удалены сопутствующие навыки, принадлежащие этой установке. Независимо установленные навыки сохранятся.",
  "marketplace.remove.confirm.button": "Удалить",
  "marketplace.search": "Поиск...",
  "marketplace.filter.all": "Все элементы",
  "marketplace.filter.notInstalled": "Не установлено",
  "marketplace.filter.relevant": "Подходящие для моего рабочего пространства",
  "marketplace.empty": "Элементы не найдены",
  "marketplace.empty.relevant": "Для этого рабочего пространства не найдено подходящих элементов маркетплейса.",
  "marketplace.badge.mcpServer": "MCP-сервер",
  "marketplace.badge.skills": "Включает навыки",
  "marketplace.card.by": "от {{author}}",
  "marketplace.install.method": "Способ установки",
  "marketplace.install.parameters": "Параметры",
  "marketplace.install.optional": "(необязательно)",
  "marketplace.scope.project": "проект",
  "marketplace.scope.global": "глобально",
  "marketplace.remove.type.mcp": "MCP-сервер",
  "marketplace.remove.type.plugin": "плагин",
  "marketplace.remove.type.skill": "навык",
  "marketplace.remove.type.agent": "агент",
  "marketplace.remove.failed": "Не удалось удалить {{name}}",
  "marketplace.install": "Установить",
  "marketplace.filter.installed": "Установлено",
  "marketplace.error.dismiss": "Закрыть",
  "marketplace.warning.busyOne": "Один сеанс выполняется и будет прерван",
  "marketplace.warning.busyMany": "Несколько сеансов выполняются и будут прерваны",
  "marketplace.warning.installAnyway": "Установить в любом случае",
  "marketplace.warning.cancel": "Отмена",
  "marketplace.contribute.prompt": "Не хватает навыка, агента, MCP-сервера или плагина?",
  "marketplace.contribute.cta": "Внести вклад на GitHub",
  "marketplace.migration.notice":
    "Режимы заменены агентами. Если вы ранее устанавливали режимы из магазина, удалите их и переустановите как агенты, чтобы перейти на новый формат.",

  // Plan follow-up question shown after plan_exit
  "plan.followup.header": "Реализовать",
  "plan.followup.question": "Готовы реализовать?",
  "plan.followup.answer.newSession": "Начать новую сессию",
  "plan.followup.answer.newSession.description": "Реализовать в новой сессии с чистым контекстом",
  "plan.followup.answer.continue": "Продолжить здесь",
  "plan.followup.answer.continue.description": "Реализовать план в этой сессии",
  "plan.followup.answer.keepRefining": "Продолжить уточнение",
  "plan.followup.answer.keepRefining.description": "Продолжить планирование без реализации пока что",

  // Slow-repo snapshot prompt
  "snapshot.slowRepo.header": "Снимок выполняется медленно",
  "snapshot.slowRepo.question":
    "Инициализация системы снимков занимает много времени, вероятно, из-за размера репозитория.\n\nОтключить снимки для этого репозитория?",
  "snapshot.slowRepo.answer.continue": "Продолжить со снимками",
  "snapshot.slowRepo.answer.continue.description":
    "Подождите, пока снимок не завершится. Последующие ходы выполняются быстро после создания первоначального снимка.",
  "snapshot.slowRepo.answer.disable": "Отключить для этого проекта",
  "snapshot.slowRepo.answer.disable.description":
    "Выключите снимки Kilo для этого проекта. Вы потеряете отмену/повтор изменений Kilo, но git по-прежнему отслеживает всё.",

  // Edit-tool header and shell-tool section labels
  "ui.messagePart.openInDiffViewer": "Открыть в просмотре различий",
  "ui.messagePart.openInEditor": "Открыть в редакторе",

  // Message feedback (thumbs up/down per assistant response)
  "ui.message.feedback.helpful": "Это было полезно",
  "ui.message.feedback.notHelpful": "Это было бесполезно",
  "ui.message.feedback.clearRating": "Очистить оценку",
  // Chart tool card
  "ui.tool.chart": "Диаграмма",
  "ui.tool.chart.invalid": "Недопустимая конфигурация диаграммы — должны быть указаны тип и данные",
  "ui.tool.chart.failed": "Не удалось отобразить диаграмму",
  // Browser tools: backend, observation, sensitive steps and origin grants.
  "browser.command.title": "Настройки браузера",
  "browser.command.starting": "Kilo ещё запускается. Повторите попытку через мгновение.",
  "browser.command.description": "Показать бэкенд браузера, его доступность и разрешения для источников",
  "browser.command.backend": "Бэкенд",
  "browser.command.observation": "Наблюдение",
  "browser.command.sensitive": "Чувствительные шаги",
  "browser.command.grants": "Разрешения для источников",
  "browser.backend.playwright": "Встроенный браузер (Playwright)",
  "browser.backend.extension": "Расширение браузера Kilo",
  "browser.backend.off": "Выключено",
  "browser.backend.offHint": "Скрыть браузерные инструменты от агентов",
  "browser.observation.full": "Полный снимок",
  "browser.observation.diff": "Только изменения",
  "browser.observation.none": "Только статус",
  "browser.sensitive.allowed": "выполнять без запроса",
  "browser.sensitive.asks": "спросить человека",
  "browser.grants.title": "Разрешения браузера для источников",
  "browser.grants.none": "Правил для источников пока нет",
  "browser.grants.all": "все источники разрешены",
  "browser.grants.everyOriginAsk": "все источники → спросить",
  "browser.grants.everyOriginDeny": "все источники → запретить",
  "browser.grants.editHint":
    "Измените правила в настройках Kilo Code, на вкладке «Веб-инструменты», в разделе «Разрешения сайтов».",
  "browser.state.ready": "готов",
  "browser.state.unavailable": "недоступен",
  "browser.state.readyHint": "Профиль Chromium, принадлежащий Kilo, запускается при первом вызове браузера",
  "browser.state.extensionHint": "Подключите расширение браузера Kilo, чтобы управлять своим браузером",
  "browser.command.usage":
    "Используйте /browser для настроек, /browser share, чтобы передать этой сессии активную вкладку, или /browser adopt, чтобы повторно использовать последнюю завершённую группу вкладок.",
  // Browser permission prompt: one class on one origin, or one sensitive step.
  "browser.permission.read.title": "Читать страницы на {{origin}}",
  "browser.permission.act.title": "Нажимать и вводить текст на {{origin}}",
  "browser.permission.navigate.title": "Открывать страницы на {{origin}}",
  "browser.permission.read.detail": "Одобрение позволяет этой сессии читать страницы на {{origin}} до её завершения.",
  "browser.permission.act.detail":
    "Одобрение позволяет этой сессии нажимать, вводить текст и запускать скрипты страницы на {{origin}} до её завершения.",
  "browser.permission.navigate.detail":
    "Одобрение позволяет этой сессии открывать страницы на {{origin}} до её завершения.",
  "browser.permission.frame": "Этот источник — фрейм внутри страницы, а не сама страница.",
  "browser.permission.sensitive.title": "Чувствительный шаг браузера на {{origin}}",
  "browser.permission.sensitive.reason": "Причина: {{reason}}",
  "browser.permission.sensitive.once":
    "Одобрить этот шаг может только человек. Одобрение распространяется только на этот один шаг.",
  // `/browser share` and `/browser adopt`.
  "browser.share.title": "Поделиться активной вкладкой браузера",
  "browser.share.description": "Переместить активную вкладку браузера в группу вкладок этой сессии",
  "browser.share.done": "Активная вкладка теперь в группе вкладок этой сессии.",
  "browser.adopt.title": "Повторно использовать завершённую группу вкладок",
  "browser.adopt.description": "Передать этой сессии последнюю завершённую группу вкладок Kilo",
  "browser.adopt.done": "Эта сессия теперь использует последнюю завершённую группу вкладок.",
  "browser.adopt.none": "Нет завершённой группы вкладок для повторного использования.",
  "browser.adopt.kept": "У этой сессии уже есть свои вкладки, и они сохраняются.",
  "browser.adopt.unconfirmed":
    "Браузеру предложено повторно использовать последнюю завершённую группу вкладок. Обновите расширение браузера Kilo, чтобы узнать, сделал ли он это.",
  "browser.control.notExtension":
    "Для обмена вкладками и их повторного использования нужно расширение браузера Kilo. Выберите его в /browser.",
  "browser.control.organizationOff": "Ваша организация отключила управление браузером в Kilo.",
  // Notices for a browser call the user has to act on.
  "browser.notice.unavailableTitle": "Браузер недоступен",
  "browser.notice.outdatedTitle": "Расширение браузера устарело",
  "browser.notice.stopped":
    "Вы остановили браузер для этой сессии. Выполните /browser adopt, чтобы вернуть ей вкладки.",
  "browser.notice.extension":
    "Расширение браузера Kilo подключено в {{browser}}. Использовать свой браузер для инструментов браузера вместо встроенного?",
  "browser.notice.switch": "Использовать мой браузер",
  "settings.browser.status.extension.waiting": "Ожидание расширения браузера",
  "settings.browser.origins.saved.title": "Разрешено в чатах",
  "settings.browser.origins.saved.description":
    "Сайты, которые вы разрешили в чате кнопкой «Разрешить всегда», для этой рабочей области. Они действуют поверх правил выше.",
  "settings.browser.origins.saved.empty": "В чатах пока не разрешено ни одного сайта.",
  "settings.browser.origins.saved.failed": "Сохранённые разрешения недоступны",
  "settings.browser.origins.saved.revoke": "Отозвать",
  "ui.permission.reason": "Причина: {{reason}}",

  // Auto-approve toggle for the TUI (`/auto-approve`, Ctrl+Alt+A).
  "tui.autoApprove.title": "Переключить автоодобрение",
  "tui.autoApprove.description": "Автоматически одобрять запросы разрешений для каждого клиента и запоминать эту настройку",
  "tui.autoApprove.enabled": "Автоодобрение включено. Запросы разрешений одобряются автоматически.",
  "tui.autoApprove.disabled": "Автоодобрение отключено.",
  "tui.autoApprove.projectDisabled": "Автоодобрение отключено в конфигурации этого проекта.",
  "tui.autoApprove.saveFailed": "Не удалось сохранить настройку автоодобрения.",

  // Model picker details
  "model.preview.priceDisclaimer": "Фактическая стоимость может отличаться в зависимости от выбранного провайдера.",
  "model.preview.byokBilling": "Обычно оплата взимается через ваш аккаунт у провайдера.",

  // Session transcript export
  "session.export.success": "Запись сеанса экспортирована в формате Markdown.",
  "session.export.error": "Не удалось экспортировать запись сеанса",

  // Session recap
  "session.recap.label": "Сводка",
  "session.recap.generating": "Подводим итог, на чём вы остановились…",
  "session.recap.dismiss": "Закрыть",

  // Side question (/btw)
  "session.btw.description": "Задать побочный вопрос, не добавляя его в беседу",
  "session.btw.generating": "Думаю…",
  "session.btw.empty": "Ответ не получен.",
  "session.btw.copy": "Копировать ответ",
  "session.btw.dismiss": "Закрыть",

  // The move to Kilo v2: shared by `kilo migrate` and the welcome screens.
  "migration.warning.clients":
    "Не запускайте Kilo v1 и другие приложения Kilo (VS Code, Kilo Desktop, JetBrains, другой терминал), пока переход не завершится.",
  "migration.warning.update":
    "Обновите другие приложения Kilo: после начала перехода приложения Kilo v1 перестанут работать на этом компьютере.",
  "migration.warning.leftInBackup": "Сеансы, которые вы не перенесёте, останутся только в резервной копии.",
  "migration.warning.leftLost":
    "Без резервной копии сеансы, которые вы не перенесёте, возможно, не удастся восстановить.",
  "migration.warning.worktrees":
    "Worktree в Agent Manager, которые потеряют разговор из неперенесённого сеанса: {{count}}. Их файлы останутся.",
  "migration.warning.noBackup": "Без резервной копии вернуться к Kilo v1 будет невозможно.",
  "migration.restore.backup": "Чтобы вернуться к Kilo v1, выполните шаги из {{readme}} или по адресу {{url}}.",
  "migration.restore.web": "Чтобы вернуться к Kilo v1, выполните шаги по адресу {{url}}.",
  "migration.step.backing_up": "Резервное копирование",
  "migration.step.restarting": "Перезапуск сервера Kilo",
  "migration.step.converting": "Преобразование сеансов",
  "migration.step.cleaning": "Очистка",
  "migration.failed": "Переход на Kilo v2 остановлен на шаге \"{{step}}\": {{message}}",
  "migration.notResumable": "После этой ошибки возобновление невозможно.",
  "migration.done": "Этот компьютер переведён на Kilo v2.",
  "migration.report.sessions": "Перенесено сеансов: {{moved}} · оставлено: {{left}} · пропущено: {{skipped}}",
  "migration.report.skipped": "Пропущен сеанс {{session}}: {{reason}}",
  "migration.report.backup": "Резервная копия: {{path}} ({{size}})",
  "migration.report.noBackup": "Резервная копия не создана.",
  "migration.items.converted": "Преобразовано: {{items}}",
  "migration.items.carried": "Перенесено без изменений: {{items}}",
  "migration.items.dropped": "Не перенесено, оставлено на месте: {{items}}",
  "migration.items.excluded": "Исключено: {{items}}",
  "migration.items.failed": "Ошибка: {{items}}",
  "migration.report.worktrees": "Worktree в Agent Manager, сеансы которых не перенесены (файлы остаются):",
  "migration.report.worktree": "{{name}} ({{path}}), не перенесено сеансов: {{count}}",
  "migration.kept.v2ValueKept": "Оставлено в Kilo v1, потому что в Kilo v2 уже было другое значение: {{items}}",
  "migration.elsewhere": "Перенос в Kilo v2 выполняется в другой сборке Kilo. Откройте Kilo из этой сборки, чтобы завершить его.",
  "migration.backup.damaged": "Резервная копия в {{path}} повреждена: некоторые её файлы отсутствуют или не совпадают с backup.json.",
  "migration.backup.files": "Отсутствуют или повреждены: {{files}}",
  "migration.backup.outdated": "Ваши данные Kilo v1 изменились после резервной копии от {{date}}.",
  "migration.backup.updated": "Разговоров обновлено с тех пор: {{count}}",
  "migration.backup.outdatedWhy": "Это часто происходит без реальных изменений, например после того как вы открыли или закрыли Kilo v1.",
  "migration.backup.wrong": "Резервная копия в {{path}} сделана из другого хранилища сеансов ({{found}}, а не {{expected}}). Перенос остановлен, чтобы не перенести не те данные.",
  "migration.backup.choice.new": "Создать новую резервную копию (рекомендуется). Старая папка откладывается в сторону, а не удаляется.",
  "migration.backup.choice.retry": "Я исправлю это и повторю попытку",
  "migration.backup.choice.none": "Продолжить без резервной копии. Вернуться к Kilo v1 будет нельзя, и после переноса Kilo не удаляет файлы Kilo v1.",
  "migration.backup.choice.keep": "Оставить старую резервную копию. Все текущие разговоры всё равно будут перенесены; прежнее состояние вернёт только восстановление.",
  "migration.report.backupDeclined": "Вы решили продолжить без резервной копии после того, как она оказалась повреждена.",
  "migration.report.backupOutdated": "Вы решили оставить резервную копию, сделанную до ваших последних изменений.",
  "migration.report.backupAside": "Повреждённая резервная копия отложена в {{path}}.",

  // `kilo migrate`
  "cli.migrate.description":
    "Перенести данные Kilo v1 с этого компьютера в Kilo v2 через сервер Kilo с теми же вариантами, что и на экранах приветствия",
  "cli.migrate.flag.sessions":
    "Какие сеансы перенести: all, none или сеансы, использованные за недавний период, например 14d, 2w, 36h, либо начиная с даты, например 2026-10-27",
  "cli.migrate.flag.backup": "Сначала создать резервную копию данных Kilo v1; --no-backup отключает резервное копирование",
  "cli.migrate.flag.yes": "Подтвердить без вопросов; требуются --sessions и --backup или --no-backup",
  "cli.migrate.noData": "На этом компьютере нет данных Kilo v1 для переноса.",
  "cli.migrate.found.title": "Данные Kilo v1 на этом компьютере",
  "cli.migrate.found.sessions": "Сеансы: {{count}}, с {{oldest}} по {{newest}} ({{size}})",
  "cli.migrate.found.noSessions": "Сеансы: нет",
  "cli.migrate.found.carry": "Настройки и навыки переносятся без изменений.",
  "cli.migrate.found.convert": "Будет преобразовано: {{items}}",
  "cli.migrate.ask.sessions": "Какие сеансы перенести в Kilo v2?",
  "cli.migrate.ask.sessions.all": "Все сеансы ({{count}})",
  "cli.migrate.ask.sessions.twoWeeks": "Сеансы за последние 2 недели ({{count}})",
  "cli.migrate.ask.sessions.month": "Сеансы за последние 30 дней ({{count}})",
  "cli.migrate.ask.sessions.period": "Другой период…",
  "cli.migrate.ask.sessions.none": "Без сеансов",
  "cli.migrate.ask.period": "Период: длительность, например 14d, 2w или 36h, или дата, например 2026-10-27",
  "cli.migrate.ask.backup":
    "Сначала создать резервную копию данных Kilo v1? Потребуется {{size}}, свободно {{free}}.",
  "cli.migrate.ask.ready": "Перевести этот компьютер на Kilo v2?",
  "cli.migrate.ask.resume": "Возобновить переход?",
  "cli.migrate.notReady": "Ничего не изменено. Когда будете готовы, выполните {{command}}.",
  "cli.migrate.needsTerminal":
    "Для вопросов {{command}} нужен терминал. Без него передайте --yes вместе с --sessions и --backup или --no-backup.",
  "cli.migrate.needsSessions": "Для --yes требуется --sessions: all, none или период, например 14d.",
  "cli.migrate.needsBackup": "Для --yes требуется --backup или --no-backup.",
  "cli.migrate.invalidPeriod":
    "Недопустимое значение --sessions \"{{value}}\": укажите all, none, длительность, например 14d, 2w или 36h, или прошедшую дату, например 2026-10-27.",
  "cli.migrate.started": "Переход на Kilo v2 начат.",
  "cli.migrate.running": "Переход на Kilo v2 уже выполняется. Ход выполнения отображается здесь.",
  "cli.migrate.resuming": "Возобновление перехода на Kilo v2.",
  "cli.migrate.progress.bytes": "{{step}}: {{percent}}% ({{done}} из {{total}})",
  "cli.migrate.progress.sessions": "{{step}}: {{done}} / {{total}}",
  "cli.migrate.progress.step": "{{step}}…",
  "cli.migrate.resume.hint": "Выполните {{command}}, чтобы возобновить его, или {{yes}}, чтобы возобновить без вопросов.",
  "cli.migrate.ask.backupChoice": "Что делать с переносом?",
  "cli.migrate.backupChoice.hint": "Чтобы выбрать, запустите {{command}} в терминале.",
  "cli.migrate.error.invalidChoice": "Сервер Kilo отклонил выбранные варианты: {{message}}",
  "cli.migrate.error.space":
    "Недостаточно свободного места на диске для резервной копии: требуется {{required}}, свободно {{available}}.",
  "cli.migrate.error.running":
    "Закройте эти программы, в которых открыто хранилище сеансов Kilo v1, затем снова выполните {{command}}:",
  "cli.migrate.error.unavailable":
    "Сервер Kilo не отвечает на запрос перехода на Kilo v2. Убедитесь, что на нём работает эта версия Kilo, и повторите попытку.",
  "cli.migrate.error.lost":
    "Потеряно соединение с сервером Kilo. Переход продолжится, как только будет запущен сервер Kilo; выполните {{command}}, чтобы узнать его состояние.",
  "cli.migrate.error.failed": "Серверу Kilo не удалось это выполнить: {{message}}",
  // The TUI's move to Kilo v2 (the welcome, progress and report screens).
  "tui.migration.title": "Добро пожаловать в Kilo v2",
  "tui.migration.intro":
    "Kilo v2 обнаружил данные Kilo v1 на этом компьютере. Kilo перенесёт их один раз после вашего подтверждения и до завершения будет заниматься только переходом.",
  "tui.migration.checking": "Проверка состояния перехода…",
  "tui.migration.waiting": "Другое окно Kilo подготавливает переход. Это окно отслеживает его.",
  "tui.migration.away": "Ожидание сервера Kilo…",
  "tui.migration.backup.yes": "Сначала создать резервную копию",
  "tui.migration.backup.no": "Не создавать резервную копию",
  "tui.migration.start": "Начать переход",
  "tui.migration.notReady": "Не сейчас, выйти из Kilo",
  "tui.migration.running": "Перевод этого компьютера на Kilo v2",
  "tui.migration.quitHint": "Если выйти, переход продолжится при следующем запуске сервера Kilo.",
  "tui.migration.resume": "Возобновить переход",
  "tui.migration.quit": "Выйти из Kilo",
  "tui.migration.continue": "Продолжить в Kilo",
  "tui.migration.error.running":
    "Закройте эти программы, в которых открыто хранилище сеансов Kilo v1, затем повторите попытку:",
  "tui.migration.error.lost": "Не удалось связаться с сервером Kilo. Повторите попытку.",
  "tui.migration.hint": "↑↓ выбрать · enter подтвердить · esc назад · ctrl+c выйти",
  "tui.migration.hint.continue": "enter продолжить · ctrl+c выйти",
  // VS Code while the move to Kilo v2 is pending: the sidebar welcome card, and the editor panels pointing to it.
  "vscode.migration.panel": "Завершите переход на Kilo v2 на боковой панели Kilo.",
  "vscode.migration.back": "Назад",
  "vscode.migration.notReady": "Не сейчас",
  "vscode.migration.notReady.note": "Ничего не изменено. Когда будете готовы, начните переход здесь.",
}
