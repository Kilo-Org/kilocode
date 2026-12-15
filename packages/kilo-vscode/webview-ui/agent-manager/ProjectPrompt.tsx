/** @jsxImportSource solid-js */
import { createMemo, createSignal, Show } from "solid-js"
import { Button } from "@kilocode/kilo-ui/button"
import { Icon } from "@kilocode/kilo-ui/icon"
import { useLanguage } from "../src/context/language"
import type { AgentProjectSnapshot } from "../src/types/messages/agent-manager"
import { useBridge } from "./v2/vscode"

export function createProjectCatalog() {
  const [catalog, setProjectList] = createSignal<AgentProjectSnapshot[]>()
  const [stateRestricted, setRestricted] = createSignal(false)
  const projectList = createMemo(() => catalog() ?? [])
  const sidebarProjects = createMemo(() => projectList().filter((project) => !project.restricted))
  // Restricted roots skip worktree initialization. An empty catalog is distinct from one still loading.
  const restricted = createMemo(() => projectList().find((p) => p.active)?.restricted ?? stateRestricted())
  const needsProject = createMemo(() => catalog()?.length === 0 || restricted())
  return { projectList, sidebarProjects, setProjectList, setRestricted, restricted, needsProject }
}

export function ProjectPrompt(props: { restricted: boolean }) {
  const { t } = useLanguage()
  const vscode = useBridge()
  return (
    <div class="am-empty-state am-restricted-state" role="status">
      <div class="am-empty-state-icon">
        <Icon name="branch" size="large" />
      </div>
      <div class="am-empty-state-text">{t("agentManager.setup.error.not_git_repo")}</div>
      <Show when={props.restricted}>
        <div class="am-project-reason">{t("agentManager.project.restricted")}</div>
      </Show>
      <Button variant="primary" onClick={() => vscode.postMessage({ type: "agentManager.addProject" })}>
        {t("agentManager.project.openLocal")}
      </Button>
    </div>
  )
}
