export const dict = {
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


  // Auto Model preview
  "autoModel.preview.button": "モデルをプレビュー",
  "autoModel.preview.buttonTooltip": "このプロンプトで Auto Model が選択するモデルをプレビュー",
  "autoModel.preview.title": "Auto Model プレビュー",
  "autoModel.preview.close": "Auto Model プレビューを閉じる",
  "autoModel.preview.loading": "プロンプトを分析中…",
  "autoModel.preview.error": "Auto Model の選択をプレビューできませんでした。",
  "autoModel.preview.retry": "再試行",
  "autoModel.preview.taskCategory": "分類されたタスクカテゴリ",
  "autoModel.preview.additionalAttributes": "追加属性",
  "autoModel.preview.attribute.contextComplexity": "コンテキストの複雑さ",
  "autoModel.preview.attribute.reasoningComplexity": "推論の複雑さ",
  "autoModel.preview.attribute.risk": "リスク",
  "autoModel.preview.attribute.executionMode": "実行モード",
  "autoModel.preview.attribute.toolsRequired": "ツールが必要",
  "autoModel.preview.notAvailable": "利用できません。",
  "autoModel.preview.yes": "はい",
  "autoModel.preview.no": "いいえ",
  "autoModel.preview.risk.low": "低",
  "autoModel.preview.risk.medium": "中",
  "autoModel.preview.risk.high": "高",
  "autoModel.preview.profile.efficient": "Auto Efficient",
  "autoModel.preview.profile.frontier": "Auto Frontier",
  "autoModel.preview.predictedSelection": "予測される選択 · {{profile}}",
  "autoModel.preview.badge.predicted": "予測",
  "autoModel.preview.badge.current": "現在",
  "autoModel.preview.badge.unavailable": "利用不可",
  "autoModel.preview.unavailableDescription":
    "現在のアカウントまたは組織のルーティングポリシーで利用可能な対象モデルがありません。",
  "autoModel.preview.table.candidate": "候補",
  "autoModel.preview.table.estCost": "推定コスト",
  "autoModel.preview.table.taskFit": "タスク適合度",
  "autoModel.preview.fit.low": "低",
  "autoModel.preview.fit.medium": "中",
  "autoModel.preview.fit.high": "高",
  "autoModel.preview.fit.veryHigh": "非常に高い",
  "autoModel.preview.consider": "{{profile}} を検討",
  "autoModel.preview.stale": "プロンプトが変更されました —「モデルをプレビュー」をクリックして更新してください。",
  "autoModel.preview.disclaimer.illustrative":
    "分類、属性、見積もり、モデル名は説明用の例であり、実際のルーティングや料金ではありません。不足している属性は「利用できません。」と表示されます。最終的な選択とコストは異なる場合があります。",
  "autoModel.preview.disclaimer.live":
    "不足している属性は「利用できません。」と表示されます。最終的な選択とコストは異なる場合があります。",
}
