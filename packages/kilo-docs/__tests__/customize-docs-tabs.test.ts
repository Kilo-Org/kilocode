import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

const pages = [
  "pages/customize/custom-rules.md",
  "pages/customize/custom-instructions.md",
  "pages/customize/agents-md.md",
  "pages/customize/skills.md",
  "pages/customize/custom-modes.md",
  "pages/customize/context/kilocodeignore.md",
  "pages/customize/context/context-condensing.md",
  "pages/customize/context/codebase-indexing.md",
]

type Tab = { label: string; content: string }

function tabGroups(content: string): { raw: string; tabs: Tab[] }[] {
  return [...content.matchAll(/{% tabs %}([\s\S]*?){% \/tabs %}/g)].map((group) => {
    const raw = group[0]
    const tabs = [...group[1].matchAll(/{% tab label="([^"]+)" %}([\s\S]*?){% \/tab %}/g)].map(
      (tab) => ({ label: tab[1], content: tab[2] }),
    )
    return { raw, tabs }
  })
}

function headings(content: string): string[] {
  return [...content.matchAll(/^#{1,6}\s+(.+?)\s*$/gm)].map((match) =>
    match[1].replace(/\s*\{%\s*#[^}]+\s*%\}$/, "").trim(),
  )
}

function blocks(content: string): string[] {
  return content
    .split(/\n\s*\n/)
    .map((block) => block.trim())
    .filter((block) => {
      if (!block || block.startsWith("{%")) return false
      const lines = block.split("\n").filter((line) => line.trim().length > 0)
      return block.length >= 120 || lines.length >= 3
    })
}

describe("Customize documentation tabs", () => {
  it("keeps platform tabs free of duplicated headings", () => {
    const violations: string[] = []
    for (const page of pages) {
      const content = fs.readFileSync(path.join(root, page), "utf8")
      for (const group of tabGroups(content)) {
        const seen = new Map<string, string>()
        for (const tab of group.tabs) {
          for (const heading of headings(tab.content)) {
            const previous = seen.get(heading)
            if (previous && previous !== tab.label) {
              violations.push(`${page}: "${heading}" appears in ${previous} and ${tab.label} tabs`)
            } else {
              seen.set(heading, tab.label)
            }
          }
        }
      }
    }

    expect(violations).toEqual([])
  })

  it("keeps platform tabs free of duplicated large content blocks", () => {
    const violations: string[] = []
    for (const page of pages) {
      const content = fs.readFileSync(path.join(root, page), "utf8")
      for (const group of tabGroups(content)) {
        const seen = new Map<string, string>()
        for (const tab of group.tabs) {
          for (const block of blocks(tab.content)) {
            const previous = seen.get(block)
            if (previous && previous !== tab.label) {
              violations.push(
                `${page}: identical block appears in ${previous} and ${tab.label} tabs: ${block.slice(0, 60).replace(/\s+/g, " ")}...`,
              )
            } else {
              seen.set(block, tab.label)
            }
          }
        }
      }
    }

    expect(violations).toEqual([])
  })

  it("preserves documented anchors and removes the stale CLI tab anchor", () => {
    const condensing = fs.readFileSync(
      path.join(root, "pages/customize/context/context-condensing.md"),
      "utf8",
    )
    const skills = fs.readFileSync(path.join(root, "pages/customize/skills.md"), "utf8")
    const modes = fs.readFileSync(path.join(root, "pages/customize/custom-modes.md"), "utf8")

    expect(condensing).toContain("### Use a different model for compaction")
    expect(skills).toContain("## Shell commands in skills")
    expect(skills).toContain("## Contributing to the Marketplace")
    expect(modes).toContain("### 3. Markdown Files with YAML Frontmatter")
    expect(modes).toContain("## Migration from VSCode Extension Modes")
    expect(modes).not.toContain("(#cli)")
  })
})
