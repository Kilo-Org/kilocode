export const dict = {
  "settings.aboutKiloCode.sessionSync.title": "Синхронизировать сеансы с Kilo Cloud",
  "settings.aboutKiloCode.sessionSync.description":
    "Сохраняйте резервные копии разговоров, просматривайте их на телефоне или продолжайте работу с Cloud Agent. Включите управление Remote, чтобы работать в активном сеансе на компьютере с телефона или из браузера.",
  "settings.aboutKiloCode.sessionSync.off":
    "Новые сеансы и изменения на этом устройстве не будут синхронизироваться с Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.unavailable": "Недоступно",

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

  // Review settings
  "settings.review.model.title": "Модель для код-ревью",
  "settings.review.model.description":
    "Модель, используемая субагентами /review. Переопределяет настройки репозитория; по умолчанию используется модель активной сессии.",
  "settings.review.model.default": "Модель активной сессии",
  "settings.review.autoModel.title": "Модель для авторевью",
  "settings.review.autoModel.description":
    "Модель, используемая субагентами /autoreview. По умолчанию используется быстрая/малая модель среды.",
  "settings.review.autoModel.default": "Быстрая / малая модель (авто)",
  "settings.review.parallelism.title": "Параллельность агентов ревью",
  "settings.review.parallelism.description":
    "Максимум параллельных субагентов для /review и /autoreview (1–64). Переопределяет настройки репозитория; по умолчанию 16.",
  "settings.review.parallelism.default": "Конфиг / по умолчанию (16)",
  "settings.review.parallelism.invalid": "Введите целое число от 1 до 64",
  "settings.review.saveFailed": "Не удалось сохранить модель ревью",

  // Review change graph panel
  "review.graph.title": "Граф ревью",
  "review.graph.toggle": "Переключить граф ревью",
  "review.graph.empty": "Для этой сессии ещё нет графа ревью. Запустите /review, чтобы его создать.",
  "review.graph.close": "Закрыть",
  "review.graph.model.command": "Настроить модели ревью",
  "review.graph.parallelism.command": "Настроить параллельность ревью",
  "review.graph.settings.title": "Настройки ревью и авторевью",
  "review.graph.settings.loadFailed": "Не удалось загрузить настройки ревью",
  "review.graph.settings.saveFailed": "Не удалось сохранить настройки ревью",
  "review.graph.settings.enableAuto": "Включить авторевью",
  "review.graph.settings.disableAuto": "Отключить авторевью",
  "review.graph.settings.enabled": "Сейчас включено",
  "review.graph.settings.disabled": "Сейчас отключено",
  "review.graph.settings.autoEnabled": "Авторевью включено",
  "review.graph.settings.autoDisabled": "Авторевью отключено",
  "review.graph.settings.defaultCategory": "По умолчанию",
  "review.graph.settings.defaultOption": "По умолчанию ({{fallback}})",
  "review.graph.settings.selectReview": "Выбрать модель для код-ревью",
  "review.graph.settings.selectAuto": "Выбрать модель для авторевью",
  "review.graph.settings.selectParallelism": "Выбрать параллельность агентов ревью",
  "review.graph.settings.parallelismCustom": "Своё значение…",
  "review.graph.settings.parallelismCustomDesc": "Введите число от 1 до 64",
  "review.graph.settings.parallelismPrompt": "Макс. параллельных агентов ревью (1–64)",
  "review.graph.settings.parallelismSet": "Параллельность агентов ревью: {{label}}",
  "review.graph.settings.parallelismValue": "Макс. {{count}} параллельно",
  "review.graph.settings.reviewModelSet": "Модель код-ревью: {{label}}",
  "review.graph.settings.autoModelSet": "Модель авторевью: {{label}}",
  "review.graph.cancel.command": "Отменить ревью",
  "review.graph.cancel.cancelled": "Отмена ревью…",
  "review.graph.cancel.failed": "Не удалось отменить ревью",
  "review.graph.status.preparing": "Идёт ревью…",
  "review.graph.status.running": "Идёт ревью ({{completed}}/{{total}})…",
  "review.graph.status.escCancel": "esc отмена",
  "review.graph.status.escConfirm": "esc ещё раз для отмены ревью",
  "review.graph.sidebar.title": "Пакеты ревью ({{completed}}/{{total}})",
  "review.graph.sidebar.more": "+{{count}} ещё",
  "review.graph.nav.down": "Следующий пакет ревью",
  "review.graph.nav.up": "Предыдущий пакет ревью",
  "review.graph.nav.toggle": "Развернуть или свернуть пакет ревью",
  "review.graph.nav.toggleAll": "Развернуть или свернуть все пакеты ревью",
  "review.graph.nav.fullscreen": "Переключить полноэкранный режим графа ревью",
  "review.graph.footer": "j/k выбор · Enter раскрыть · a все · f полный экран · q закрыть",
  "review.graph.footerActive": "j/k выбор · Enter раскрыть · a все · f полный экран · c отмена · q закрыть",
  "review.graph.callers.more": "+{{count}} ещё внешних вызовов",
  "review.graph.sidebar.echo": "повтор",
  "review.graph.batch.files.one": "{{count}} файл",
  "review.graph.batch.files.few": "{{count}} файла",
  "review.graph.batch.files.many": "{{count}} файлов",
  "review.graph.batch.files.other": "{{count}} файлов",
  "review.graph.batch.hunks.one": "{{count}} фрагмент",
  "review.graph.batch.hunks.few": "{{count}} фрагмента",
  "review.graph.batch.hunks.many": "{{count}} фрагментов",
  "review.graph.batch.hunks.other": "{{count}} фрагментов",
  "review.graph.batch.callers.one": "{{count}} вызов",
  "review.graph.batch.callers.few": "{{count}} вызова",
  "review.graph.batch.callers.many": "{{count}} вызовов",
  "review.graph.batch.callers.other": "{{count}} вызовов",
  "review.graph.batch.findings.one": "{{count}} замечание",
  "review.graph.batch.findings.few": "{{count}} замечания",
  "review.graph.batch.findings.many": "{{count}} замечаний",
  "review.graph.batch.findings.other": "{{count}} замечаний",
  "review.graph.batch.pureEcho": "[ТОЛЬКО-ПОВТОРЫ]",
  "review.graph.hunk.echo": "[повтор x{{count}}]",
  "review.graph.caller.entry": "вызов {{file}}:{{line}} [{{symbol}}]",
}
