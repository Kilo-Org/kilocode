import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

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

const files = [...markdown(pages), path.join(root, "STYLE_GUIDE.md")]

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

  it("documents MCP config file discovery accurately", () => {
    const guides = [
      "automate/mcp/using-in-cli.md",
      "automate/mcp/using-in-kilo-code.md",
    ]
    for (const guide of guides) {
      const content = fs.readFileSync(path.join(pages, guide), "utf8")
      expect(content, guide).not.toContain("The recommended file is `kilo.json`")
      expect(content, guide).toContain("`kilo.jsonc` (default)")
      for (const file of ["kilo.json", "opencode.jsonc", "opencode.json", "config.json"]) {
        expect(content, `${guide} -> ${file}`).toContain(`\`${file}\``)
      }
      expect(content, guide).toContain("`~/.kilo/`")
      expect(content, guide).toContain("`~/.kilocode/`")
      expect(content, guide).toContain("legacy `.kilocode/`")
      expect(content, guide).toContain("`.kilo/`")
    }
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

  it("documents KILO_DB path selection accurately", () => {
    const config = fs.readFileSync(path.join(pages, "v2/config.md"), "utf8")
    expect(config).toContain(
      "| `KILO_DB` | Selects a SQLite session database. Accepts `:memory:` and resolves relative paths under the data directory. |",
    )
    expect(config).not.toMatch(/refuses a custom path to an unconverted v1 store/i)
  })

  it("documents v2 config reload behavior accurately", () => {
    const config = fs.readFileSync(path.join(pages, "v2/config.md"), "utf8")
    const whatsChanged = fs.readFileSync(path.join(pages, "v2/whats-changed.md"), "utf8")

    expect(config).toContain(
      "Kilo automatically reloads changes saved to the global `kilo.json(c)`. Project config changes are not hot-reloaded; run `/reload` or restart the daemon or server to apply them.",
    )
    expect(config).not.toMatch(/Project config is read when the project opens/i)
    expect(whatsChanged).toContain(
      "Saving global `kilo.json(c)` reloads server settings and definitions. Project config changes are not hot-reloaded and require `/reload` or restarting the daemon or server.",
    )
    expect(whatsChanged).not.toMatch(/project config is read when the project opens/i)
  })

  it("documents the bash tool fresh-process behavior accurately", () => {
    const shell = fs.readFileSync(path.join(pages, "automate/extending/shell-integration.md"), "utf8")

    expect(shell).not.toMatch(/persistent shell session/i)
    expect(shell).toContain("Each command runs in a fresh child process with stdin ignored")
    expect(shell).toContain("Shell state does not persist between commands.")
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
