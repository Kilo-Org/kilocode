export const dict = {
  "agentManager.worker.mode": "Swarm エージェント",
  "agentManager.worker.add": "Swarm エージェントを追加…",
  "agentManager.worker.new": "新規 Swarm エージェント…",
  "agentManager.worker.start": "Swarm エージェントを開始",
  "agentManager.worker.joins": "親セッション:",
  "agentManager.worker.choose": "親セッションを選択",
  "agentManager.worker.unavailable": "セッションを利用できません",
  "agentManager.worker.hint": "親セッションを中断せずにボードとメモ帳を共有します。",
  "session.model.connecting": "モデルに接続しています…",
  "session.model.switch": "モデルを切り替え…",
  "session.provider.unavailable": "プロバイダーを一時的に利用できません",
  "session.retry.countdown": "{{seconds}} 秒後に再試行します",
  "session.model.connectionFailed": "Kilo は {{model}} に接続できませんでした。",
  "session.model.unavailable": "Kilo は {{model}} に接続できませんでした。再試行するか、別のモデルを選択してください。",

  "settings.aboutKiloCode.sessionSync.title": "セッションを Kilo Cloud と同期",
  "settings.aboutKiloCode.sessionSync.description":
    "会話をバックアップして、スマートフォンで確認したり、Cloud Agent で続きを進めたりできます。Remote コントロールを有効にすると、スマートフォンやブラウザーから実行中のデスクトップセッションを操作することもできます。",
  "settings.aboutKiloCode.sessionSync.yourPreference": "個人の設定",
  "settings.aboutKiloCode.sessionSync.off":
    "このデバイスの新しいセッションや変更は Kilo Cloud に同期されません。",
  "settings.aboutKiloCode.sessionSync.unavailable": "利用できません",
  "settings.aboutKiloCode.sessionSync.orgDenied":
    "「{{organization}}」では同期がオフになっています。所属組織では、ローカルセッションを Kilo Cloud と同期することは許可されていません。",
  "settings.aboutKiloCode.sessionSync.orgDeniedUnnamed":
    "所属組織では、ローカルセッションを Kilo Cloud と同期することは許可されていません。",

  // Kilo Gateway provider translations
  "provider.connect.kiloGateway.byok.prefix": "詳細な使用統計については、",
  "provider.connect.kiloGateway.byok.link": "Kilo's Gateway経由でBYOK",
  "provider.connect.kiloGateway.byok.suffix": "をご利用ください。",

  // Provider settings translations
  "settings.providers.group.recommended": "おすすめ",
  "settings.providers.note.kilo": "500以上のAIモデルにアクセス",
  "settings.providers.note.opencode": "Claude、GPT、Geminiなどの厳選モデル",
  "settings.providers.note.anthropic": "ProやMaxを含むClaudeモデルへ直接アクセス",
  "settings.providers.note.deepseek": "推論とコーディング作業向けのDeepSeekモデル",
  "settings.providers.note.copilot": "コーディング支援向けのClaudeモデル",
  "settings.providers.note.openai": "APIキーまたはChatGPTログインで使えるGPTとCodexモデル",
  "settings.providers.note.google": "高速で構造化された応答向けのGeminiモデル",
  "settings.providers.note.openrouter": "1つのプロバイダーからすべての対応モデルにアクセス",
  "settings.providers.note.vercel": "スマートルーティングによるAIモデルへの統合アクセス",

  // Reasoning block label
  "ui.reasoning.label": "推論",

  // Marketplace
  "marketplace.card.installed": "インストール済み",
  "marketplace.card.install": "インストール",
  "marketplace.card.remove": "削除",
  "marketplace.card.removeScope": "削除 ({{scope}})",
  "marketplace.card.showMore": "もっと見る",
  "marketplace.card.showLess": "折りたたむ",
  "marketplace.install.title": "{{name}} のインストール",
  "marketplace.install.scope": "スコープ",
  "marketplace.install.scope.project": "プロジェクト",
  "marketplace.install.scope.global": "グローバル",
  "marketplace.install.scope.project.description":
    "このプロジェクトのみ。インストールしたファイルはバージョン管理に追加し、チームと共有できます。",
  "marketplace.install.scope.global.description": "このマシン上のすべてのプロジェクト。ユーザー設定に保存されます。",
  "marketplace.install.destination": "インストール先",
  "marketplace.install.includedSkills": "同梱スキル",
  "marketplace.install.about.mcp":
    "MCPサーバーは、外部サービスやローカルプログラムを操作するための追加ツールをKiloに提供します。",
  "marketplace.install.about.agent": "エージェントは、独自の指示と権限を持つ再利用可能な役割を追加します。",
  "marketplace.install.about.skill": "スキルは、必要に応じてKiloが読み込めるタスク固有の指示とリソースを追加します。",
  "marketplace.install.mcp.warning":
    "MCPサーバーはローカルコマンドを実行したり、外部サービスに接続したりできます。権限で自動的に許可されていない限り、Kiloはツールを使用する前に許可を求めます。",
  "marketplace.install.project.warning":
    "プロジェクトファイルはバージョン管理に追加される場合があります。設定で環境変数を参照している場合を除き、ここにシークレットを保存しないでください。",
  "marketplace.install.learnMore": "Marketplaceからのインストールの仕組みを見る",
  "marketplace.install.learnMcp": "MCPについて詳しく見る",
  "marketplace.install.about.plugin":
    "プラグインは、カスタムツールや連携機能をKiloに追加します。プラグインはすべての権限を持って実行されます。",
  "marketplace.install.plugin.warning":
    "プラグインはすべての権限を持ってコードを実行します。ファイルの読み取りや変更、コマンドの実行、認証情報やネットワークへのアクセスが可能です。信頼できるプラグインのみをインストールしてください。",
  "marketplace.intro":
    "再利用可能なエージェント、スキル、MCPツール、プラグインを1つのプロジェクトまたはすべてのプロジェクトにインストールできます。",
  "marketplace.intro.learnMore": "Marketplaceについて",
  "marketplace.install.prerequisites": "前提条件",
  "marketplace.install.installing": "インストール中...",
  "marketplace.install.cancel": "キャンセル",
  "marketplace.install.success": "インストールが完了しました！",
  "marketplace.install.failed": "インストールに失敗しました",
  "marketplace.install.done": "完了",
  "marketplace.install.close": "閉じる",
  "marketplace.install.mcp.signIn.message":
    "{{name}} はインストールされていますが、ツールを使用する前にサインインが必要です。",
  "marketplace.install.mcp.signIn.button": "サインイン",
  "marketplace.install.mcp.signIn.waiting": "ブラウザでのサインインを待っています…",
  "marketplace.install.mcp.signIn.cancel": "キャンセル",
  "marketplace.install.mcp.signIn.skip": "後で",
  "marketplace.install.mcp.signIn.success": "{{name}} にサインインしました。",
  "marketplace.install.mcp.signIn.failed": "{{name}} へのサインインに失敗しました。",
  "marketplace.remove.title": "{{name}} を削除しますか？",
  "marketplace.remove.confirm": "この{{type}}を削除してもよろしいですか？ これにより、{{scope}}設定から削除されます。",
  "marketplace.remove.cancel": "キャンセル",
  "marketplace.remove.mcp.skills":
    "このインストールに属する同梱スキルも削除されます。個別にインストールしたスキルは保持されます。",
  "marketplace.remove.confirm.button": "削除",
  "marketplace.search": "検索...",
  "marketplace.filter.all": "すべてのアイテム",
  "marketplace.filter.notInstalled": "未インストール",
  "marketplace.filter.relevant": "自分のワークスペースに関連",
  "marketplace.empty": "アイテムが見つかりません",
  "marketplace.empty.relevant": "このワークスペースに関連するマーケットプレイスのアイテムが見つかりませんでした。",
  "marketplace.badge.mcpServer": "MCPサーバー",
  "marketplace.badge.skills": "スキル同梱",
  "marketplace.card.by": "作成者: {{author}}",
  "marketplace.install.method": "インストール方法",
  "marketplace.install.parameters": "パラメーター",
  "marketplace.install.optional": "(任意)",
  "marketplace.scope.project": "プロジェクト",
  "marketplace.scope.global": "グローバル",
  "marketplace.remove.type.mcp": "MCPサーバー",
  "marketplace.remove.type.plugin": "プラグイン",
  "marketplace.remove.type.skill": "スキル",
  "marketplace.remove.type.agent": "エージェント",
  "marketplace.remove.failed": "{{name}} の削除に失敗しました",
  "marketplace.install": "インストール",
  "marketplace.filter.installed": "インストール済み",
  "marketplace.error.dismiss": "閉じる",
  "marketplace.warning.busyOne": "1つのセッションが実行中で中断されます",
  "marketplace.warning.busyMany": "複数のセッションが実行中で中断されます",
  "marketplace.warning.installAnyway": "それでもインストール",
  "marketplace.warning.cancel": "キャンセル",
  "marketplace.contribute.prompt": "スキル、エージェント、MCPサーバー、またはプラグインが見つかりませんか？",
  "marketplace.contribute.cta": "GitHub で貢献する",
  "marketplace.migration.notice":
    "モードはエージェントに置き換えられました。以前にマーケットプレイスのモードをインストールしていた場合は、新しい形式に移行するためにそれらを削除してエージェントとして再インストールしてください。",

  // Plan follow-up question shown after plan_exit
  "plan.followup.header": "実装",
  "plan.followup.question": "実装する準備はできましたか？",
  "plan.followup.answer.newSession": "新しいセッションを開始",
  "plan.followup.answer.newSession.description": "クリーンなコンテキストの新しいセッションで実装する",
  "plan.followup.answer.continue": "ここで続行",
  "plan.followup.answer.continue.description": "このセッションで計画を実装する",
  "plan.followup.answer.keepRefining": "さらに調整する",
  "plan.followup.answer.keepRefining.description": "まだ実装せずに計画を続ける",

  // Slow-repo snapshot prompt
  "snapshot.slowRepo.header": "スナップショットが遅い",
  "snapshot.slowRepo.question":
    "リポジトリのサイズのためか、スナップショットシステムの初期化に時間がかかっています。\n\nこのリポジトリのスナップショットを無効にしますか？",
  "snapshot.slowRepo.answer.continue": "スナップショットを続行",
  "snapshot.slowRepo.answer.continue.description":
    "スナップショットが完了するまで待機します。初回のスナップショットが作成された後は、以降のターンは高速になります。",
  "snapshot.slowRepo.answer.disable": "このプロジェクトで無効化",
  "snapshot.slowRepo.answer.disable.description":
    "このプロジェクトでは Kilo のスナップショットを無効にします。Kilo による変更の取り消し/やり直しはできなくなりますが、git は引き続きすべてを追跡します。",

  // Edit-tool header and shell-tool section labels
  "ui.messagePart.openInDiffViewer": "差分ビューアーで開く",
  "ui.messagePart.openInEditor": "エディタで開く",

  // Message feedback (thumbs up/down per assistant response)
  "ui.message.feedback.helpful": "役に立ちました",
  "ui.message.feedback.notHelpful": "役に立ちませんでした",
  "ui.message.feedback.clearRating": "評価をクリア",
  // Chart tool card
  "ui.tool.chart": "グラフ",
  "ui.tool.chart.invalid": "グラフの設定が無効です — type と data を含める必要があります",
  "ui.tool.chart.failed": "グラフを描画できませんでした",
  // Browser tools: backend, observation, sensitive steps and origin grants.
  "browser.command.title": "ブラウザ設定",
  "browser.command.starting": "Kilo はまだ起動中です。しばらくしてからもう一度お試しください。",
  "browser.command.description": "ブラウザのバックエンド、実行可否、オリジンの許可を表示",
  "browser.command.backend": "バックエンド",
  "browser.command.observation": "観測",
  "browser.command.sensitive": "機密ステップ",
  "browser.command.grants": "オリジンの許可",
  "browser.backend.playwright": "同梱ブラウザ（Playwright）",
  "browser.backend.extension": "Kilo ブラウザ拡張機能",
  "browser.backend.off": "オフ",
  "browser.backend.offHint": "エージェントからブラウザツールを隠す",
  "browser.observation.full": "完全なスナップショット",
  "browser.observation.diff": "変更点のみ",
  "browser.observation.none": "ステータスのみ",
  "browser.sensitive.allowed": "確認せずに実行",
  "browser.sensitive.asks": "人に確認する",
  "browser.grants.title": "ブラウザのオリジン許可",
  "browser.grants.none": "オリジンのルールはまだありません",
  "browser.grants.all": "すべてのオリジンを許可",
  "browser.grants.everyOriginAsk": "すべてのオリジン → 確認",
  "browser.grants.everyOriginDeny": "すべてのオリジン → 拒否",
  "browser.grants.editHint": "VS Code のブラウザコマンドまたは Kilo 設定でルールを編集してください。",
  "browser.state.ready": "準備完了",
  "browser.state.unavailable": "利用不可",
  "browser.state.readyHint": "Kilo が所有する Chromium プロファイル。最初のブラウザ呼び出しで起動します",
  "browser.state.extensionHint": "Kilo ブラウザ拡張機能を接続して自分のブラウザを操作します",
  "browser.command.usage":
    "設定には /browser、このセッションにアクティブなタブを渡すには /browser share、最後に終了したタブグループを再利用するには /browser adopt を使います。",
  // Browser permission prompt: one class on one origin, or one sensitive step.
  "browser.permission.read.title": "{{origin}} のページを読み取る",
  "browser.permission.act.title": "{{origin}} でクリックと入力を行う",
  "browser.permission.navigate.title": "{{origin}} のページを開く",
  "browser.permission.read.detail": "承認すると、このセッションが終わるまで {{origin}} のページを読み取れます。",
  "browser.permission.act.detail":
    "承認すると、このセッションが終わるまで {{origin}} でクリック、入力、ページスクリプトの実行ができます。",
  "browser.permission.navigate.detail": "承認すると、このセッションが終わるまで {{origin}} のページを開けます。",
  "browser.permission.frame": "このオリジンはページ内のフレームであり、ページそのものではありません。",
  "browser.permission.sensitive.title": "{{origin}} の機密ブラウザステップ",
  "browser.permission.sensitive.reason": "理由: {{reason}}",
  "browser.permission.sensitive.once":
    "このステップを承認できるのは人のみです。承認はこの 1 ステップだけに適用されます。",
  // `/browser share` and `/browser adopt`.
  "browser.share.title": "アクティブなブラウザタブを共有",
  "browser.share.description": "ブラウザのアクティブなタブをこのセッションのタブグループに移動します",
  "browser.share.done": "アクティブなタブがこのセッションのタブグループに移動しました。",
  "browser.adopt.title": "終了したブラウザタブグループを再利用",
  "browser.adopt.description": "このセッションに直近に終了した Kilo タブグループを渡します",
  "browser.adopt.done": "このセッションは最後に終了したタブグループを使用します。",
  "browser.adopt.none": "再利用できる終了済みのタブグループはありません。",
  "browser.adopt.kept": "このセッションには既に独自のタブがあり、そのまま保持します。",
  "browser.adopt.unconfirmed":
    "最後に終了したタブグループを再利用するようブラウザに要求しました。実行されたかどうかは Kilo ブラウザ拡張機能を更新して確認してください。",
  "browser.control.notExtension":
    "タブの共有と再利用には Kilo ブラウザ拡張機能が必要です。/browser で選択してください。",
  "browser.control.organizationOff": "組織が Kilo でのブラウザ操作をオフにしました。",
  // Notices for a browser call the user has to act on.
  "browser.notice.unavailableTitle": "ブラウザを利用できません",
  "browser.notice.outdatedTitle": "ブラウザ拡張機能が古くなっています",
  "browser.notice.stopped":
    "このセッションのブラウザを停止しました。タブを戻すには /browser adopt を実行してください。",
  "browser.notice.extension":
    "Kilo ブラウザ拡張機能が {{browser}} で接続されています。ブラウザツールで同梱ブラウザの代わりに自分のブラウザを使いますか？",
  "browser.notice.switch": "自分のブラウザを使う",
  "settings.browser.status.extension.waiting": "ブラウザ拡張機能を待機中",
  "settings.browser.origins.saved.title": "チャットで許可済み",
  "settings.browser.origins.saved.description":
    "このワークスペースで、チャットから「常に許可」で許可したサイトです。上のルールに加えて適用されます。",
  "settings.browser.origins.saved.empty": "チャットから許可したサイトはまだありません。",
  "settings.browser.origins.saved.failed": "保存済みの権限を取得できません",
  "settings.browser.origins.saved.revoke": "取り消す",
  "ui.permission.reason": "理由: {{reason}}",

  // Auto-approve toggle for the TUI (`/auto-approve`, Ctrl+Alt+A).
  "tui.autoApprove.title": "自動承認を切り替え",
  "tui.autoApprove.description": "すべてのクライアントで許可リクエストを自動的に承認し、この設定を記憶します",
  "tui.autoApprove.enabled": "自動承認を有効にしました。許可リクエストは自動的に承認されます。",
  "tui.autoApprove.disabled": "自動承認を無効にしました。",
  "tui.autoApprove.projectDisabled": "自動承認はこのプロジェクトの設定で無効になっています。",
  "tui.autoApprove.saveFailed": "自動承認の設定を保存できませんでした。",

  // Model picker details
  "model.preview.priceDisclaimer": "実際の料金は、選択されたプロバイダーによって異なる場合があります。",
  "model.preview.byokBilling": "通常はプロバイダーのアカウントに請求されます。",

  // Session transcript export
  "session.export.success": "セッション記録を Markdown としてエクスポートしました。",
  "session.export.error": "セッション記録をエクスポートできませんでした",

  // Session recap
  "session.recap.label": "要約",
  "session.recap.generating": "前回の続きを要約しています…",
  "session.recap.dismiss": "閉じる",

  // Side question (/btw)
  "session.btw.description": "会話に追加せずに補足の質問をする",
  "session.btw.generating": "考え中…",
  "session.btw.empty": "回答が返されませんでした。",
  "session.btw.copy": "回答をコピー",
  "session.btw.dismiss": "閉じる",

  // The move to Kilo v2: shared by `kilo migrate` and the welcome screens.
  "migration.warning.clients":
    "移行が完了するまで、Kilo v1 やその他の Kilo アプリ（VS Code、Kilo Desktop、JetBrains、別のターミナル）を起動しないでください。",
  "migration.warning.update":
    "他の Kilo アプリを更新してください。移行を開始すると、このマシンでは Kilo v1 アプリが動作しなくなります。",
  "migration.warning.leftInBackup": "移行しないセッションは、バックアップにのみ残ります。",
  "migration.warning.leftLost": "バックアップがない場合、移行しないセッションは復元できないことがあります。",
  "migration.warning.worktrees": "移行しないセッションの会話が失われる Agent Manager の worktree: {{count}}。ファイルはそのまま残ります。",
  "migration.warning.noBackup": "バックアップがない場合、Kilo v1 に戻すことはできません。",
  "migration.restore.backup": "Kilo v1 に戻すには、{{readme}} または {{url}} の手順に従ってください。",
  "migration.restore.web": "Kilo v1 に戻すには、{{url}} の手順に従ってください。",
  "migration.step.backing_up": "バックアップ中",
  "migration.step.restarting": "Kilo サーバーを再起動中",
  "migration.step.converting": "セッションを変換中",
  "migration.step.cleaning": "クリーンアップ中",
  "migration.failed": "Kilo v2 への移行はステップ「{{step}}」で停止しました: {{message}}",
  "migration.notResumable": "この失敗からは再開できません。",
  "migration.done": "このマシンは Kilo v2 に移行しました。",
  "migration.report.sessions": "移行したセッション: {{moved}} · 残したセッション: {{left}} · スキップ: {{skipped}}",
  "migration.report.skipped": "{{session}} をスキップしました: {{reason}}",
  "migration.report.backup": "バックアップ: {{path}}（{{size}}）",
  "migration.report.noBackup": "バックアップは作成されませんでした。",
  "migration.items.converted": "変換済み: {{items}}",
  "migration.items.carried": "そのまま引き継ぎ: {{items}}",
  "migration.items.dropped": "引き継がず、元の場所に残したもの: {{items}}",
  "migration.items.excluded": "除外: {{items}}",
  "migration.items.failed": "失敗: {{items}}",
  "migration.report.worktrees": "セッションが移行されなかった Agent Manager の worktree (ファイルは残ります):",
  "migration.report.worktree": "{{name}} ({{path}})、移行しなかったセッション: {{count}}",
  "migration.kept.v2ValueKept": "Kilo v2 に別の値がすでにあったため、Kilo v1 に残しました: {{items}}",
  "migration.elsewhere": "Kilo v2 への移行は別の Kilo ビルドで実行中です。完了するには、そのビルドの Kilo を開いてください。",
  "migration.backup.damaged": "{{path}} のバックアップは破損しています: 一部のファイルが見つからないか、backup.json と一致しません。",
  "migration.backup.files": "見つからない、または破損: {{files}}",
  "migration.backup.outdated": "{{date}} のバックアップ以降に Kilo v1 のデータが変更されました。",
  "migration.backup.updated": "それ以降に更新された会話: {{count}}",
  "migration.backup.outdatedWhy": "実際の変更がなくても、Kilo v1 を開いたり終了したりした後などによく起こります。",
  "migration.backup.wrong": "{{path}} のバックアップは別のセッションストアのものです ({{expected}} ではなく {{found}})。誤ったデータを移行しないよう、移行を停止しました。",
  "migration.backup.choice.new": "新しいバックアップを作成する (推奨)。古いフォルダーは削除されず、別の場所に移されます。",
  "migration.backup.choice.retry": "修正してから再試行する",
  "migration.backup.choice.none": "バックアップなしで続行する。Kilo v1 には戻れなくなり、移行後に Kilo は Kilo v1 のファイルを削除しません。",
  "migration.backup.choice.keep": "古いバックアップを使う。現在の会話はすべて移行されます。古い状態に戻るのは復元したときだけです。",
  "migration.report.backupDeclined": "バックアップが破損していることがわかった後、バックアップなしで続行することを選びました。",
  "migration.report.backupOutdated": "最後の変更より前に作成されたバックアップを使うことを選びました。",
  "migration.report.backupAside": "破損したバックアップは {{path}} に移されました。",

  // `kilo migrate`
  "cli.migrate.description":
    "ようこそ画面と同じ選択肢で、Kilo サーバーを介してこのマシンの Kilo v1 データを Kilo v2 に移行します",
  "cli.migrate.flag.sessions":
    "引き継ぐセッション: all、none、または最近の期間に使用したセッション（14d、2w、36h など）や特定の日付以降に使用したセッション（2026-10-27 など）",
  "cli.migrate.flag.backup": "先に Kilo v1 データをバックアップします。--no-backup を指定するとバックアップを作成しません",
  "cli.migrate.flag.yes": "確認せずに実行します。--sessions と、--backup または --no-backup が必要です",
  "cli.migrate.noData": "このマシンには移行する Kilo v1 データがありません。",
  "cli.migrate.found.title": "このマシン上の Kilo v1 データ",
  "cli.migrate.found.sessions": "セッション: {{count}} 件、{{oldest}} から {{newest}} まで（{{size}}）",
  "cli.migrate.found.noSessions": "セッション: なし",
  "cli.migrate.found.carry": "設定とスキルはそのまま引き継がれます。",
  "cli.migrate.found.convert": "変換対象: {{items}}",
  "cli.migrate.ask.sessions": "Kilo v2 にどのセッションを引き継ぎますか？",
  "cli.migrate.ask.sessions.all": "すべてのセッション（{{count}}）",
  "cli.migrate.ask.sessions.twoWeeks": "過去 2 週間に使用したセッション（{{count}}）",
  "cli.migrate.ask.sessions.month": "過去 30 日間に使用したセッション（{{count}}）",
  "cli.migrate.ask.sessions.period": "別の期間…",
  "cli.migrate.ask.sessions.none": "セッションなし",
  "cli.migrate.ask.period": "期間: 14d、2w、36h などの長さ、または 2026-10-27 などの日付",
  "cli.migrate.ask.backup": "先に Kilo v1 データをバックアップしますか？{{size}} が必要で、空き容量は {{free}} です。",
  "cli.migrate.ask.ready": "このマシンを Kilo v2 に移行する準備はできましたか？",
  "cli.migrate.ask.resume": "移行を再開しますか？",
  "cli.migrate.notReady": "何も変更されていません。準備ができたら {{command}} を実行してください。",
  "cli.migrate.needsTerminal":
    "{{command}} が質問するにはターミナルが必要です。ターミナルがない場合は、--yes に加えて --sessions と、--backup または --no-backup を指定してください。",
  "cli.migrate.needsSessions": "--yes には --sessions が必要です: all、none、または 14d などの期間。",
  "cli.migrate.needsBackup": "--yes には --backup または --no-backup が必要です。",
  "cli.migrate.invalidPeriod":
    "--sessions の値「{{value}}」は無効です: all、none、14d、2w、36h などの長さ、または 2026-10-27 などの過去の日付を指定してください。",
  "cli.migrate.started": "Kilo v2 への移行を開始しました。",
  "cli.migrate.running": "Kilo v2 への移行はすでに実行中です。ここで進行状況を表示します。",
  "cli.migrate.resuming": "Kilo v2 への移行を再開しています。",
  "cli.migrate.progress.bytes": "{{step}}: {{percent}}%（{{done}} / {{total}}）",
  "cli.migrate.progress.sessions": "{{step}}: {{done}} / {{total}}",
  "cli.migrate.progress.step": "{{step}}…",
  "cli.migrate.resume.hint": "再開するには {{command}} を、確認せずに再開するには {{yes}} を実行してください。",
  "cli.migrate.ask.backupChoice": "移行をどうしますか?",
  "cli.migrate.backupChoice.hint": "選ぶには、ターミナルで {{command}} を実行してください。",
  "cli.migrate.error.invalidChoice": "Kilo サーバーが選択内容を拒否しました: {{message}}",
  "cli.migrate.error.space":
    "バックアップに必要な空きディスク容量が不足しています: {{required}} が必要ですが、空き容量は {{available}} です。",
  "cli.migrate.error.running":
    "Kilo v1 のセッションストアを開いている次のプログラムを終了してから、{{command}} をもう一度実行してください:",
  "cli.migrate.error.unavailable":
    "Kilo サーバーが Kilo v2 への移行に応答しません。サーバーがこのバージョンの Kilo を実行していることを確認してから、もう一度お試しください。",
  "cli.migrate.error.lost":
    "Kilo サーバーとの接続が切断されました。移行は Kilo サーバーが実行されていれば続行されます。{{command}} を実行して進行状況を確認してください。",
  "cli.migrate.error.failed": "Kilo サーバーで処理を完了できませんでした: {{message}}",
  // The TUI's move to Kilo v2 (the welcome, progress and report screens).
  "tui.migration.title": "Kilo v2 へようこそ",
  "tui.migration.intro":
    "Kilo v2 はこのマシンで Kilo v1 のデータを見つけました。確認後に Kilo がデータを一度だけ移行し、完了するまでは移行のみを処理します。",
  "tui.migration.checking": "移行の状況を確認しています…",
  "tui.migration.waiting": "別の Kilo ウィンドウで移行を準備しています。このウィンドウはその進行状況を表示します。",
  "tui.migration.away": "Kilo サーバーを待機しています…",
  "tui.migration.backup.yes": "先にバックアップを作成",
  "tui.migration.backup.no": "バックアップを作成しない",
  "tui.migration.start": "移行を開始",
  "tui.migration.notReady": "準備ができていないので Kilo を終了",
  "tui.migration.running": "このマシンを Kilo v2 に移行しています",
  "tui.migration.quitHint": "終了しても、次に Kilo サーバーが実行されたときに移行は続行されます。",
  "tui.migration.resume": "移行を再開",
  "tui.migration.quit": "Kilo を終了",
  "tui.migration.continue": "Kilo に進む",
  "tui.migration.error.running":
    "Kilo v1 のセッションストアを開いている次のプログラムを終了してから、もう一度お試しください:",
  "tui.migration.error.lost": "Kilo サーバーに接続できませんでした。もう一度お試しください。",
  "tui.migration.hint": "↑↓ 選択 · enter 確定 · esc 戻る · ctrl+c 終了",
  "tui.migration.hint.continue": "enter 続行 · ctrl+c 終了",
  // VS Code while the move to Kilo v2 is pending: the sidebar welcome card, and the editor panels pointing to it.
  "vscode.migration.panel": "Kilo v2 への移行は Kilo のサイド バーで完了してください。",
  "vscode.migration.back": "戻る",
  "vscode.migration.notReady": "準備ができていません",
  "vscode.migration.notReady.note": "何も変更されていません。準備ができたら、ここで移行を開始してください。",
}
