import { describe, expect, test } from "bun:test"
import { mkdtemp, writeFile } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { formatMarkdownCaptures, parseMarkdown } from "../../../src/tree-sitter/markdownParser"
import { parseSourceCodeDefinitionsForFile } from "../../../src/tree-sitter/index"

const lines = ["# Install", "", "Run the installer.", "", "## Usage", "", "Call the tool."]
const crlf = (text: string) => text.replace(/\n/g, "\r\n")
const shape = (content: string) =>
  parseMarkdown(content).map((cap) => ({
    name: cap.name,
    text: cap.node.text,
    start: cap.node.startPosition.row,
    end: cap.node.endPosition.row,
  }))

describe("parseMarkdown line endings", () => {
  const lf = lines.join("\n")

  test("finds ATX headings in LF content", () => {
    const names = parseMarkdown(lf)
      .filter((cap) => cap.name.startsWith("name."))
      .map((cap) => `${cap.name}:${cap.node.text}`)
    expect(names).toEqual(["name.definition.header.h1:Install", "name.definition.header.h2:Usage"])
  })

  test("CRLF content yields the same captures as LF content", () => {
    expect(shape(crlf(lf))).toEqual(shape(lf))
  })

  test("CRLF headings do not keep a trailing carriage return", () => {
    for (const cap of parseMarkdown(crlf(lf))) {
      expect(cap.node.text).not.toContain("\r")
    }
  })

  test("CRLF content with a trailing newline keeps the same section ranges", () => {
    expect(shape(crlf(lf + "\n")).map((x) => x.start)).toEqual(shape(lf + "\n").map((x) => x.start))
    expect(shape(crlf(lf + "\n"))).toEqual(shape(lf + "\n"))
  })

  test("CRLF setext headings still work", () => {
    const doc = "Install\n=======\n\ntext\n\nUsage\n-----\n\nmore text\n"
    const result = shape(crlf(doc))
    expect(result).toEqual(shape(doc))
    expect(result.filter((x) => x.name.startsWith("name.")).map((x) => `${x.name}:${x.text}`)).toEqual([
      "name.definition.header.h1:Install",
      "name.definition.header.h2:Usage",
    ])
  })

  test("mixed line endings find every heading on the right row", () => {
    const doc = "# One\r\n\nbody\r\n## Two\n\r\nbody\r\n### Three\nbody"
    const result = shape(doc).filter((x) => x.name.startsWith("name."))
    expect(result.map((x) => [x.name, x.text, x.start])).toEqual([
      ["name.definition.header.h1", "One", 0],
      ["name.definition.header.h2", "Two", 3],
      ["name.definition.header.h3", "Three", 6],
    ])
  })

  test("formatted output matches between LF and CRLF", () => {
    const doc = ["# Title", "a", "b", "c", "## Sub", "d", "e", "f"].join("\n")
    const expected = formatMarkdownCaptures(parseMarkdown(doc))
    expect(expected).toContain("# Title")
    expect(formatMarkdownCaptures(parseMarkdown(crlf(doc)))).toBe(expected)
  })
})

describe("parseSourceCodeDefinitionsForFile markdown line endings", () => {
  test("returns the same definitions for CRLF and LF files without carriage returns", async () => {
    const dir = await mkdtemp(join(tmpdir(), "markdown-crlf-"))
    const doc = ["# Title", "a", "b", "c", "## Sub", "d", "e", "f"].join("\n")
    await writeFile(join(dir, "lf.md"), doc)
    await writeFile(join(dir, "crlf.md"), crlf(doc))

    const lf = await parseSourceCodeDefinitionsForFile(join(dir, "lf.md"))
    const win = await parseSourceCodeDefinitionsForFile(join(dir, "crlf.md"))

    expect(win).toBeDefined()
    expect(win).not.toContain("\r")
    expect(win?.replace("crlf.md", "lf.md")).toBe(lf)
  })
})
