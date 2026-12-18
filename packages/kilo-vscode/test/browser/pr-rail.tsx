import "@kilocode/kilo-ui/styles"
import { For, Show, createMemo, createSignal } from "solid-js"
import { render } from "solid-js/web"
import { Icon } from "@kilocode/kilo-ui/icon"
import type { PRStatus } from "../../webview-ui/src/types/messages/agent-manager"
import { ChildSummary, type SidebarChild } from "../../webview-ui/agent-manager/coordination/ChildRows"
import { PRRail, PRRailDetails } from "../../webview-ui/agent-manager/coordination/PRRail"
import "../../webview-ui/agent-manager/agent-manager.css"

const t = (key: string, params?: Record<string, string | number>) => {
  if (key === "agentManager.coordination.merged") return `${params?.count} merged`
  if (key === "agentManager.coordination.noPR") return "No pull request yet"
  if (key === "agentManager.coordination.prs") return "Pull requests of its agents"
  if (key.startsWith("agentManager.pr.checks.status.")) return { success: "Passed", failure: "Failed", pending: "Running" }[key.split(".").at(-1)!] ?? key
  if (key === "agentManager.pr.summary.approved") return "Approved"
  if (key === "agentManager.pr.summary.changesRequested") return "Changes requested"
  return key
}

type Kind = "merged" | "approved" | "open" | "running" | "failing" | "changes" | "draft" | "none"

function pr(number: number, kind: Exclude<Kind, "none">): PRStatus {
  const checks = { running: "pending", failing: "failure" }[kind as string] ?? "success"
  return {
    number,
    url: `https://github.com/acme/app/pull/${number}`,
    title: `PR ${number}`,
    state: kind === "merged" ? "merged" : kind === "draft" ? "draft" : "open",
    review: kind === "approved" ? "approved" : kind === "changes" ? "changes_requested" : null,
    checks: { status: checks as PRStatus["checks"]["status"], total: 1, passed: 0, failed: 0, pending: 0, checks: [] },
    reviewers: [],
    additions: 0,
    deletions: 0,
    files: 0,
  }
}

function group(kinds: Kind[], working: number): SidebarChild[] {
  return kinds.map((kind, index) => ({
    sessionId: `ses_${index}`,
    title: `Worker ${index + 1}`,
    activity: index >= kinds.length - working ? "busy" : "idle",
    active: false,
    pr: kind === "none" ? undefined : pr(100 + index, kind),
  }))
}

// A few live PRs between merged ones fit at full size; a group that never cleared its 25 merged agents does not.
const mixed: Kind[] = ["merged", "approved", "merged", "running", "failing", "changes", "draft", "none"]
const crowded: Kind[] = [...Array<Kind>(25).fill("merged"), "running", "approved", "failing", "running", "none"]
// Working agents keep their faces beside the rail until the row is too narrow for both.
const small: Kind[] = ["approved", "running", "merged", "merged"]
const [status, setStatus] = createSignal<Kind>("running")
document.addEventListener("checks", () => setStatus((value) => (value === "running" ? "failing" : "running")))
const workers = createMemo(() =>
  group(["merged", "merged", "merged", "merged", "merged", status(), "open", "open", "open", "none"], 3),
)

const scenarios = [
  { id: "mixed", title: "Settings migration", rows: group(mixed, 2), parent: true, width: 300 },
  { id: "mixed-narrow", title: "Settings migration", rows: group(mixed, 2), parent: true, width: 200 },
  { id: "crowded", title: "Swarm feature 30 PRs", rows: group(crowded, 3), parent: false, width: 300 },
  { id: "crowded-narrow", title: "Swarm feature 30 PRs", rows: group(crowded, 3), parent: false, width: 190 },
  { id: "small", title: "Duplicate code", rows: group(small, 2), parent: false, width: 200 },
  { id: "small-narrow", title: "Duplicate code", rows: group(small, 2), parent: false, width: 160 },
  { id: "busy", title: "Settings migration", rows: group(mixed, 5), parent: false, width: 240 },
  { id: "workers", title: "Parallel tasks", get rows() { return workers() }, parent: false, width: 240 },
].map((item) => Object.assign(item, { faces: createSignal<number>() }))

const actions = { t, onOpenPR: () => {}, onView: () => {}, onShowMerged: () => {} }

render(
  () => (
    <div class="fixture">
      <For each={scenarios}>
        {(item) => (
          <div class="sidebar" data-scenario={item.id} style={{ width: `${item.width}px` }}>
            <div class="am-worktree-item">
              <div class="am-wt-icon">
                <Icon name="branch" size="small" />
              </div>
              <div class="am-wt-content">
                <div class="am-wt-row1">
                  <span class="am-worktree-branch">
                    <span class="am-wt-name">{item.title}</span>
                  </span>
                </div>
                <div class="am-wt-row2">
                  <ChildSummary rows={item.rows} expanded={false} onToggle={() => {}} faces={item.faces[0]()} t={t} />
                  <PRRail rows={item.rows} onFaces={item.faces[1]} {...actions} />
                  <Show when={item.parent}>
                    <span class="am-pr-badge am-pr-accent-open">
                      <Icon name="pull-request" size="small" />
                      <span class="am-pr-badge-number">#72</span>
                    </span>
                  </Show>
                </div>
              </div>
            </div>
          </div>
        )}
      </For>
      <For each={[scenarios[0]!, scenarios[2]!]}>
        {(item) => (
          <div class="am-hover-card" data-list={item.id}>
            <PRRailDetails rows={item.rows} {...actions} />
          </div>
        )}
      </For>
    </div>
  ),
  document.body,
)
