import { useLanguage } from "../../src/context/language"

export function TerminalLoadError() {
  const { t } = useLanguage()
  return (
    <div class="am-terminal-recovery" role="status">
      {t("agentManager.terminal.errorTitle")}
    </div>
  )
}
