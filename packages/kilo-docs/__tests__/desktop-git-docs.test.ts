import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (file: string) => fs.readFileSync(path.join(root, "pages/desktop", file), "utf8")

describe("desktop git documentation", () => {
  it("documents automatic worktree cleanup rules, thresholds, and safety checks", () => {
    const git = read("features/git.md")

    expect(git).toContain(
      "Kilo Desktop can also remove worktrees automatically. Open **Settings → Cleanup → Worktrees** to configure rules for **merged pull requests**, **deleted sessions**, **archived sessions**, and **inactive sessions**. All rules are off by default.",
    )
    expect(git).toContain(
      "The archived and inactive rules use a 7-day threshold by default: archived accepts 0–365 days (0 means immediately), and inactive accepts 1–365 days. The inactive rule keeps a worktree whose pull request is open.",
    )
    expect(git).toContain(
      "Automatic cleanup keeps the branch and session history. It only removes worktrees without pinned or busy sessions, a changed checked-out branch, or uncommitted, untracked, or conflicted files.",
    )
  })
})
