import { expect, test } from "bun:test"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { parseSourceCodeDefinitionsForFile } from "../../../src/tree-sitter/index"
import { parseMarkdown } from "../../../src/tree-sitter/markdownParser"

const sections = ["# Setup", "one", "two", "three", "## Usage", "four", "five", "six"]

test("Markdown heading captures preserve section boundaries across line endings", () => {
  const lf = parseMarkdown(sections.join("\n"))
  expect(lf.filter((capture) => capture.name.startsWith("definition.")).map(({ node }) => node.text)).toEqual([
    "Setup",
    "Usage",
  ])
  expect(parseMarkdown(sections.join("\r\n"))).toEqual(lf)
  expect(parseMarkdown(sections.join("\n").replace("Usage\n", "Usage\r\n"))).toEqual(lf)
})

test("Markdown definitions do not retain carriage returns on heading lines", async () => {
  const dir = await mkdtemp(join(tmpdir(), "markdown-definitions-"))
  try {
    const file = join(dir, "guide.md")
    await writeFile(file, sections.join("\n"))
    const lf = await parseSourceCodeDefinitionsForFile(file)
    expect(lf).toContain("# Setup")
    await writeFile(file, sections.join("\r\n"))
    expect(await parseSourceCodeDefinitionsForFile(file)).toEqual(lf)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
