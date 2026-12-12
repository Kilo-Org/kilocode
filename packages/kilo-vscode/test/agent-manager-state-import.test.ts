import { afterEach, beforeEach, describe, expect, it } from "bun:test"
import * as fs from "node:fs"
import * as os from "node:os"
import * as path from "node:path"
import { WorktreeStateManager } from "../src/agent-manager/WorktreeStateManager"

// The Agent Manager state is `.kilo/agent-manager.json`, the file Kilo v1 uses in the same format.
describe("Agent Manager state shared with Kilo v1", () => {
  let root: string
  let file: string

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "am-state-shared-"))
    file = path.join(root, ".kilo", "agent-manager.json")
    fs.mkdirSync(path.dirname(file), { recursive: true })
  })

  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })

  it("loads the v1 state file in place and writes back to it", async () => {
    fs.writeFileSync(
      file,
      JSON.stringify({
        worktrees: {
          "wt-1": { branch: "feature", path: path.join(root, "worktree"), parentBranch: "main", createdAt: 1 },
        },
        sessions: { "ses-1": { worktreeId: "wt-1", createdAt: 2 } },
        reviewDiffStyle: "split",
        sessionsCollapsed: true,
      }),
    )

    const state = new WorktreeStateManager(root, () => undefined)
    expect((await state.load()).status).toBe("loaded")
    expect(state.getWorktrees().map((wt) => wt.id)).toEqual(["wt-1"])
    expect(state.getSessions("wt-1").map((session) => session.id)).toEqual(["ses-1"])
    expect(state.getReviewDiffStyle()).toBe("split")
    expect(state.getSessionsCollapsed()).toBe(true)

    state.setReviewDiffStyle("unified")
    await state.flush()
    const written = JSON.parse(fs.readFileSync(file, "utf8"))
    // The default style is not written, so the setting shows as the key leaving the shared file.
    expect(written.reviewDiffStyle).toBeUndefined()
    expect(written.sessionsCollapsed).toBe(true)
    expect(Object.keys(written.worktrees)).toEqual(["wt-1"])
    expect(Object.keys(written.sessions)).toEqual(["ses-1"])
    expect(fs.readdirSync(path.join(root, ".kilo")).filter((name) => name.startsWith("agent-manager"))).toEqual([
      "agent-manager.json",
    ])
    expect(fs.existsSync(path.join(root, ".kilo2"))).toBe(false)
  })

  it("adds no session again after an import, because the v1 sessions are already in the shared state", async () => {
    fs.writeFileSync(
      file,
      JSON.stringify({ worktrees: {}, sessions: { "ses-v1": { worktreeId: null, createdAt: "2026-11-10T00:00:00Z" } } }),
    )
    const state = new WorktreeStateManager(root, () => undefined)
    await state.load()
    expect(await state.importLegacySessions(Date.parse("2026-11-05T00:00:00Z"), async () => true)).toBe(0)
    expect(state.getSessions().map((session) => session.id)).toEqual(["ses-v1"])
  })

  it("reports a missing state when the file does not exist", async () => {
    const state = new WorktreeStateManager(root, () => undefined)
    expect((await state.load()).status).toBe("missing")
  })
})
