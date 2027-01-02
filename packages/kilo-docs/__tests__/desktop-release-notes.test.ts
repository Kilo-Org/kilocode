import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const releaseNotes = fs.readFileSync(path.join(root, "pages/desktop/release-notes.md"), "utf8")

const section = (version: string) => {
  const start = releaseNotes.indexOf(`## Kilo Desktop ${version}\n`)
  expect(start, `missing Kilo Desktop ${version} section`).toBeGreaterThanOrEqual(0)
  const next = releaseNotes.indexOf("\n## Kilo Desktop ", start + 1)
  return releaseNotes.slice(start, next === -1 ? undefined : next)
}

describe("desktop release notes", () => {
  it("keeps the newest release section first", () => {
    const versions = [...releaseNotes.matchAll(/^## Kilo Desktop (\d+\.\d+\.\d+)$/gm)].map((match) => match[1])

    expect(versions.indexOf("1.0.4")).toBeGreaterThanOrEqual(0)
    expect(versions.indexOf("1.0.4")).toBeLessThan(versions.indexOf("1.0.3"))
  })

  it("documents the user-visible 1.0.4 desktop changes", () => {
    const notes = section("1.0.4")

    expect(notes).toContain("**What's new**")
    expect(notes).toContain("**Improvements and bug fixes**")
    expect(notes).toContain("agent tabs and new sessions")
    expect(notes).toContain("hand off work")
    expect(notes).toContain("**Rename**")
    expect(notes).toContain("**Ask** mode")
    expect(notes).toContain("**Switch to Code and continue**")
    expect(notes).toContain("tracks its pull request")
    expect(notes).toContain("Worktree cleanup")
    expect(notes).toContain("Smart App Control")
    expect(notes).toContain("Python components")
    expect(notes).toContain("**NVIDIA Model Catalog**")
    expect(notes).toContain("**Local Model Server**")
    expect(notes).toContain("onboarding")
    expect(notes).toContain("best local coding model")
  })
})
