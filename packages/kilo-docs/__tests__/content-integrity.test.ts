import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import Markdoc, { Tag, type Schema } from "@markdoc/markdoc"
import yaml from "js-yaml"
import { describe, expect, it } from "vitest"
import { heading } from "../markdoc/nodes/heading.markdoc"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const pages = path.join(root, "pages")
const images = path.join(root, "public/img")
const removed = [
  "getting-started/settings/auto-cleanup",
  "getting-started/settings/system-notifications",
  "getting-started/faq/known-issues",
  "customize/context/large-projects",
  "automate/extending/auto-launch",
  "code-with-ai/features/fast-edits",
  "ai-providers/claude-code",
  "ai-providers/unbound",
  "ai-providers/glama",
  "ai-providers/human-relay",
  "ai-providers/virtual-quota-fallback",
  "ai-providers/vscode-lm",
  "automate/tools/access-mcp-resource",
  "automate/tools/apply-diff",
  "automate/tools/ask-followup-question",
  "automate/tools/attempt-completion",
  "automate/tools/browser-action",
  "automate/tools/delete-file",
  "automate/tools/execute-command",
  "automate/tools/list-code-definition-names",
  "automate/tools/list-files",
  "automate/tools/new-task",
  "automate/tools/read-file",
  "automate/tools/search-files",
  "automate/tools/switch-mode",
  "automate/tools/update-todo-list",
  "automate/tools/use-mcp-tool",
  "automate/tools/write-to-file",
  "kiloclaw/overview",
  "kiloclaw/dashboard",
  "code-with-ai/app-builder",
]

function markdown(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const target = path.join(dir, entry.name)
    if (entry.isDirectory()) return markdown(target)
    return entry.name.endsWith(".md") ? [target] : []
  })
}

const files = markdown(pages)
const customizeFiles = files.filter((file) => path.relative(pages, file).split(path.sep)[0] === "customize")

function tabBlocks(content: string): { label: string; body: string[] }[][] {
  const blocks: { label: string; body: string[] }[][] = []
  let tabs: { label: string; body: string[] }[] | null = null
  let tab: { label: string; body: string[] } | null = null

  for (const line of content.split("\n")) {
    const trimmed = line.trim()
    if (trimmed === "{% tabs %}") {
      tabs = []
      tab = null
      continue
    }
    if (trimmed === "{% /tabs %}") {
      if (tabs) blocks.push(tabs)
      tabs = null
      tab = null
      continue
    }
    if (!tabs) continue

    const open = trimmed.match(/^\{%\s*tab\s+label=["']([^"']+)["']\s*%\}$/)
    if (open) {
      tab = { label: open[1], body: [] }
      continue
    }
    if (trimmed === "{% /tab %}") {
      if (tab) {
        tabs.push(tab)
        tab = null
      }
      continue
    }
    if (tab) tab.body.push(line)
  }

  return blocks
}

function headingAnchors(content: string): { anchor: string; line: number }[] {
  const anchors: { anchor: string; line: number }[] = []
  const frontmatter = content.match(/^---\r?\n([\s\S]*?)\r?\n---/) ?? []
  const variables = { markdoc: { frontmatter: frontmatter[1] ? yaml.load(frontmatter[1]) : {} } }
  let fence: string | null = null

  content.split("\n").forEach((line, index) => {
    const trimmed = line.trim()
    const marker = trimmed.match(/^(`{3,}|~{3,})/)
    if (marker) {
      if (!fence) fence = marker[1][0]
      else if (trimmed.startsWith(fence.repeat(3))) fence = null
      return
    }
    if (fence) return

    const match = trimmed.match(/^#{1,6}\s+(.+)$/)
    if (!match) return

    const node = Markdoc.parse(trimmed).children[0]
    // Markdoc's schema types only allow string renderers, but the production heading renders a React component.
    const tag = Markdoc.transform(node, { nodes: { heading: heading as unknown as Schema }, variables })
    if (Tag.isTag(tag)) {
      anchors.push({ anchor: String(tag.attributes.id), line: index + 1 })
    }
  })

  return anchors
}

describe("active documentation integrity", () => {
  it("contains no legacy platform metadata or tab labels", () => {
    const violations = files.flatMap((file) => {
      const content = fs.readFileSync(file, "utf8")
      return /platform:\s*["']?legacy|VS\s?Code \(Legacy\)|VSCode \(Legacy\)/.test(content)
        ? [path.relative(root, file)]
        : []
    })

    expect(violations).toEqual([])
  })

  it("does not retain removed legacy page files", () => {
    for (const route of removed) {
      expect(fs.existsSync(path.join(pages, `${route}.md`)), route).toBe(false)
      expect(fs.existsSync(path.join(pages, route, "index.md")), route).toBe(false)
    }
  })

  it("does not link to removed legacy routes", () => {
    const violations: string[] = []
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8")
      for (const route of removed) {
        if (content.includes(`/docs/${route}`)) violations.push(`${path.relative(root, file)} -> ${route}`)
      }
    }

    expect(violations).toEqual([])
  })

  it("does not include the retired Kilo Deploy end-of-life partial in active pages", () => {
    const violations = files.flatMap((file) => {
      const content = fs.readFileSync(file, "utf8")
      return content.includes('partial file="deploy-eol.md"') ? [path.relative(root, file)] : []
    })

    expect(violations).toEqual([])
  })

  it("has balanced tab and callout tags", () => {
    const paired = new Set(["callout", "tab", "tabs"])
    const violations: string[] = []

    for (const file of files) {
      const stack: { tag: string; line: number }[] = []
      const lines = fs.readFileSync(file, "utf8").split("\n")
      lines.forEach((line, index) => {
        const tag = line.trim().match(/^\{% (\/?)([a-z-]+)(?: [^%]*)?%\}$/)
        if (!tag || !paired.has(tag[2]) || line.trim().endsWith("/%}")) return
        if (!tag[1]) {
          stack.push({ tag: tag[2], line: index + 1 })
          return
        }

        const open = stack.pop()
        if (!open || open.tag !== tag[2]) {
          violations.push(`${path.relative(root, file)}:${index + 1} closes ${tag[2]} without a matching opener`)
        }
      })

      for (const open of stack) {
        violations.push(`${path.relative(root, file)}:${open.line} leaves ${open.tag} unclosed`)
      }
    }

    expect(violations).toEqual([])
  })

  it("preserves current IDE migration anchors", () => {
    const jetbrains = fs.readFileSync(path.join(root, "markdoc/partials/install-jetbrains.md"), "utf8")
    expect(jetbrains).toContain("{% #jetbrains-early-access %}")
    expect(fs.existsSync(path.join(pages, "code-with-ai/platforms/vscode/whats-new.md"))).toBe(true)
  })

  it("does not recommend end-of-life Kilo Deploy in the adoption guide", () => {
    const guide = fs.readFileSync(path.join(pages, "collaborate/adoption-dashboard/improving-your-score.md"), "utf8")
    expect(guide).not.toMatch(/Kilo Deploy/i)
  })

  it("does not reference removed gateway FIM endpoint", () => {
    const violations: string[] = []
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8")
      if (/\/fim\/completions|FIM completions/.test(content)) {
        violations.push(path.relative(root, file))
      }
    }

    expect(violations).toEqual([])
  })

  it("does not advertise an all-repositories mode for GitLab or Bitbucket Cloud", () => {
    for (const guide of ["automate/code-reviews/gitlab.md", "automate/code-reviews/bitbucket.md"]) {
      const content = fs.readFileSync(path.join(pages, guide), "utf8")
      expect(content, guide).not.toMatch(/All repositories or select specific ones|All repositories \*\*/)
    }

    const github = fs.readFileSync(path.join(pages, "automate/code-reviews/github.md"), "utf8")
    expect(github).toContain("All repositories or select specific ones")
  })

  it("does not duplicate identical content across platform tabs in customize pages", () => {
    const violations: string[] = []
    for (const file of customizeFiles) {
      const relative = path.relative(root, file)
      for (const tabs of tabBlocks(fs.readFileSync(file, "utf8"))) {
        const seen = new Map<string, string>()
        for (const tab of tabs) {
          const normalized = tab.body.join("\n").trim().replace(/\s+/g, " ")
          if (!normalized) continue
          const previous = seen.get(normalized)
          if (previous) violations.push(`${relative}: "${tab.label}" tab repeats the "${previous}" tab body`)
          else seen.set(normalized, tab.label)
        }
      }
    }

    expect(violations).toEqual([])
  })

  it("uses unique heading anchors in customize pages", () => {
    const violations: string[] = []
    for (const file of customizeFiles) {
      const relative = path.relative(root, file)
      const seen = new Map<string, number>()
      for (const { anchor, line } of headingAnchors(fs.readFileSync(file, "utf8"))) {
        const previous = seen.get(anchor)
        if (previous !== undefined) {
          violations.push(`${relative}:${line} repeats heading anchor "${anchor}" from line ${previous}`)
        } else {
          seen.set(anchor, line)
        }
      }
    }

    expect(violations).toEqual([])
  })

  it("references existing local images, including PNG files", () => {
    const missing = new Set<string>()
    for (const file of files) {
      const content = fs.readFileSync(file, "utf8").replace(/<!--[\s\S]*?-->/g, "")
      for (const match of content.matchAll(/\/docs\/img\/([^\s"')]+)/g)) {
        const image = decodeURIComponent(match[1])
        if (!fs.existsSync(path.join(images, image))) missing.add(`${path.relative(root, file)} -> ${image}`)
      }
    }

    expect([...missing]).toEqual([])
  })
})
