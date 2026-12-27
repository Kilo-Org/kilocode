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

function outsideTabs(): string {
  return page.replace(/\{% tabs %\}[\s\S]*?\{% \/tabs %\}/g, "")
}

describe("Custom Instructions documentation", () => {
  it("states once outside platform tabs that global instructions load before project-level instructions", () => {
    const shared = outsideTabs()
    expect(shared).toContain(
      "Global instructions are loaded before project-level instructions and apply to every session.",
    )
    expect(shared).not.toContain("Project-level instructions are loaded before global instructions")
    expect(page.match(/Global instructions are loaded before project-level instructions/g)?.length).toBe(1)
    for (const label of ["VSCode", "CLI"]) {
      expect(tabContent(label)).not.toContain("Global instructions are loaded before project-level instructions")
    }
  })

  it("shows the additional instruction sources example as a shared JSONC object outside platform tabs", () => {
    const shared = outsideTabs()
    const section = shared.slice(shared.indexOf("## Additional Instruction Sources"))
    const match = section.match(/```jsonc\n([\s\S]*?)```/)
    expect(match).not.toBeNull()
    const example = match![1]
    expect(example).toContain("// kilo.jsonc")
    expect(example).toContain('"instructions": [')
    expect(example).toContain('"./docs/coding-standards.md"')
    expect(example).toContain('"https://example.com/team-instructions.md"')
    expect(shared).not.toContain("```yaml")
  })
})
