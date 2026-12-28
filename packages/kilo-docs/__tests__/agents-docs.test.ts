import fs from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const read = (file: string) => fs.readFileSync(path.join(root, "pages/code-with-ai/agents", file), "utf8")

describe("agent documentation", () => {
  it("lists every plan agent edit location in both tabs", () => {
    const usingAgents = read("using-agents.md")
    const toolAccess =
      "Read-only tools plus restricted file editing (plan Markdown files in `.kilo/plans/`, `plans/`, `.plans/`, `.opencode/plans/`, and the global Kilo plans directory)"

    expect(usingAgents.split(toolAccess).length - 1).toBe(2)
    expect(usingAgents).not.toContain("plan files in `.kilo/plans/` only")
  })

  it("documents the model loading priority that matches runtime resolution", () => {
    const customModels = read("custom-models.md")
    const priority = customModels.slice(customModels.indexOf("## Model Loading Priority"))

    expect(priority).toContain(
      [
        "1. The `--model` (or `-m`) command-line flag",
        "2. Per-agent config (`agent.<name>.model` in `kilo.jsonc`)",
        "3. The last used model from your previous session",
        "4. The global `model` key in your config file",
        "5. Recent models",
        "6. The first available model using an internal priority",
      ].join("\n"),
    )
  })
})
