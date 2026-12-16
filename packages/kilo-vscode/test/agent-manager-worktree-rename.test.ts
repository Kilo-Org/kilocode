import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { WorktreeStateManager } from "../src/agent-manager/WorktreeStateManager"
import { childRow, ownedChildren } from "../webview-ui/agent-manager/coordination/children"
import { createWorktreeRename } from "../webview-ui/agent-manager/worktree-rename"

test("renaming a worker persists its display label independently of its parent, branch and session title", async () => {
  const root = await mkdtemp(join(tmpdir(), "worker-rename-"))
  const state = new WorktreeStateManager(root, () => {})
  try {
    const parent = state.addWorktree({ branch: "dashboard", path: root, parentBranch: "main", label: "Dashboard" })
    const worker = state.addWorktree({ branch: "chart", path: join(root, "chart"), parentBranch: "main" })
    state.addSession("lead", parent.id)
    state.addSession("child", worker.id, "lead")
    state.ownWorktree(worker.id, "child")
    const row = () => childRow(ownedChildren(state.getSessions(), state.getWorktrees())[0]!, () => "Session", () => "idle")
    const rename = createWorktreeRename((id, label) => state.updateWorktreeLabel(id, label))
    const draft = rename.start(worker.id, row().title)
    expect(draft.label).toBe("Session")
    expect(rename.draft(parent.id)).toBeUndefined()
    rename.finish(draft, "  Chart layout  ")
    await state.flush()
    await state.load()
    expect(row()).toMatchObject({ title: "Chart layout", worktreeId: worker.id, sessionId: "child" })
    expect(state.getWorktree(worker.id)?.branch).toBe("chart")
    expect(state.getWorktree(parent.id)?.label).toBe("Dashboard")
  } finally {
    await state.flush()
    await rm(root, { recursive: true, force: true })
  }
})

test("cancelling, submitting blanks and blurring a dismissed editor never save a second label", () => {
  const saved: string[][] = []
  const rename = createWorktreeRename((id, label) => saved.push([id, label]))
  const first = rename.start("worker", "Chart")
  rename.finish(first)
  rename.finish(first, "Discarded")
  rename.finish(rename.start("worker", "Chart"), "   ")
  const next = rename.start("sibling", "Table")
  rename.finish(first, "Late blur")
  rename.finish(next, "Table filters")
  rename.finish(next, "Table filters")
  expect(saved).toEqual([["sibling", "Table filters"]])
  expect(rename.draft("sibling")).toBeUndefined()
})
