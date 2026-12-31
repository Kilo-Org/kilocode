import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (file: string) => fs.readFileSync(path.join(root, "pages/desktop", file), "utf8")

describe("desktop environments documentation", () => {
  it("documents package selection, bulk actions, and the update filter", () => {
    const environments = read("features/environments.md")

    expect(environments).toContain(
      "The table has a checkbox on each package row and in the header; the header checkbox selects all packages currently shown.",
    )
    expect(environments).toContain(
      "When you select one or more packages, a bulk action bar shows the selected count with **Update**, **Remove**, and **Clear**.",
    )
    expect(environments).toContain(
      "**Update** opens the Update dialog with the selected packages checked, **Remove** asks you to confirm before removing the selected packages, and **Clear** deselects all packages.",
    )
    expect(environments).toContain(
      "In the sort-and-filter menu, turn on **Only packages with updates** to show only packages that have an update available.",
    )
  })
})
