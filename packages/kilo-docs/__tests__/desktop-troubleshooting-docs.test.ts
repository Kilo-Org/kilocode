import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const troubleshooting = fs.readFileSync(path.join(root, "pages/desktop/troubleshooting.md"), "utf8")

describe("desktop troubleshooting documentation", () => {
  it("documents the current moved-to-v2 dialog copy and controls", () => {
    expect(troubleshooting).toContain("*You've moved to v2, please update*")
    expect(troubleshooting).toContain("*You've already started migrating to Kilo V2*")
    expect(troubleshooting).toContain("**Restore your V1 backup**")
    expect(troubleshooting).toContain("**Try again**")
    expect(troubleshooting).toContain("**Download Kilo Desktop V2**")
    expect(troubleshooting).toContain("**Check for updates**")
    expect(troubleshooting).toContain("**Restart to update**")
    expect(troubleshooting).not.toContain("Open restore steps")
  })

  it("points to the move report and install record instead of claiming the dialog shows the backup folder", () => {
    expect(troubleshooting).toContain("The dialog doesn't show a backup folder.")
    expect(troubleshooting).toContain("The report at the end of the move shows it")
    expect(troubleshooting).toContain("`backup` entry in `~/.local/share/kilo/v2-install.json`")
    expect(troubleshooting).toContain("Without a backup, data that moved to Kilo v2 can't return to Kilo v1.")
    expect(troubleshooting).not.toContain("The dialog shows a backup folder")
  })
})
