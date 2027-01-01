import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (file: string) => fs.readFileSync(path.join(root, "pages/desktop", file), "utf8")

describe("desktop cleanup documentation", () => {
  it("documents the Cleanup section and its shared behavior", () => {
    const general = read("settings/general.md")
    const start = general.indexOf("## Cleanup")
    const end = general.indexOf("\n## Privacy", start)

    expect(general).toContain("cleanup")
    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)

    const cleanup = general.slice(start, end)

    expect(cleanup).toContain("Every rule is off by default")
    expect(cleanup).toContain("shared **Discard** and **Apply** bar")
    expect(cleanup).toContain("immediately runs cleanup on matching sessions and worktrees")
    expect(cleanup).toContain("deletion preview prompts you to confirm before they are permanently deleted")
    expect(cleanup).toContain("Worktrees with uncommitted changes are skipped")
    expect(cleanup).toContain("deleting a worktree never removes branches or session history")
  })

  it("documents Sessions cleanup rules and defaults", () => {
    const general = read("settings/general.md")
    const start = general.indexOf("### Sessions", general.indexOf("## Cleanup"))
    const end = general.indexOf("\n### Worktrees", start)

    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)

    const sessions = general.slice(start, end)

    expect(sessions).toContain("**Inactive sessions** — choose **Off** (the default), **Archive**, or **Delete**")
    expect(sessions).toContain("Defaults to **7** days and accepts **1–365** days")
    expect(sessions).toContain("**Keep sessions with an open pull request**")
    expect(sessions).toContain("**When pull request is merged** and **When pull request is closed**")
    expect(sessions).toContain("each rule chooses **Off** (the default), **Archive**, or **Delete** for sessions whose pull request was merged or closed")
  })

  it("documents Worktrees cleanup rules and defaults", () => {
    const general = read("settings/general.md")
    const start = general.indexOf("### Worktrees", general.indexOf("## Cleanup"))
    const end = general.indexOf("\n## Privacy", start)

    expect(start).toBeGreaterThanOrEqual(0)
    expect(end).toBeGreaterThan(start)

    const worktrees = general.slice(start, end)

    expect(worktrees).toContain("All worktree rules default to **Off**")
    expect(worktrees).toContain("**Delete merged worktrees**")
    expect(worktrees).toContain("**Delete worktrees for deleted sessions**")
    expect(worktrees).toContain("**Delete worktrees for archived sessions**")
    expect(worktrees).toContain("**Delete after** defaults to **7** days and accepts **0–365** days; **0** deletes immediately")
    expect(worktrees).toContain("**Delete inactive worktrees**")
    expect(worktrees).toContain("defaults to **7** days and accepts **1–365** days")
    expect(worktrees).toContain("worktrees with open pull requests are skipped")
  })
})
