import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const repo = path.resolve(root, "..", "..")
const catalog = JSON.parse(
  fs.readFileSync(path.join(repo, "packages/opencode/test/tool/fixtures/models-api.json"), "utf8"),
) as Record<string, { models: Record<string, { cost?: { input?: number; output?: number }; limit?: { context?: number } }> }>

function page(name: string) {
  return fs.readFileSync(path.join(root, "pages/ai-providers", name), "utf8")
}

describe("AI provider documentation model examples", () => {
  it("uses a MiniMax catalog model and current flagship and pricing details", () => {
    const minimax = page("minimax.md")

    expect(minimax).toContain('"model": "minimax/MiniMax-M2.7"')
    expect(minimax).toContain("MiniMax M2.7")
    expect(minimax).not.toContain("MiniMax M2.1")
    expect(minimax).not.toContain("MiniMax-M1")
    expect(minimax).toContain("$0.30 to $0.60")
    expect(minimax).toContain("$1.20 to $2.40")

    const model = catalog.minimax.models["MiniMax-M2.7"]
    expect(model).toBeDefined()
    expect(model.cost?.input).toBe(0.3)
    expect(model.cost?.output).toBe(1.2)
  })

  it("uses global Moonshot AI links, a current Kimi model, and the current context window", () => {
    const moonshot = page("moonshot.md")

    expect(moonshot).toContain("https://www.moonshot.ai/")
    expect(moonshot).toContain("https://platform.moonshot.ai/")
    expect(moonshot).not.toContain("moonshot.cn")
    expect(moonshot).toContain("up to 256K tokens")
    expect(moonshot).toContain('"model": "moonshotai/kimi-k2.6"')
    expect(moonshot).not.toContain("moonshot-v1-auto")

    expect(catalog.moonshotai.models["kimi-k2.6"]).toBeDefined()
  })

  it("uses current catalog model IDs in OpenRouter examples", () => {
    const openrouter = page("openrouter.md")

    expect(openrouter).toContain('"model": "openrouter/anthropic/claude-sonnet-4.6"')
    expect(openrouter).not.toContain("claude-sonnet-4-20250514")
    expect(openrouter.match(/"anthropic\/claude-sonnet-4\.6": \{/g)).toHaveLength(2)

    expect(catalog.openrouter.models["anthropic/claude-sonnet-4.6"]).toBeDefined()
  })

  it("uses a Requesty catalog model ID", () => {
    const requesty = page("requesty.md")

    expect(requesty).toContain('"model": "requesty/anthropic/claude-sonnet-4-6"')
    expect(requesty).not.toContain("claude-sonnet-4-20250514")

    expect(catalog.requesty.models["anthropic/claude-sonnet-4-6"]).toBeDefined()
  })
})
