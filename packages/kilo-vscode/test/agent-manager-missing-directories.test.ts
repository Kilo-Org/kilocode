import { describe, expect, it } from "bun:test"
import { createRoot } from "solid-js"
import { createAppDirectories } from "../webview-ui/agent-manager/app-directories"
import { createProjectStore } from "../webview-ui/agent-manager/project/store"
import type { AgentManagerStateMessage, WorktreeState } from "../webview-ui/src/types/messages/agent-manager"

function tree(id: string): WorktreeState {
  return {
    id,
    branch: id,
    path: `/repo/.kilo/worktrees/${id}`,
    parentBranch: "main",
    createdAt: "2026-08-01T00:00:00.000Z",
  }
}

function state(health: AgentManagerStateMessage["worktreeHealth"], stale: string[] = []): AgentManagerStateMessage {
  return {
    type: "agentManager.state",
    worktrees: [tree("ok"), tree("restorable"), tree("gone"), tree("probed")],
    sessions: [],
    worktreeHealth: health,
    staleWorktreeIds: stale,
  } as AgentManagerStateMessage
}

describe("missingDirectories", () => {
  it("lists the worktree folders the host found deleted on disk, and drops a restored one", () => {
    createRoot((dispose) => {
      const store = createProjectStore("prj")
      const directories = createAppDirectories({
        projects: () => [{ id: "prj", root: "/repo" } as never],
        activeProjectId: () => "prj",
        store: () => store,
        currentProjectId: () => "prj",
        selection: () => null,
        managedSessions: () => [],
        openTabs: () => [],
      })
      store.applyState(
        state({ restorable: "absent-restorable", gone: "absent-gone", ok: "unavailable" }, ["probed"]),
      )
      expect(directories.missingDirectories()).toEqual([
        "/repo/.kilo/worktrees/restorable",
        "/repo/.kilo/worktrees/gone",
        "/repo/.kilo/worktrees/probed",
      ])

      store.applyState(state({ gone: "absent-gone" }))
      expect(directories.missingDirectories()).toEqual(["/repo/.kilo/worktrees/gone"])
      dispose()
    })
  })
})

describe("retained", () => {
  it("keeps expanded background project worktrees alive across project switches and drops collapsed or deleted ones", () => {
    createRoot((dispose) => {
      const storeA = createProjectStore("prj-a")
      const storeB = createProjectStore("prj-b")
      storeA.applyState({
        type: "agentManager.state",
        worktrees: [
          {
            id: "wt-a1",
            branch: "a1",
            path: "/repo-a/.kilo/worktrees/a1",
            parentBranch: "main",
            createdAt: "2026-08-01T00:00:00.000Z",
          },
        ],
        sessions: [],
      } as AgentManagerStateMessage)
      storeB.applyState({
        type: "agentManager.state",
        worktrees: [
          {
            id: "wt-b1",
            branch: "b1",
            path: "/repo-b/.kilo/worktrees/b1",
            parentBranch: "main",
            createdAt: "2026-08-01T00:00:00.000Z",
          },
        ],
        sessions: [],
      } as AgentManagerStateMessage)

      let expandedA = true
      let active = "prj-b"
      const directories = createAppDirectories({
        projects: () => [
          { id: "prj-a", root: "/repo-a", expanded: expandedA, active: active === "prj-a", pinned: false } as never,
          { id: "prj-b", root: "/repo-b", expanded: true, active: active === "prj-b", pinned: false } as never,
        ],
        activeProjectId: () => active,
        store: (id) => (id === "prj-a" ? storeA : storeB),
        currentProjectId: () => active,
        selection: () => "wt-b1",
        managedSessions: () => [],
        openTabs: () => [],
      })

      expect(directories.retained()).toEqual([
        "/repo-a",
        "/repo-a/.kilo/worktrees/a1",
        "/repo-b",
        "/repo-b/.kilo/worktrees/b1",
      ])

      // Deleting a worktree from an expanded background project drops its directory.
      storeA.applyState({ type: "agentManager.state", worktrees: [], sessions: [] } as AgentManagerStateMessage)
      expect(directories.retained()).toEqual(["/repo-a", "/repo-b", "/repo-b/.kilo/worktrees/b1"])

      // Collapsing a background project drops its root and worktrees.
      storeA.applyState({
        type: "agentManager.state",
        worktrees: [
          {
            id: "wt-a2",
            branch: "a2",
            path: "/repo-a/.kilo/worktrees/a2",
            parentBranch: "main",
            createdAt: "2026-08-01T00:00:00.000Z",
          },
        ],
        sessions: [],
      } as AgentManagerStateMessage)
      expandedA = false
      expect(directories.retained()).toEqual(["/repo-b", "/repo-b/.kilo/worktrees/b1"])

      dispose()
    })
  })
})
