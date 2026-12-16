import { expect, test } from "bun:test"
import { defaultParent, workerParents } from "../webview-ui/agent-manager/worker-parents"

const createdAt = "2026-12-16T12:00:00Z"
const store = {
  managedSessions: () => [
    { id: "local", worktreeId: null, createdAt },
    { id: "api", worktreeId: "feature", createdAt },
    { id: "web", worktreeId: "feature", createdAt },
    { id: "other", worktreeId: "docs", createdAt },
    { id: "child", worktreeId: "child", createdAt, parentSessionId: "api" },
  ],
  worktrees: () => ["feature", "docs", "child"].map((id) => ({
    id, label: id, path: `/${id}`, branch: `feat/${id}`, parentBranch: "main", createdAt,
  })),
  tabOrder: () => ({ feature: ["web", "api"] }),
}
const labels = { local: "Local", untitled: "Untitled" }

test("a sidebar launch only offers the clicked worktree's sessions and never guesses between background tabs", () => {
  const target = { worktreeId: "feature" }
  const options = workerParents(store, [], labels, ["other"], target)
  expect(options).toMatchObject([
    { id: "api", title: "Untitled · #2", worktree: "feature", branch: "feat/feature" },
    { id: "web", title: "Untitled · #1", worktree: "feature", branch: "feat/feature" },
  ])
  expect(defaultParent(options, "other", target)).toBeUndefined()
  expect(defaultParent(options, "web", target)).toBe("web")
  const single = { worktreeId: "docs" }
  expect(defaultParent(workerParents(store, [], labels, [], single), "web", single)).toBe("other")
})

test("a tab launch stays locked while project launches allow every eligible session", () => {
  const target = { parent: "api" }
  const tabs = ["api", "web"]
  const options = workerParents(store, [], labels, tabs, target)
  expect(options).toMatchObject([{ id: "api", title: "Untitled · #1" }])
  expect(defaultParent(options, "web", target)).toBe("api")
  expect(workerParents(store, [], labels, tabs).map((item) => item.id)).toEqual(["local", "api", "web", "other"])
})
