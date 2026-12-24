export const dict = {
  "agentManager.session.independent": "Swarm 없이 새 세션 시작",
  "agentManager.worker.mode": "Swarm 에이전트",
  "agentManager.worker.add": "Swarm 에이전트 추가…",
  "agentManager.worker.new": "새 Swarm 에이전트…",
  "agentManager.worker.start": "Swarm 에이전트 시작",
  "agentManager.worker.joins": "상위 세션:",
  "agentManager.worker.choose": "상위 세션 선택",
  "agentManager.worker.unavailable": "세션을 사용할 수 없습니다",
  "agentManager.worker.hint": "상위 세션을 중단하지 않고 보드와 메모장을 공유합니다.",
  "session.model.connecting": "모델에 연결하는 중…",
  "session.model.switch": "모델 전환…",
  "session.provider.unavailable": "일시적으로 공급자를 사용할 수 없습니다",
  "session.retry.countdown": "{{seconds}}초 후 다시 시도",
  "session.model.connectionFailed": "Kilo에서 {{model}}에 연결할 수 없습니다.",
  "session.model.unavailable": "Kilo에서 {{model}}에 연결할 수 없습니다. 다시 시도하거나 다른 모델을 선택하세요.",

  "settings.aboutKiloCode.sessionSync.title": "Kilo Cloud와 세션 동기화",
  "settings.aboutKiloCode.sessionSync.description":
    "대화를 백업하고 휴대폰에서 확인하거나 Cloud Agent로 이어서 작업하세요. Remote 제어를 켜면 휴대폰이나 브라우저에서 실행 중인 데스크톱 세션을 조작할 수도 있습니다.",
  "settings.aboutKiloCode.sessionSync.yourPreference": "개인 설정",
  "settings.aboutKiloCode.sessionSync.off":
    "이 기기의 새 세션과 변경 사항은 Kilo Cloud에 동기화되지 않습니다.",
  "settings.aboutKiloCode.sessionSync.unavailable": "사용할 수 없음",
  "settings.aboutKiloCode.sessionSync.orgDenied":
    "{{organization}} 조직의 동기화가 꺼져 있습니다. 소속 조직에서는 로컬 세션을 Kilo Cloud와 동기화하는 것을 허용하지 않습니다.",
  "settings.aboutKiloCode.sessionSync.orgDeniedUnnamed":
    "소속 조직에서는 로컬 세션을 Kilo Cloud와 동기화하는 것을 허용하지 않습니다.",

  // Kilo Gateway provider translations
  "provider.connect.kiloGateway.byok.prefix": "더 많은 사용 통계를 보려면 ",
  "provider.connect.kiloGateway.byok.link": "Kilo's Gateway를 통해 BYOK",
  "provider.connect.kiloGateway.byok.suffix": "를 사용하세요.",

  // Provider settings translations
  "settings.providers.group.recommended": "추천",
  "settings.providers.note.kilo": "500개 이상의 AI 모델 이용 가능",
  "settings.providers.note.opencode": "Claude, GPT, Gemini 등을 포함한 엄선된 모델",
  "settings.providers.note.anthropic": "Pro 및 Max를 포함한 Claude 모델에 직접 액세스",
  "settings.providers.note.deepseek": "추론 및 코딩 작업을 위한 DeepSeek 모델",
  "settings.providers.note.copilot": "코딩 지원을 위한 Claude 모델",
  "settings.providers.note.openai": "API 키 또는 ChatGPT 로그인으로 사용하는 GPT 및 Codex 모델",
  "settings.providers.note.google": "빠르고 구조화된 응답을 위한 Gemini 모델",
  "settings.providers.note.openrouter": "하나의 제공업체에서 모든 지원 모델에 액세스",
  "settings.providers.note.vercel": "스마트 라우팅으로 AI 모델에 통합 액세스",

  // Reasoning block label
  "ui.reasoning.label": "추론",

  // Marketplace
  "marketplace.card.installed": "설치됨",
  "marketplace.card.install": "설치",
  "marketplace.card.remove": "제거",
  "marketplace.card.removeScope": "제거 ({{scope}})",
  "marketplace.card.showMore": "더 보기",
  "marketplace.card.showLess": "접기",
  "marketplace.install.title": "{{name}} 설치",
  "marketplace.install.scope": "범위",
  "marketplace.install.scope.project": "프로젝트",
  "marketplace.install.scope.global": "글로벌",
  "marketplace.install.scope.project.description":
    "이 프로젝트에만 적용됩니다. 설치된 파일을 버전 관리에 추가하고 팀과 공유할 수 있습니다.",
  "marketplace.install.scope.global.description": "이 컴퓨터의 모든 프로젝트에 적용됩니다. 사용자 구성에 저장됩니다.",
  "marketplace.install.destination": "설치 위치",
  "marketplace.install.includedSkills": "포함된 스킬",
  "marketplace.install.about.mcp":
    "MCP 서버는 외부 서비스나 로컬 프로그램과 작업할 수 있는 추가 도구를 Kilo에 제공합니다.",
  "marketplace.install.about.agent": "에이전트는 자체 지침과 권한을 가진 재사용 가능한 역할을 추가합니다.",
  "marketplace.install.about.skill": "스킬은 필요할 때 Kilo가 불러올 수 있는 작업별 지침과 리소스를 추가합니다.",
  "marketplace.install.mcp.warning":
    "MCP 서버는 로컬 명령을 실행하거나 외부 서비스에 연결할 수 있습니다. 권한 설정에서 자동으로 허용하지 않는 한 Kilo는 도구를 사용하기 전에 권한을 요청합니다.",
  "marketplace.install.project.warning":
    "프로젝트 파일이 버전 관리에 추가될 수 있습니다. 구성에서 환경 변수를 참조하는 경우가 아니면 여기에 비밀 정보를 저장하지 마세요.",
  "marketplace.install.learnMore": "Marketplace 설치 방식 알아보기",
  "marketplace.install.learnMcp": "MCP 자세히 알아보기",
  "marketplace.install.about.plugin":
    "플러그인은 Kilo에 사용자 정의 도구와 통합 기능을 추가합니다. 플러그인은 모든 권한으로 실행됩니다.",
  "marketplace.install.plugin.warning":
    "플러그인은 모든 권한으로 코드를 실행합니다. 사용자의 파일을 읽고 변경하고, 명령을 실행하며, 사용자의 인증 정보와 네트워크에 접근할 수 있습니다. 신뢰할 수 있는 플러그인만 설치하세요.",
  "marketplace.intro":
    "재사용 가능한 에이전트, 스킬, MCP 도구 및 플러그인을 하나의 프로젝트 또는 모든 프로젝트에 설치하세요.",
  "marketplace.intro.learnMore": "Marketplace 정보",
  "marketplace.install.prerequisites": "사전 요구 사항",
  "marketplace.install.installing": "설치 중...",
  "marketplace.install.cancel": "취소",
  "marketplace.install.success": "성공적으로 설치되었습니다!",
  "marketplace.install.failed": "설치 실패",
  "marketplace.install.done": "완료",
  "marketplace.install.close": "닫기",
  "marketplace.install.mcp.signIn.message": "{{name}}이(가) 설치되었지만, 도구를 사용하려면 먼저 로그인해야 합니다.",
  "marketplace.install.mcp.signIn.button": "로그인",
  "marketplace.install.mcp.signIn.waiting": "브라우저 로그인을 기다리는 중…",
  "marketplace.install.mcp.signIn.cancel": "취소",
  "marketplace.install.mcp.signIn.skip": "나중에",
  "marketplace.install.mcp.signIn.success": "{{name}}에 로그인했습니다.",
  "marketplace.install.mcp.signIn.failed": "{{name}} 로그인에 실패했습니다.",
  "marketplace.remove.title": "{{name}}을(를) 제거하시겠습니까?",
  "marketplace.remove.confirm": "이 {{type}}을(를) 제거하시겠습니까? {{scope}} 구성에서 제거됩니다.",
  "marketplace.remove.cancel": "취소",
  "marketplace.remove.mcp.skills": "이 설치에 속한 동반 스킬도 제거됩니다. 별도로 설치된 스킬은 유지됩니다.",
  "marketplace.remove.confirm.button": "제거",
  "marketplace.search": "검색...",
  "marketplace.filter.all": "모든 항목",
  "marketplace.filter.notInstalled": "설치되지 않음",
  "marketplace.filter.relevant": "내 작업 영역과 관련됨",
  "marketplace.empty": "항목을 찾을 수 없음",
  "marketplace.empty.relevant": "이 작업 영역과 관련된 마켓플레이스 항목을 찾을 수 없습니다.",
  "marketplace.badge.mcpServer": "MCP 서버",
  "marketplace.badge.skills": "스킬 포함",
  "marketplace.card.by": "제작: {{author}}",
  "marketplace.install.method": "설치 방법",
  "marketplace.install.parameters": "매개변수",
  "marketplace.install.optional": "(선택 사항)",
  "marketplace.scope.project": "프로젝트",
  "marketplace.scope.global": "글로벌",
  "marketplace.remove.type.mcp": "MCP 서버",
  "marketplace.remove.type.plugin": "플러그인",
  "marketplace.remove.type.skill": "스킬",
  "marketplace.remove.type.agent": "에이전트",
  "marketplace.remove.failed": "{{name}} 제거 실패",
  "marketplace.install": "설치",
  "marketplace.filter.installed": "설치됨",
  "marketplace.error.dismiss": "닫기",
  "marketplace.warning.busyOne": "하나의 세션이 실행 중이며 중단됩니다",
  "marketplace.warning.busyMany": "여러 세션이 실행 중이며 중단됩니다",
  "marketplace.warning.installAnyway": "그래도 설치",
  "marketplace.warning.cancel": "취소",
  "marketplace.contribute.prompt": "스킬, 에이전트, MCP 서버 또는 플러그인이 없나요?",
  "marketplace.contribute.cta": "GitHub에서 기여하기",
  "marketplace.migration.notice":
    "모드가 에이전트로 대체되었습니다. 이전에 마켓플레이스 모드를 설치한 경우 새 형식으로 마이그레이션하려면 해당 모드를 제거하고 에이전트로 다시 설치하세요.",

  // Plan follow-up question shown after plan_exit
  "plan.followup.header": "구현",
  "plan.followup.question": "구현할 준비가 되셨나요?",
  "plan.followup.answer.newSession": "새 세션 시작",
  "plan.followup.answer.newSession.description": "깨끗한 컨텍스트의 새 세션에서 구현",
  "plan.followup.answer.continue": "여기서 계속하기",
  "plan.followup.answer.continue.description": "이 세션에서 계획 구현",
  "plan.followup.answer.keepRefining": "계속 다듬기",
  "plan.followup.answer.keepRefining.description": "아직 구현하지 않고 계획을 계속 진행",

  // Slow-repo snapshot prompt
  "snapshot.slowRepo.header": "스냅샷이 느립니다",
  "snapshot.slowRepo.question":
    "리포지토리 크기 때문인지 스냅샷 시스템 초기화에 시간이 오래 걸리고 있습니다.\n\n이 리포지토리에서 스냅샷을 비활성화하시겠습니까?",
  "snapshot.slowRepo.answer.continue": "스냅샷 계속 사용",
  "snapshot.slowRepo.answer.continue.description":
    "스냅샷이 완료될 때까지 기다리세요. 초기 스냅샷이 만들어지면 이후 턴은 빠릅니다.",
  "snapshot.slowRepo.answer.disable": "이 프로젝트에서 비활성화",
  "snapshot.slowRepo.answer.disable.description":
    "이 프로젝트의 Kilo 스냅샷을 끕니다. Kilo 변경에 대한 실행 취소/다시 실행은 사용할 수 없지만 git은 여전히 모든 것을 추적합니다.",

  // Edit-tool header and shell-tool section labels
  "ui.messagePart.openInDiffViewer": "차이점 뷰어에서 열기",
  "ui.messagePart.openInEditor": "편집기에서 열기",

  // Message feedback (thumbs up/down per assistant response)
  "ui.message.feedback.helpful": "도움이 됐어요",
  "ui.message.feedback.notHelpful": "도움이 안 됐어요",
  "ui.message.feedback.clearRating": "평가 지우기",
  // Chart tool card
  "ui.tool.chart": "차트",
  "ui.tool.chart.invalid": "잘못된 차트 구성입니다 — type과 data가 필요합니다",
  "ui.tool.chart.failed": "차트를 렌더링하지 못했습니다",
  // Browser tools: backend, observation, sensitive steps and origin grants.
  "browser.command.title": "브라우저 설정",
  "browser.command.starting": "Kilo가 아직 시작 중입니다. 잠시 후 다시 시도하세요.",
  "browser.command.description": "브라우저 백엔드, 실행 가능 여부, 출처 권한을 표시",
  "browser.command.backend": "백엔드",
  "browser.command.observation": "관찰",
  "browser.command.sensitive": "민감한 단계",
  "browser.command.grants": "출처 권한",
  "browser.backend.playwright": "내장 브라우저(Playwright)",
  "browser.backend.extension": "Kilo 브라우저 확장",
  "browser.backend.off": "꺼짐",
  "browser.backend.offHint": "에이전트에게서 브라우저 도구 숨기기",
  "browser.observation.full": "전체 스냅샷",
  "browser.observation.diff": "변경된 내용만",
  "browser.observation.none": "상태만",
  "browser.sensitive.allowed": "묻지 않고 실행",
  "browser.sensitive.asks": "사람에게 묻기",
  "browser.grants.title": "브라우저 출처 권한",
  "browser.grants.none": "아직 출처 규칙이 없습니다",
  "browser.grants.all": "모든 출처 허용",
  "browser.grants.everyOriginAsk": "모든 출처 → 확인",
  "browser.grants.everyOriginDeny": "모든 출처 → 거부",
  "browser.grants.editHint": "Kilo Code 설정의 '웹 도구' 탭, '사이트 권한'에서 규칙을 편집하세요.",
  "browser.state.ready": "준비됨",
  "browser.state.unavailable": "사용할 수 없음",
  "browser.state.readyHint": "Kilo가 소유한 Chromium 프로필이며 첫 브라우저 호출에서 시작됩니다",
  "browser.state.extensionHint": "Kilo 브라우저 확장을 연결해 자신의 브라우저를 사용하세요",
  "browser.command.usage":
    "설정에는 /browser, 이 세션에 활성 탭을 넘기려면 /browser share, 마지막으로 종료된 탭 그룹을 다시 사용하려면 /browser adopt를 사용하세요.",
  // Browser permission prompt: one class on one origin, or one sensitive step.
  "browser.permission.read.title": "{{origin}}의 페이지 읽기",
  "browser.permission.act.title": "{{origin}}에서 클릭 및 입력",
  "browser.permission.navigate.title": "{{origin}}의 페이지 열기",
  "browser.permission.read.detail": "승인하면 이 세션이 끝날 때까지 {{origin}}의 페이지를 읽을 수 있습니다.",
  "browser.permission.act.detail":
    "승인하면 이 세션이 끝날 때까지 {{origin}}에서 클릭, 입력, 페이지 스크립트 실행을 할 수 있습니다.",
  "browser.permission.navigate.detail": "승인하면 이 세션이 끝날 때까지 {{origin}}의 페이지를 열 수 있습니다.",
  "browser.permission.frame": "이 출처는 페이지 내부의 프레임이며 페이지 자체가 아닙니다.",
  "browser.permission.sensitive.title": "{{origin}}의 민감한 브라우저 단계",
  "browser.permission.sensitive.reason": "이유: {{reason}}",
  "browser.permission.sensitive.once": "이 단계는 사람만 승인할 수 있습니다. 승인은 이 단계 하나에만 적용됩니다.",
  // `/browser share` and `/browser adopt`.
  "browser.share.title": "활성 브라우저 탭 공유",
  "browser.share.description": "브라우저의 활성 탭을 이 세션의 탭 그룹으로 옮깁니다",
  "browser.share.done": "활성 탭이 이 세션의 탭 그룹으로 옮겨졌습니다.",
  "browser.adopt.title": "종료된 브라우저 탭 그룹 다시 사용",
  "browser.adopt.description": "이 세션에 가장 최근에 종료된 Kilo 탭 그룹을 줍니다",
  "browser.adopt.done": "이 세션은 이제 마지막으로 종료된 탭 그룹을 사용합니다.",
  "browser.adopt.none": "다시 사용할 종료된 탭 그룹이 없습니다.",
  "browser.adopt.kept": "이 세션에는 이미 자체 탭이 있으며 그대로 유지됩니다.",
  "browser.adopt.unconfirmed":
    "마지막으로 종료된 탭 그룹을 다시 사용하도록 브라우저에 요청했습니다. 실행되었는지 확인하려면 Kilo 브라우저 확장을 업데이트하세요.",
  "browser.control.notExtension": "탭 공유와 다시 사용에는 Kilo 브라우저 확장이 필요합니다. /browser에서 선택하세요.",
  "browser.control.organizationOff": "조직에서 Kilo의 브라우저 제어를 껐습니다.",
  // Notices for a browser call the user has to act on.
  "browser.notice.unavailableTitle": "브라우저를 사용할 수 없음",
  "browser.notice.outdatedTitle": "브라우저 확장이 오래됨",
  "browser.notice.stopped": "이 세션의 브라우저를 중지했습니다. 탭을 돌려주려면 /browser adopt를 실행하세요.",
  "browser.notice.extension":
    "Kilo 브라우저 확장이 {{browser}}에 연결되었습니다. 브라우저 도구에 내장 브라우저 대신 내 브라우저를 사용할까요?",
  "browser.notice.switch": "내 브라우저 사용",
  "settings.browser.status.extension.waiting": "브라우저 확장을 기다리는 중",
  "settings.browser.origins.saved.title": "채팅에서 허용됨",
  "settings.browser.origins.saved.description":
    "이 작업 영역에서 채팅의 항상 허용으로 허용한 사이트입니다. 위 규칙에 더해 적용됩니다.",
  "settings.browser.origins.saved.empty": "아직 채팅에서 허용한 사이트가 없습니다.",
  "settings.browser.origins.saved.failed": "저장된 권한을 사용할 수 없음",
  "settings.browser.origins.saved.revoke": "철회",
  "ui.permission.reason": "이유: {{reason}}",

  // Auto-approve toggle for the TUI (`/auto-approve`, Ctrl+Alt+A).
  "tui.autoApprove.title": "자동 승인 전환",
  "tui.autoApprove.description": "모든 클라이언트의 권한 요청을 자동으로 승인하고 이 설정을 기억합니다",
  "tui.autoApprove.enabled": "자동 승인이 활성화되었습니다. 권한 요청이 자동으로 승인됩니다.",
  "tui.autoApprove.disabled": "자동 승인이 비활성화되었습니다.",
  "tui.autoApprove.projectDisabled": "이 프로젝트의 설정에서 자동 승인이 비활성화되어 있습니다.",
  "tui.autoApprove.saveFailed": "자동 승인 설정을 저장하지 못했습니다.",

  // Model picker details
  "model.preview.priceDisclaimer": "실제 요금은 선택된 공급자에 따라 다를 수 있습니다.",
  "model.preview.byokBilling": "일반적으로 공급자 계정에 청구됩니다.",

  // Session transcript export
  "session.export.success": "세션 기록을 Markdown으로 내보냈습니다.",
  "session.export.error": "세션 기록을 내보내지 못했습니다",

  // Session recap
  "session.recap.label": "요약",
  "session.recap.generating": "중단한 지점을 요약하는 중…",
  "session.recap.dismiss": "닫기",

  // Side question (/btw)
  "session.btw.description": "대화에 추가하지 않고 짧은 질문하기",
  "session.btw.generating": "생각하는 중…",
  "session.btw.empty": "반환된 답변이 없습니다.",
  "session.btw.copy": "답변 복사",
  "session.btw.dismiss": "닫기",
}
