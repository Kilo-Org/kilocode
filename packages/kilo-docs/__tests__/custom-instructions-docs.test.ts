import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const page = fs.readFileSync(
  path.join(root, "pages/customize/custom-instructions.md"),
  "utf8",
)

describe("Custom Instructions documentation", () => {
  it("states that global instructions load before project-level instructions once for both platforms", () => {
    const statement =
      "Global instructions are loaded before project-level instructions and apply to every session."
    expect(page.split(statement)).toHaveLength(2)
    expect(page).not.toContain("Project-level instructions are loaded before global instructions")
  })

  it("shows the shared additional instruction sources example once as a JSONC object", () => {
    const matches = [...page.matchAll(/```jsonc\n([\s\S]*?)```/g)]
    const examples = matches.filter((match) => match[1].includes('"instructions": ['))
    expect(examples).toHaveLength(1)
    const example = examples[0][1]
    expect(example).toContain("// kilo.jsonc")
    expect(example).toContain('"./docs/coding-standards.md"')
    expect(example).toContain('"https://example.com/team-instructions.md"')
    expect(page).not.toContain("```yaml")
  })

  it("retains VSCode and CLI tabs for platform-specific instructions", () => {
    expect(page).toContain('{% tab label="VSCode" %}')
    expect(page).toContain('{% tab label="CLI" %}')
  })
})
