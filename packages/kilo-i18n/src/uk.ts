export const dict = {
  "agentManager.worker.mode": "Агент Swarm",
  "agentManager.worker.add": "Додати агента Swarm…",
  "agentManager.worker.new": "Новий агент Swarm…",
  "agentManager.worker.start": "Запустити агента Swarm",
  "agentManager.worker.joins": "Батьківська сесія:",
  "agentManager.worker.choose": "Виберіть батьківську сесію",
  "agentManager.worker.unavailable": "Сесія недоступна",
  "agentManager.worker.hint": "Використовує спільну дошку й блокнот, не перериваючи батьківську сесію.",
  "session.model.connecting": "Підключення до моделі…",
  "session.model.switch": "Змінити модель…",
  "session.provider.unavailable": "Постачальник тимчасово недоступний",
  "session.retry.countdown": "Повторна спроба через {{seconds}} с",
  "session.model.connectionFailed": "Kilo не вдалося підключитися до моделі {{model}}.",
  "session.model.unavailable":
    "Kilo не вдалося підключитися до моделі {{model}}. Повторіть спробу або виберіть іншу модель.",

  "settings.aboutKiloCode.sessionSync.title": "Синхронізувати сеанси з Kilo Cloud",
  "settings.aboutKiloCode.sessionSync.description":
    "Зберігайте резервні копії розмов, переглядайте їх на телефоні або продовжуйте роботу з Cloud Agent. Увімкніть керування Remote, щоб працювати в активному сеансі на комп’ютері з телефона або браузера.",
  "settings.aboutKiloCode.sessionSync.yourPreference": "Ваш вибір",
  "settings.aboutKiloCode.sessionSync.off":
    "Нові сеанси та зміни на цьому пристрої не синхронізуватимуться з Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.unavailable": "Недоступно",
  "settings.aboutKiloCode.sessionSync.orgDenied":
    "Для організації «{{organization}}» синхронізацію вимкнено. Ваша організація не дозволяє синхронізувати локальні сеанси з Kilo Cloud.",
  "settings.aboutKiloCode.sessionSync.orgDeniedUnnamed":
    "Ваша організація не дозволяє синхронізувати локальні сеанси з Kilo Cloud.",

  // Kilo Gateway provider translations
  "provider.connect.kiloGateway.byok.prefix": "Для отримання додаткової статистики використання використовуйте ",
  "provider.connect.kiloGateway.byok.link": "BYOK через Kilo's Gateway",
  "provider.connect.kiloGateway.byok.suffix": ".",

  // Provider settings translations
  "settings.providers.group.recommended": "Рекомендовані",
  "settings.providers.note.kilo": "Доступ до 500+ моделей ШІ",
  "settings.providers.note.opencode": "Добірні моделі, зокрема Claude, GPT, Gemini та інші",
  "settings.providers.note.anthropic": "Прямий доступ до моделей Claude, зокрема Pro і Max",
  "settings.providers.note.deepseek": "Моделі DeepSeek для завдань міркування та програмування",
  "settings.providers.note.copilot": "Моделі Claude для допомоги з програмуванням",
  "settings.providers.note.openai": "Моделі GPT і Codex з API-ключем або входом через ChatGPT",
  "settings.providers.note.google": "Моделі Gemini для швидких структурованих відповідей",
  "settings.providers.note.openrouter": "Доступ до всіх підтримуваних моделей від одного провайдера",
  "settings.providers.note.vercel": "Єдиний доступ до моделей ШІ з розумною маршрутизацією",

  // Reasoning block label
  "ui.reasoning.label": "Міркування",

  // Marketplace
  "marketplace.card.installed": "Встановлено",
  "marketplace.card.install": "Встановити",
  "marketplace.card.remove": "Видалити",
  "marketplace.card.removeScope": "Видалити ({{scope}})",
  "marketplace.card.showMore": "Показати більше",
  "marketplace.card.showLess": "Показати менше",
  "marketplace.install.title": "Встановити {{name}}",
  "marketplace.install.scope": "Область",
  "marketplace.install.scope.project": "Проєкт",
  "marketplace.install.scope.global": "Глобально",
  "marketplace.install.scope.project.description":
    "Лише цей проєкт. Встановлені файли можна додати до системи контролю версій і надати команді.",
  "marketplace.install.scope.global.description":
    "Усі проєкти на цьому комп'ютері. Зберігається у вашій користувацькій конфігурації.",
  "marketplace.install.destination": "Місце встановлення",
  "marketplace.install.includedSkills": "Включені навички",
  "marketplace.install.about.mcp":
    "MCP-сервер надає Kilo додаткові інструменти для роботи із зовнішніми сервісами або локальними програмами.",
  "marketplace.install.about.agent": "Агент додає багаторазову роль із власними інструкціями та дозволами.",
  "marketplace.install.about.skill":
    "Навичка додає інструкції та ресурси для певних завдань, які Kilo може завантажити за потреби.",
  "marketplace.install.mcp.warning":
    "MCP-сервери можуть виконувати локальні команди або підключатися до зовнішніх сервісів. Kilo запитає дозвіл перед використанням їхніх інструментів, якщо ваші дозволи не дають змоги робити це автоматично.",
  "marketplace.install.project.warning":
    "Файли проєкту можуть бути додані до системи контролю версій. Не зберігайте тут секрети, якщо конфігурація не посилається на змінну середовища.",
  "marketplace.install.learnMore": "Дізнайтеся, як працює встановлення з Marketplace",
  "marketplace.install.learnMcp": "Докладніше про MCP",
  "marketplace.install.about.plugin":
    "Плагін додає до Kilo користувацькі інструменти та інтеграції. Плагіни виконуються з повними правами доступу.",
  "marketplace.install.plugin.warning":
    "Плагіни виконують код із повними правами доступу. Вони можуть читати й змінювати ваші файли, виконувати команди та отримувати доступ до ваших облікових даних і мережі. Встановлюйте лише плагіни, яким довіряєте.",
  "marketplace.intro":
    "Встановлюйте багаторазових агентів, навички, інструменти MCP та плагіни для одного або всіх проєктів.",
  "marketplace.intro.learnMore": "Про Marketplace",
  "marketplace.install.prerequisites": "Передумови",
  "marketplace.install.installing": "Встановлення...",
  "marketplace.install.cancel": "Скасувати",
  "marketplace.install.success": "Успішно встановлено!",
  "marketplace.install.failed": "Встановлення не вдалося",
  "marketplace.install.done": "Готово",
  "marketplace.install.close": "Закрити",
  "marketplace.install.mcp.signIn.message":
    "{{name}} встановлено, але потрібно увійти, перш ніж можна буде використовувати його інструменти.",
  "marketplace.install.mcp.signIn.button": "Увійти",
  "marketplace.install.mcp.signIn.waiting": "Очікування входу через браузер…",
  "marketplace.install.mcp.signIn.cancel": "Скасувати",
  "marketplace.install.mcp.signIn.skip": "Пізніше",
  "marketplace.install.mcp.signIn.success": "Вхід у {{name}} виконано.",
  "marketplace.install.mcp.signIn.failed": "Не вдалося увійти в {{name}}.",
  "marketplace.remove.title": "Видалити {{name}}?",
  "marketplace.remove.confirm":
    "Ви впевнені, що хочете видалити цей {{type}}? Це видалить його з вашої конфігурації {{scope}}.",
  "marketplace.remove.cancel": "Скасувати",
  "marketplace.remove.mcp.skills":
    "Це також видалить супутні навички, що належать цьому встановленню. Незалежно встановлені навички буде збережено.",
  "marketplace.remove.confirm.button": "Видалити",
  "marketplace.search": "Пошук...",
  "marketplace.filter.all": "Усі елементи",
  "marketplace.filter.notInstalled": "Не встановлено",
  "marketplace.filter.relevant": "Відповідні моєму робочому простору",
  "marketplace.empty": "Елементів не знайдено",
  "marketplace.empty.relevant": "Для цього робочого простору не знайдено відповідних елементів маркетплейсу.",
  "marketplace.badge.mcpServer": "MCP-сервер",
  "marketplace.badge.skills": "Містить навички",
  "marketplace.card.by": "від {{author}}",
  "marketplace.install.method": "Метод встановлення",
  "marketplace.install.parameters": "Параметри",
  "marketplace.install.optional": "(необов'язково)",
  "marketplace.scope.project": "проєкт",
  "marketplace.scope.global": "глобально",
  "marketplace.remove.type.mcp": "MCP-сервер",
  "marketplace.remove.type.plugin": "плагін",
  "marketplace.remove.type.skill": "навичка",
  "marketplace.remove.type.agent": "агент",
  "marketplace.remove.failed": "Не вдалося видалити {{name}}",
  "marketplace.install": "Встановити",
  "marketplace.filter.installed": "Встановлено",
  "marketplace.error.dismiss": "Закрити",
  "marketplace.warning.busyOne": "Виконується одна сесія, її буде перервано",
  "marketplace.warning.busyMany": "Виконується кілька сесій, їх буде перервано",
  "marketplace.warning.installAnyway": "Встановити все одно",
  "marketplace.warning.cancel": "Скасувати",
  "marketplace.contribute.prompt": "Бракує навички, агента, MCP-сервера або плагіна?",
  "marketplace.contribute.cta": "Зробити внесок на GitHub",
  "marketplace.migration.notice":
    "Режими замінено агентами. Якщо ви раніше встановлювали режими з маркетплейсу, видаліть їх та перевстановіть як агенти для переходу на новий формат.",

  // Plan follow-up question shown after plan_exit
  "plan.followup.header": "Реалізувати",
  "plan.followup.question": "Готові реалізувати?",
  "plan.followup.answer.newSession": "Почати нову сесію",
  "plan.followup.answer.newSession.description": "Реалізувати в новій сесії з чистим контекстом",
  "plan.followup.answer.continue": "Продовжити тут",
  "plan.followup.answer.continue.description": "Реалізувати план у цій сесії",
  "plan.followup.answer.keepRefining": "Продовжити уточнення",
  "plan.followup.answer.keepRefining.description": "Продовжити планування без реалізації наразі",

  // Slow-repo snapshot prompt
  "snapshot.slowRepo.header": "Знімок виконується повільно",
  "snapshot.slowRepo.question":
    "Ініціалізація системи знімків займає багато часу, ймовірно, через розмір репозиторію.\n\nВимкнути знімки для цього репозиторію?",
  "snapshot.slowRepo.answer.continue": "Продовжити зі знімками",
  "snapshot.slowRepo.answer.continue.description":
    "Зачекайте, поки знімок завершиться. Наступні ходи будуть швидкими, щойно початковий знімок буде створений.",
  "snapshot.slowRepo.answer.disable": "Вимкнути для цього проєкту",
  "snapshot.slowRepo.answer.disable.description":
    "Вимкніть знімки Kilo для цього проєкту. Ви втратите скасування/повторення для змін Kilo, але git продовжить відстежувати все.",

  // Edit-tool header and shell-tool section labels
  "ui.messagePart.openInDiffViewer": "Відкрити в переглядачі відмінностей",
  "ui.messagePart.openInEditor": "Відкрити в редакторі",

  // Message feedback (thumbs up/down per assistant response)
  "ui.message.feedback.helpful": "Це було корисно",
  "ui.message.feedback.notHelpful": "Це не було корисно",
  "ui.message.feedback.clearRating": "Очистити оцінку",
  // Chart tool card
  "ui.tool.chart": "Діаграма",
  "ui.tool.chart.invalid": "Недійсна конфігурація діаграми — мають бути вказані тип і дані",
  "ui.tool.chart.failed": "Не вдалося відобразити діаграму",
  // Browser tools: backend, observation, sensitive steps and origin grants.
  "browser.command.title": "Налаштування браузера",
  "browser.command.starting": "Kilo ще запускається. Спробуйте ще раз за мить.",
  "browser.command.description": "Показати бекенд браузера, його доступність і дозволи для джерел",
  "browser.command.backend": "Бекенд",
  "browser.command.observation": "Спостереження",
  "browser.command.sensitive": "Чутливі кроки",
  "browser.command.grants": "Дозволи для джерел",
  "browser.backend.playwright": "Вбудований браузер (Playwright)",
  "browser.backend.extension": "Розширення браузера Kilo",
  "browser.backend.off": "Вимкнено",
  "browser.backend.offHint": "Сховати браузерні інструменти від агентів",
  "browser.observation.full": "Повний знімок",
  "browser.observation.diff": "Лише зміни",
  "browser.observation.none": "Лише статус",
  "browser.sensitive.allowed": "виконувати без запиту",
  "browser.sensitive.asks": "запитати людину",
  "browser.grants.title": "Дозволи браузера для джерел",
  "browser.grants.none": "Правил для джерел ще немає",
  "browser.grants.all": "усі джерела дозволені",
  "browser.grants.everyOriginAsk": "усі джерела → запитати",
  "browser.grants.everyOriginDeny": "усі джерела → заборонити",
  "browser.grants.editHint":
    "Змініть правила в налаштуваннях Kilo Code, на вкладці «Вебінструменти», у розділі «Дозволи сайтів».",
  "browser.state.ready": "готовий",
  "browser.state.unavailable": "недоступний",
  "browser.state.readyHint": "Профіль Chromium, що належить Kilo, запускається під час першого виклику браузера",
  "browser.state.extensionHint": "Підключіть розширення браузера Kilo, щоб керувати власним браузером",
  "browser.command.usage":
    "Використовуйте /browser для налаштувань, /browser share, щоб передати цій сесії активну вкладку, або /browser adopt, щоб повторно використати останню завершену групу вкладок.",
  // Browser permission prompt: one class on one origin, or one sensitive step.
  "browser.permission.read.title": "Читати сторінки на {{origin}}",
  "browser.permission.act.title": "Клацати й вводити текст на {{origin}}",
  "browser.permission.navigate.title": "Відкривати сторінки на {{origin}}",
  "browser.permission.read.detail": "Схвалення дозволяє цій сесії читати сторінки на {{origin}} до її завершення.",
  "browser.permission.act.detail":
    "Схвалення дозволяє цій сесії клацати, вводити текст і запускати скрипти сторінки на {{origin}} до її завершення.",
  "browser.permission.navigate.detail":
    "Схвалення дозволяє цій сесії відкривати сторінки на {{origin}} до її завершення.",
  "browser.permission.frame": "Це джерело — фрейм усередині сторінки, а не сама сторінка.",
  "browser.permission.sensitive.title": "Чутливий крок браузера на {{origin}}",
  "browser.permission.sensitive.reason": "Причина: {{reason}}",
  "browser.permission.sensitive.once":
    "Схвалити цей крок може лише людина. Схвалення стосується лише цього одного кроку.",
  // `/browser share` and `/browser adopt`.
  "browser.share.title": "Поділитися активною вкладкою браузера",
  "browser.share.description": "Перемістити активну вкладку браузера до групи вкладок цієї сесії",
  "browser.share.done": "Активна вкладка тепер у групі вкладок цієї сесії.",
  "browser.adopt.title": "Повторно використати завершену групу вкладок",
  "browser.adopt.description": "Передати цій сесії останню завершену групу вкладок Kilo",
  "browser.adopt.done": "Ця сесія тепер використовує останню завершену групу вкладок.",
  "browser.adopt.none": "Немає завершеної групи вкладок для повторного використання.",
  "browser.adopt.kept": "Ця сесія вже має власні вкладки й зберігає їх.",
  "browser.adopt.unconfirmed":
    "Браузер попросили повторно використати останню завершену групу вкладок. Оновіть розширення браузера Kilo, щоб дізнатися, чи він це зробив.",
  "browser.control.notExtension":
    "Для обміну вкладками та їх повторного використання потрібне розширення браузера Kilo. Виберіть його в /browser.",
  "browser.control.organizationOff": "Ваша організація вимкнула керування браузером у Kilo.",
  // Notices for a browser call the user has to act on.
  "browser.notice.unavailableTitle": "Браузер недоступний",
  "browser.notice.outdatedTitle": "Розширення браузера застаріло",
  "browser.notice.stopped": "Ви зупинили браузер для цієї сесії. Виконайте /browser adopt, щоб повернути їй вкладки.",
  "browser.notice.extension":
    "Розширення браузера Kilo підключено в {{browser}}. Використовувати власний браузер для інструментів браузера замість вбудованого?",
  "browser.notice.switch": "Використовувати мій браузер",
  "settings.browser.status.extension.waiting": "Очікування розширення браузера",
  "settings.browser.origins.saved.title": "Дозволено в чатах",
  "settings.browser.origins.saved.description":
    "Сайти, які ви дозволили в чаті кнопкою «Дозволяти завжди», для цього робочого простору. Вони діють понад правила вище.",
  "settings.browser.origins.saved.empty": "У чатах ще не дозволено жодного сайту.",
  "settings.browser.origins.saved.failed": "Збережені дозволи недоступні",
  "settings.browser.origins.saved.revoke": "Відкликати",
  "ui.permission.reason": "Причина: {{reason}}",

  // Auto-approve toggle for the TUI (`/auto-approve`, Ctrl+Alt+A).
  "tui.autoApprove.title": "Перемкнути автосхвалення",
  "tui.autoApprove.description": "Автоматично схвалювати запити дозволів для кожного клієнта і запам'ятовувати це налаштування",
  "tui.autoApprove.enabled": "Автосхвалення увімкнено. Запити дозволів схвалюються автоматично.",
  "tui.autoApprove.disabled": "Автосхвалення вимкнено.",
  "tui.autoApprove.projectDisabled": "Автосхвалення вимкнено в конфігурації цього проєкту.",
  "tui.autoApprove.saveFailed": "Не вдалося зберегти налаштування автосхвалення.",

  // Model picker details
  "model.preview.priceDisclaimer": "Фактична вартість може відрізнятися залежно від вибраного провайдера.",
  "model.preview.byokBilling": "Зазвичай оплата стягується через ваш акаунт у провайдера.",

  // Session transcript export
  "session.export.success": "Запис сеансу експортовано у форматі Markdown.",
  "session.export.error": "Не вдалося експортувати запис сеансу",

  // Session recap
  "session.recap.label": "Підсумок",
  "session.recap.generating": "Підсумовуємо, на чому ви зупинилися…",
  "session.recap.dismiss": "Закрити",

  // Side question (/btw)
  "session.btw.description": "Поставити побічне запитання, не додаючи його до розмови",
  "session.btw.generating": "Думаю…",
  "session.btw.empty": "Відповідь не отримано.",
  "session.btw.copy": "Копіювати відповідь",
  "session.btw.dismiss": "Закрити",

  // The move to Kilo v2: shared by `kilo migrate` and the welcome screens.
  "migration.warning.clients":
    "Не запускайте Kilo v1 чи будь-яку іншу програму Kilo (VS Code, Kilo Desktop, JetBrains, інший термінал), доки перехід не завершиться.",
  "migration.warning.update":
    "Оновіть інші програми Kilo: щойно почнеться перехід, програми Kilo v1 на цьому комп’ютері перестануть працювати.",
  "migration.warning.leftInBackup": "Сесії, які ви не перенесете, залишаться лише в резервній копії.",
  "migration.warning.leftLost": "Без резервної копії сесії, які ви не перенесете, можливо, не вдасться відновити.",
  "migration.warning.worktrees":
    "Worktree в Agent Manager, які втратять розмову з неперенесеної сесії: {{count}}. Їхні файли залишаться.",
  "migration.warning.noBackup": "Без резервної копії ви не зможете повернутися до Kilo v1.",
  "migration.restore.backup": "Щоб повернутися до Kilo v1, виконайте кроки з {{readme}} або за адресою {{url}}.",
  "migration.restore.web": "Щоб повернутися до Kilo v1, виконайте кроки за адресою {{url}}.",
  "migration.step.backing_up": "Резервне копіювання",
  "migration.step.restarting": "Перезапуск сервера Kilo",
  "migration.step.converting": "Перетворення сесій",
  "migration.step.cleaning": "Очищення",
  "migration.failed": "Перехід на Kilo v2 зупинився на кроці «{{step}}»: {{message}}",
  "migration.notResumable": "Після цієї помилки продовжити неможливо.",
  "migration.done": "Цей комп’ютер перейшов на Kilo v2.",
  "migration.report.sessions": "Перенесено сесій: {{moved}} · не перенесено: {{left}} · пропущено: {{skipped}}",
  "migration.report.skipped": "Пропущено {{session}}: {{reason}}",
  "migration.report.backup": "Резервна копія: {{path}} ({{size}})",
  "migration.report.noBackup": "Резервну копію не створено.",
  "migration.items.converted": "Перетворено: {{items}}",
  "migration.items.carried": "Перенесено без змін: {{items}}",
  "migration.items.dropped": "Не перенесено, залишено на місці: {{items}}",
  "migration.items.excluded": "Виключено: {{items}}",
  "migration.items.failed": "Не вдалося: {{items}}",
  "migration.report.worktrees": "Worktree в Agent Manager, сесії яких не перенесено (файли залишаються):",
  "migration.report.worktree": "{{name}} ({{path}}), не перенесено сесій: {{count}}",
  "migration.kept.v2ValueKept": "Залишено в Kilo v1, бо в Kilo v2 вже було інше значення: {{items}}",
  "migration.elsewhere": "Перенесення до Kilo v2 виконується в іншій збірці Kilo. Відкрийте Kilo з цієї збірки, щоб завершити його.",
  "migration.backup.damaged": "Резервна копія в {{path}} пошкоджена: деяких її файлів немає або вони не збігаються з backup.json.",
  "migration.backup.files": "Відсутні або пошкоджені: {{files}}",
  "migration.backup.outdated": "Ваші дані Kilo v1 змінилися після резервної копії від {{date}}.",
  "migration.backup.updated": "Розмов оновлено відтоді: {{count}}",
  "migration.backup.outdatedWhy": "Це часто стається без справжніх змін, наприклад після того як ви відкрили або закрили Kilo v1.",
  "migration.backup.wrong": "Резервна копія в {{path}} зроблена з іншого сховища сесій ({{found}}, а не {{expected}}). Перенесення зупинено, щоб не перенести не ті дані.",
  "migration.backup.choice.new": "Створити нову резервну копію (рекомендовано). Стару папку буде відкладено, а не видалено.",
  "migration.backup.choice.retry": "Я виправлю це й спробую знову",
  "migration.backup.choice.none": "Продовжити без резервної копії. Ви не зможете повернутися до Kilo v1, і Kilo не видаляє жодних файлів Kilo v1 після перенесення.",
  "migration.backup.choice.keep": "Залишити стару резервну копію. Усі ваші поточні розмови однаково буде перенесено; попередній стан поверне лише відновлення.",
  "migration.report.backupDeclined": "Ви вирішили продовжити без резервної копії після того, як виявилося, що її пошкоджено.",
  "migration.report.backupOutdated": "Ви вирішили залишити резервну копію, створену до ваших останніх змін.",
  "migration.report.backupAside": "Пошкоджену резервну копію відкладено в {{path}}.",

  // `kilo migrate`
  "cli.migrate.description":
    "Перенести дані Kilo v1 з цього комп’ютера до Kilo v2 через сервер Kilo з тими самими варіантами, що й на вітальних екранах",
  "cli.migrate.flag.sessions":
    "Сесії для перенесення: all, none або сесії, використані за нещодавній період, наприклад 14d, 2w, 36h, чи від дати, наприклад 2026-10-27",
  "cli.migrate.flag.backup": "Спершу створити резервну копію даних Kilo v1; --no-backup вимикає резервне копіювання",
  "cli.migrate.flag.yes": "Підтвердити без запитань; потрібні --sessions і --backup або --no-backup",
  "cli.migrate.noData": "На цьому комп’ютері немає даних Kilo v1 для перенесення.",
  "cli.migrate.found.title": "Дані Kilo v1 на цьому комп’ютері",
  "cli.migrate.found.sessions": "Сесії: {{count}}, з {{oldest}} по {{newest}} ({{size}})",
  "cli.migrate.found.noSessions": "Сесії: немає",
  "cli.migrate.found.carry": "Налаштування та навички буде перенесено без змін.",
  "cli.migrate.found.convert": "Буде перетворено: {{items}}",
  "cli.migrate.ask.sessions": "Які сесії має перенести Kilo v2?",
  "cli.migrate.ask.sessions.all": "Усі сесії ({{count}})",
  "cli.migrate.ask.sessions.twoWeeks": "Сесії, використані за останні 2 тижні ({{count}})",
  "cli.migrate.ask.sessions.month": "Сесії, використані за останні 30 днів ({{count}})",
  "cli.migrate.ask.sessions.period": "Інший період…",
  "cli.migrate.ask.sessions.none": "Без сесій",
  "cli.migrate.ask.period": "Період: тривалість, наприклад 14d, 2w або 36h, чи дата, наприклад 2026-10-27",
  "cli.migrate.ask.backup": "Спершу створити резервну копію даних Kilo v1? Для неї потрібно {{size}}, вільно {{free}}.",
  "cli.migrate.ask.ready": "Готові перевести цей комп’ютер на Kilo v2?",
  "cli.migrate.ask.resume": "Продовжити перехід?",
  "cli.migrate.notReady": "Нічого не змінено. Виконайте {{command}}, коли будете готові.",
  "cli.migrate.needsTerminal":
    "{{command}} потребує термінала, щоб ставити запитання. Без нього передайте --yes разом із --sessions і --backup або --no-backup.",
  "cli.migrate.needsSessions": "--yes потребує --sessions: all, none або період, наприклад 14d.",
  "cli.migrate.needsBackup": "--yes потребує --backup або --no-backup.",
  "cli.migrate.invalidPeriod":
    "Недійсне значення --sessions «{{value}}»: використайте all, none, тривалість, наприклад 14d, 2w або 36h, чи минулу дату, наприклад 2026-10-27.",
  "cli.migrate.started": "Перехід на Kilo v2 розпочато.",
  "cli.migrate.running": "Перехід на Kilo v2 уже триває. Його перебіг показано тут.",
  "cli.migrate.resuming": "Продовження переходу на Kilo v2.",
  "cli.migrate.progress.bytes": "{{step}}: {{percent}}% ({{done}} з {{total}})",
  "cli.migrate.progress.sessions": "{{step}}: {{done}} / {{total}}",
  "cli.migrate.progress.step": "{{step}}…",
  "cli.migrate.resume.hint": "Виконайте {{command}}, щоб продовжити, або {{yes}}, щоб продовжити без запитань.",
  "cli.migrate.ask.backupChoice": "Що робити з перенесенням?",
  "cli.migrate.backupChoice.hint": "Щоб вибрати, запустіть {{command}} у терміналі.",
  "cli.migrate.error.invalidChoice": "Сервер Kilo відхилив вибрані варіанти: {{message}}",
  "cli.migrate.error.space":
    "Недостатньо вільного місця на диску для резервної копії: потрібно {{required}}, вільно {{available}}.",
  "cli.migrate.error.running":
    "Закрийте ці програми, у яких відкрито сховище сесій Kilo v1, а потім знову виконайте {{command}}:",
  "cli.migrate.error.unavailable":
    "Сервер Kilo не відповідає на запит переходу на Kilo v2. Переконайтеся, що на ньому працює ця версія Kilo, і спробуйте ще раз.",
  "cli.migrate.error.lost":
    "Втрачено з’єднання із сервером Kilo. Перехід продовжуватиметься щоразу, коли працює сервер Kilo; виконайте {{command}}, щоб дізнатися, на якому він етапі.",
  "cli.migrate.error.failed": "Серверу Kilo не вдалося це зробити: {{message}}",
  // The TUI's move to Kilo v2 (the welcome, progress and report screens).
  "tui.migration.title": "Ласкаво просимо до Kilo v2",
  "tui.migration.intro":
    "Kilo v2 знайшов дані Kilo v1 на цьому комп’ютері. Kilo перенесе їх один раз після вашого підтвердження і до завершення займатиметься лише переходом.",
  "tui.migration.checking": "Перевірка стану переходу…",
  "tui.migration.waiting": "Інше вікно Kilo готує перехід. Це вікно стежить за ним.",
  "tui.migration.away": "Очікування сервера Kilo…",
  "tui.migration.backup.yes": "Спершу створити резервну копію",
  "tui.migration.backup.no": "Не створювати резервну копію",
  "tui.migration.start": "Почати перехід",
  "tui.migration.notReady": "Не зараз, вийти з Kilo",
  "tui.migration.running": "Перехід цього комп’ютера на Kilo v2",
  "tui.migration.quitHint": "Якщо вийти, перехід продовжиться під час наступного запуску сервера Kilo.",
  "tui.migration.resume": "Продовжити перехід",
  "tui.migration.quit": "Вийти з Kilo",
  "tui.migration.continue": "Продовжити в Kilo",
  "tui.migration.error.running":
    "Закрийте ці програми, у яких відкрито сховище сесій Kilo v1, а потім спробуйте ще раз:",
  "tui.migration.error.lost": "Не вдалося зв’язатися із сервером Kilo. Спробуйте ще раз.",
  "tui.migration.hint": "↑↓ вибрати · enter підтвердити · esc назад · ctrl+c вийти",
  "tui.migration.hint.continue": "enter продовжити · ctrl+c вийти",
  // VS Code while the move to Kilo v2 is pending: the sidebar welcome card, and the editor panels pointing to it.
  "vscode.migration.panel": "Завершіть перехід на Kilo v2 на бічній панелі Kilo.",
  "vscode.migration.back": "Назад",
  "vscode.migration.notReady": "Не зараз",
  "vscode.migration.notReady.note": "Нічого не змінено. Коли будете готові, почніть перехід тут.",
}
