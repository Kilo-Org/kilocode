import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const page = fs.readFileSync(
  path.join(root, "pages/customize/custom-instructions.md"),
  "utf8",
)

function tabContent(label: string): string {
  const start = page.indexOf(`{% tab label="${label}" %}`)
  const end = page.indexOf("{% /tab %}", start)
  expect(start).toBeGreaterThanOrEqual(0)
  expect(end).toBeGreaterThan(start)
  return page.slice(start, end)
}

describe("Custom Instructions documentation", () => {
  it("states that global instructions load before project-level instructions in both tabs", () => {
    for (const label of ["VSCode", "CLI"]) {
      const tab = tabContent(label)
      expect(tab).toContain(
        "Global instructions are loaded before project-level instructions and apply to every session.",
      )
      expect(tab).not.toContain("Project-level instructions are loaded before global instructions")
    }
  })

  it("shows the VSCode additional instruction sources example as a JSONC object", () => {
    const tab = tabContent("VSCode")
    const match = tab.match(/```jsonc\n([\s\S]*?)```/)
    expect(match).not.toBeNull()
    const example = match![1]
    expect(example).toContain("// kilo.jsonc")
    expect(example).toContain('"instructions": [')
    expect(example).toContain('"./docs/coding-standards.md"')
    expect(example).toContain('"https://example.com/team-instructions.md"')
    expect(tab).not.toContain("```yaml")
  })
})
